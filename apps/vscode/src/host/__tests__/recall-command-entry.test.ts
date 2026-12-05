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
 * states are the ones the shared classifier derives.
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

/** The resolved settings a status reply carries. */
const SETTINGS = {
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

/** A successful status answer for an agent with nothing built. */
const STATUS: CommandReply = {
  ok: true,
  completion: "answered",
  data: {
    success: true,
    status: {
      enabled: false,
      ready: false,
      settings: SETTINGS,
      space: null,
      calibration: null,
      build: null,
      egress: false,
      failure: null,
    },
  },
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
  it("reaches the status read and draws its receipt", async () => {
    const { chain, invocations } = chainOf([STATUS]);
    const display = await displayOf(chain, "recall status");

    expect(invocations.map((entry) => entry.call.capability)).toEqual(["settings.getRecallStatus"]);

    expect(display).toMatchObject({ kind: "completed" });
    if (display?.kind !== "completed") throw new Error("the read was not completed");

    expect(display.output).toContain(`recall status for ${AGENT}/${CONVERSATION}`);
    expect(display.output).toContain("vector recall is off");
    expect(display.output).toContain("index space: none reported");
  });

  it("carries the memory spelling to the same action", async () => {
    const { chain, invocations } = chainOf([STATUS]);
    const display = await displayOf(chain, "memory recall status");

    expect(invocations).toHaveLength(1);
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

  it("refuses a recall path the whitelist does not carry", async () => {
    const { chain, invocations } = chainOf([]);

    expect(await displayOf(chain, "recall now")).toBeNull();
    expect(invocations).toHaveLength(0);
  });
});
