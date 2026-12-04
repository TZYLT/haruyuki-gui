import { describe, expect, it } from "vitest";

import type { ConversationCommandTransport } from "@haruyuki/ui";

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import { MOD_COMMAND_RUN_CHANNEL } from "../../shared/channels/mod-command.js";
import {
  appendModCommands,
  createWorkspaceModCommandWiring,
  type WorkspaceModCommandWiring,
} from "../workspace-mod-command-wiring.js";

const INSTANCE = "pane-1:mod-commands";
const PAIR = { agentId: "agent-a", conversationId: "conv-a" } as const;

const DECLARED = {
  id: "deploy",
  description: "Deploy the workspace",
  usage: "<environment>",
};

/** One call the fake preload bridge received. */
interface BridgeCall {
  readonly channel: string;
  readonly payload: unknown;
}

/**
 * A preload fake: it records every invoke and answers the run channel with the
 * scripted reply. Frame submissions are recorded but never answered, which is
 * what the real preload does for a subscription.
 */
function createBridge(reply: unknown = { ok: true, outcome: null }): {
  readonly calls: BridgeCall[];
  readonly invoke: (channel: string, payload?: unknown) => Promise<unknown>;
} {
  const calls: BridgeCall[] = [];

  return {
    calls,
    async invoke(channel, payload) {
      calls.push({ channel, payload });

      return channel === MOD_COMMAND_RUN_CHANNEL ? reply : undefined;
    },
  };
}

/** One `session.view` frame for this instance, as the main process sends it. */
function viewFrame(
  value: unknown,
  revision: number,
  instanceId = INSTANCE,
  selector = "view.modCommands",
): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: "session.view",
    body: { instanceId, selector, revision, value },
  });
}

/** The snapshot the selector answers for {@link PAIR}. */
function snapshot(connection = 4, commands: unknown[] = [DECLARED]): unknown {
  return {
    target: { agentId: PAIR.agentId, conversationId: PAIR.conversationId },
    connection,
    commands,
    blocked: [],
    repeated: [],
  };
}

/** Build the wiring over a fake bridge and follow {@link PAIR}. */
function setup(reply?: unknown): {
  readonly bridge: ReturnType<typeof createBridge>;
  readonly wiring: WorkspaceModCommandWiring;
} {
  const bridge = createBridge(reply);
  const wiring = createWorkspaceModCommandWiring({
    bridge,
    instanceId: INSTANCE,
  });

  wiring.watch(PAIR);

  return { bridge, wiring };
}

/** @param calls recorded bridge calls @param channel one channel @returns its payloads */
function payloads(calls: readonly BridgeCall[], channel: string): unknown[] {
  return calls.filter((call) => call.channel === channel).map((call) => call.payload);
}

describe("workspace mod command wiring", () => {
  it("projects the declarations the selector answers for the watched pair", () => {
    const { wiring } = setup();

    wiring.receive(viewFrame(snapshot(), 1));

    expect(wiring.runtimeWords()).toEqual([
      { id: "deploy", description: DECLARED.description, usage: DECLARED.usage },
    ]);
    expect(wiring.supports("deploy")).toBe(true);
    expect(wiring.supports("help")).toBe(false);
  });

  it("ignores a frame for another instance or another selector", () => {
    const { wiring } = setup();

    wiring.receive(viewFrame(snapshot(), 1, "another-pane:mod-commands"));
    wiring.receive(viewFrame(snapshot(), 1, INSTANCE, "view.context"));

    expect(wiring.runtimeWords()).toEqual([]);
  });

  it("notifies subscribers when a frame changes the declarations", () => {
    const { wiring } = setup();
    const readings: number[] = [];
    const off = wiring.subscribe(() => {
      readings.push(wiring.runtimeWords().length);
    });

    wiring.receive(viewFrame(snapshot(), 1));
    off();
    wiring.receive(viewFrame({ ...(snapshot() as object), commands: [] }, 2));

    expect(readings).toEqual([1]);
  });

  it("subscribes the watched pair and drops it when the pane stops watching", () => {
    const { bridge, wiring } = setup();

    const subscribe = payloads(bridge.calls, BRIDGE_CHANNEL_NAMES.frameSubmit)[0];
    const frame = JSON.parse(String(subscribe)) as {
      t: string;
      body: { instanceId: string; selector: string; params: Record<string, string> };
    };

    expect(frame.t).toBe("session.subscribe");
    expect(frame.body.instanceId).toBe(INSTANCE);
    expect(frame.body.selector).toBe("view.modCommands");
    expect(frame.body.params).toEqual(PAIR);

    wiring.watch(null);

    const frames = payloads(bridge.calls, BRIDGE_CHANNEL_NAMES.frameSubmit).map(
      (payload) => JSON.parse(String(payload)) as { t: string },
    );

    expect(frames.map((entry) => entry.t)).toEqual(["session.subscribe", "session.unsubscribe"]);
  });

  it("treats the first connection identity as a mount, not a reconnect", () => {
    const { bridge, wiring } = setup();

    wiring.reconnect("engine-1");
    wiring.reconnect("engine-1");

    expect(payloads(bridge.calls, BRIDGE_CHANNEL_NAMES.frameSubmit)).toHaveLength(1);
  });

  it("drops the projection and re-subscribes when the connection identity changes", () => {
    const { bridge, wiring } = setup();

    wiring.receive(viewFrame(snapshot(), 1));
    wiring.reconnect("engine-1");
    wiring.reconnect("engine-2");

    expect(wiring.runtimeWords()).toEqual([]);

    const frames = payloads(bridge.calls, BRIDGE_CHANNEL_NAMES.frameSubmit).map(
      (payload) => JSON.parse(String(payload)) as { t: string },
    );

    expect(frames.map((entry) => entry.t)).toEqual([
      "session.subscribe",
      "session.unsubscribe",
      "session.subscribe",
    ]);
  });

  it("runs the declaration it holds, with the pane claim and the pair", async () => {
    const { bridge, wiring } = setup({
      ok: true,
      outcome: {
        state: "completed",
        commandId: "deploy",
        requestId: "req-7",
        output: "deployed",
        settlement: "receipt",
        declaration: "unchanged",
      },
      claim: "held",
    });

    wiring.receive(viewFrame(snapshot(), 1));

    const result = await wiring.run("deploy", "staging", () => "token-9");

    expect(result).toEqual({ kind: "completed", output: "deployed" });

    const sent = payloads(bridge.calls, MOD_COMMAND_RUN_CHANNEL)[0] as Record<string, unknown>;

    expect(sent).toEqual({
      token: "token-9",
      agentId: PAIR.agentId,
      conversationId: PAIR.conversationId,
      connection: 4,
      declaration: DECLARED,
      args: "staging",
    });
  });

  it("presents no claim rather than inventing one", async () => {
    const { bridge, wiring } = setup({
      ok: false,
      code: "NOT_CLAIMED",
      detail: "this sender does not hold a verified claim",
    });

    wiring.receive(viewFrame(snapshot(), 1));

    const result = await wiring.run("deploy", "", () => null);

    // The surface's own rule answers this before any IPC: an empty token is not a
    // claim, so the run is refused locally and nothing is sent.
    expect(result.kind).toBe("refused");
    expect(payloads(bridge.calls, MOD_COMMAND_RUN_CHANNEL)).toHaveLength(0);
  });

  it("shows the runtime's own words on a refusal, then the host's sentence", async () => {
    const engineWords = setup({
      ok: true,
      outcome: {
        state: "refused",
        commandId: "deploy",
        code: "ENGINE_REFUSED",
        detail: "the runtime refused this command.",
        engineText: "no such environment",
        keepInput: true,
      },
      claim: "held",
    });

    engineWords.wiring.receive(viewFrame(snapshot(), 1));

    await expect(engineWords.wiring.run("deploy", "", () => "token")).resolves.toEqual({
      kind: "refused",
      reason: "no such environment",
    });

    const hostWords = setup({
      ok: false,
      code: "NOT_CLAIMED",
      detail: "the claim moved while the request was out",
    });

    hostWords.wiring.receive(viewFrame(snapshot(), 1));

    await expect(hostWords.wiring.run("deploy", "", () => "token")).resolves.toEqual({
      kind: "refused",
      reason: "the claim moved while the request was out",
    });
  });

  it("keeps an unknown outcome unknown", async () => {
    const { wiring } = setup({
      ok: true,
      outcome: {
        state: "unknown",
        commandId: "deploy",
        code: "NO_RECEIPT",
        detail: "the request may have been delivered",
        keepInput: true,
      },
      claim: "held",
    });

    wiring.receive(viewFrame(snapshot(), 1));

    await expect(wiring.run("deploy", "", () => "token")).resolves.toEqual({ kind: "unknown" });
  });

  it("refuses a word the current view does not declare without a round trip", async () => {
    const { bridge, wiring } = setup();

    const result = await wiring.run("deploy", "", () => "token");

    expect(result.kind).toBe("refused");
    expect(payloads(bridge.calls, MOD_COMMAND_RUN_CHANNEL)).toHaveLength(0);
  });
});

describe("appendModCommands", () => {
  const base: ConversationCommandTransport = {
    scopeKey: "base",
    supports: (path) => path === "reload",
    run: async () => ({ kind: "completed", output: "reloaded" }),
  };

  it("returns the base transport when there is no wiring", () => {
    expect(appendModCommands(base, null, () => null)).toBe(base);
  });

  it("returns the base transport when the view declares nothing", () => {
    const { wiring } = setup();

    expect(appendModCommands(base, wiring, () => null)).toBe(base);
  });

  it("advertises the declared words beside the base's and routes each back", async () => {
    const { wiring } = setup({
      ok: true,
      outcome: {
        state: "completed",
        commandId: "deploy",
        requestId: "req-1",
        output: "done",
        settlement: "receipt",
        declaration: "unchanged",
      },
      claim: "held",
    });

    wiring.receive(viewFrame(snapshot(), 1));

    const merged = appendModCommands(base, wiring, () => "token");

    expect(merged?.scopeKey).toBe("base");
    expect(merged?.runtimeWords?.map((word) => word.id)).toEqual(["deploy"]);
    expect(merged?.supports("reload")).toBe(true);
    expect(merged?.supports("deploy")).toBe(true);
    expect(merged?.supports("help")).toBe(false);

    await expect(merged?.run("reload", "")).resolves.toEqual({
      kind: "completed",
      output: "reloaded",
    });
    await expect(merged?.run("deploy", "")).resolves.toEqual({
      kind: "completed",
      output: "done",
    });
  });

  it("builds a transport when the base had none", () => {
    const { wiring } = setup();

    wiring.receive(viewFrame(snapshot(), 1));

    const merged = appendModCommands(undefined, wiring, () => null);

    expect(merged?.scopeKey).toBe("mod-commands");
    expect(merged?.supports("deploy")).toBe(true);
  });
});
