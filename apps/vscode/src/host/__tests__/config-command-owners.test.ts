/**
 * The `/config` owners the activation registers.
 *
 * The cases pin the composition the activation depends on: two owner entries in
 * the order the panel chain routes, all three configuration words reachable
 * through the chain, each answered by the dispatcher that owns it, and a teardown
 * the extension context's own subscription list carries.
 */

import { describe, expect, it } from "vitest";

import type { Settled } from "@haruyuki/ui";

import { createPanelCommandChain } from "../panel-command-chain.js";
import { createConfigCommandOwners } from "../config-command-owners.js";
import { RENDER_MATH_COMMAND_PATH } from "../render-math-command.js";
import type { SettingsCommandCaller } from "../settings-command-client.js";
import { SYSTEM_REMINDER_COMMAND_PATH } from "../system-reminder-command.js";

/** The live connection every request is filed under. */
const CONNECTION = { home: "home-a", generation: 2, phase: "connected" } as const;

/** The scope the chain verified for one panel. */
const SCOPE = { agentId: "agent-ada", conversationId: "conv-1" } as const;

/**
 * @param answer the value every settings call answers with
 * @returns a caller that records nothing and answers the same value
 */
function callerOf(answer: () => Settled<unknown>, requests: string[] = []): SettingsCommandCaller {
  return <T>(action: string): Promise<Settled<T>> => {
    requests.push(action);

    return Promise.resolve(answer() as unknown as Settled<T>);
  };
}

/**
 * Build the owners over a fake context and workspace.
 *
 * @param call the settings caller a test injects
 * @returns the owners and the context's subscription list
 */
function ownersOf(call: SettingsCommandCaller) {
  const subscriptions: { dispose(): void }[] = [];

  const owners = createConfigCommandOwners(
    {
      subscriptions: { push: (...items: { dispose(): void }[]) => subscriptions.push(...items) },
      globalState: {
        get: () => undefined,
        update: () => Promise.resolve(),
      },
    },
    {
      connection: () => CONNECTION,
      sessionRequest: () => true,
      onFrame: () => () => undefined,
    },
    undefined,
    { call },
  );

  return { owners, subscriptions };
}

describe("createConfigCommandOwners", () => {
  it("registers the display switches and the settings owner, in that order", () => {
    const { owners, subscriptions } = ownersOf(callerOf(() => ({ ok: true, value: [] })));

    expect(owners.map((entry) => entry.owner)).toEqual(["config", "settings"]);

    // The settings owner's teardown rides the extension context's own list.
    expect(subscriptions).toHaveLength(1);
    expect(typeof subscriptions[0]?.dispose).toBe("function");
  });

  it("routes every configuration word through the chain", async () => {
    const requests: string[] = [];
    const { owners } = ownersOf(callerOf(() => ({ ok: true, value: [] }), requests));
    const chain = createPanelCommandChain({ owners });

    expect(chain.handles("config mcp")).toBe(true);
    expect(chain.handles("config hooks")).toBe(true);
    expect(chain.handles(SYSTEM_REMINDER_COMMAND_PATH)).toBe(true);
    expect(chain.handles(RENDER_MATH_COMMAND_PATH)).toBe(true);

    const reply = await chain.run(SCOPE, "config mcp", "");

    expect(reply.ok).toBe(true);
    expect(requests).toEqual(["readMcpServers"]);
  });

  it("answers each display switch from the dispatcher that owns it", async () => {
    const requests: string[] = [];
    const { owners } = ownersOf(callerOf(() => ({ ok: true, value: [] }), requests));
    const chain = createPanelCommandChain({ owners });

    const reminder = await chain.run(SCOPE, SYSTEM_REMINDER_COMMAND_PATH, "status");
    const renderMath = await chain.run(SCOPE, RENDER_MATH_COMMAND_PATH, "status");

    expect(reminder.ok).toBe(true);
    expect(renderMath.ok).toBe(true);
    expect(requests).toHaveLength(0);
  });

  it("disposes the settings owner without throwing when nothing is pending", () => {
    const { owners } = ownersOf(callerOf(() => ({ ok: true, value: [] })));
    const settings = owners[1] as unknown as { dispose(): void };

    settings.dispose();
    settings.dispose();
  });
});
