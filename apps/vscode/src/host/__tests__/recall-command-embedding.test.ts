/**
 * The panel's vector-index command dispatcher.
 *
 * The cases pin what this module can get wrong on its own:
 *
 * - the word table: both hub spellings map to the right verb, and the panel's
 *   recall owner carries every one of them;
 * - the capabilities: each word sends the index's own capability, under the
 *   page's scope, and never the lexical settings verb;
 * - `--json`: the document is the action's own value, so the decoded status and
 *   the write acknowledgements are serialised rather than re-worded;
 * - the six-key readback: an absent key prints as unset rather than as a default;
 * - the connect word: weight and depth go through the connect patch with their
 *   ranges validated before any send, and receipts print the read-back;
 * - a delete, the one option this build does not wire, is refused before
 *   anything is sent, and the build's detach opt-in travels with the request.
 */

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import type { AgentCommandSource } from "../agent-command-owner.js";
import type { PanelCommandScope } from "../../shared/panel-command-messages.js";
import { createRecallCommandDispatch } from "../recall-command-dispatch.js";
import type { SpaceResetConfirmer } from "../settings-space-reset-confirm.js";
import {
  EMBEDDING_COMMAND_ACTION_PATHS,
  EMBEDDING_COMMAND_PATHS,
  EMBEDDING_CONFIG_KEYS,
  createEmbeddingCommandDispatch,
  embeddingCommandVerbOf,
  parseBuildWords,
  parseConfigWrite,
  parseEmbeddingArgs,
  parseModelWords,
  parseVectorKnob,
} from "../recall-command-embedding.js";

const HOME = "dh-0123456789abcdef";
const GENERATION = 4;
const AGENT = "agent-ada";
const CONVERSATION = "conv-1";

const SCOPE: PanelCommandScope = {
  agentId: AGENT,
  conversationId: CONVERSATION,
  origin: { homeId: HOME, connectionGeneration: String(GENERATION) },
};

const SCOPE_TEXT = `${AGENT}/${CONVERSATION}`;

/** The index's resolved settings, in the engine's wire spelling. */
const SETTINGS = {
  enabled: true,
  backend: "builtin",
  model: "bge-m3",
  endpoint: null,
  weight: 0.5,
  candidate_depth: 20,
  chunk_target: 512,
  chunk_max: 1024,
  chunk_overlap: 64,
  max_chunks_per_message: 8,
  threads: 0,
  gpu: "auto",
  quantization: "int8",
  keep_spaces: 2,
} as const;

/** The six stored keys, as the config verb answers them. */
const CONFIG_ROWS = [
  { key: "chunk_target", value: 512 },
  { key: "chunk_max", value: 1024 },
  { key: "chunk_overlap", value: 64 },
  { key: "max_chunks_per_message", value: 8 },
  { key: "threads", value: 0 },
  { key: "gpu", value: "auto" },
];

/** A successful command answer carrying `data`. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** The answer to `settings.getRecallStatus`. */
function statusReply(overrides: Record<string, unknown> = {}): CommandReply {
  return answered({
    success: true,
    status: {
      enabled: true,
      ready: false,
      egress: false,
      failure: null,
      settings: SETTINGS,
      space: null,
      calibration: null,
      build: null,
      ...overrides,
    },
  });
}

/** The answer to `settings.getRecallConfig`. */
function configReply(overrides: Record<string, unknown> = {}): CommandReply {
  return answered({ success: true, settings: SETTINGS, keys: CONFIG_ROWS, ...overrides });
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
  confirmReset?: SpaceResetConfirmer,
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

  return {
    dispatch: createEmbeddingCommandDispatch({
      source,
      ...(confirmReset === undefined ? {} : { confirmReset }),
    }),
    sent,
  };
}

/** The receipt body one answered reply carries, or the failure that stopped it. */
function outputOf(reply: CommandReply): string {
  if (!reply.ok) throw new Error(`the vector-index command was refused: ${reply.code}`);
  if (reply.completion !== "answered") throw new Error("the reply carried no answer");

  return (reply.data as { readonly output: string }).output;
}

/** The capability each recorded call named, in order. */
function capabilitiesOf(sent: readonly Sent[]): string[] {
  return sent.map((entry) => entry.call.capability);
}

describe("the word table", () => {
  it("maps both hub spellings to the same verbs", () => {
    expect(embeddingCommandVerbOf("recall embedding status")).toBe("status");
    expect(embeddingCommandVerbOf("memory recall embedding status")).toBe("status");
    expect(embeddingCommandVerbOf("recall embedding build")).toBe("build");
    expect(embeddingCommandVerbOf("memory recall embedding device")).toBe("device");
    expect(embeddingCommandVerbOf("recall embedding")).toBeNull();
    expect(embeddingCommandVerbOf("recall config")).toBeNull();
  });

  it("carries every declared path and nothing else", () => {
    const { dispatch } = dispatchOf([]);
    const paths = Object.values(EMBEDDING_COMMAND_PATHS);

    expect(EMBEDDING_COMMAND_ACTION_PATHS).toHaveLength(paths.length);

    for (const path of paths) expect(dispatch.handles(path), path).toBe(true);

    for (const path of ["recall status", "recall embedding", "recall config", "memory recall"]) {
      expect(dispatch.handles(path), path).toBe(false);
    }
  });

  it("is carried by the panel's recall owner", () => {
    const { dispatch } = dispatchOf([
      answered({ success: true, enabled: true, build_started: true }),
      statusReply(),
    ]);

    expect(dispatch.handles("recall embedding on")).toBe(true);
  });

  it("refuses a page stamped under another activation before sending", async () => {
    const { dispatch, sent } = dispatchOf([], {
      home: HOME,
      generation: GENERATION + 1,
      phase: "connected",
    });

    const reply = await dispatch.run(SCOPE, "recall embedding status", "");

    expect(reply.ok).toBe(false);
    if (reply.ok) throw new Error("unreachable");
    expect(reply.detail).toContain("the connection moved");
    expect(sent).toHaveLength(0);
  });
});

describe("the status word", () => {
  it("reads the index's status and prints it", async () => {
    const { dispatch, sent } = dispatchOf([statusReply()]);

    const output = outputOf(await dispatch.run(SCOPE, "recall embedding status", ""));

    expect(capabilitiesOf(sent)).toEqual(["settings.getRecallStatus"]);
    expect(sent[0]?.call.runtime).toEqual({ agent_id: AGENT, conversation_id: CONVERSATION });
    expect(output).toContain(`vector recall for ${SCOPE_TEXT}: on`);
    expect(output).toContain("space: none recorded");
    expect(output).toContain("query text stays on this machine");
  });

  it("prints the decoded status for --json", async () => {
    const { dispatch } = dispatchOf([statusReply()]);

    const output = outputOf(await dispatch.run(SCOPE, "recall embedding status", "--json"));
    const document = JSON.parse(output) as Record<string, unknown>;

    expect(document["enabled"]).toBe(true);
    expect(document["ready"]).toBe(false);
    expect(document["backend"]).toBe("builtin");
    expect(document["space"]).toBeNull();
    expect(document["build"]).toBeNull();
  });
});

describe("the switch words", () => {
  it("enables through the index's own capability and prints the read-back", async () => {
    const { dispatch, sent } = dispatchOf([
      answered({ success: true, enabled: true, build_started: false, reason: "no space yet" }),
      statusReply(),
    ]);

    const output = outputOf(await dispatch.run(SCOPE, "recall embedding on", ""));

    expect(capabilitiesOf(sent)).toEqual(["settings.enableRecall", "settings.getRecallStatus"]);
    expect(output).toContain("the engine answered the switch");
    expect(output).toContain("did not start a first build: no space yet");
  });

  it("prints the acknowledgement's engine fields for --json, without the client constant", async () => {
    const { dispatch } = dispatchOf([
      answered({ success: true, enabled: true, build_started: true }),
      statusReply(),
    ]);

    const output = outputOf(await dispatch.run(SCOPE, "recall embedding on", "--json"));
    const document = JSON.parse(output) as Record<string, unknown>;

    expect(document["enabled"]).toBe(true);
    expect(document["buildStarted"]).toBe(true);
    // `rereadRequired` is this client's rule, not an engine field.
    expect(document["rereadRequired"]).toBeUndefined();
  });

  it("disables through the disable capability", async () => {
    const { dispatch, sent } = dispatchOf([
      answered({ success: true, enabled: false }),
      statusReply({ enabled: false }),
    ]);

    const output = outputOf(await dispatch.run(SCOPE, "recall embedding off", ""));

    expect(capabilitiesOf(sent)).toEqual(["settings.disableRecall", "settings.getRecallStatus"]);
    expect(output).toContain(`${SCOPE_TEXT}: off`);
  });
});

describe("the build word", () => {
  it("starts a full build and prints the acknowledgement beside the read-back", async () => {
    const { dispatch, sent } = dispatchOf([
      answered({ success: true, started: true, build_id: "b-42" }),
      statusReply(),
    ]);

    const output = outputOf(await dispatch.run(SCOPE, "recall embedding build", "--full"));

    expect(capabilitiesOf(sent)).toEqual(["settings.buildRecall", "settings.getRecallStatus"]);
    expect(sent[0]?.call.body).toEqual({ mode: "full" });
    expect(output).toContain("accepted the build request");
    expect(output).toContain("build id b-42");
  });

  it("cancels and prints the acknowledgement and the state the read shows", async () => {
    const { dispatch, sent } = dispatchOf([
      answered({ success: true, cancelled: true }),
      statusReply(),
    ]);

    const output = outputOf(await dispatch.run(SCOPE, "recall embedding build", "--cancel"));

    expect(capabilitiesOf(sent)).toEqual(["settings.cancelRecall", "settings.getRecallStatus"]);
    expect(output).toContain("matched a live build and accepted the stop");
    expect(output).toContain("not the terminal state");
  });

  it("prints the cancel acknowledgement for --json", async () => {
    const { dispatch } = dispatchOf([answered({ success: true, cancelled: false }), statusReply()]);

    const output = outputOf(await dispatch.run(SCOPE, "recall embedding build", "--cancel --json"));
    const document = JSON.parse(output) as Record<string, unknown>;

    expect(document["cancelled"]).toBe(false);
  });

  it("carries --full --keep-after-exit through the build capability in one call", async () => {
    const { dispatch, sent } = dispatchOf([
      answered({ success: true, started: true, build_id: "build-1" }),
      statusReply(),
    ]);

    const output = outputOf(
      await dispatch.run(SCOPE, "recall embedding build", "--full --keep-after-exit"),
    );

    expect(capabilitiesOf(sent)).toEqual(["settings.buildRecall", "settings.getRecallStatus"]);
    expect(sent[0]?.call.body).toEqual({ mode: "full", keep_after_exit: true });
    expect(output).toContain("accepted the build request");
    expect(output).toContain("the request carried keep_after_exit");
    expect(output).toContain("does not claim");
  });

  it("writes no detach field for a plain build", async () => {
    const { dispatch, sent } = dispatchOf([
      answered({ success: true, started: true, build_id: "build-1" }),
      statusReply(),
    ]);

    await dispatch.run(SCOPE, "recall embedding build", "--full");

    expect(sent[0]?.call.body).toEqual({ mode: "full" });
  });

  it("does not paint a declined build as a kept one when the flag was requested", async () => {
    const { dispatch } = dispatchOf([
      answered({ success: true, started: false, reason: "a build is already running" }),
      statusReply(),
    ]);

    const reply = await dispatch.run(SCOPE, "recall embedding build", "--keep-after-exit");

    const output = outputOf(reply);

    expect(output).toContain("declined to start a build");
    expect(output).toContain("was not applied");
  });

  it("refuses --cancel together with --keep-after-exit before any send", async () => {
    const { dispatch, sent } = dispatchOf([]);

    const reply = await dispatch.run(SCOPE, "recall embedding build", "--cancel --keep-after-exit");

    expect(reply.ok).toBe(false);
    if (reply.ok) throw new Error("unreachable");
    expect(reply.detail).toContain("cannot be combined");
    expect(sent).toHaveLength(0);
  });

  it("refuses a contradictory or unknown build line without sending", async () => {
    const { dispatch, sent } = dispatchOf([]);

    for (const words of ["--cancel --full", "--everything"]) {
      expect((await dispatch.run(SCOPE, "recall embedding build", words)).ok, words).toBe(false);
    }

    expect(sent).toHaveLength(0);
  });
});

/* The reset word ------------------------------------------------------------ */

/** One successful reset reading, in the engine's wire spelling. */
function resetReading(overrides: Record<string, unknown> = {}): CommandReply {
  return answered({
    success: true,
    matched: [
      { space_id: "space-b", model: "bge-m3" },
      { space_id: "space-a", model: null },
    ],
    removed_spaces: 0,
    failed_spaces: 0,
    failed_space_ids: [],
    nothing_deleted: true,
    remaining_spaces: 2,
    current_space_exists: true,
    requires_rebuild: false,
    requires_confirmation: true,
    preview: "2 stored spaces would be removed",
    ...overrides,
  });
}

describe("the reset word", () => {
  it("previews without a confirmation flag or an expected set", async () => {
    const { dispatch, sent } = dispatchOf([resetReading()]);

    const output = outputOf(await dispatch.run(SCOPE, "recall embedding reset", ""));

    expect(capabilitiesOf(sent)).toEqual(["settings.resetRecallSpace"]);
    expect(sent[0]?.call.body).toEqual({ target: "current" });
    expect(output).toContain("nothing was deleted");
    expect(output).toContain("--confirm");
  });

  it("confirms with the preview ids in the engine's order", async () => {
    const asked: unknown[] = [];
    const confirm: SpaceResetConfirmer = (request) => {
      asked.push(request);

      return Promise.resolve(true);
    };
    const { dispatch, sent } = dispatchOf(
      [
        resetReading(),
        resetReading({ removed_spaces: 2, nothing_deleted: false, remaining_spaces: 0 }),
      ],
      undefined,
      confirm,
    );

    const output = outputOf(await dispatch.run(SCOPE, "recall embedding reset", "--confirm"));

    expect(capabilitiesOf(sent)).toEqual([
      "settings.resetRecallSpace",
      "settings.resetRecallSpace",
    ]);
    expect(sent[0]?.call.body).toEqual({ target: "current" });
    expect(sent[1]?.call.body).toEqual({
      target: "current",
      confirm: true,
      expected_spaces: ["space-b", "space-a"],
    });
    expect(asked).toHaveLength(1);
    expect(output).toContain("removed 2 of 2");
  });

  it("sends nothing destructive when the consent question is declined", async () => {
    const { dispatch, sent } = dispatchOf([resetReading()], undefined, () =>
      Promise.resolve(false),
    );

    const reply = await dispatch.run(SCOPE, "recall embedding reset", "--confirm");

    expect(capabilitiesOf(sent)).toEqual(["settings.resetRecallSpace"]);
    expect(reply.ok).toBe(false);
    if (reply.ok) throw new Error("unreachable");
    expect(reply.detail).toContain("declined");
    expect(reply.detail).toContain("nothing was deleted");
  });

  it("prints both id sets and asks for a fresh preview when the target changed", async () => {
    const { dispatch } = dispatchOf(
      [
        resetReading(),
        answered({
          success: false,
          error: "embedding_space_reset_target_changed",
          expected_spaces: ["space-b"],
          current_spaces: ["space-c"],
        }),
      ],
      undefined,
      () => Promise.resolve(true),
    );

    const reply = await dispatch.run(SCOPE, "recall embedding reset", "--confirm");

    expect(reply.ok).toBe(false);
    if (reply.ok) throw new Error("unreachable");
    expect(reply.detail).toContain("the target changed");
    expect(reply.detail).toContain("space-b");
    expect(reply.detail).toContain("space-c");
    expect(reply.detail).toContain("preview again");
  });

  it("states that nothing was deleted when the confirmed call removed nothing", async () => {
    const { dispatch } = dispatchOf(
      [resetReading(), resetReading({ removed_spaces: 0, nothing_deleted: true })],
      undefined,
      () => Promise.resolve(true),
    );

    const output = outputOf(await dispatch.run(SCOPE, "recall embedding reset", "--confirm"));

    expect(output).toContain("nothing was deleted");
  });

  it("sends no destructive call when the preview matched nothing", async () => {
    const { dispatch, sent } = dispatchOf(
      [resetReading({ matched: [], remaining_spaces: 0 })],
      undefined,
      () => Promise.resolve(true),
    );

    const output = outputOf(await dispatch.run(SCOPE, "recall embedding reset", "all --confirm"));

    expect(capabilitiesOf(sent)).toEqual(["settings.resetRecallSpace"]);
    expect(output).toContain("matched no stored space");
    expect(output).toContain("no destructive call was sent");
  });

  it("requires the model for the model target and sends nothing without it", async () => {
    const { dispatch, sent } = dispatchOf([]);

    const reply = await dispatch.run(SCOPE, "recall embedding reset", "model");

    expect(reply.ok).toBe(false);
    if (reply.ok) throw new Error("unreachable");
    expect(reply.detail).toContain("needs the model");
    expect(sent).toHaveLength(0);
  });

  it("refuses a model id on the other targets and carries it for the model target", async () => {
    const refused = dispatchOf([]);

    expect(
      (await refused.dispatch.run(SCOPE, "recall embedding reset", "current --model bge-m3")).ok,
    ).toBe(false);
    expect(refused.sent).toHaveLength(0);

    const sent = dispatchOf([
      resetReading({ matched: [{ space_id: "space-a", model: "bge-m3" }] }),
    ]);

    await sent.dispatch.run(SCOPE, "recall embedding reset", "model --model bge-m3");

    expect(sent.sent[0]?.call.body).toEqual({ target: "model", model: "bge-m3" });
  });
});

describe("the connect word", () => {
  it("writes weight and depth through the connect patch and prints the read-back", async () => {
    const { dispatch, sent } = dispatchOf([
      answered({
        success: true,
        settings: { ...SETTINGS, weight: 0.4, candidate_depth: 50 },
        space_id: "space-1",
        requires_rebuild: false,
      }),
      configReply({ settings: { ...SETTINGS, weight: 0.4, candidate_depth: 50 } }),
    ]);

    const output = outputOf(
      await dispatch.run(SCOPE, "recall embedding connect", "--weight 0.4 --depth 50"),
    );

    expect(capabilitiesOf(sent)).toEqual(["settings.connectRecall", "settings.getRecallConfig"]);
    expect(sent[0]?.call.body).toEqual({ patch: { weight: 0.4, candidate_depth: 50 } });
    expect(output).toContain("weight 0.4 · depth 50 · space space-1");
  });

  it("prints the read-back when the engine kept a different value", async () => {
    const { dispatch } = dispatchOf([
      answered({
        success: true,
        settings: SETTINGS,
        space_id: null,
        requires_rebuild: false,
      }),
      configReply(),
    ]);

    const output = outputOf(await dispatch.run(SCOPE, "recall embedding connect", "--weight 0.9"));

    expect(output).toContain("the requested weight was 0.9");
    expect(output).toContain("weight 0.5");
  });

  it("refuses out-of-range knobs and a bare connect without sending", async () => {
    const { dispatch, sent } = dispatchOf([]);

    for (const words of ["--weight 1.4", "--depth 0", "--depth 2.5", "", "--model bge"]) {
      expect((await dispatch.run(SCOPE, "recall embedding connect", words)).ok, words).toBe(false);
    }

    expect(sent).toHaveLength(0);
  });
});

describe("the config word", () => {
  it("prints the six stored keys with the engine's values", async () => {
    const { dispatch, sent } = dispatchOf([configReply()]);

    const output = outputOf(await dispatch.run(SCOPE, "recall embedding config", ""));

    expect(capabilitiesOf(sent)).toEqual(["settings.getRecallConfig"]);

    for (const row of EMBEDDING_CONFIG_KEYS) expect(output).toContain(row.word);
    expect(output).toMatch(/chunk-target\s+512/u);
    expect(output).not.toContain("unset");
  });

  it("states an unset key instead of a default the engine did not send", async () => {
    const { dispatch } = dispatchOf([
      configReply({ keys: CONFIG_ROWS.filter((row) => row.key !== "threads") }),
    ]);

    const output = outputOf(await dispatch.run(SCOPE, "recall embedding config", ""));

    expect(output).toMatch(/threads\s+unset \(the engine did not report this key in this read\)/u);
    expect(output).not.toMatch(/threads\s+0/u);
  });

  it("prints one key and states its absence", async () => {
    const { dispatch } = dispatchOf([configReply(), configReply({ keys: [] })]);

    expect(outputOf(await dispatch.run(SCOPE, "recall embedding config", "gpu"))).toBe(
      `recall embedding config gpu for ${SCOPE_TEXT}: auto`,
    );

    expect(outputOf(await dispatch.run(SCOPE, "recall embedding config", "gpu"))).toContain(
      "unset",
    );
  });

  it("writes one key and prints the engine's read-back", async () => {
    const { dispatch, sent } = dispatchOf([
      answered({ success: true, settings: SETTINGS, requires_rebuild: true }),
      configReply({
        keys: CONFIG_ROWS.map((row) =>
          row.key === "chunk_target" ? { key: row.key, value: 256 } : row,
        ),
      }),
    ]);

    const output = outputOf(
      await dispatch.run(SCOPE, "recall embedding config", "chunk-target 256"),
    );

    expect(capabilitiesOf(sent)).toEqual(["settings.setRecallConfig", "settings.getRecallConfig"]);
    expect(sent[0]?.call.body).toEqual({ key: "chunk_target", value: 256 });
    expect(output).toContain("read chunk_target back as 256");
    expect(output).toContain("build --full");
  });

  it("prints the read document for --json", async () => {
    const { dispatch } = dispatchOf([configReply()]);

    const output = outputOf(await dispatch.run(SCOPE, "recall embedding config", "--json"));
    const document = JSON.parse(output) as Record<string, unknown>;

    expect(document["keys"]).toEqual(CONFIG_ROWS);
    expect((document["config"] as Record<string, unknown>)["weight"]).toBe(0.5);
  });

  it("refuses an unknown key, a bad value and a trailing word without sending", async () => {
    const { dispatch, sent } = dispatchOf([]);

    for (const words of [
      "wat 1",
      "chunk-target zero",
      "chunk-target 0",
      "max-chunks 0",
      "gpu cpu",
      "threads 4 5",
    ]) {
      expect((await dispatch.run(SCOPE, "recall embedding config", words)).ok, words).toBe(false);
    }

    expect(sent).toHaveLength(0);
  });
});

describe("the model word", () => {
  const PROFILE = {
    index: 1,
    space_id: "space-1",
    model: "bge-m3",
    dimensions: 1024,
    quantization: "int8",
    chunks: 120,
    bytes: 4096,
    built_at: "2026-12-01T00:00:00.000Z",
    active: true,
    pinned: false,
    legacy: false,
  };

  it("lists the stored spaces", async () => {
    const { dispatch, sent } = dispatchOf([answered({ success: true, profiles: [PROFILE] })]);

    const output = outputOf(await dispatch.run(SCOPE, "recall embedding model", ""));

    expect(capabilitiesOf(sent)).toEqual(["settings.listRecallProfiles"]);
    expect(output).toContain("the engine listed 1");
    expect(output).toContain("#1  space-1");
  });

  it("prints the engine's list for --json", async () => {
    const { dispatch } = dispatchOf([answered({ success: true, profiles: [PROFILE] })]);

    const output = outputOf(await dispatch.run(SCOPE, "recall embedding model", "--json"));
    const document = JSON.parse(output) as readonly Record<string, unknown>[];

    expect(document[0]?.["spaceId"]).toBe("space-1");
    expect(document[0]?.["active"]).toBe(true);
  });

  it("selects a row and prints the config the engine read back", async () => {
    const { dispatch, sent } = dispatchOf([
      answered({ success: true, settings: SETTINGS, requires_rebuild: false }),
      configReply(),
    ]);

    const output = outputOf(await dispatch.run(SCOPE, "recall embedding model", "--select 1"));

    expect(capabilitiesOf(sent)).toEqual([
      "settings.selectRecallProfile",
      "settings.getRecallConfig",
    ]);
    expect(sent[0]?.call.body).toEqual({ index: 1 });
    expect(output).toContain("model bge-m3 · weight 0.5");
  });

  it("pins a row and prints the list the engine read back", async () => {
    const { dispatch, sent } = dispatchOf([
      answered({ success: true, profiles: [{ ...PROFILE, pinned: true }] }),
      answered({ success: true, profiles: [{ ...PROFILE, pinned: true }] }),
    ]);

    const output = outputOf(await dispatch.run(SCOPE, "recall embedding model", "--pin 1"));

    expect(capabilitiesOf(sent)).toEqual([
      "settings.pinRecallProfile",
      "settings.listRecallProfiles",
    ]);
    expect(sent[0]?.call.body).toEqual({ index: 1, pinned: true });
    expect(output).toContain("is pinned in the read-back");
  });

  it("refuses the destructive row before sending", async () => {
    const { dispatch, sent } = dispatchOf([]);

    for (const words of ["--delete 1", "--delete 1 --confirm", "--confirm"]) {
      const reply = await dispatch.run(SCOPE, "recall embedding model", words);

      expect(reply.ok, words).toBe(false);
      if (reply.ok) continue;
      expect(reply.detail, words).toContain("destructive");
    }

    expect(sent).toHaveLength(0);
  });
});

describe("the device word", () => {
  const DEVICE = {
    backend: "builtin",
    requested: ["cpu"],
    initialized: ["cpu"],
    gpu: false,
    degraded: false,
    threads: 4,
    warmup_ms: 120,
    measured_at: "2026-12-01T00:00:00.000Z",
  };

  it("prints the device the last build recorded", async () => {
    const { dispatch, sent } = dispatchOf([answered({ success: true, device: DEVICE })]);

    const output = outputOf(await dispatch.run(SCOPE, "recall embedding device", ""));

    expect(capabilitiesOf(sent)).toEqual(["settings.getRecallDevice"]);
    expect(output).toContain("backend builtin");
    expect(output).toContain("120ms");
  });

  it("states a missing device block instead of drawing zeros", async () => {
    const { dispatch } = dispatchOf([answered({ success: true, device: null })]);

    const output = outputOf(await dispatch.run(SCOPE, "recall embedding device", ""));

    expect(output).toContain("recorded no device block");
  });

  it("measures the device with --test and prints the calibration", async () => {
    const { dispatch, sent } = dispatchOf([
      answered({
        success: true,
        calibration: {
          fingerprint: "cpu-x",
          measured_at: "2026-12-01T00:00:00.000Z",
          query_latency_p50_ms: 12,
          query_latency_p90_ms: 20,
          batch_throughput_per_s: 40,
          gpu_role: "off",
          threads: 4,
          quantization: "int8",
        },
      }),
    ]);

    const output = outputOf(await dispatch.run(SCOPE, "recall embedding device", "--test"));

    expect(capabilitiesOf(sent)).toEqual(["settings.testRecallDevice"]);
    expect(output).toContain("p50 12ms");
    expect(output).toContain("40/s");
  });
});

describe("the pure parsers", () => {
  it("reads --json wherever it appears", () => {
    expect(parseEmbeddingArgs("--json")).toEqual({ json: true, words: [] });
    expect(parseEmbeddingArgs("--weight 0.5 --json")).toEqual({
      json: true,
      words: ["--weight", "0.5"],
    });
  });

  it("refuses a contradictory build line", () => {
    expect(parseBuildWords(["--cancel", "--full"]).ok).toBe(false);
    expect(parseBuildWords(["--full", "--keep-after-exit"]).ok).toBe(true);
  });

  it("keeps a model action to one row", () => {
    expect(parseModelWords([])).toEqual({ ok: true, model: { action: "list" } });
    expect(parseModelWords(["--unpin", "2"])).toEqual({
      ok: true,
      model: { action: "unpin", index: 2 },
    });
    expect(parseModelWords(["--select", "0"]).ok).toBe(false);
  });

  it("keeps the engine's per-key ranges", () => {
    expect(parseConfigWrite(["threads", "0"]).ok).toBe(true);
    expect(parseConfigWrite(["chunk-max", "0"]).ok).toBe(false);
    expect(parseConfigWrite(["gpu", "off"]).ok).toBe(true);
    expect(parseConfigWrite(["gpu", "index-only"]).ok).toBe(false);
  });

  it("keeps the vector knobs' own ranges", () => {
    expect(parseVectorKnob("weight", ["0"])).toEqual({
      ok: true,
      patch: { weight: 0 },
      label: "vector weight",
    });
    expect(parseVectorKnob("weight", ["1.1"]).ok).toBe(false);
    expect(parseVectorKnob("depth", ["1"]).ok).toBe(true);
    expect(parseVectorKnob("depth", ["0"]).ok).toBe(false);
  });
});

describe("composition with the lexical owner", () => {
  it("delegates an embedding path from the recall owner to this dispatcher", async () => {
    const sent: Sent[] = [];
    const source = {
      connection: () => ({ home: HOME, generation: GENERATION, phase: "connected" }),
      invoke: (home: string, call: CommandCall): Promise<CommandReply> => {
        sent.push({ home, call });

        return Promise.resolve(statusReply());
      },
    } as AgentCommandSource;

    const owner = createRecallCommandDispatch({ source });
    const reply = await owner.run(SCOPE, "memory recall embedding status", "");

    expect(capabilitiesOf(sent)).toEqual(["settings.getRecallStatus"]);
    expect(outputOf(reply)).toContain(`vector recall for ${SCOPE_TEXT}`);
  });
});
