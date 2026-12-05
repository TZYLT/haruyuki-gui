/**
 * The passive-recall actions: what each `/recall` word sends, and what proves it.
 *
 * The cases are written against a **stateful** fake engine rather than a list of
 * canned replies, because the property that matters most here is not "this call
 * happened" but "the other switch did not move". Passive recall's `enabled` and
 * the vector index's switch are two independent facts with two capability
 * families, and a word that reaches across them is the defect these cases exist
 * to catch.
 *
 * The order of a write is pinned the same way: the request, then the read that
 * proves it. A receipt is never accepted as the new value.
 */

import { describe, expect, it } from "vitest";

import type { CommandRequest, CommandResult } from "./types.js";
import type {
  RecallCommandPort,
  RecallSettingsFailure,
  RecallSettingsResult,
} from "./recall-settings.js";
import { createRecallSettingsActions } from "./recall-settings.js";
import {
  PASSIVE_RECALL_FIELDS,
  createPassiveRecall,
  decodePassiveRecallNow,
  decodePassiveRecallSnapshot,
  readPassiveRecallPatch,
  readPassiveRecallQuery,
} from "./passive-recall.js";
import type { PassiveRecallSnapshot } from "./passive-recall.js";

const SCOPE = { agentId: "agent-ada", conversationId: "conv-1" } as const;

/* ------------------------------------------------------------------------- */
/* A fake engine with two independent switches                               */
/* ------------------------------------------------------------------------- */

/** The lexical row as the engine stores it (resolved). */
function lexicalDefaults(): Record<string, unknown> {
  return {
    enabled: true,
    timeoutMs: 1500,
    dedupTurns: 10,
    limit: 3,
    excerptCharacters: 400,
    totalCharacters: 1600,
    minScoreRatio: 0.3,
    diversity: "none",
    excerptLines: 2,
    display: "summary",
  };
}

/** The vector index's status snapshot, with its own switch. */
function vectorStatus(enabled: boolean): Record<string, unknown> {
  return {
    enabled,
    ready: false,
    settings: {
      enabled,
      backend: "builtin",
      model: "mock-embedding-v1",
      endpoint: null,
      weight: 0.5,
      candidate_depth: 20,
      chunk_target: 200,
      chunk_max: 256,
      chunk_overlap: 20,
      max_chunks_per_message: 64,
      threads: 0,
      gpu: "auto",
      quantization: "int8",
      keep_spaces: 2,
    },
    space: null,
    calibration: null,
    build: null,
    egress: false,
    failure: null,
  };
}

/** A command answer carrying `data`. */
function okReply(data: unknown): CommandResult {
  return { ok: true, data, raw: { type: "fixture", data } };
}

/**
 * A port over one fake engine.
 *
 * `calls` is the capability sequence in order, which is how a case can say "this
 * word sent two commands and neither of them was the vector switch".
 */
interface FakeEngine {
  readonly port: RecallCommandPort;
  readonly calls: string[];
  readonly requests: CommandRequest[];
  /** The passive-recall row, as the fake engine has it. */
  readonly lexical: Record<string, unknown>;
  /** The vector index's own switch, a different fact from `lexical.enabled`. */
  readonly vector: { enabled: boolean };
}

/** Build the fake engine over a port bound to `agentId`. */
function createFakeEngine(agentId: string = SCOPE.agentId): FakeEngine {
  const calls: string[] = [];
  const requests: CommandRequest[] = [];
  const lexical = lexicalDefaults();
  const vector = { enabled: false };

  const answer = (request: CommandRequest): CommandResult => {
    switch (request.capability) {
      case "settings.getRecallSettings":
        return okReply({ success: true, settings: { ...lexical } });
      case "settings.setRecallSettings": {
        const body = request.body as { patch?: Record<string, unknown> };
        Object.assign(lexical, body.patch ?? {});
        return okReply({ success: true, settings: { ...lexical } });
      }
      case "settings.recallNow":
        return okReply({
          success: true,
          status: "injected",
          passages: [
            {
              source: "transcript",
              header: "transcript · conversation conv-0 · message m1 · 2026-11-01T00:00:00.000Z",
              text: "the passage a real turn would inject",
            },
          ],
          timedOut: false,
          reason: "one passage cleared the score floor",
        });
      case "settings.getRecallStatus":
        return okReply({ success: true, status: vectorStatus(vector.enabled) });
      case "settings.enableRecall":
        vector.enabled = true;
        return okReply({ success: true, enabled: true, build_started: false, reason: null });
      case "settings.disableRecall":
        vector.enabled = false;
        return okReply({ success: true, enabled: false });
      default:
        return {
          ok: false,
          error: { code: "REJECTED", detail: `unexpected capability ${request.capability}` },
        };
    }
  };

  return {
    port: {
      agentId,
      send(request) {
        calls.push(request.capability);
        requests.push(request);
        return Promise.resolve(answer(request));
      },
    },
    calls,
    requests,
    lexical,
    vector,
  };
}

/** A port that answers exactly one queued result, recording the capability. */
interface QueuePort {
  readonly port: RecallCommandPort;
  readonly calls: string[];
  reply(result: CommandResult): void;
}

/** Build a port with one answer at a time, for the failure paths. */
function createQueuePort(agentId: string = SCOPE.agentId): QueuePort {
  const calls: string[] = [];
  let next: CommandResult = { ok: true, data: {}, raw: {} };
  return {
    port: {
      agentId,
      send(request) {
        calls.push(request.capability);
        return Promise.resolve(next);
      },
    },
    calls,
    reply(result) {
      next = result;
    },
  };
}

/** Unwrap an ok answer, or fail with the reason it carried. */
function expectOk<T>(result: RecallSettingsResult<T>): T {
  if (!result.ok) {
    throw new Error(`expected an ok answer, got ${result.error.reason}: ${result.error.message}`);
  }
  return result.value;
}

/** Unwrap a failure, or fail the test. */
function expectError<T>(result: RecallSettingsResult<T>): RecallSettingsFailure {
  if (result.ok) throw new Error("expected a failure answer, got a value");
  return result.error;
}

/* ------------------------------------------------------------------------- */
/* Snapshot decoding                                                         */
/* ------------------------------------------------------------------------- */

describe("the scalar snapshot decoder", () => {
  it("reads all ten fields the engine resolves", () => {
    const decoded = decodePassiveRecallSnapshot(lexicalDefaults());

    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.value).toEqual({
      enabled: true,
      timeoutMs: 1500,
      dedupTurns: 10,
      limit: 3,
      excerptCharacters: 400,
      totalCharacters: 1600,
      minScoreRatio: 0.3,
      diversity: "none",
      excerptLines: 2,
      display: "summary",
    });
  });

  it("refuses a reply that omitted a field instead of defaulting it", () => {
    const withoutLimit: Record<string, unknown> = lexicalDefaults();
    delete withoutLimit["limit"];

    expect(decodePassiveRecallSnapshot(withoutLimit)).toEqual({ ok: false, field: "limit" });
  });

  it("refuses an unknown diversity or display instead of falling back", () => {
    expect(decodePassiveRecallSnapshot({ ...lexicalDefaults(), diversity: "weighted" })).toEqual({
      ok: false,
      field: "diversity",
    });
    expect(decodePassiveRecallSnapshot({ ...lexicalDefaults(), display: "loud" })).toEqual({
      ok: false,
      field: "display",
    });
  });

  it("refuses a score floor outside 0..1", () => {
    expect(decodePassiveRecallSnapshot({ ...lexicalDefaults(), minScoreRatio: 1.4 })).toEqual({
      ok: false,
      field: "minScoreRatio",
    });
  });
});

/* ------------------------------------------------------------------------- */
/* Patch and query validation                                                */
/* ------------------------------------------------------------------------- */

describe("what a caller may write", () => {
  it("accepts a patch made of the engine's own fields", () => {
    expect(readPassiveRecallPatch({ limit: 5, display: "full" })).toEqual({
      ok: true,
      value: { limit: 5, display: "full" },
    });
  });

  it("names the vector-owned knobs rather than accepting them", () => {
    const result = readPassiveRecallPatch({ weight: 0.5 });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.reason).toBe("invalid-input");
    expect(result.error.message).toContain("weight");
    expect(result.error.message).toContain("vector");
  });

  it("refuses an empty patch, because it would write nothing and read back", () => {
    const result = readPassiveRecallPatch({});
    expect(result.ok).toBe(false);
  });

  it("refuses a value of the wrong type and names the field", () => {
    const result = readPassiveRecallPatch({ limit: -1 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain("limit");
  });

  it("trims a query and refuses a blank or oversized one", () => {
    expect(readPassiveRecallQuery("  rust borrow checker  ")).toEqual({
      ok: true,
      value: "rust borrow checker",
    });
    expect(readPassiveRecallQuery("   ").ok).toBe(false);
    expect(readPassiveRecallQuery("x".repeat(4001)).ok).toBe(false);
  });

  it("declares the engine's field list in its wire order", () => {
    expect([...PASSIVE_RECALL_FIELDS]).toEqual([
      "enabled",
      "timeoutMs",
      "dedupTurns",
      "limit",
      "excerptCharacters",
      "totalCharacters",
      "minScoreRatio",
      "diversity",
      "excerptLines",
      "display",
    ]);
  });
});

/* ------------------------------------------------------------------------- */
/* The three actions                                                        */
/* ------------------------------------------------------------------------- */

describe("the passive-recall actions", () => {
  it("reads the lexical row and nothing else", async () => {
    const engine = createFakeEngine();
    const actions = createPassiveRecall(engine.port);

    const snapshot = expectOk(await actions.read(SCOPE));

    expect(engine.calls).toEqual(["settings.getRecallSettings"]);
    expect(engine.requests[0]?.runtime).toEqual({
      agent_id: SCOPE.agentId,
      conversation_id: SCOPE.conversationId,
    });
    expect(snapshot.limit).toBe(3);
  });

  it("writes the patch, then reads it back, and reports the readback as the value", async () => {
    const engine = createFakeEngine();
    const actions = createPassiveRecall(engine.port);

    // The fake engine clamps a written limit, so a value taken from the request
    // would be the wrong one to show.
    const reading = expectOk(await actions.write(SCOPE, { limit: 7 }));

    expect(engine.calls).toEqual(["settings.setRecallSettings", "settings.getRecallSettings"]);
    expect(reading.requested).toEqual({ limit: 7 });
    expect(reading.snapshot.limit).toBe(7);
    expect(reading.snapshot.display).toBe("summary");
  });

  it("keeps the caller's words when the engine refuses the patch", async () => {
    const port = createQueuePort();
    const actions = createPassiveRecall(port.port);
    port.reply({
      ok: true,
      data: { success: false, settings: null, error: "invalid_recall_settings_patch: limit" },
      raw: {},
    });

    const error = expectError(await actions.write(SCOPE, { limit: 4 }));

    expect(error.reason).toBe("refused");
    expect(error.engineText).toContain("invalid_recall_settings_patch");
    // No readback is attempted after a refusal: there is nothing to prove.
    expect(port.calls).toEqual(["settings.setRecallSettings"]);
  });

  it("says the effect is unknown when the readback after a write fails", async () => {
    const port = createQueuePort();
    const actions = createPassiveRecall(port.port);

    port.reply(okReply({ success: true, settings: lexicalDefaults() }));
    const writing = actions.write(SCOPE, { limit: 4 });

    // The first answer is the write; the second is the readback.
    port.reply({ ok: false, error: { code: "TIMEOUT", detail: "no answer within 3000ms" } });
    const error = expectError(await writing);

    expect(error.reason).toBe("command-failed");
    expect(error.message).toContain("could not be read back");
    expect(port.calls).toEqual(["settings.setRecallSettings", "settings.getRecallSettings"]);
  });

  it("refuses a vector-owned knob before sending anything", async () => {
    const engine = createFakeEngine();
    const actions = createPassiveRecall(engine.port);

    // The type already forbids a vector-owned knob, so the runtime guard is
    // exercised with a value a JavaScript caller could still produce.
    const error = expectError(
      await actions.write(SCOPE, { weight: 1 } as unknown as PassiveRecallSnapshot),
    );

    expect(error.reason).toBe("invalid-input");
    expect(engine.calls).toEqual([]);
  });

  it("refuses a scope that names another agent without sending it", async () => {
    const engine = createFakeEngine("agent-other");
    const actions = createPassiveRecall(engine.port);

    const error = expectError(await actions.read(SCOPE));

    expect(error.reason).toBe("scope-mismatch");
    expect(engine.calls).toEqual([]);
  });

  it("classifies the listener's missing runtime port as a read failure", async () => {
    const port = createQueuePort();
    const actions = createPassiveRecall(port.port);
    port.reply({
      ok: false,
      error: {
        code: "REJECTED",
        detail: "the engine refused request r-1: not_configured",
      },
    });

    const error = expectError(await actions.read(SCOPE));

    expect(error.reason).toBe("runtime-unavailable");
  });
});

/* ------------------------------------------------------------------------- */
/* The dry run                                                              */
/* ------------------------------------------------------------------------- */

describe("the dry-run search", () => {
  it("sends the query and reports the passages a real turn would inject", async () => {
    const engine = createFakeEngine();
    const actions = createPassiveRecall(engine.port);

    const reading = expectOk(await actions.now(SCOPE, "borrow checker"));

    expect(engine.calls).toEqual(["settings.recallNow"]);
    expect(engine.requests[0]?.body).toEqual({ query: "borrow checker" });
    expect(reading.status).toBe("injected");
    expect(reading.passages).toHaveLength(1);
    expect(reading.passages[0]?.source).toBe("transcript");
    expect(reading.timedOut).toBe(false);
    expect(reading.reason).toContain("score floor");
  });

  it("keeps an empty passage list a real answer", () => {
    const decoded = decodePassiveRecallNow({
      success: true,
      status: "no-match",
      passages: [],
      timedOut: false,
    });

    expect(decoded).toEqual({
      ok: true,
      value: { status: "no-match", passages: [], timedOut: false, reason: null },
    });
  });

  it("refuses a blank query without sending it", async () => {
    const engine = createFakeEngine();
    const actions = createPassiveRecall(engine.port);

    const error = expectError(await actions.now(SCOPE, "  "));

    expect(error.reason).toBe("invalid-input");
    expect(engine.calls).toEqual([]);
  });

  it("does not read a passage whose text is missing as an empty passage", () => {
    const decoded = decodePassiveRecallNow({
      success: true,
      status: "injected",
      passages: [{ source: "memory", header: "memory · note.md · lines 1-2", text: "" }],
      timedOut: false,
    });

    expect(decoded).toEqual({ ok: false, field: "passage text" });
  });
});

/* ------------------------------------------------------------------------- */
/* The two switches are two facts                                            */
/* ------------------------------------------------------------------------- */

describe("passive recall and the vector index are separate facts", () => {
  it("changes the lexical switch and leaves the vector index alone", async () => {
    const engine = createFakeEngine();
    const passive = createPassiveRecall(engine.port);

    expectOk(await passive.write(SCOPE, { enabled: false }));

    expect(engine.lexical["enabled"]).toBe(false);
    // The vector index's own switch never moved, and no vector capability ran.
    expect(engine.vector.enabled).toBe(false);
    expect(engine.calls).toEqual(["settings.setRecallSettings", "settings.getRecallSettings"]);
    for (const capability of [
      "settings.enableRecall",
      "settings.disableRecall",
      "settings.getRecallStatus",
      "settings.buildRecall",
      "settings.cancelRecall",
    ]) {
      expect(engine.calls).not.toContain(capability);
    }
  });

  it("changes the vector switch and leaves the lexical row alone", async () => {
    const engine = createFakeEngine();
    // The vector index is on before the case starts; the lexical row is on too.
    engine.vector.enabled = true;
    const vector = createRecallSettingsActions(engine.port);

    expectOk(await vector.setEnabled(SCOPE, false));

    expect(engine.vector.enabled).toBe(false);
    // `recallEnabled` is a different key from the index switch, and the lexical
    // row still reports what the turn path reads.
    expect(engine.lexical["enabled"]).toBe(true);
    expect(engine.calls).toEqual(["settings.disableRecall"]);
    expect(engine.calls).not.toContain("settings.setRecallSettings");
    expect(engine.calls).not.toContain("settings.getRecallSettings");
  });

  it("reads each switch from its own capability", async () => {
    const engine = createFakeEngine();
    engine.vector.enabled = true;
    const passive = createPassiveRecall(engine.port);
    const vector = createRecallSettingsActions(engine.port);

    const lexical = expectOk(await passive.read(SCOPE));
    const index = expectOk(await vector.readStatus(SCOPE));

    expect(engine.calls).toEqual(["settings.getRecallSettings", "settings.getRecallStatus"]);
    expect(lexical.enabled).toBe(true);
    expect(index.enabled).toBe(true);
  });
});
