/**
 * One real recording, through the production live path.
 *
 * The unit tests feed hand-built `MergerChange`s, which proves the assembly but
 * not the wire. This file takes the engine's own frames -- recorded from a real
 * 0.6.0 run, 78 deltas and 76 assistant-message increments -- and asks the two
 * production modules to turn them into blocks.
 *
 * Why a file under `__tests__` rather than a script
 *   It has to import TypeScript sources through the same resolver the rest of the
 *   suite uses. A standalone script would need a build step and would drift.
 *
 * What it proves: real deltas become blocks; every body addresses the
 * conversation; the last one closes the turn; the answer's text is the answer.
 * What it does not prove: rendering, which needs a browser.
 */

import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { createEventMerger } from "@haruyuki/core";
import type { ContentUpdateBody } from "@haruyuki/protocol";

import { createContentStream } from "../content-stream.js";

/** The conversation the recording names. */
const CONVERSATION = "default";

/**
 * Every engine-to-client frame in the recording, in the shape the merger takes.
 *
 * The merger reads an `EngineEventFrame` -- the engine's own frame plus the
 * metadata block the client lifted off it -- not the bare frame. The recording
 * stores the bare frame, so the envelope is lifted here the way the client does:
 * a `stream_delta` carries its runtime and event sequence inside itself.
 *
 * @returns one event frame per engine frame, in wire order
 */
function recordedFrames(): unknown[] {
  const path = new URL("../../../../../../_research/engine-raw/a1a-verify.jsonl", import.meta.url);

  return (
    readFileSync(path, "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line, index) => ({ line: JSON.parse(line) as { dir?: string; msg?: unknown }, index }))
      // The first line is the recording's header; only s2c lines are engine frames.
      .filter((entry) => entry.line.dir === "s2c")
      .map((entry) => {
        const frame = entry.line.msg as Record<string, unknown>;
        const runtime = frame["runtime"] as Record<string, unknown> | undefined;

        return {
          type: String(frame["type"] ?? ""),
          raw: frame,
          at: entry.index,
          ...(runtime === undefined
            ? {}
            : {
                envelope: {
                  event_seq: frame["event_seq"],
                  idempotency_key: frame["idempotency_key"],
                  runtime,
                },
              }),
        };
      })
  );
}

/** Where the recorded turn lives; a scratch directory, so it can be absent. */
const RECORDING = new URL(
  "../../../../../../_research/engine-raw/a1a-verify.jsonl",
  import.meta.url,
);

/**
 * Whether the recording is on this machine.
 *
 * The recording is scratch output, not a fixture: it is a real engine run against
 * a real key, and it is not committed. A clone without it — CI, or a machine that
 * never ran the probe — must skip rather than fail, because the absence of one
 * local capture says nothing about the code.
 */
const RECORDED = existsSync(RECORDING);

describe.skipIf(!RECORDED)("a real recording through the live path", () => {
  it("becomes complete, addressed blocks", () => {
    const bodies: ContentUpdateBody[] = [];

    const stream = createContentStream({
      // A function, because the live path asks which conversation is current at
      // the moment a change arrives: the reader can switch while the engine talks.
      conversationId: () => CONVERSATION,
      send: (frame) => {
        bodies.push(frame.body as ContentUpdateBody);
      },
      log: () => undefined,
    });

    const merger = createEventMerger({
      agentId: "agent-recording",
      defaultConversationId: CONVERSATION,
    });

    const frames = recordedFrames();

    // The production wiring reads the returned array, not a subscription: the
    // merger is a pure function of one frame and the state it holds, and the
    // caller is what fans the changes out.
    for (const frame of frames) {
      for (const change of merger.ingest(frame as never)) stream.ingest(change);
    }

    expect(frames.length).toBeGreaterThan(50);

    const upserts = bodies.flatMap((body) => body.upserts);
    const text = upserts.filter((block) => block.type === "text");

    // The engine streamed 78 deltas; the path assembled them into blocks rather
    // than one block per delta. The count is not the point -- the text is.
    expect(text.length).toBeGreaterThan(0);

    // Every body names the conversation it belongs to: a frame addressed to
    // nobody is dropped silently by the renderer, which is the failure this
    // whole path exists to avoid.
    expect(bodies.every((body) => body.conversationId === CONVERSATION)).toBe(true);

    // The turn is closed, so the page can stop showing it as growing.
    expect(bodies.at(-1)?.complete).toBe(true);

    // The answer exists as text a reader could read, not merely as a block.
    const answers = new Map<string, { text: string; status: string }>();

    for (const block of text) {
      if (block.role !== "assistant") continue;

      answers.set(block.id, { text: block.text, status: block.status });
    }

    expect(answers.size).toBeGreaterThan(0);

    const final = [...answers.values()].at(-1);

    // The engine was asked for six numbered sentences about rain. Text that
    // merely exists is not enough: what came through has to be that answer.
    expect(final?.text.length).toBeGreaterThan(20);
    expect(final?.text).toMatch(/1[.\s]/);
    expect(final?.text.toLowerCase()).toMatch(/rain|雨/);
    expect(final?.status).toBe("complete");

    // Printed so a failure in a later change can be read, not guessed at.
    console.log("assembled answer:", JSON.stringify(final?.text));
  });
});
