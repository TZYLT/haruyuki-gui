/**
 * A desktop pane's recall command section.
 *
 * The cases pin the four things this adapter can get wrong on its own:
 *
 * - the paths it advertises: the lexical words in both spellings the tree
 *   declares, and nothing the tree bars;
 * - the route it uses: the settings channel the page's passive-recall adapter
 *   already mounts, with the pane's confirmed scope, activation and claim;
 * - the order of a write: the request, whose answer is the engine's own readback,
 *   because the receipt is not the resulting state;
 * - the words of a receipt: the engine's own reading, a refusal that keeps the
 *   reader's line, and an unknown answer that claims neither.
 * - `/recall build`: the transcript index's own verb, never the vector index's
 *   build, and a receipt that repeats the engine's pass summary as facts.
 */

import { describe, expect, it, vi } from "vitest";

import { SETTINGS_CHANNELS } from "../../shared/bridge.js";
import type {
  PassiveRecallNowAnswer,
  PassiveRecallReadAnswer,
  PassiveRecallWriteAnswer,
} from "../../shared/channels/settings.js";
import {
  RECALL_COMMAND_CATALOG,
  RECALL_COMMAND_PATHS,
  RECALL_CONFIG_KEYS,
  buildRecallCommandSection,
  recallBuildReceipt,
  recallSettingsLine,
} from "../recall-commands.js";

const BINDING = {
  agentId: "agent-ada",
  conversationId: "conv-1",
  generation: 2,
} as const;

/** The pair every request is filed under. */
const SCOPE = { agentId: BINDING.agentId, conversationId: BINDING.conversationId } as const;

const SCOPE_TEXT = `${BINDING.agentId}/${BINDING.conversationId}`;

/** The ten lexical values the engine resolves. */
const SNAPSHOT = {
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
};

/** The vector index's two knobs, as the route reports them beside the values. */
const VECTOR = { enabled: false, weight: 0.5, candidateDepth: 20 };

/** The resolved index config one connect read-back carries. */
const CONFIG = {
  enabled: true,
  backend: "builtin",
  model: "bge-m3",
  endpoint: null,
  weight: 0.5,
  candidateDepth: 20,
  chunkTarget: 512,
  chunkMax: 1024,
  chunkOverlap: 64,
  maxChunksPerMessage: 8,
  threads: 0,
  gpu: "auto",
  quantization: "int8",
  keepSpaces: 2,
} as const;

/** One successful read answer. */
const READ: PassiveRecallReadAnswer = {
  ok: true,
  snapshot: SNAPSHOT,
  vector: VECTOR,
  vectorUnavailable: null,
};

/** One successful write answer: the request beside the readback. */
const WRITTEN: PassiveRecallWriteAnswer = {
  ok: true,
  requested: { enabled: false },
  snapshot: { ...SNAPSHOT, enabled: false },
  vector: VECTOR,
  vectorUnavailable: null,
};

/** One successful dry-run answer. */
const DRY_RUN: PassiveRecallNowAnswer = {
  ok: true,
  reading: {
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
  },
};

/** One recorded settings-channel call. */
interface ChannelCall {
  readonly action: string;
  readonly request: Record<string, unknown>;
  readonly claim: unknown;
}

/**
 * Build a section over a fake bridge, with the answers in call order.
 *
 * @param answers the shapes the channel answers, one per call
 * @param options the claim the pane holds
 * @returns the section, the recorded calls and the fake invoke
 */
function sectionOf(answers: readonly unknown[], options: { readonly claim?: string | null } = {}) {
  const calls: ChannelCall[] = [];
  const invoke = vi.fn((channel: string, payload?: unknown) => {
    expect(channel).toBe(SETTINGS_CHANNELS.invoke);

    const envelope = payload as {
      readonly action: string;
      readonly request: Record<string, unknown>;
      readonly claim?: unknown;
    };

    calls.push({ action: envelope.action, request: envelope.request, claim: envelope.claim });

    const answer = answers[calls.length - 1];
    if (answer === undefined) throw new Error("the section sent an unexpected request");

    return Promise.resolve(answer);
  });

  const section = buildRecallCommandSection({
    bridge: { invoke },
    binding: BINDING,
    claim: () => (options.claim === undefined ? "claim-1" : options.claim),
  });

  if (section === undefined) throw new Error("the section was not built");

  if (section.run === undefined || section.supports === undefined) {
    throw new Error("the section cannot run a path");
  }

  return { section, calls, invoke, run: section.run, supports: section.supports };
}

describe("buildRecallCommandSection", () => {
  it("advertises the lexical words in both spellings", () => {
    const { supports } = sectionOf([]);

    for (const path of Object.values(RECALL_COMMAND_PATHS)) {
      expect(supports(path), path).toBe(true);
    }

    for (const path of [
      "recall",
      "memory",
      "memory recall",
      "recall embedding",
      "memory recall embedding status",
    ]) {
      expect(supports(path), path).toBe(false);
    }
  });

  it("declares one typed action per offered path", () => {
    for (const path of Object.values(RECALL_COMMAND_PATHS)) {
      expect(RECALL_COMMAND_CATALOG.get(path)?.path, path).toBe(path);
    }

    expect(RECALL_COMMAND_CATALOG.actions).toHaveLength(Object.values(RECALL_COMMAND_PATHS).length);
  });

  it("contributes nothing without a bridge or a confirmed binding", () => {
    expect(
      buildRecallCommandSection({ bridge: null, binding: BINDING, claim: () => "claim-1" }),
    ).toBeUndefined();
    expect(
      buildRecallCommandSection({
        bridge: { invoke: () => Promise.resolve({}) },
        binding: null,
        claim: () => "claim-1",
      }),
    ).toBeUndefined();
  });

  it("sends no request without a verified claim", async () => {
    const { run, invoke } = sectionOf([], { claim: null });
    const result = await run("recall status", "");

    expect(result).toEqual({
      kind: "refused",
      reason: "this pane has no verified claim yet, so the recall request was not sent.",
    });
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("the status reading", () => {
  it("reads the lexical values through the page's own route", async () => {
    const { run, calls } = sectionOf([READ]);
    const result = await run("recall status", "");

    expect(calls).toHaveLength(1);
    expect(calls[0]?.action).toBe("passiveRecallRead");
    expect(calls[0]?.request).toEqual({ scope: SCOPE, generation: BINDING.generation });
    expect(calls[0]?.claim).toBe("claim-1");

    if (result.kind !== "completed") throw new Error("the read was not completed");

    expect(result.output).toContain(`recall status for ${SCOPE_TEXT}`);
    expect(result.output).toContain("passive recall is on");
    expect(result.output).toContain("limit 3");
    // The vector index's own status is a different read, and this word is not it.
    expect(result.output).not.toContain("ready for queries");
    expect(result.output).not.toContain("index space");
  });

  it("says what the lexical row does not carry", async () => {
    const { run } = sectionOf([READ]);
    const result = await run("recall status", "");

    if (result.kind !== "completed") throw new Error("the read was not completed");

    expect(result.output).toContain("does not carry them");
  });

  it("refuses a read the route refused, and claims nothing for a lost answer", async () => {
    const refused = sectionOf([
      { ok: false, error: { code: "refused", message: "the engine declined the read" } },
    ]);
    expect(await refused.run("recall status", "")).toEqual({
      kind: "refused",
      reason: "the engine declined the read",
    });

    const lost = sectionOf([
      { ok: false, error: { code: "transport", message: "the bridge closed" } },
    ]);
    expect(await lost.run("recall status", "")).toEqual({ kind: "unknown" });
  });

  it("takes no arguments", async () => {
    const { run, invoke } = sectionOf([]);

    expect(await run("recall status", "now")).toEqual({
      kind: "refused",
      reason: "usage: /recall status",
    });
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("the switch", () => {
  it("writes the lexical switch and prints the engine's readback", async () => {
    const { run, calls } = sectionOf([WRITTEN]);
    const result = await run("recall off", "");

    expect(calls.map((call) => call.action)).toEqual(["passiveRecallWrite"]);
    expect(calls[0]?.request).toEqual({
      scope: SCOPE,
      patch: { enabled: false },
      generation: BINDING.generation,
    });

    if (result.kind !== "completed") throw new Error("the switch was not completed");

    expect(result.output).toContain(`recall off for ${SCOPE_TEXT}`);
    expect(result.output).toContain("the engine accepted the write");
    // The state sentence comes from the readback, never from the request.
    expect(result.output).toContain("the readback is passive recall off");
  });

  it("keeps the reader's line when the engine refuses the write", async () => {
    const { run, calls } = sectionOf([
      { ok: false, error: { code: "refused", message: "invalid_recall_settings_patch: limit" } },
    ]);
    const result = await run("recall on", "");

    expect(result).toEqual({
      kind: "refused",
      reason: "invalid_recall_settings_patch: limit",
    });
    expect(calls).toHaveLength(1);
  });

  it("calls an unreadable readback unknown rather than refused", async () => {
    const { run } = sectionOf([
      { ok: false, error: { code: "transport", message: "the bridge closed" } },
    ]);

    expect(await run("recall on", "")).toEqual({ kind: "unknown" });
  });
});

describe("the config word", () => {
  it("prints all ten keys and marks the two the vector index owns", async () => {
    const { run, calls } = sectionOf([READ]);
    const result = await run("recall config", "");

    expect(calls.map((call) => call.action)).toEqual(["passiveRecallRead"]);

    if (result.kind !== "completed") throw new Error("the read was not completed");

    for (const key of RECALL_CONFIG_KEYS) expect(result.output).toContain(key);
    expect(result.output).toMatch(/weight\s+0\.5/u);
    expect(result.output).toMatch(/depth\s+20/u);
    expect(result.output).toContain("lexical keys");
    expect(result.output).toContain("weight and depth belong to the vector index");
    expect(result.output).toContain("written through its connect patch");
  });

  it("prints one key on request", async () => {
    const { run } = sectionOf([READ]);
    const result = await run("recall config", "limit");

    if (result.kind !== "completed") throw new Error("the read was not completed");

    expect(result.output).toContain(`recall config limit for ${SCOPE_TEXT}: 3`);
  });

  it("writes weight through the vector connect patch and prints the read-back", async () => {
    const { run, calls } = sectionOf([
      {
        ok: true,
        value: {
          config: { ...CONFIG, weight: 0.8 },
          keys: [],
          requiresRebuild: false,
          spaceId: "space-1",
        },
      },
    ]);

    const result = await run("recall config", "weight 0.5");

    expect(calls.map((call) => call.action)).toEqual(["embeddingConnect"]);
    expect(calls[0]?.request).toMatchObject({ patch: { weight: 0.5 } });

    if (result.kind !== "completed") throw new Error("the write was not completed");

    // The engine kept 0.8: the receipt prints the read-back, never the request.
    expect(result.output).toContain("read the vector weight back as 0.8");
    expect(result.output).toContain("the requested weight was 0.5");
    expect(result.output).toContain("weight and depth belong to the vector index");
  });

  it("writes depth through the vector connect patch and prints the read-back", async () => {
    const { run, calls } = sectionOf([
      {
        ok: true,
        value: {
          config: { ...CONFIG, candidateDepth: 50 },
          keys: [],
          requiresRebuild: false,
          spaceId: null,
        },
      },
    ]);

    const result = await run("recall config", "depth 50");

    expect(calls.map((call) => call.action)).toEqual(["embeddingConnect"]);
    expect(calls[0]?.request).toMatchObject({ patch: { candidateDepth: 50 } });

    if (result.kind !== "completed") throw new Error("the write was not completed");

    expect(result.output).toContain("read the candidate depth back as 50");
    expect(result.output).not.toContain("the requested depth was");
  });

  it("refuses an out-of-range vector value without sending", async () => {
    const { run, invoke } = sectionOf([]);

    for (const word of ["weight 1.4", "weight -0.1", "depth 0", "depth 1.5", "depth many"]) {
      expect((await run("recall config", word)).kind, word).toBe("refused");
    }

    expect(invoke).not.toHaveBeenCalled();
  });

  it("does not paint a failed vector write as applied", async () => {
    // The connect route's refusal: the receipt on screen must be the refusal, and
    // no line of it may claim the engine read a value back.
    const { run, calls } = sectionOf([
      { ok: false, error: { code: "refused", message: "the engine refused the connect patch" } },
    ]);

    const result = await run("recall config", "weight 0.5");

    expect(calls.map((call) => call.action)).toEqual(["embeddingConnect"]);
    expect(result).toEqual({
      kind: "refused",
      reason: "the engine refused the connect patch",
    });
  });

  it("writes a lexical key and prints the value the engine read back", async () => {
    const { run, calls } = sectionOf([
      {
        ok: true,
        requested: { limit: 7 },
        snapshot: { ...SNAPSHOT, limit: 7 },
        vector: VECTOR,
        vectorUnavailable: null,
      },
    ]);
    const result = await run("recall config", "limit 7");

    expect(calls.map((call) => call.action)).toEqual(["passiveRecallWrite"]);
    expect(calls[0]?.request).toMatchObject({ patch: { limit: 7 } });

    if (result.kind !== "completed") throw new Error("the write was not completed");

    expect(result.output).toContain("<limit>");
    expect(result.output).toContain("limit is now 7");
  });

  it("refuses an unreadable value without sending", async () => {
    const { run, invoke } = sectionOf([]);

    for (const word of ["ratio 1.4", "diversity weighted", "unknown 1"]) {
      expect((await run("recall config", word)).kind, word).toBe("refused");
    }
    expect(invoke).not.toHaveBeenCalled();
  });

  it("declares the ten keys in the engine's own order", () => {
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
  });
});

describe("the dry run", () => {
  it("asks for the engine's dry run and says a turn would inject the passages", async () => {
    const { run, calls } = sectionOf([DRY_RUN]);
    const result = await run("recall now", "borrow checker");

    expect(calls.map((call) => call.action)).toEqual(["passiveRecallNow"]);
    expect(calls[0]?.request).toEqual({
      scope: SCOPE,
      query: "borrow checker",
      generation: BINDING.generation,
    });

    if (result.kind !== "completed") throw new Error("the run was not completed");

    expect(result.output).toContain("dry run");
    expect(result.output).toContain("verdict injected");
    expect(result.output).toContain("the passage a real turn would inject");
  });

  it("refuses an empty query without sending", async () => {
    const { run, invoke } = sectionOf([]);

    expect(await run("recall now", "  ")).toEqual({
      kind: "refused",
      reason: "usage: /recall now <query>",
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("states an empty answer as nothing injected", async () => {
    const { run } = sectionOf([
      {
        ok: true,
        reading: { status: "no-match", passages: [], timedOut: false, reason: null },
      },
    ]);
    const result = await run("recall now", "nothing matches");

    if (result.kind !== "completed") throw new Error("the run was not completed");

    expect(result.output).toContain("nothing would be injected");
  });
});

/** One whole pass, as the engine reported it. */
function passSummary(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    conversations: 3,
    indexed: 2,
    records: 40,
    skipped: 1,
    failures: [],
    elapsedMs: 1250,
    timedOut: false,
    ...overrides,
  };
}

describe("the transcript-index build", () => {
  it("sends the transcript verb with the pane's scope, activation and claim", async () => {
    const { run, calls, invoke } = sectionOf([{ ok: true, summary: passSummary() }]);

    const result = await run("recall build", "");

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(calls[0]).toEqual({
      action: "recallBuildCorpus",
      request: { scope: SCOPE, generation: BINDING.generation },
      claim: "claim-1",
    });

    if (result.kind !== "completed") throw new Error("the build was not completed");

    expect(result.output).toContain(`recall build for ${SCOPE_TEXT}`);
    expect(result.output).toContain("conversations 3");
    expect(result.output).toContain("indexed 2");
    expect(result.output).toContain("skipped 1");
    expect(result.output).toContain("records 40");
    expect(result.output).toContain("elapsed 1250 ms");
  });

  it("states partial failures as facts, one row per conversation", async () => {
    const failures = [
      { conversationKey: "agent-ada/conv-2", reason: "the sidecar could not be written" },
      { conversationKey: "agent-ada/conv-3", reason: "conversation.json could not be parsed" },
    ];
    const { run } = sectionOf([{ ok: true, summary: passSummary({ failures }) }]);

    const result = await run("recall build", "");

    if (result.kind !== "completed") throw new Error("the build was not completed");

    expect(result.output).toContain("failed 2");
    expect(result.output).toContain("agent-ada/conv-2: the sidecar could not be written");
    expect(result.output).toContain("agent-ada/conv-3: conversation.json could not be parsed");
    expect(result.output).not.toContain("the build failed");
  });

  it("says a timed-out pass covered only the slice it reached", async () => {
    const { run } = sectionOf([{ ok: true, summary: passSummary({ timedOut: true, indexed: 1 }) }]);

    const result = await run("recall build", "");

    if (result.kind !== "completed") throw new Error("the build was not completed");

    expect(result.output).toContain("the budget cut the pass short");
    expect(result.output).toContain("re-ingests every conversation");
    // A timed-out pass is a fact about the slice, not a failed build.
    expect(result.output).toContain("indexed 1");
  });

  it("keeps a refusal a refusal, so the reader's line stays", async () => {
    const { run, calls } = sectionOf([
      {
        ok: false,
        error: {
          code: "refused",
          message: "not_supported: recall_build requires the local backend",
        },
      },
    ]);

    const result = await run("recall build", "");

    expect(calls.map((call) => call.action)).toEqual(["recallBuildCorpus"]);
    expect(result).toEqual({
      kind: "refused",
      reason: "not_supported: recall_build requires the local backend",
    });
  });

  it("calls a lost answer unknown, because the pass may have run", async () => {
    const { run } = sectionOf([Promise.reject(new Error("the socket closed"))]);

    expect(await run("recall build", "")).toEqual({ kind: "unknown" });
  });

  it("calls an unreadable summary unknown, not a refusal", async () => {
    const { run } = sectionOf([
      {
        ok: false,
        error: { code: "malformed-reply", message: "the engine reply could not be read" },
      },
    ]);

    expect(await run("recall build", "")).toEqual({ kind: "unknown" });
  });

  it("sends nothing without a verified claim", async () => {
    const { run, invoke } = sectionOf([], { claim: null });

    expect(await run("recall build", "")).toEqual({
      kind: "refused",
      reason: "this pane has no verified claim yet, so the recall request was not sent.",
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("refuses an argument list the word does not take, without sending", async () => {
    const { run, invoke } = sectionOf([]);

    expect(await run("recall build", "--cancel")).toEqual({
      kind: "refused",
      reason: "usage: /recall build",
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("runs the same verb under the memory spelling", async () => {
    const { run, calls } = sectionOf([{ ok: true, summary: passSummary() }]);

    const result = await run("memory recall build", "");

    expect(calls.map((call) => call.action)).toEqual(["recallBuildCorpus"]);
    if (result.kind !== "completed") throw new Error("the build was not completed");
    expect(result.output).toContain(`recall build for ${SCOPE_TEXT}`);
  });

  it("does not claim the pass wrote nothing", () => {
    const output = recallBuildReceipt(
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

describe("the memory spelling", () => {
  it("runs the same actions under the memory hub", async () => {
    const { run, calls } = sectionOf([READ]);
    const result = await run("memory recall status", "");

    expect(calls.map((call) => call.action)).toEqual(["passiveRecallRead"]);

    if (result.kind !== "completed") throw new Error("the read was not completed");

    expect(result.output).toContain(`recall status for ${SCOPE_TEXT}`);
  });
});

describe("the shared settings line", () => {
  it("names every effective knob in one line", () => {
    const line = recallSettingsLine(SNAPSHOT);

    expect(line).toContain("limit 3");
    expect(line).toContain("400/1600 chars");
    expect(line).toContain("ratio 0.3");
    expect(line).toContain("dedup 10 turns");
    expect(line).toContain("timeout 1500ms");
  });
});
