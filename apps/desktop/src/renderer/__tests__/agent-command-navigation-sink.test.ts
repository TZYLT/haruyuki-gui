import { beforeEach, describe, expect, it } from "vitest";

import {
  readAgentCommandNavigation,
  registerAgentCommandNavigation,
} from "../agent-command-navigation-sink.js";
import { buildPaneCommandTransports } from "../agent-command-pane-wiring.js";
import { AGENT_COMMAND_CHANNEL } from "../agent-command-transport-wiring.js";

const BINDING = {
  agentId: "agent-ada",
  conversationId: "default",
  home: "dh-0123456789abcdef",
  generation: 2,
} as const;

const ADA = { id: "agent-ada", name: "Ada", description: "writes tests" };

/** One recorded call over the page's bridge. */
interface Call {
  readonly channel: string;
  readonly payload: unknown;
}

/** @param calls the recorded calls @returns a bridge that answers a profile load */
function bridgeOf(calls: Call[]): { invoke(channel: string, payload?: unknown): Promise<unknown> } {
  return {
    invoke: async (channel, payload) => {
      calls.push({ channel, payload });

      return {
        ok: true,
        value: { agent: ADA, pinnedIds: [ADA.id] },
        directory: { agents: [ADA], pinnedIds: [ADA.id], droppedIds: [] },
      };
    },
  };
}

/** @param bridge the page's bridge @returns the pane's one command slot */
function commandsOf(bridge: { invoke(channel: string, payload?: unknown): Promise<unknown> }) {
  return buildPaneCommandTransports({
    session: undefined,
    bridge,
    ...BINDING,
    claim: () => "claim-1",
  });
}

beforeEach(() => {
  registerAgentCommandNavigation(null);
});

describe("agent command navigation sink", () => {
  it("offers no action before a window registers one", () => {
    expect(readAgentCommandNavigation()).toBeNull();
  });

  it("answers with the registered action and stops offering it after the disposer", () => {
    const seen: string[] = [];
    const dispose = registerAgentCommandNavigation((agentId) => {
      seen.push(agentId);

      return true;
    });

    const registered = readAgentCommandNavigation();

    expect(registered).not.toBeNull();
    expect(registered?.("agent-ada")).toBe(true);
    expect(seen).toEqual(["agent-ada"]);

    dispose();

    expect(readAgentCommandNavigation()).toBeNull();
  });

  it("keeps a newer registration when an older disposer runs late", () => {
    const disposeOld = registerAgentCommandNavigation(() => true);
    const newer = (): boolean => false;

    registerAgentCommandNavigation(newer);
    disposeOld();

    expect(readAgentCommandNavigation()).toBe(newer);
  });

  it("switches the window when a loaded profile names an agent", async () => {
    const calls: Call[] = [];
    const navigations: string[] = [];

    registerAgentCommandNavigation((agentId) => {
      navigations.push(agentId);

      return true;
    });

    const commands = commandsOf(bridgeOf(calls));

    await expect(commands?.run("agent profile", "load Work")).resolves.toEqual({
      kind: "completed",
      output: "Ada",
    });
    expect(navigations).toEqual(["agent-ada"]);
    expect(calls.map((call) => call.channel)).toEqual([AGENT_COMMAND_CHANNEL]);
  });

  it("stops calling the window's switch once the registration is removed", async () => {
    const calls: Call[] = [];
    const navigations: string[] = [];
    const dispose = registerAgentCommandNavigation((agentId) => {
      navigations.push(agentId);

      return true;
    });
    const commands = commandsOf(bridgeOf(calls));

    await commands?.run("agent profile", "load Work");
    dispose();
    calls.length = 0;

    await expect(commands?.run("agent profile", "load Work")).resolves.toEqual({
      kind: "completed",
      output: "Ada",
    });
    expect(navigations).toEqual(["agent-ada"]);
  });

  it("reports no switch when the window's read-back says it did not move", async () => {
    const calls: Call[] = [];

    registerAgentCommandNavigation(() => false);

    const commands = commandsOf(bridgeOf(calls));

    await expect(commands?.run("agent profile", "load Work")).resolves.toEqual({
      kind: "refused",
      reason: "the saved profile was located, but the window is still showing another agent.",
    });
  });
});
