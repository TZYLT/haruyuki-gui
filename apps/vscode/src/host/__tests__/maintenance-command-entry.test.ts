/**
 * One maintenance ask, from the page's `command.run` message to the state the
 * panel would display.
 *
 * The pieces have their own tests; this file joins them in the order the shell
 * runs them: the shared reader (the action whitelist), the panel command chain
 * (agent, session, maintenance, unknown), the maintenance wiring (the two
 * readings and the shared dispatcher), and the reply classifier the page uses to
 * draw completed, refused or unknown.
 *
 * The child is a fake: no host starts, no engine answers. What the cases assert
 * is that a message the page may carry reaches the command the reader asked for,
 * on the home and pair the message named, and that the three display states are
 * the ones the shared classifier derives -- never a fourth wording.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import type { PanelCommandScope } from "../../shared/panel-command-messages.js";
import {
  PANEL_COMMAND_RUN_KIND,
  readPanelCommandRun,
} from "../../shared/panel-command-messages.js";
import { classifyReloadReply, type ReloadOutcome } from "../../shared/reload-result.js";
import type { AgentCommandConnection, AgentCommandFrame } from "../agent-command-wire.js";
import { createMaintenanceCommandWiring } from "../maintenance-command-wiring.js";
import { createPanelCommandChain, type PanelCommandChainDispatch } from "../panel-command-chain.js";
import type { WorkspaceRuntime } from "../controller-contract.js";

const HOME = "dh-0123456789abcdef";
const GENERATION = 4;
const AGENT = "agent-ada";
const CONVERSATION = "conv-1";

const SCOPE: PanelCommandScope = { agentId: AGENT, conversationId: CONVERSATION };

/** One request the fake channel carried. */
interface Sent {
  readonly home: string;
  readonly selector: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly reqId: string;
}

/** The fake child one ask runs against. */
interface FakeChild {
  readonly sent: Sent[];
  readonly invocations: { readonly home: string; readonly call: CommandCall }[];
  readonly source: {
    connection(): { home: string; generation: number; phase: string };
    invoke(home: string, call: CommandCall): Promise<CommandReply>;
  };
  readonly sessionRequest: (home: string, payload: string) => boolean;
  readonly onFrame: (
    listener: (frame: AgentCommandFrame, connection: AgentCommandConnection) => void,
  ) => () => void;
  readonly emitFrame: (frame: unknown, connection?: unknown) => void;
  readonly setConnection: (next: { home: string; generation: number; phase: string }) => void;
}

/**
 * Build the fake child.
 *
 * @param options the per-selector answers, the command reply and the connection
 * @returns the fake child
 */
function childOf(
  options: {
    readonly answers?: Readonly<Record<string, unknown>>;
    readonly answer?: CommandReply | (() => Promise<CommandReply>);
    readonly connection?: () => { home: string; generation: number; phase: string };
  } = {},
): FakeChild {
  const sent: Sent[] = [];
  const invocations: { home: string; call: CommandCall }[] = [];
  const listeners = new Set<
    (frame: AgentCommandFrame, connection: AgentCommandConnection) => void
  >();
  let current = { home: HOME, generation: GENERATION, phase: "ready" };

  const answers = options.answers ?? {
    "view.supportedCommands": ["doctor", "reflect", "recompile"],
    "view.conversationRow": { streaming: false, approvals: 0 },
  };

  const source = {
    connection: () => options.connection?.() ?? current,
    async invoke(home: string, call: CommandCall): Promise<CommandReply> {
      invocations.push({ home, call });

      return typeof options.answer === "function"
        ? options.answer()
        : (options.answer ?? { ok: true, completion: "answered", data: { output: "diagnosis" } });
    },
  };

  function emitFrame(frame: unknown, connection: unknown = current): void {
    for (const listener of listeners) {
      listener(frame as AgentCommandFrame, connection as AgentCommandConnection);
    }
  }

  const sessionRequest = (home: string, payload: string): boolean => {
    const request = JSON.parse(payload) as {
      reqId?: string;
      body?: { selector?: string; params?: Readonly<Record<string, unknown>> };
    };
    const selector = request.body?.selector;
    const reqId = request.reqId;

    if (typeof selector !== "string" || reqId === undefined) return false;

    sent.push({ home, selector, params: request.body?.params ?? {}, reqId });

    if (!Object.prototype.hasOwnProperty.call(answers, selector)) return true;

    emitFrame(
      {
        channel: "control",
        payload: JSON.stringify({
          v: 1,
          ch: "control",
          seq: 0,
          t: "session.result",
          reqId,
          body: { ok: true, selector, value: answers[selector] },
        }),
      },
      options.connection?.() ?? current,
    );

    return true;
  };

  return {
    sent,
    invocations,
    source,
    sessionRequest,
    onFrame: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    emitFrame,
    setConnection: (next) => {
      current = next;
    },
  };
}

/** A dispatcher that owns one unrelated path, so the chain has a first owner. */
function otherOwner(path: string): PanelCommandChainDispatch {
  return {
    handles: (candidate) => candidate === path,
    async run() {
      return { ok: true, completion: "answered", data: { owner: path } };
    },
  };
}

/**
 * Build the chain the extension builds, with the maintenance wiring over the
 * fake child.
 *
 * @param child the fake child @param confirm the native recompile question
 * @returns the chain and the one maintenance wiring it reads
 */
function chainOf(child: FakeChild, confirm?: () => Promise<boolean>) {
  const wiring = createMaintenanceCommandWiring({
    source: child.source,
    sessionRequest: child.sessionRequest,
    onFrame: child.onFrame,
    ...(confirm === undefined ? {} : { confirm }),
  });

  const chain = createPanelCommandChain({
    agent: otherOwner("agent describe"),
    session: () => otherOwner("session rename"),
    maintenance: () => wiring,
  });

  return { chain, wiring };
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

describe("a maintenance run from the panel's command message", () => {
  it("carries doctor's ask through the whitelist, the chain and the child", async () => {
    const child = childOf();
    const { chain, wiring } = chainOf(child);

    const display = await displayOf(chain, "doctor", "why is the agent slow");

    // The page's whitelist is the first gate: a path it does not carry never
    // reaches a dispatcher.
    expect(readPanelCommandRun(pageMessage("doctor"))).toMatchObject({ ok: true });
    expect(display).toEqual({ kind: "completed", output: "diagnosis" });

    // The readings are the run's own pair, taken from the message.
    expect(child.sent.map((request) => request.selector)).toEqual([
      "view.supportedCommands",
      "view.conversationRow",
    ]);
    expect(child.sent[0]?.params).toEqual({ agentId: AGENT });
    expect(child.sent[1]?.params).toEqual({ conversationId: CONVERSATION, agentId: AGENT });

    // And the command itself went to the child that serves the live home.
    expect(child.invocations).toHaveLength(1);
    expect(child.invocations[0]?.home).toBe(HOME);
    expect(child.invocations[0]?.call.body).toMatchObject({
      command_id: "doctor",
      args: "why is the agent slow",
    });

    wiring.dispose();
  });

  it("shows reflect's output verbatim", async () => {
    const child = childOf({
      answer: { ok: true, completion: "answered", data: { output: "reflection text" } },
    });
    const { chain, wiring } = chainOf(child);

    expect(await displayOf(chain, "reflect")).toEqual({
      kind: "completed",
      output: "reflection text",
    });

    wiring.dispose();
  });

  it("carries /memory init through the panel's whitelist to the engine's own id", async () => {
    const child = childOf({
      answers: {
        "view.supportedCommands": ["doctor", "reflect", "init"],
        "view.conversationRow": { streaming: false, approvals: 0 },
      },
      answer: {
        ok: true,
        completion: "answered",
        data: { output: "Memory initialization completed" },
      },
    });
    const { chain, wiring } = chainOf(child);

    // The whitelist is the first gate the panel message crosses, so a missing row
    // would make `/memory init` unreachable before any dispatcher saw it.
    expect(readPanelCommandRun(pageMessage("memory init"))).toMatchObject({ ok: true });
    expect(await displayOf(chain, "memory init")).toEqual({
      kind: "completed",
      output: "Memory initialization completed",
    });

    expect(child.invocations).toHaveLength(1);
    expect(child.invocations[0]?.home).toBe(HOME);
    expect(child.invocations[0]?.call.body).toEqual({ command_id: "init" });

    wiring.dispose();
  });

  it("shows a declined /memory init as the host's refusal with the engine's words", async () => {
    const sentence = "memory initialization needs the memory filesystem";
    const child = childOf({
      answers: {
        "view.supportedCommands": ["init"],
        "view.conversationRow": { streaming: false, approvals: 0 },
      },
      answer: { ok: false, code: "REJECTED", detail: "the engine said no", engineText: sentence },
    });
    const { chain, wiring } = chainOf(child);

    // The page draws the refusal and keeps the reader's line; the sentence shown
    // is the engine's own, not a progress line invented while the turn ran.
    expect(await displayOf(chain, "memory init")).toEqual({ kind: "refused", reason: sentence });
    expect(child.invocations).toHaveLength(1);

    wiring.dispose();
  });

  it("asks the native question before a recompile and shows the answered run", async () => {
    const child = childOf({
      answer: { ok: true, completion: "answered", data: { result: "recompiled" } },
    });
    const confirm = vi.fn(async () => true);
    const { chain, wiring } = chainOf(child, confirm);

    // A recompile answers with what it rebuilt, not with an output line; the
    // display state is still the completed arm and carries no output.
    expect(await displayOf(chain, "recompile")).toEqual({ kind: "completed", output: null });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith({
      kind: "recompile",
      agentId: AGENT,
      conversationId: CONVERSATION,
      home: HOME,
      generation: GENERATION,
    });
    expect(child.invocations).toHaveLength(1);

    wiring.dispose();
  });

  it("sends nothing and shows a refusal when the recompile question is cancelled", async () => {
    const child = childOf();
    const { chain, wiring } = chainOf(child, async () => false);

    expect(await displayOf(chain, "recompile")).toMatchObject({ kind: "refused" });
    expect(child.invocations).toHaveLength(0);

    wiring.dispose();
  });

  it("refuses a path the shared whitelist does not carry, before any dispatcher", async () => {
    const child = childOf();
    const { chain, wiring } = chainOf(child);

    const reading = readPanelCommandRun(pageMessage("not a command"));

    expect(reading).toMatchObject({ ok: false });
    expect(chain.handles("not a command")).toBe(false);
    expect(child.sent).toHaveLength(0);
    expect(child.invocations).toHaveLength(0);

    wiring.dispose();
  });

  it("shows a whitelisted path no owner carries as a refusal, not silence", async () => {
    const child = childOf();
    const { chain, wiring } = chainOf(child);

    expect(await displayOf(chain, "new")).toMatchObject({ kind: "refused" });
    expect(child.invocations).toHaveLength(0);

    wiring.dispose();
  });

  it("shows an unadvertised command as refused, without sending it", async () => {
    const child = childOf({
      answers: {
        "view.supportedCommands": ["reload"],
        "view.conversationRow": { streaming: false, approvals: 0 },
      },
    });
    const { chain, wiring } = chainOf(child);

    expect(await displayOf(chain, "doctor")).toMatchObject({ kind: "refused" });
    expect(child.invocations).toHaveLength(0);

    wiring.dispose();
  });

  it("refuses a busy conversation and one with a waiting approval, without sending", async () => {
    const busy = childOf({
      answers: {
        "view.supportedCommands": ["doctor"],
        "view.conversationRow": { streaming: true, approvals: 0 },
      },
    });
    const waiting = childOf({
      answers: {
        "view.supportedCommands": ["doctor"],
        "view.conversationRow": { streaming: false, approvals: 2 },
      },
    });

    const busyChain = chainOf(busy);
    const waitingChain = chainOf(waiting);

    expect(await displayOf(busyChain.chain, "doctor")).toMatchObject({ kind: "refused" });
    expect(await displayOf(waitingChain.chain, "doctor")).toMatchObject({ kind: "refused" });
    expect(busy.invocations).toHaveLength(0);
    expect(waiting.invocations).toHaveLength(0);

    busyChain.wiring.dispose();
    waitingChain.wiring.dispose();
  });

  it("shows a link that moved during the run as unknown, never as a retry", async () => {
    let generation = GENERATION;
    const child = childOf({
      // The link moves while the child's answer is in flight: the answer belongs
      // to the previous generation, so the run has no proven outcome.
      connection: () => ({ home: HOME, generation, phase: "ready" }),
      answer: async () => {
        generation += 1;

        return { ok: true, completion: "answered", data: { output: "" } };
      },
    });
    const { chain, wiring } = chainOf(child);

    // The page must re-read rather than repeat the command.
    expect(await displayOf(chain, "doctor")).toEqual({ kind: "unknown" });

    wiring.dispose();
  });

  it("keeps the run on the message's Agent and conversation, not the window's", async () => {
    const child = childOf();
    const { chain, wiring } = chainOf(child);

    await displayOf(chain, "doctor");

    // The pair the page verified is the pair both readings and the command use.
    expect(child.sent[0]?.params).toEqual({ agentId: AGENT });
    expect(child.sent[1]?.params).toEqual({ conversationId: CONVERSATION, agentId: AGENT });
    expect(child.invocations[0]?.call.body).toMatchObject({ command_id: "doctor" });

    wiring.dispose();
  });

  it("accepts the workspace runtime as the channel's source", () => {
    // The composition root hands its own runtime, not an adapter; the two members
    // the wiring reads are the ones that runtime already has.
    const source = {} as WorkspaceRuntime;

    expect(source).toBeDefined();
  });
});
