/**
 * The shared reading of a `runtime_start` answer.
 *
 * What is pinned is exactly the part a shell would otherwise re-decide: the
 * nested `runtime` scope is the authority and the caller's known agent is only a
 * fallback, a reply that names neither is a refusal rather than a guessed id, and
 * an absent `created` flag is not read as a creation the engine never stated.
 *
 * The fixture is the recorded engine's own `runtime_start_response`, so the
 * mapping is exercised against the shape the engine wrote.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import type { CommandReply } from "../command/types.js";
import { mapRuntimeStart, startContextLimitWrites } from "./start.js";

/** `packages/core/src/conversation` up to the repository root, then the recordings. */
const RECORDINGS_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "..",
  "fixtures",
  "engine",
  "recordings",
);

/** One recorded scenario's frames, without the file's header line. */
function recording(name: string): readonly { readonly msg: unknown }[] {
  const text = readFileSync(path.join(RECORDINGS_DIR, `${name}.jsonl`), "utf8");

  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line): unknown => JSON.parse(line))
    .filter((row): row is { readonly msg: unknown } => {
      return typeof row === "object" && row !== null && !("schemaVersion" in row);
    });
}

/** The recorded `runtime_start` answer. */
const START_REPLY = recording("user-message").find(
  (row) => (row.msg as { type?: string }).type === "runtime_start_response",
)?.msg;

/** An `answered` reply carrying one payload. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** The request shape both calls pass. */
const JOB = { known: null, conversationId: "default" } as const;

describe("mapRuntimeStart", () => {
  it("reads the bound pair and the creation flag off the recorded answer", () => {
    const result = mapRuntimeStart(answered(START_REPLY), JOB);

    expect(result).toEqual({
      ok: true,
      pair: {
        agentId: "agent-local-492ae2b5-c7ac-4c06-a793-af9738bade65",
        conversationId: "default",
      },
      createdAgent: true,
    });
  });

  it("falls back to the known agent when the scope names none", () => {
    expect(
      mapRuntimeStart(answered({ runtime: { agent_id: null } }), {
        known: { agentId: "agent-a", conversationId: "default" },
        conversationId: "default",
      }),
    ).toMatchObject({ ok: true, pair: { agentId: "agent-a" } });
  });

  it("uses the scope's conversation over the requested one", () => {
    expect(
      mapRuntimeStart(
        answered({ runtime: { agent_id: "agent-a", conversation_id: "conv-9" } }),
        JOB,
      ),
    ).toMatchObject({ ok: true, pair: { conversationId: "conv-9" } });
  });

  it("refuses a reply that names no agent anywhere", () => {
    expect(mapRuntimeStart(answered({ runtime: { agent_id: null } }), JOB)).toEqual({
      ok: false,
      code: "MALFORMED_RESPONSE",
      engineText: null,
      detail: "the runtime reply named no agent",
    });
  });

  it("reports a written-but-unanswered start rather than a pair", () => {
    expect(mapRuntimeStart({ ok: true, completion: "accepted" }, JOB)).toMatchObject({
      ok: false,
      code: "MALFORMED_RESPONSE",
    });
  });

  it("keeps the engine's own sentence on a refusal", () => {
    expect(
      mapRuntimeStart(
        {
          ok: false,
          code: "REJECTED",
          engineText: "no such agent",
          detail: "the engine refused",
        },
        JOB,
      ),
    ).toEqual({
      ok: false,
      code: "REJECTED",
      engineText: "no such agent",
      detail: "the engine refused",
    });
  });

  it("does not claim a creation the reply did not state", () => {
    expect(
      mapRuntimeStart(answered({ runtime: { agent_id: "agent-a" } }), {
        known: { agentId: "agent-a", conversationId: "default" },
        conversationId: "default",
      }),
    ).toMatchObject({ ok: true, createdAgent: false });

    expect(
      mapRuntimeStart(answered({ runtime: { agent_id: "agent-a" }, created: {} }), JOB),
    ).toMatchObject({ ok: true, createdAgent: false });

    expect(
      mapRuntimeStart(
        answered({ runtime: { agent_id: "agent-a" }, created: { agent: true } }),
        JOB,
      ),
    ).toMatchObject({ ok: true, createdAgent: true });
  });
});

describe("startContextLimitWrites", () => {
  it("reads the agent's effective window off the recorded answer", () => {
    // The recording is the engine's own answer: 1000000 for this model, in
    // `model_settings`. The value is handed back unresolved, as a layer.
    expect(startContextLimitWrites(answered(START_REPLY))).toEqual([
      { limit: 1_000_000, source: "agent-config" },
    ]);
  });

  it("puts the echoed conversation's own window above the agent's", () => {
    const reply = answered({
      conversation: { id: "conversation-1", context_window_limit: 400_000 },
      agent: { model_settings: { context_window_limit: 1_000_000 } },
    });

    expect(startContextLimitWrites(reply)).toEqual([
      { limit: 400_000, source: "conversation-override" },
      { limit: 1_000_000, source: "agent-config" },
    ]);
  });

  it("reads the agent's llm_config as the agent layer when model settings are silent", () => {
    // The agent states its window in two fields, and model settings are silent
    // here, so `llm_config.context_window` answers: it is the field the engine
    // itself reads when it resolves a ceiling, and a 128k there is an ordinary
    // ceiling rather than a value to be refused.
    const reply = answered({
      agent: { llm_config: { context_window: 128_000 }, model_settings: {} },
    });

    expect(startContextLimitWrites(reply)).toEqual([{ limit: 128_000, source: "agent-config" }]);
  });

  it("keeps model settings above llm_config when both state a window", () => {
    const reply = answered({
      agent: {
        llm_config: { context_window: 200_000 },
        model_settings: { context_window_limit: 1_000_000 },
      },
    });

    expect(startContextLimitWrites(reply)).toEqual([{ limit: 1_000_000, source: "agent-config" }]);
  });

  it("files nothing for a refusal or a start that never answered", () => {
    // An absent window must not erase one an earlier answer legitimately set.
    expect(
      startContextLimitWrites({ ok: false, code: "REJECTED", engineText: "no such agent" }),
    ).toEqual([]);
    expect(startContextLimitWrites({ ok: true, completion: "accepted" })).toEqual([]);
  });
});
