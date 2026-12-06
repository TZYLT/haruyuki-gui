/**
 * The panel's recall commands in the extension host.
 *
 * These cases pin what this dispatcher decides on its own:
 *
 * - **which capability each word sends.** `/recall status`, `on`, `off`,
 *   `config` and `now` are the passive-recall family: `settings.getRecallSettings`,
 *   `settings.setRecallSettings` and `settings.recallNow`. No case may reach the vector index's capabilities for
 *   one of them, because that family is the vector index's and a word that
 *   crossed over would draw one switch as the other.
 * - **the order of a write.** The request, then the read that proves it. A
 *   receipt is never printed as the new state.
 * - **what a word refuses without sending.** A vector-owned tuning key, a
 *   malformed value, a stale scope and an argument list `/recall build` does not
 *   take all cost no round trip.
 * - **`/recall build` sends the transcript index's own action.** It never sends
 *   the vector index's build, and its receipt repeats the engine's pass summary
 *   as facts, including partial failures and a timed-out slice.
 * - **the reply it answers with.** A receipt the input area draws, a refusal that
 *   proves nothing ran, and a lost answer that is neither.
 *
 * The engine payloads are synthetic, shaped like the contract's own answers; no
 * real session content is here.
 */

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import {
  RECALL_COMMAND_ACTION_PATHS,
  RECALL_COMMAND_PATHS,
  RECALL_CONFIG_KEYS,
  RECALL_LEXICAL_PATHS,
  createRecallCommandDispatch,
  isRecallConfigKey,
  recallCommandVerbOf,
  recallConfigReceipt,
  recallCorpusReceipt,
  recallNowReceipt,
  recallStatusReceipt,
  recallSwitchReceipt,
} from "../recall-command-dispatch.js";
import type { AgentCommandSource } from "../agent-command-owner.js";
import type { PanelCommandScope } from "../../shared/panel-command-messages.js";
import { EMBEDDING_COMMAND_PATHS } from "../recall-command-embedding.js";

const HOME = "dh-0123456789abcdef";
const GENERATION = 3;

const SCOPE: PanelCommandScope = {
  agentId: "agent-ada",
  conversationId: "conv-1",
  origin: { homeId: HOME, connectionGeneration: String(GENERATION) },
};

const SCOPE_TEXT = `${SCOPE.agentId}/${SCOPE.conversationId}`;

/** The ten lexical values the engine resolves. */
function lexicalSettings(overrides: Record<string, unknown> = {}): Record<string, unknown> {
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
    ...overrides,
  };
}

/** The vector index's resolved config, as its own config verb answers it. */
function vectorSettings(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    enabled: false,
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
    ...overrides,
  };
}

/** A successful command answer carrying `data`. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** The answer to the lexical read and write capabilities. */
function lexicalReply(overrides: Record<string, unknown> = {}): CommandReply {
  return answered({ success: true, settings: lexicalSettings(overrides) });
}

/** The answer to the vector index's config read. */
function vectorReply(overrides: Record<string, unknown> = {}): CommandReply {
  return answered({ success: true, settings: vectorSettings(overrides), keys: [] });
}

/** The answer to `settings.recallNow`. */
function nowReply(): CommandReply {
  return answered({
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
}

/** The answer to `settings.buildRecallCorpus`. */
function corpusReply(overrides: Record<string, unknown> = {}): CommandReply {
  return answered({
    success: true,
    summary: {
      conversations: 3,
      indexed: 2,
      records: 40,
      skipped: 1,
      failures: [],
      elapsedMs: 1250,
      timedOut: false,
      ...overrides,
    },
  });
}

/** One recorded call. */
interface Sent {
  readonly home: string;
  readonly call: CommandCall;
}

/**
 * Build a dispatcher over a fake source with the answers in call order.
 *
 * @param answers the replies the child sends, one per call
 * @param connection the connection the source reports
 * @returns the dispatcher and the recorded calls
 */
function dispatchOf(
  answers: readonly CommandReply[],
  connection: { readonly home: string; readonly generation: number; readonly phase: string } = {
    home: HOME,
    generation: GENERATION,
    phase: "connected",
  },
) {
  const sent: Sent[] = [];
  const source = {
    connection: () => connection,
    invoke: (home: string, call: CommandCall): Promise<CommandReply> => {
      sent.push({ home, call });

      const answer = answers[sent.length - 1];
      if (answer === undefined) throw new Error("the dispatcher sent an unexpected request");

      return Promise.resolve(answer);
    },
  } as AgentCommandSource;

  return { dispatch: createRecallCommandDispatch({ source }), sent };
}

/** The receipt body one answered reply carries, or the failure that stopped it. */
function outputOf(reply: CommandReply): string {
  if (!reply.ok) throw new Error(`the recall command was refused: ${reply.code}`);
  if (reply.completion !== "answered") throw new Error("the reply carried no answer");

  return (reply.data as { readonly output: string }).output;
}

/** The capability each recorded call named, in order. */
function capabilitiesOf(sent: readonly Sent[]): string[] {
  return sent.map((entry) => entry.call.capability);
}

describe("the recall command table", () => {
  it("carries the passive-recall words in both spellings", () => {
    const { dispatch } = dispatchOf([]);

    for (const path of [
      ...Object.values(RECALL_COMMAND_PATHS),
      ...Object.values(RECALL_LEXICAL_PATHS),
    ]) {
      expect(dispatch.handles(path), path).toBe(true);
    }

    for (const path of [
      "recall",
      "memory",
      "memory recall",
      "recall embedding",
      "recall now extra",
    ]) {
      expect(dispatch.handles(path), path).toBe(false);
    }
  });

  it("keeps the panel's own path list to the words its table carries", () => {
    // The panel refuses a path its table omits, so this list is exactly what the
    // table declares today: the lexical words and the vector index's family, both
    // under the two hubs the tree mirrors.
    expect(RECALL_COMMAND_ACTION_PATHS).toEqual([
      ...Object.values(RECALL_COMMAND_PATHS),
      ...Object.values(RECALL_LEXICAL_PATHS),
      ...Object.values(EMBEDDING_COMMAND_PATHS),
    ]);
    expect(Object.values(RECALL_LEXICAL_PATHS)).toEqual([
      "recall config",
      "recall now",
      "memory recall config",
      "memory recall now",
    ]);
  });

  it("names one verb per path", () => {
    expect(recallCommandVerbOf("recall status")).toBe("status");
    expect(recallCommandVerbOf("recall config")).toBe("config");
    expect(recallCommandVerbOf("memory recall now")).toBe("now");
    expect(recallCommandVerbOf("memory recall build")).toBe("build");
    expect(recallCommandVerbOf("recall embedding")).toBeNull();
  });
});

describe("the status command", () => {
  it("reads the lexical settings and the index's knobs, never the index's status", async () => {
    const { dispatch, sent } = dispatchOf([lexicalReply(), vectorReply()]);

    const reply = await dispatch.run(SCOPE, "recall status", "");

    expect(capabilitiesOf(sent)).toEqual([
      "settings.getRecallSettings",
      "settings.getRecallConfig",
    ]);
    expect(sent[0]?.call.runtime).toEqual({
      agent_id: SCOPE.agentId,
      conversation_id: SCOPE.conversationId,
    });

    const output = outputOf(reply);
    expect(output).toContain(`recall status for ${SCOPE_TEXT}: passive recall is on`);
    expect(output).toContain("limit 3");
    expect(output).toContain("weight 0.5");
    // The vector index's own status is a different read, and this word is not it.
    expect(output).not.toContain("ready for queries");
    expect(output).not.toContain("index space");
  });

  it("says what the engine's row does not carry", async () => {
    const { dispatch } = dispatchOf([lexicalReply(), vectorReply()]);
    const output = outputOf(await dispatch.run(SCOPE, "recall status", ""));

    expect(output).toContain("the lexical settings read does not carry them");
  });

  it("refuses an argument list the word does not take, without sending", async () => {
    const { dispatch, sent } = dispatchOf([]);

    expect(await dispatch.run(SCOPE, "recall status", "now")).toEqual({
      ok: false,
      code: "REJECTED",
      detail: "usage: /recall status",
    });
    expect(sent).toHaveLength(0);
  });
});

describe("the switch", () => {
  it("writes the lexical switch, then prints the readback", async () => {
    const { dispatch, sent } = dispatchOf([
      lexicalReply(),
      lexicalReply(),
      lexicalReply(),
      vectorReply(),
    ]);

    const output = outputOf(await dispatch.run(SCOPE, "recall on", ""));

    expect(capabilitiesOf(sent)).toEqual([
      "settings.setRecallSettings",
      "settings.getRecallSettings",
      "settings.getRecallSettings",
      "settings.getRecallConfig",
    ]);
    expect(sent[0]?.call.body).toEqual({ patch: { enabled: true } });
    expect(output).toContain("the readback is passive recall on");
  });

  it("writes off as a false patch, not as a disable command", async () => {
    const { dispatch, sent } = dispatchOf([
      lexicalReply({ enabled: false }),
      lexicalReply({ enabled: false }),
      lexicalReply({ enabled: false }),
      vectorReply(),
    ]);

    const output = outputOf(await dispatch.run(SCOPE, "recall off", ""));

    expect(capabilitiesOf(sent)).toEqual([
      "settings.setRecallSettings",
      "settings.getRecallSettings",
      "settings.getRecallSettings",
      "settings.getRecallConfig",
    ]);
    expect(sent[0]?.call.body).toEqual({ patch: { enabled: false } });
    expect(output).toContain("the readback is passive recall off");
  });

  it("never sends the vector index's own switch for a passive switch word", async () => {
    const { dispatch, sent } = dispatchOf([
      lexicalReply(),
      lexicalReply(),
      lexicalReply(),
      vectorReply(),
    ]);

    await dispatch.run(SCOPE, "recall on", "");

    for (const capability of ["settings.enableRecall", "settings.disableRecall"]) {
      expect(capabilitiesOf(sent)).not.toContain(capability);
    }
  });

  it("reports a refused write without reading back", async () => {
    const { dispatch, sent } = dispatchOf([
      answered({ success: false, settings: null, error: "invalid_recall_settings_patch: limit" }),
    ]);

    const reply = await dispatch.run(SCOPE, "recall off", "");

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
    expect(capabilitiesOf(sent)).toEqual(["settings.setRecallSettings"]);
  });

  it("calls an unreadable readback unknown rather than refused", async () => {
    const { dispatch } = dispatchOf([
      lexicalReply(),
      { ok: false, code: "TIMEOUT", detail: "no answer within 3000ms" },
    ]);

    const reply = await dispatch.run(SCOPE, "recall on", "");

    expect(reply.ok).toBe(false);
    expect(reply).toMatchObject({ code: "TIMEOUT" });
  });
});

describe("the config word", () => {
  it("prints all ten keys and marks the two the vector index owns", async () => {
    const { dispatch, sent } = dispatchOf([lexicalReply(), vectorReply()]);

    const output = outputOf(await dispatch.run(SCOPE, "recall config", ""));

    expect(capabilitiesOf(sent)).toEqual([
      "settings.getRecallSettings",
      "settings.getRecallConfig",
    ]);
    for (const key of RECALL_CONFIG_KEYS) expect(output).toContain(key);
    expect(output).toMatch(/weight\s+0\.5 \(vector index off\)/u);
    expect(output).toMatch(/depth\s+20/u);
    expect(output).toContain("belong to the vector index");
    expect(output).toContain("written through its connect patch");
  });

  it("prints one key on request", async () => {
    const { dispatch } = dispatchOf([lexicalReply(), vectorReply()]);

    const output = outputOf(await dispatch.run(SCOPE, "recall config", "limit"));

    expect(output).toContain(`recall config limit for ${SCOPE_TEXT}: 3`);
  });

  it("prints the vector-owned keys and names the route that writes them", async () => {
    const { dispatch } = dispatchOf([lexicalReply(), vectorReply()]);

    const output = outputOf(await dispatch.run(SCOPE, "recall config", "weight"));

    expect(output).toContain(`recall config weight for ${SCOPE_TEXT}: 0.5`);
    expect(output).toContain("vector index");
    expect(output).toContain("written through the vector connect patch");
  });

  it("writes one of the eight lexical keys and prints the readback", async () => {
    const { dispatch, sent } = dispatchOf([
      lexicalReply(),
      lexicalReply({ limit: 7 }),
      lexicalReply({ limit: 7 }),
      vectorReply(),
    ]);

    const output = outputOf(await dispatch.run(SCOPE, "recall config", "limit 7"));

    expect(capabilitiesOf(sent)).toEqual([
      "settings.setRecallSettings",
      "settings.getRecallSettings",
      "settings.getRecallSettings",
      "settings.getRecallConfig",
    ]);
    expect(sent[0]?.call.body).toEqual({ patch: { limit: 7 } });
    expect(output).toContain("limit is now 7");
  });

  it("maps the two-value chars key onto the two engine fields", async () => {
    const { dispatch, sent } = dispatchOf([
      lexicalReply(),
      lexicalReply({ excerptCharacters: 300, totalCharacters: 1200 }),
      lexicalReply({ excerptCharacters: 300, totalCharacters: 1200 }),
      vectorReply(),
    ]);

    await dispatch.run(SCOPE, "recall config", "chars 300 1200");

    expect(sent[0]?.call.body).toEqual({
      patch: { excerptCharacters: 300, totalCharacters: 1200 },
    });
  });

  it("writes weight through the vector connect patch and prints the read-back", async () => {
    const { dispatch, sent } = dispatchOf([
      answered({
        success: true,
        settings: vectorSettings({ weight: 0.8 }),
        space_id: "space-1",
        requires_rebuild: false,
      }),
      vectorReply({ weight: 0.8 }),
    ]);

    const output = outputOf(await dispatch.run(SCOPE, "recall config", "weight 0.5"));

    expect(capabilitiesOf(sent)).toEqual(["settings.connectRecall", "settings.getRecallConfig"]);
    expect(sent[0]?.call.body).toEqual({ patch: { weight: 0.5 } });
    // The engine kept 0.8: the receipt prints the read-back, never the request.
    expect(output).toContain("read the vector weight back as 0.8");
    expect(output).toContain("the requested weight was 0.5");
    expect(output).toContain("belong to the vector index");
  });

  it("writes depth through the vector connect patch and prints the read-back", async () => {
    const { dispatch, sent } = dispatchOf([
      answered({
        success: true,
        settings: vectorSettings({ candidate_depth: 50 }),
        space_id: null,
        requires_rebuild: false,
      }),
      vectorReply({ candidate_depth: 50 }),
    ]);

    const output = outputOf(await dispatch.run(SCOPE, "recall config", "depth 50"));

    expect(sent[0]?.call.body).toEqual({ patch: { candidate_depth: 50 } });
    expect(output).toContain("read the candidate depth back as 50");
    expect(output).not.toContain("the requested depth was");
  });

  it("refuses an out-of-range vector value without sending", async () => {
    const { dispatch, sent } = dispatchOf([]);

    for (const word of ["weight 1.4", "weight -0.1", "depth 0", "depth many"]) {
      const reply = await dispatch.run(SCOPE, "recall config", word);

      expect(reply.ok, word).toBe(false);
    }

    expect(sent).toHaveLength(0);
  });

  it("refuses an unreadable value without sending", async () => {
    const { dispatch, sent } = dispatchOf([]);

    expect(await dispatch.run(SCOPE, "recall config", "ratio 1.4")).toMatchObject({
      ok: false,
      code: "REJECTED",
    });
    expect(await dispatch.run(SCOPE, "recall config", "diversity weighted")).toMatchObject({
      ok: false,
      code: "REJECTED",
    });
    expect(await dispatch.run(SCOPE, "recall config", "unknown 1")).toMatchObject({
      ok: false,
      code: "REJECTED",
    });
    expect(sent).toHaveLength(0);
  });

  it("declares its ten keys in the engine's own order", () => {
    expect([...RECALL_CONFIG_KEYS]).toEqual([
      "timeout",
      "dedup",
      "limit",
      "excerpt",
      "chars",
      "ratio",
      "diversity",
      "display",
      "weight",
      "depth",
    ]);
    expect(isRecallConfigKey("display")).toBe(true);
    expect(isRecallConfigKey("recallEnabled")).toBe(false);
  });
});

describe("the dry run", () => {
  it("sends the query to the dry-run capability and says a real turn would inject the passages", async () => {
    const { dispatch, sent } = dispatchOf([nowReply()]);

    const output = outputOf(await dispatch.run(SCOPE, "recall now", "borrow checker"));

    expect(capabilitiesOf(sent)).toEqual(["settings.recallNow"]);
    expect(sent[0]?.call.body).toEqual({ query: "borrow checker" });
    expect(output).toContain("dry run");
    expect(output).toContain("verdict injected");
    expect(output).toContain("the passage a real turn would inject");
  });

  it("refuses an empty query without sending", async () => {
    const { dispatch, sent } = dispatchOf([]);

    expect(await dispatch.run(SCOPE, "recall now", "  ")).toMatchObject({ ok: false });
    expect(sent).toHaveLength(0);
  });

  it("states an empty answer as nothing injected", async () => {
    const { dispatch } = dispatchOf([
      answered({ success: true, status: "no-match", passages: [], timedOut: false }),
    ]);

    const output = outputOf(await dispatch.run(SCOPE, "recall now", "nothing matches"));

    expect(output).toContain("no passage");
    expect(output).toContain("nothing would be injected");
  });
});

describe("the build word", () => {
  it("sends the transcript index's own capability with the live scope", async () => {
    const { dispatch, sent } = dispatchOf([corpusReply()]);

    const output = outputOf(await dispatch.run(SCOPE, "recall build", ""));

    expect(capabilitiesOf(sent)).toEqual(["settings.buildRecallCorpus"]);
    expect(sent[0]?.call.runtime).toEqual({
      agent_id: SCOPE.agentId,
      conversation_id: SCOPE.conversationId,
    });
    expect(sent[0]?.call.body).toEqual({});
    expect(output).toContain(`recall build for ${SCOPE_TEXT}`);
    expect(output).toContain("conversations 3");
    expect(output).toContain("indexed 2");
    expect(output).toContain("skipped 1");
    expect(output).toContain("records 40");
    expect(output).toContain("elapsed 1250 ms");
  });

  it("never sends the vector index's build for the transcript word", async () => {
    const { dispatch, sent } = dispatchOf([corpusReply()]);

    await dispatch.run(SCOPE, "recall build", "");

    for (const capability of ["settings.buildRecall", "settings.cancelRecall"]) {
      expect(capabilitiesOf(sent)).not.toContain(capability);
    }
  });

  it("states partial failures as facts, one row per conversation", async () => {
    const { dispatch } = dispatchOf([
      corpusReply({
        failures: [
          { conversationKey: "agent-ada/conv-2", reason: "the sidecar could not be written" },
          { conversationKey: "agent-ada/conv-3", reason: "conversation.json could not be parsed" },
        ],
      }),
    ]);

    const output = outputOf(await dispatch.run(SCOPE, "recall build", ""));

    expect(output).toContain("failed 2");
    expect(output).toContain("agent-ada/conv-2: the sidecar could not be written");
    expect(output).toContain("agent-ada/conv-3: conversation.json could not be parsed");
    expect(output).not.toContain("the build failed");
  });

  it("says a timed-out pass covered only the slice it reached", async () => {
    const { dispatch } = dispatchOf([corpusReply({ timedOut: true, indexed: 1 })]);

    const output = outputOf(await dispatch.run(SCOPE, "recall build", ""));

    expect(output).toContain("the budget cut the pass short");
    expect(output).toContain("re-ingests every conversation");
    expect(output).toContain("indexed 1");
  });

  it("keeps the engine's refusal sentence as a refusal", async () => {
    const { dispatch } = dispatchOf([
      answered({
        success: false,
        summary: null,
        error: "not_supported: recall_build requires the local backend",
      }),
    ]);

    const reply = await dispatch.run(SCOPE, "recall build", "");

    expect(reply).toMatchObject({
      ok: false,
      code: "REJECTED",
      detail: "not_supported: recall_build requires the local backend",
    });
  });

  it("calls an unreadable summary unknown, not refused", async () => {
    const { dispatch } = dispatchOf([
      answered({ success: true, summary: { conversations: 3, indexed: 2 } }),
    ]);

    const reply = await dispatch.run(SCOPE, "recall build", "");

    expect(reply.ok).toBe(false);
    expect(reply).toMatchObject({ code: "TIMEOUT" });
  });

  it("does not carry the vector index's cancel flag", async () => {
    const { dispatch, sent } = dispatchOf([]);

    expect(await dispatch.run(SCOPE, "recall build", "--cancel")).toEqual({
      ok: false,
      code: "REJECTED",
      detail: "usage: /recall build",
    });
    expect(sent).toHaveLength(0);
  });

  it("refuses a page stamped under another activation without sending", async () => {
    const { dispatch, sent } = dispatchOf([], {
      home: "dh-ffff",
      generation: GENERATION,
      phase: "connected",
    });

    const reply = await dispatch.run(SCOPE, "recall build", "");

    expect(reply.ok).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it("does not claim the pass wrote nothing", () => {
    const output = recallCorpusReceipt(
      {
        conversations: 0,
        indexed: 0,
        records: 0,
        skipped: 0,
        failures: [],
        elapsedMs: 3,
        timedOut: false,
      },
      SCOPE_TEXT,
    );

    expect(output).not.toMatch(/nothing was written|no files? (?:was|were) written/iu);
    expect(output).toContain("what the sidecars contain now is not claimed here");
  });
});

describe("the connection fence", () => {
  it("refuses a page stamped under another activation, without sending", async () => {
    const { dispatch, sent } = dispatchOf([], {
      home: "dh-ffff",
      generation: GENERATION,
      phase: "connected",
    });

    const reply = await dispatch.run(SCOPE, "recall status", "");

    expect(reply.ok).toBe(false);
    expect(sent).toHaveLength(0);
  });
});

describe("the receipt copy", () => {
  /** One reading, as the read helper would have returned it. */
  const reading = {
    snapshot: {
      enabled: true,
      timeoutMs: 1500,
      dedupTurns: 10,
      limit: 3,
      excerptCharacters: 400,
      totalCharacters: 1600,
      minScoreRatio: 0.3,
      diversity: "none" as const,
      excerptLines: 2,
      display: "summary" as const,
    },
    vector: { enabled: false, weight: 0.5, candidateDepth: 20 },
    vectorUnavailable: null,
  };

  it("keeps the status receipt to what the read carried", () => {
    const output = recallStatusReceipt(reading, SCOPE_TEXT);
    expect(output).toContain("passive recall is on");
    expect(output).not.toContain("ready for queries");
  });

  it("reports a failed vector read beside the lexical values, never as zeros", () => {
    const output = recallConfigReceipt(
      { ...reading, vector: null, vectorUnavailable: "weight and depth are not shown: timeout" },
      SCOPE_TEXT,
    );

    expect(output).toContain("weight");
    expect(output).toContain("not shown");
    expect(output).not.toContain("weight 0.5");
  });

  it("states the dry run as a dry run", () => {
    const output = recallNowReceipt(
      {
        status: "injected",
        passages: [
          { source: "memory", header: "memory · note.md · lines 1-2", text: "a stored note" },
        ],
        timedOut: true,
        reason: null,
      },
      SCOPE_TEXT,
      "note",
    );

    expect(output).toContain("dry run");
    expect(output).toContain("budget cut the search short");
  });

  it("does not let a switch receipt claim more than the readback", () => {
    const output = recallSwitchReceipt("recall on", reading, SCOPE_TEXT);
    expect(output).toContain("the readback is passive recall on");
  });
});
