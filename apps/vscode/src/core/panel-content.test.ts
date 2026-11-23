/**
 * The panel's live content path, exercised directly.
 *
 * This module decides when a block reaches the webview, and it is a second
 * implementation of the same wiring the desktop shell has. The case worth pinning
 * is a resend: the engine can start a message over, and the close guard that
 * protects against a late frame must not swallow the second run.
 */

import { describe, expect, it } from "vitest";

import type { Frame } from "@haruyuki/protocol";
import type { MergerChange } from "@haruyuki/core";

import { createPanelContent } from "./panel-content.js";

/** Build a panel content path that collects what it emits. */
function build(): {
  ingest: (change: MergerChange) => void;
  outlet: { readonly frames: Frame[] };
  stats: () => { readonly frames: number; readonly dropped: number };
} {
  const frames: Frame[] = [];

  const content = createPanelContent({
    emit: (_channel, frame) => frames.push(frame),
    log: () => undefined,
  });

  return { ingest: content.ingest, outlet: { frames }, stats: content.stats };
}

/** One delta frame for a message. */
function delta(messageId: string, runSeq: number, text: string, at = runSeq): MergerChange {
  return {
    kind: "message.delta",
    conversationId: "conv-1",
    messageId,
    runId: "run-1",
    runSeq,
    text,
    parts: [{ type: "text", text }],
    first: runSeq === 1,
    authorAgentId: "agent-1",
    runtimeAgentId: "agent-1",
    subagentId: null,
    at,
  };
}

/** The change that says the engine re-sent a message from the start. */
function reset(messageId: string, at: number): MergerChange {
  return {
    kind: "message.reset",
    conversationId: "conv-1",
    messageId,
    runId: "run-1",
    reason: "resend-from-start",
    authorAgentId: "agent-1",
    runtimeAgentId: "agent-1",
    subagentId: null,
    at,
  };
}

describe("a message the engine starts over", () => {
  it("draws the resend instead of counting it as late", () => {
    const { ingest, outlet } = build();

    ingest(delta("m-1", 1, "first "));

    const before = outlet.frames.length;

    // The engine restarts the same message from the beginning.
    ingest(reset("m-1", 2));
    ingest(delta("m-1", 1, "second ", 3));
    ingest(delta("m-1", 2, "run", 4));

    expect(outlet.frames.length).toBeGreaterThan(before);
  });

  it("reports the reset's removals so the page can drop the old reading", () => {
    const { ingest, outlet } = build();

    ingest(delta("m-1", 1, "first "));

    const before = outlet.frames.length;

    ingest(reset("m-1", 2));

    // A reset is a change the page must act on: the blocks it removes are the
    // ones the second run will rebuild.
    expect(outlet.frames.length).toBeGreaterThan(before);

    const last = outlet.frames.at(-1) as { body?: { removes?: readonly string[] } };

    expect(last.body?.removes?.length ?? 0).toBeGreaterThan(0);
  });
});
