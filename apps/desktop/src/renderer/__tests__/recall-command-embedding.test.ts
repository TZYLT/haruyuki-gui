/**
 * A desktop pane's vector-index command section.
 *
 * The cases pin what this adapter can get wrong on its own:
 *
 * - the word mapping: every path the section advertises is one the catalog
 *   declares, and a path outside it is not advertised;
 * - the routes: the settings channel's vector-index and lifecycle verbs, under
 *   the pane's confirmed scope, activation and claim, with no request sent when
 *   the pane holds no claim;
 * - `--json`: the machine document is the route's own value, and the one word
 *   whose route carries no machine answer refuses the flag instead of composing
 *   one;
 * - the six-key readback: each stored key prints the engine's value, and a key
 *   the engine did not report is stated as unset rather than defaulted;
 * - the connect word: weight and depth go through the connect patch with their
 *   ranges validated, and a receipt prints the engine's read-back, never the
 *   request;
 * - the destructive rows: `model --delete` is refused before anything is sent,
 *   and `reset` previews without a destructive call, confirms only after the
 *   window's modal and only with the preview's own ids, and prints the engine's
 *   two id sets when the target changed under the confirmation.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { SETTINGS_CHANNELS } from "../../shared/bridge.js";
import {
  EMBEDDING_COMMAND_CATALOG,
  EMBEDDING_COMMAND_PATHS,
  EMBEDDING_CONFIG_KEYS,
  buildRecallEmbeddingCommandSection,
  configCell,
  parseBuildWords,
  parseConfigWrite,
  parseEmbeddingArgs,
  parseModelWords,
} from "../recall-command-embedding.js";

const BINDING = {
  agentId: "agent-ada",
  conversationId: "conv-1",
  generation: 2,
} as const;

/** The pair every request is filed under. */
const SCOPE = { agentId: BINDING.agentId, conversationId: BINDING.conversationId } as const;

const SCOPE_TEXT = `${BINDING.agentId}/${BINDING.conversationId}`;

/** The resolved index config the routes answer. */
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

/** The six stored keys, in the engine's own spelling. */
const CONFIG_ROWS = [
  { key: "chunk_target", value: 512 },
  { key: "chunk_max", value: 1024 },
  { key: "chunk_overlap", value: 64 },
  { key: "max_chunks_per_message", value: 8 },
  { key: "threads", value: 0 },
  { key: "gpu", value: "auto" },
];

/** One successful config read. */
const CONFIG_READ = {
  ok: true,
  value: { config: CONFIG, keys: CONFIG_ROWS },
} as const;

/** The status view the lifecycle read decodes. */
const STATUS = {
  enabled: true,
  ready: false,
  backend: "builtin",
  model: "bge-m3",
  egress: false,
  calibration: null,
  device: { gpu: "auto", threads: 0, quantization: "int8" },
  space: {
    model: "bge-m3",
    dimensions: 1024,
    chunks: 120,
    conversations: 8,
    memoryFiles: null,
    coverage: 0.75,
    builtAt: "2026-12-01T00:00:00.000Z",
  },
  build: {
    phase: "idle" as const,
    processedChunks: 0,
    totalChunks: 0,
    progress: null,
    etaMs: null,
    failure: null,
  },
  failure: null,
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

  const section = buildRecallEmbeddingCommandSection({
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

describe("the word mapping", () => {
  it("advertises every declared path and nothing else", () => {
    const { supports } = sectionOf([]);

    for (const path of Object.values(EMBEDDING_COMMAND_PATHS)) {
      expect(supports(path), path).toBe(true);
    }

    for (const path of [
      "recall",
      "memory",
      "recall status",
      "recall embedding",
      "memory recall embedding",
    ]) {
      expect(supports(path), path).toBe(false);
    }
  });

  it("declares one typed action per offered path", () => {
    const paths = Object.values(EMBEDDING_COMMAND_PATHS);

    expect(EMBEDDING_COMMAND_CATALOG.actions).toHaveLength(paths.length);

    for (const path of paths) {
      expect(EMBEDDING_COMMAND_CATALOG.get(path)?.path, path).toBe(path);
    }
  });

  it("contributes nothing without a bridge or a confirmed binding", () => {
    expect(
      buildRecallEmbeddingCommandSection({
        bridge: null,
        binding: BINDING,
        claim: () => "claim-1",
      }),
    ).toBeUndefined();
    expect(
      buildRecallEmbeddingCommandSection({
        bridge: { invoke: () => Promise.resolve({}) },
        binding: null,
        claim: () => "claim-1",
      }),
    ).toBeUndefined();
  });

  it("sends no request without a verified claim", async () => {
    const { run, invoke } = sectionOf([], { claim: null });
    const result = await run("recall embedding status", "");

    expect(result).toEqual({
      kind: "refused",
      reason: "this pane has no verified claim yet, so the vector-index request was not sent.",
    });
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("the status word", () => {
  it("reads the index's status through the page's lifecycle verb", async () => {
    const { run, calls } = sectionOf([{ ok: true, status: STATUS }]);
    const result = await run("recall embedding status", "");

    expect(calls.map((call) => call.action)).toEqual(["recallRead"]);
    expect(calls[0]?.request).toEqual({ scope: SCOPE, generation: BINDING.generation });
    expect(calls[0]?.claim).toBe("claim-1");

    if (result.kind !== "completed") throw new Error("the read was not completed");

    expect(result.output).toContain(`vector recall for ${SCOPE_TEXT}: on`);
    expect(result.output).toContain("space: bge-m3");
    expect(result.output).toContain("coverage 75%");
  });

  it("prints the engine's own status document for --json", async () => {
    const { run } = sectionOf([{ ok: true, status: STATUS }]);
    const result = await run("recall embedding status", "--json");

    if (result.kind !== "completed") throw new Error("the read was not completed");

    const document = JSON.parse(result.output ?? "") as Record<string, unknown>;

    expect(document).toEqual(STATUS);
    expect(result.output).toContain('"backend": "builtin"');
  });
});

describe("the switch words", () => {
  it("writes the switch, then prints the read-back", async () => {
    const { run, calls } = sectionOf([
      { ok: true },
      { ok: true, status: { ...STATUS, enabled: false } },
    ]);

    const result = await run("recall embedding off", "");

    expect(calls.map((call) => call.action)).toEqual(["recallSetEnabled", "recallRead"]);
    expect(calls[0]?.request).toMatchObject({ enabled: false });

    if (result.kind !== "completed") throw new Error("the write was not completed");

    expect(result.output).toContain("the engine accepted the switch");
    expect(result.output).toContain(`${SCOPE_TEXT}: off`);
  });

  it("prints the status read after the switch for --json", async () => {
    const { run } = sectionOf([
      { ok: true, started: false },
      { ok: true, status: STATUS },
    ]);
    const result = await run("recall embedding on", "--json");

    if (result.kind !== "completed") throw new Error("the write was not completed");

    expect(JSON.parse(result.output ?? "")).toEqual(STATUS);
  });

  it("refuses a trailing word before sending", async () => {
    const { run, invoke } = sectionOf([]);

    expect(await run("recall embedding on", "now")).toEqual({
      kind: "refused",
      reason: "usage: /recall embedding on [--json]",
    });
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("the build word", () => {
  it("asks for a full build and prints the engine's acknowledgement and the read-back", async () => {
    const { run, calls } = sectionOf([
      { ok: true, started: true },
      { ok: true, status: STATUS },
    ]);

    const result = await run("recall embedding build", "--full");

    expect(calls.map((call) => call.action)).toEqual(["recallBuild", "recallRead"]);
    expect(calls[0]?.request).toMatchObject({ full: true });

    if (result.kind !== "completed") throw new Error("the build was not completed");

    expect(result.output).toContain("accepted the build request");
    expect(result.output).toContain("build idle");
  });

  it("cancels through the cancel verb and does not call the request a result", async () => {
    const { run, calls } = sectionOf([{ ok: true }]);
    const result = await run("recall embedding build", "--cancel");

    expect(calls.map((call) => call.action)).toEqual(["recallCancel"]);

    if (result.kind !== "completed") throw new Error("the cancel was not completed");

    expect(result.output).toContain("accepted the request to stop the build");
    expect(result.output).toContain("not the terminal state");
  });

  it("prints the build acknowledgement's engine fields for --json, without the route envelope", async () => {
    const { run } = sectionOf([
      { ok: true, started: true },
      { ok: true, status: STATUS },
    ]);
    const result = await run("recall embedding build", "--full --json");

    if (result.kind !== "completed") throw new Error("the build was not completed");

    const document = JSON.parse(result.output ?? "") as Record<string, unknown>;

    expect(document["started"]).toBe(true);
    // `ok` is the desktop route's success flag, not an engine field.
    expect(document["ok"]).toBeUndefined();
  });

  it("refuses --json for cancel, whose route carries no machine answer", async () => {
    const { run, invoke } = sectionOf([]);
    const result = await run("recall embedding build", "--cancel --json");

    expect(result.kind).toBe("refused");
    if (result.kind !== "refused") throw new Error("unreachable");

    expect(result.reason).toContain("no machine answer");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("carries --full --keep-after-exit through the build verb in one request", async () => {
    const { run, calls } = sectionOf([
      { ok: true, started: true },
      { ok: true, status: STATUS },
    ]);

    const result = await run("recall embedding build", "--full --keep-after-exit");

    expect(calls.map((call) => call.action)).toEqual(["recallBuild", "recallRead"]);
    expect(calls[0]?.request).toMatchObject({
      full: true,
      keepAfterExit: true,
      generation: BINDING.generation,
    });

    if (result.kind !== "completed") throw new Error("the build was not completed");

    // The engine accepted the request; its acknowledgement does not echo the
    // opt-in, so the receipt states the request and does not claim the outcome.
    expect(result.output).toContain("accepted the build request");
    expect(result.output).toContain("the request carried keep_after_exit");
    expect(result.output).toContain("does not claim");
  });

  it("writes no detach field for a plain build", async () => {
    const { run, calls } = sectionOf([
      { ok: true, started: true },
      { ok: true, status: STATUS },
    ]);

    await run("recall embedding build", "--full");

    expect(Object.hasOwn(calls[0]?.request ?? {}, "keepAfterExit")).toBe(false);
  });

  it("does not paint a declined build as a kept one when the flag was requested", async () => {
    const { run } = sectionOf([
      { ok: true, started: false, reason: "a build is already running" },
      { ok: true, status: STATUS },
    ]);

    const result = await run("recall embedding build", "--keep-after-exit");

    if (result.kind !== "completed") throw new Error("the declined build was not answered");
    expect(result.output).toContain("declined to start a build");
    expect(result.output).toContain("was not applied");
  });

  it("refuses --cancel together with --keep-after-exit before any send", async () => {
    const { run, invoke } = sectionOf([]);

    const result = await run("recall embedding build", "--cancel --keep-after-exit");

    expect(result.kind).toBe("refused");
    if (result.kind !== "refused") throw new Error("unreachable");
    expect(result.reason).toContain("cannot be combined");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("refuses an unknown build word without sending", async () => {
    const { run, invoke } = sectionOf([]);

    expect((await run("recall embedding build", "--everything")).kind).toBe("refused");
    expect((await run("recall embedding build", "--cancel --full")).kind).toBe("refused");
    expect(invoke).not.toHaveBeenCalled();
  });
});

/* The reset word ------------------------------------------------------------ */

/** One reset reading, as the settings route answers it. */
function resetReading(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    matched: [
      { spaceId: "space-b", model: "bge-m3" },
      { spaceId: "space-a", model: null },
    ],
    removedSpaces: 0,
    failedSpaces: 0,
    failedSpaceIds: [],
    nothingDeleted: true,
    remainingSpaces: 2,
    currentSpaceExists: true,
    requiresRebuild: false,
    requiresConfirmation: true,
    preview: "2 stored spaces would be removed",
    ...overrides,
  };
}

describe("the reset word", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("previews without sending a confirmation or an expected set", async () => {
    const { run, calls } = sectionOf([{ ok: true, value: resetReading() }]);

    const result = await run("recall embedding reset", "");

    expect(calls.map((call) => call.action)).toEqual(["embeddingResetSpace"]);
    expect(calls[0]?.request).not.toHaveProperty("confirm");
    expect(calls[0]?.request).not.toHaveProperty("expectedSpaces");
    expect(calls[0]?.request).toMatchObject({ target: "current" });

    if (result.kind !== "completed") throw new Error("the preview was not answered");
    expect(result.output).toContain("nothing was deleted");
    expect(result.output).toContain("--confirm");
  });

  it("confirms with the preview's ids in the order the engine returned them", async () => {
    vi.stubGlobal("window", { confirm: () => true });

    const { run, calls } = sectionOf([
      { ok: true, value: resetReading() },
      {
        ok: true,
        value: resetReading({ removedSpaces: 2, nothingDeleted: false, remainingSpaces: 0 }),
      },
    ]);

    const result = await run("recall embedding reset", "--confirm");

    expect(calls.map((call) => call.action)).toEqual([
      "embeddingResetSpace",
      "embeddingResetSpace",
    ]);
    expect(calls[0]?.request).not.toHaveProperty("confirm");
    expect(calls[1]?.request).toMatchObject({
      target: "current",
      confirm: true,
      expectedSpaces: ["space-b", "space-a"],
    });

    if (result.kind !== "completed") throw new Error("the confirmed call was not answered");
    expect(result.output).toContain("removed 2 of 2");
  });

  it("sends no destructive call when the window's modal is declined", async () => {
    vi.stubGlobal("window", { confirm: () => false });

    const { run, calls } = sectionOf([{ ok: true, value: resetReading() }]);

    const result = await run("recall embedding reset", "--confirm");

    expect(calls.map((call) => call.action)).toEqual(["embeddingResetSpace"]);
    expect(result.kind).toBe("refused");
    if (result.kind !== "refused") throw new Error("unreachable");
    expect(result.reason).toContain("declined");
    expect(result.reason).toContain("nothing was deleted");
  });

  it("prints both id sets and asks for a fresh preview when the target changed", async () => {
    vi.stubGlobal("window", { confirm: () => true });

    const { run } = sectionOf([
      { ok: true, value: resetReading() },
      {
        ok: false,
        kind: "target-changed",
        expectedSpaces: ["space-b"],
        currentSpaces: ["space-c"],
        message: "the target now addresses a different set",
      },
    ]);

    const result = await run("recall embedding reset", "--confirm");

    expect(result.kind).toBe("refused");
    if (result.kind !== "refused") throw new Error("unreachable");
    expect(result.reason).toContain("the target changed");
    expect(result.reason).toContain("space-b");
    expect(result.reason).toContain("space-c");
    expect(result.reason).toContain("preview again");
  });

  it("states that nothing was deleted when the confirmed call removed nothing", async () => {
    vi.stubGlobal("window", { confirm: () => true });

    const { run } = sectionOf([
      { ok: true, value: resetReading() },
      { ok: true, value: resetReading({ removedSpaces: 0, nothingDeleted: true }) },
    ]);

    const result = await run("recall embedding reset", "--confirm");

    if (result.kind !== "completed") throw new Error("the confirmed call was not answered");
    expect(result.output).toContain("nothing was deleted");
  });

  it("sends no destructive call when the preview matched nothing", async () => {
    vi.stubGlobal("window", { confirm: () => true });

    const { run, calls } = sectionOf([
      { ok: true, value: resetReading({ matched: [], remainingSpaces: 0 }) },
    ]);

    const result = await run("recall embedding reset", "all --confirm");

    expect(calls.map((call) => call.action)).toEqual(["embeddingResetSpace"]);
    if (result.kind !== "completed") throw new Error("the empty preview was not answered");
    expect(result.output).toContain("matched no stored space");
    expect(result.output).toContain("no destructive call was sent");
  });

  it("requires the model for the model target and sends nothing without it", async () => {
    const { run, invoke } = sectionOf([]);

    const result = await run("recall embedding reset", "model");

    expect(result.kind).toBe("refused");
    if (result.kind !== "refused") throw new Error("unreachable");
    expect(result.reason).toContain("needs the model");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("refuses a model id on the other targets and sends nothing", async () => {
    const { run, invoke } = sectionOf([]);

    const result = await run("recall embedding reset", "current --model bge-m3");

    expect(result.kind).toBe("refused");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("carries the model target and its model to the route", async () => {
    const { run, calls } = sectionOf([{ ok: true, value: resetReading() }]);

    await run("recall embedding reset", "model --model bge-m3");

    expect(calls[0]?.request).toMatchObject({ target: "model", model: "bge-m3" });
  });
});

describe("the connect word", () => {
  it("writes weight and depth through the connect patch and prints the read-back", async () => {
    const { run, calls } = sectionOf([
      {
        ok: true,
        value: {
          config: { ...CONFIG, weight: 0.4, candidateDepth: 50 },
          keys: CONFIG_ROWS,
          requiresRebuild: false,
          spaceId: "space-1",
        },
      },
    ]);

    const result = await run("recall embedding connect", "--weight 0.4 --depth 50");

    expect(calls.map((call) => call.action)).toEqual(["embeddingConnect"]);
    expect(calls[0]?.request).toMatchObject({ patch: { weight: 0.4, candidateDepth: 50 } });

    if (result.kind !== "completed") throw new Error("the write was not completed");

    expect(result.output).toContain("weight 0.4 · depth 50 · space space-1");
    expect(result.output).not.toContain("the requested weight was");
  });

  it("prints the read-back value when the engine kept a different one", async () => {
    const { run } = sectionOf([
      {
        ok: true,
        value: { config: CONFIG, keys: CONFIG_ROWS, requiresRebuild: false, spaceId: null },
      },
    ]);

    const result = await run("recall embedding connect", "--weight 0.9");

    if (result.kind !== "completed") throw new Error("the write was not completed");

    expect(result.output).toContain("the requested weight was 0.9");
    expect(result.output).toContain("weight 0.5");
  });

  it("refuses out-of-range knobs and a bare connect without sending", async () => {
    const { run, invoke } = sectionOf([]);

    for (const words of ["--weight 1.4", "--depth 0", "--depth 2.5", "", "--model bge"]) {
      expect((await run("recall embedding connect", words)).kind, words).toBe("refused");
    }

    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("the config word", () => {
  it("prints the six stored keys with the engine's values", async () => {
    const { run, calls } = sectionOf([CONFIG_READ]);
    const result = await run("recall embedding config", "");

    expect(calls.map((call) => call.action)).toEqual(["embeddingReadConfig"]);

    if (result.kind !== "completed") throw new Error("the read was not completed");

    expect(result.output).toContain("chunk-target");
    expect(result.output).toMatch(/chunk-target\s+512/u);
    expect(result.output).toMatch(/max-chunks\s+8/u);
    expect(result.output).toMatch(/gpu\s+auto/u);
    expect(result.output).not.toContain("unset");
  });

  it("states an unset key instead of showing a default the engine did not send", async () => {
    const { run } = sectionOf([
      {
        ok: true,
        value: {
          config: CONFIG,
          // `threads` is absent: the engine did not report it.
          keys: CONFIG_ROWS.filter((row) => row.key !== "threads"),
        },
      },
    ]);

    const result = await run("recall embedding config", "");

    if (result.kind !== "completed") throw new Error("the read was not completed");

    expect(result.output).toMatch(
      /threads\s+unset \(the engine did not report this key in this read\)/u,
    );
    expect(result.output).not.toMatch(/threads\s+0/u);
  });

  it("prints one key on request and states its absence", async () => {
    const { run } = sectionOf([
      { ok: true, value: { config: CONFIG, keys: CONFIG_ROWS } },
      { ok: true, value: { config: CONFIG, keys: [] } },
    ]);

    const present = await run("recall embedding config", "chunk-max");
    if (present.kind !== "completed") throw new Error("the read was not completed");
    expect(present.output).toBe(`recall embedding config chunk-max for ${SCOPE_TEXT}: 1024`);

    const absent = await run("recall embedding config", "chunk-max");
    if (absent.kind !== "completed") throw new Error("the read was not completed");
    expect(absent.output).toContain("unset");
  });

  it("writes one key and prints the engine's read-back", async () => {
    const { run, calls } = sectionOf([
      {
        ok: true,
        value: {
          config: { ...CONFIG, chunkTarget: 256 },
          keys: CONFIG_ROWS.map((row) =>
            row.key === "chunk_target" ? { key: row.key, value: 256 } : row,
          ),
          requiresRebuild: true,
        },
      },
    ]);

    const result = await run("recall embedding config", "chunk-target 256");

    expect(calls.map((call) => call.action)).toEqual(["embeddingWriteConfig"]);
    expect(calls[0]?.request).toMatchObject({ key: "chunk_target", value: 256 });

    if (result.kind !== "completed") throw new Error("the write was not completed");

    expect(result.output).toContain("read chunk_target back as 256");
    expect(result.output).toContain("build --full");
  });

  it("says the effect is unconfirmed when the read-back lacks the key", async () => {
    const { run } = sectionOf([
      { ok: true, value: { config: CONFIG, keys: [], requiresRebuild: false } },
    ]);

    const result = await run("recall embedding config", "gpu off");

    if (result.kind !== "completed") throw new Error("the write was not completed");

    expect(result.output).toContain("the effect is unconfirmed");
  });

  it("prints the read and the write readings for --json", async () => {
    const { run } = sectionOf([CONFIG_READ]);
    const result = await run("recall embedding config", "--json");

    if (result.kind !== "completed") throw new Error("the read was not completed");

    expect(JSON.parse(result.output ?? "")).toEqual({ config: CONFIG, keys: CONFIG_ROWS });
  });

  it("refuses an unknown key, a bad value and a trailing word without sending", async () => {
    const { run, invoke } = sectionOf([]);

    for (const words of [
      "wat 1",
      "chunk-target zero",
      "chunk-target 0",
      "max-chunks 0",
      "gpu cpu",
      "threads 4 5",
    ]) {
      expect((await run("recall embedding config", words)).kind, words).toBe("refused");
    }

    expect(invoke).not.toHaveBeenCalled();
  });

  it("declares the six keys in the terminal's spelling and the engine's", () => {
    expect(EMBEDDING_CONFIG_KEYS.map((row) => row.word)).toEqual([
      "chunk-target",
      "chunk-max",
      "chunk-overlap",
      "max-chunks",
      "threads",
      "gpu",
    ]);
    expect(EMBEDDING_CONFIG_KEYS.map((row) => row.key)).toEqual([
      "chunk_target",
      "chunk_max",
      "chunk_overlap",
      "max_chunks_per_message",
      "threads",
      "gpu",
    ]);
  });
});

describe("the model word", () => {
  const PROFILES = [
    {
      index: 1,
      spaceId: "space-1",
      model: "bge-m3",
      dimensions: 1024,
      quantization: "int8",
      chunks: 120,
      bytes: 4096,
      builtAt: "2026-12-01T00:00:00.000Z",
      active: true,
      pinned: false,
      legacy: false,
    },
  ];

  it("lists the stored spaces and the row numbers a reader needs", async () => {
    const { run, calls } = sectionOf([{ ok: true, value: PROFILES }]);
    const result = await run("recall embedding model", "");

    expect(calls.map((call) => call.action)).toEqual(["embeddingListProfiles"]);

    if (result.kind !== "completed") throw new Error("the list was not completed");

    expect(result.output).toContain("the engine listed 1");
    expect(result.output).toContain("#1  space-1");
    expect(result.output).toContain("active");
  });

  it("prints the engine's list for --json", async () => {
    const { run } = sectionOf([{ ok: true, value: PROFILES }]);
    const result = await run("recall embedding model", "--json");

    if (result.kind !== "completed") throw new Error("the list was not completed");

    expect(JSON.parse(result.output ?? "")).toEqual(PROFILES);
  });

  it("selects a row and prints the config the engine read back", async () => {
    const { run, calls } = sectionOf([
      {
        ok: true,
        value: { config: CONFIG, keys: CONFIG_ROWS, requiresRebuild: false, reason: null },
      },
    ]);

    const result = await run("recall embedding model", "--select 1");

    expect(calls.map((call) => call.action)).toEqual(["embeddingSelectProfile"]);
    expect(calls[0]?.request).toMatchObject({ index: 1 });

    if (result.kind !== "completed") throw new Error("the selection was not completed");

    expect(result.output).toContain("model bge-m3 · weight 0.5");
  });

  it("pins a row and prints the list the engine read back", async () => {
    const { run, calls } = sectionOf([{ ok: true, value: [{ ...PROFILES[0], pinned: true }] }]);
    const result = await run("recall embedding model", "--pin 1");

    expect(calls.map((call) => call.action)).toEqual(["embeddingPinProfile"]);
    expect(calls[0]?.request).toMatchObject({ index: 1, pinned: true });

    if (result.kind !== "completed") throw new Error("the pin was not completed");

    expect(result.output).toContain("is pinned in the read-back");
  });

  it("refuses the destructive row before sending", async () => {
    const { run, invoke } = sectionOf([]);

    for (const words of ["--delete 1", "--delete 1 --confirm", "--confirm"]) {
      const result = await run("recall embedding model", words);

      expect(result.kind, words).toBe("refused");
      if (result.kind !== "refused") continue;
      expect(result.reason, words).toContain("destructive");
    }

    expect(invoke).not.toHaveBeenCalled();
  });

  it("refuses an unknown action and a row number that is not one", async () => {
    const { run, invoke } = sectionOf([]);

    for (const words of ["--select", "--select 0", "--select two", "--select 1 2", "--watch 1"]) {
      expect((await run("recall embedding model", words)).kind, words).toBe("refused");
    }

    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("the device word", () => {
  const DEVICE = {
    backend: "builtin",
    requested: ["cpu"],
    initialized: ["cpu"],
    gpu: false,
    degraded: false,
    degradedReason: null,
    threads: 4,
    warmupMs: 120,
    measuredAt: "2026-12-01T00:00:00.000Z",
  };

  it("prints the device the last build recorded", async () => {
    const { run, calls } = sectionOf([{ ok: true, value: DEVICE }]);
    const result = await run("recall embedding device", "");

    expect(calls.map((call) => call.action)).toEqual(["embeddingReadDevice"]);

    if (result.kind !== "completed") throw new Error("the read was not completed");

    expect(result.output).toContain("backend builtin");
    expect(result.output).toContain("120ms");
  });

  it("states a missing device block instead of drawing zeros", async () => {
    const { run } = sectionOf([{ ok: true, value: null }]);
    const result = await run("recall embedding device", "");

    if (result.kind !== "completed") throw new Error("the read was not completed");

    expect(result.output).toContain("recorded no device block");
  });

  it("measures the device with --test and prints the calibration", async () => {
    const { run, calls } = sectionOf([
      {
        ok: true,
        value: {
          calibration: {
            fingerprint: "cpu-x",
            measuredAt: "2026-12-01T00:00:00.000Z",
            latencyP50Ms: 12,
            latencyP90Ms: 20,
            throughputPerSec: 40,
            gpuRole: "off",
            threads: 4,
            quantization: "int8",
            gpuReason: null,
          },
        },
      },
    ]);

    const result = await run("recall embedding device", "--test");

    expect(calls.map((call) => call.action)).toEqual(["embeddingTestDevice"]);

    if (result.kind !== "completed") throw new Error("the test was not completed");

    expect(result.output).toContain("p50 12ms");
    expect(result.output).toContain("40/s");
  });

  it("refuses an unknown device word without sending", async () => {
    const { run, invoke } = sectionOf([]);

    expect((await run("recall embedding device", "--everything")).kind).toBe("refused");
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("the pure parsers", () => {
  it("reads --json wherever it appears", () => {
    expect(parseEmbeddingArgs("--json")).toEqual({ json: true, words: [] });
    expect(parseEmbeddingArgs("--weight 0.5 --json")).toEqual({
      json: true,
      words: ["--weight", "0.5"],
    });
    expect(parseEmbeddingArgs("")).toEqual({ json: false, words: [] });
  });

  it("refuses a contradictory build line", () => {
    expect(parseBuildWords(["--cancel", "--full"]).ok).toBe(false);
    expect(parseBuildWords(["--full", "--keep-after-exit"]).ok).toBe(true);
  });

  it("keeps a model action to one row", () => {
    expect(parseModelWords([])).toEqual({ ok: true, model: { action: "list" } });
    expect(parseModelWords(["--pin", "2"])).toEqual({
      ok: true,
      model: { action: "pin", index: 2 },
    });
    expect(parseModelWords(["--pin", "0"]).ok).toBe(false);
  });

  it("keeps the engine's per-key ranges", () => {
    expect(parseConfigWrite(["threads", "0"]).ok).toBe(true);
    expect(parseConfigWrite(["chunk-overlap", "0"]).ok).toBe(true);
    expect(parseConfigWrite(["chunk-target", "0"]).ok).toBe(false);
    expect(parseConfigWrite(["gpu", "auto"]).ok).toBe(true);
  });

  it("marks the two vector-owned keys and the six it stores", () => {
    const absent = { config: CONFIG, keys: [] };

    for (const row of EMBEDDING_CONFIG_KEYS) {
      expect(configCell(absent, row)).toBe(
        "unset (the engine did not report this key in this read)",
      );
    }

    expect(EMBEDDING_CONFIG_KEYS).toHaveLength(6);
  });
});
