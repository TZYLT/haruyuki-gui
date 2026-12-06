/**
 * One recall ask, from the page's `command.run` message to the state the panel
 * would display.
 *
 * The pieces have their own tests; this file joins them in the order the shell
 * runs them: the shared reader (the action whitelist), the panel command chain
 * with the recall owner registered the way the activation registers it, the
 * recall dispatcher, and the reply classifier the page uses to draw completed,
 * refused or unknown.
 *
 * The child is a fake: no host starts and no engine answers. What the cases
 * assert is that a message the page may carry reaches the recall action the
 * reader asked for, on the pair the message named, and that the three display
 * states are the ones the shared classifier derives. The words are the passive
 * recall family, so the capabilities named here are `the lexical settings capabilities` and the
 * vector index's config read -- never `settings.getRecallStatus`.
 */

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import type { PanelCommandScope } from "../../shared/panel-command-messages.js";
import {
  PANEL_COMMAND_RUN_KIND,
  readPanelCommandRun,
} from "../../shared/panel-command-messages.js";
import { classifyReloadReply, type ReloadOutcome } from "../../shared/reload-result.js";
import { createPanelCommandChain, type PanelCommandChainDispatch } from "../panel-command-chain.js";
import {
  createRecallCommandDispatch,
  type RecallCommandDispatch,
} from "../recall-command-dispatch.js";

const HOME = "dh-0123456789abcdef";
const GENERATION = 4;
const AGENT = "agent-ada";
const CONVERSATION = "conv-1";

const SCOPE: PanelCommandScope = {
  agentId: AGENT,
  conversationId: CONVERSATION,
  origin: { homeId: HOME, connectionGeneration: String(GENERATION) },
};

/** The vector index's resolved config, as its own config verb answers it. */
const VECTOR = {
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
} as const;

/** The ten lexical values the engine resolves, with passive recall off. */
const LEXICAL = {
  enabled: false,
  timeoutMs: 1500,
  dedupTurns: 10,
  limit: 3,
  excerptCharacters: 400,
  totalCharacters: 1600,
  minScoreRatio: 0.3,
  diversity: "none",
  excerptLines: 2,
  display: "summary",
} as const;

/** A successful `settings.getRecallSettings` answer. */
const SETTINGS: CommandReply = {
  ok: true,
  completion: "answered",
  data: { success: true, settings: LEXICAL },
};

/** A successful vector-index config read, which the status receipt appends. */
const VECTOR_CONFIG: CommandReply = {
  ok: true,
  completion: "answered",
  data: { success: true, settings: VECTOR, keys: [] },
};

/** The fake child and the chain the activation composes. */
function chainOf(answers: readonly CommandReply[]) {
  const invocations: { readonly home: string; readonly call: CommandCall }[] = [];
  const dispatch: RecallCommandDispatch = createRecallCommandDispatch({
    source: {
      connection: () => ({ home: HOME, generation: GENERATION, phase: "connected" }),
      invoke: (home, call) => {
        invocations.push({ home, call });

        const answer = answers[invocations.length - 1];
        if (answer === undefined) throw new Error("the chain sent an unexpected request");

        return Promise.resolve(answer);
      },
    },
  });

  const chain: PanelCommandChainDispatch = createPanelCommandChain({
    agent: undefined,
    session: () => undefined,
    maintenance: () => undefined,
    owners: [{ owner: "recall", current: () => dispatch }],
  });

  return { chain, invocations };
}

/** One page message, as the document would post it. */
function pageMessage(path: string, args = ""): unknown {
  return {
    kind: PANEL_COMMAND_RUN_KIND,
    nonce: "ask-1",
    bindingNonce: "bind-1",
    agentId: AGENT,
    conversationId: CONVERSATION,
    path,
    args,
  };
}

/**
 * Read one page message and run what it names, exactly as the host does.
 *
 * @param chain the panel command chain @param path the canonical path @param args the arguments
 * @returns the display state, or `null` when the whitelist refused the message
 */
async function displayOf(
  chain: PanelCommandChainDispatch,
  path: string,
  args = "",
): Promise<ReloadOutcome | null> {
  const reading = readPanelCommandRun(pageMessage(path, args));

  if (reading === null || !reading.ok) return null;

  return classifyReloadReply(await chain.run(SCOPE, reading.run.path, reading.run.args));
}

describe("a recall ask through the panel channel", () => {
  it("reaches the lexical status read and draws its receipt", async () => {
    const { chain, invocations } = chainOf([SETTINGS, VECTOR_CONFIG]);
    const display = await displayOf(chain, "recall status");

    expect(invocations.map((entry) => entry.call.capability)).toEqual([
      "settings.getRecallSettings",
      "settings.getRecallConfig",
    ]);

    expect(display).toMatchObject({ kind: "completed" });
    if (display?.kind !== "completed") throw new Error("the read was not completed");

    expect(display.output).toContain(`recall status for ${AGENT}/${CONVERSATION}`);
    expect(display.output).toContain("passive recall is off");
    // The vector index's own status is a different read, and this word is not it.
    expect(display.output).not.toContain("index space");
    expect(invocations.map((entry) => entry.call.capability)).not.toContain(
      "settings.getRecallStatus",
    );
  });

  it("carries the memory spelling to the same action", async () => {
    const { chain, invocations } = chainOf([SETTINGS, VECTOR_CONFIG]);
    const display = await displayOf(chain, "memory recall status");

    expect(invocations).toHaveLength(2);
    expect(display).toMatchObject({ kind: "completed" });
  });

  it("keeps a refused write as a refusal with the engine's words", async () => {
    const { chain } = chainOf([
      {
        ok: false,
        code: "REJECTED",
        detail: "the engine refused request r1: the index is disabled",
        engineText: "the index is disabled",
      },
    ]);
    const display = await displayOf(chain, "recall on");

    expect(display).toEqual({ kind: "refused", reason: "the index is disabled" });
  });

  it("does not show an unanswered write as refused", async () => {
    const { chain } = chainOf([{ ok: false, code: "TIMEOUT", detail: "no answer in 30000 ms" }]);
    const display = await displayOf(chain, "recall off");

    expect(display).toEqual({ kind: "unknown" });
  });

  it("asks for the lexical switch, never the vector index's", async () => {
    const { chain, invocations } = chainOf([
      { ok: true, completion: "answered", data: { success: true, settings: LEXICAL } },
      SETTINGS,
      SETTINGS,
      VECTOR_CONFIG,
    ]);
    const display = await displayOf(chain, "recall on");

    expect(display).toMatchObject({ kind: "completed" });
    expect(invocations[0]?.call.capability).toBe("settings.setRecallSettings");
    expect(invocations[0]?.call.body).toEqual({ patch: { enabled: true } });
    expect(invocations.map((entry) => entry.call.capability)).not.toContain(
      "settings.enableRecall",
    );
  });

  it("refuses a recall path the whitelist does not carry", async () => {
    const { chain, invocations } = chainOf([]);

    // A word outside the panel's declaration table never reaches a dispatcher:
    // the hub's own help path is a tree spelling rather than a command, and
    // `reload` travels as its own reload intent on the panel bridge rather than
    // as a row of this channel's table. The vector-index words the table does
    // carry -- including the reset word the dispatcher answers -- are covered
    // where that dispatcher is tested.
    expect(await displayOf(chain, "recall embedding", "build")).toBeNull();
    expect(await displayOf(chain, "reload")).toBeNull();
    expect(invocations).toHaveLength(0);
  });

  it("carries a vector-index word through the panel channel to its own dispatcher", async () => {
    const { chain, invocations } = chainOf([
      {
        ok: true,
        completion: "answered",
        data: {
          success: true,
          status: {
            enabled: true,
            ready: false,
            egress: false,
            failure: null,
            settings: {
              backend: "builtin",
              model: "mock-embedding-v1",
              gpu: "auto",
              threads: 0,
              quantization: "int8",
            },
            space: null,
            calibration: null,
            build: null,
          },
        },
      },
    ]);

    const display = await displayOf(chain, "memory recall embedding status");

    expect(display).toMatchObject({ kind: "completed" });
    expect(invocations[0]?.call.capability).toBe("settings.getRecallStatus");
  });
});
