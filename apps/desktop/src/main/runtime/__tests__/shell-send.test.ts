/**
 * The runtime's send entry: bind, publish the pair, then send.
 *
 * The controller is the only object the composition root can reach from the main
 * process, so it is the place the two calls have to be ordered. Three facts are
 * pinned here: the bind precedes the send, the bound pair reaches whoever feeds
 * the live content path, and every refusal comes back as a value with the
 * engine's own sentence still attached.
 *
 * The command path is a fake. What is under test is the ordering and the shape of
 * the answer, not the wire.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { RUNTIME_CHANGED_CHANNEL } from "../../../shared/runtime-channels.js";
import type { RuntimeConversation } from "../../../shared/runtime.js";
import { rememberShellConversation, type ConversationCommandInvoker } from "../conversation.js";
import type { RuntimeLayout } from "../layout.js";
import { RuntimeController, type RuntimeShellDeps } from "../shell.js";
import type { EngineHost } from "../../supervision/engine-host.js";

/** The layout the controller reads; nothing it publishes depends on these paths. */
const LAYOUT: RuntimeLayout = {
  mode: "dev",
  appRoot: "D:/app",
  resourcesRoot: "D:/app",
  engineDir: "D:/app/engine",
  bundlePath: "D:/app/engine/haruyuki.js",
  watchdogPath: "D:/app/runtime/watchdog.cjs",
  lockPath: "D:/app/runtime-lock.json",
  statePath: "D:/user-data/runtime-state.json",
  logsDir: "D:/logs",
};

/** An `answered` reply carrying one payload. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** The engine's answers: a bootstrapped runtime, then an accepted message. */
function commands(): ConversationCommandInvoker {
  return async (call: CommandCall) => {
    if (call.capability === "agent.list") return answered({ agents: [] });
    if (call.capability === "conversation.list") return answered({ conversations: [] });
    if (call.capability === "conversation.switch") {
      return answered({
        runtime: { agent_id: "agent-new", conversation_id: "default" },
        created: { agent: true, conversation: false },
      });
    }
    if (call.capability === "message.send") {
      return answered({ accepted: true, disposition: "started" });
    }

    return { ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE" };
  };
}

/** One message the main process put on a channel. */
interface SentMessage {
  readonly channel: string;
  readonly payload: unknown;
}

/** A window that records what the controller pushes instead of delivering it. */
class FakeWindow {
  readonly sent: SentMessage[] = [];
  readonly webContents = {
    isLoading: () => false,
    send: (channel: string, payload: unknown) => {
      this.sent.push({ channel, payload });
    },
    once: () => undefined,
  };

  isDestroyed(): boolean {
    return false;
  }
}

/** The window fact the shell deps carry, without importing Electron in the test. */
function asWindow(window: FakeWindow): RuntimeShellDeps["window"] {
  return window as unknown as RuntimeShellDeps["window"];
}

/** The deps a controller needs, with a fake window and the given command path. */
function depsFor(
  invoke: ConversationCommandInvoker,
  options: {
    readonly window?: FakeWindow;
    readonly onConversation?: (pair: RuntimeConversation) => void;
    readonly isAgentPending?: (agentId: string) => Promise<boolean>;
  } = {},
): RuntimeShellDeps {
  return {
    window: asWindow(options.window ?? new FakeWindow()),
    ipcMain: {} as unknown as RuntimeShellDeps["ipcMain"],
    userData: "D:/user-data",
    appVersion: "0.1.0",
    appPath: "D:/app",
    here: "D:/app/dist/main",
    logsDir: "D:/logs",
    onLog: () => undefined,
    onCrash: () => undefined,
    quitSupervisor: null,
    onHost: () => undefined,
    commands: invoke,
    ...(options.onConversation === undefined ? {} : { onConversation: options.onConversation }),
    ...(options.isAgentPending === undefined ? {} : { isAgentPending: options.isAgentPending }),
  };
}

/** The controller stores the host; no member is read on the ready path. */
function asHost(): EngineHost {
  return {} as unknown as EngineHost;
}

/** The capabilities a fake command path was asked for, in order. */
function asked(invoke: ReturnType<typeof vi.fn>): string[] {
  return invoke.mock.calls.map(([call]) => (call as CommandCall).capability);
}

describe("RuntimeController.send", () => {
  it("refuses to bind a created agent before its settings handoff completes", async () => {
    const invoke = vi.fn(commands());
    const controller = new RuntimeController(
      LAYOUT,
      depsFor(invoke, {
        isAgentPending: async (agentId) => agentId === "agent-new",
      }),
    );

    controller.ready(asHost());

    const result = await controller.send("hello", {
      agentId: "agent-new",
      conversationId: "default",
    });

    expect(result).toMatchObject({ ok: false, detail: expect.stringContaining("Settings") });
    expect(asked(invoke)).not.toContain("conversation.switch");
    expect(asked(invoke)).not.toContain("message.send");
  });

  it("binds a runtime before the message goes out, and publishes the pair", async () => {
    const published: RuntimeConversation[] = [];
    const invoke = vi.fn(commands());

    const controller = new RuntimeController(
      LAYOUT,
      depsFor(invoke, { onConversation: (pair) => published.push(pair) }),
    );

    controller.ready(asHost());

    await expect(controller.send("hello")).resolves.toEqual({
      ok: true,
      disposition: "started",
    });

    // The switch is what makes the send acceptable, so its place in the order is
    // the whole point of the two calls being in one method. The ready transition
    // asks its own two questions alongside, which is why only these two are read.
    const order = asked(invoke).filter(
      (capability) => capability === "conversation.switch" || capability === "message.send",
    );

    expect(order).toEqual(["conversation.switch", "message.send"]);
    expect(published).toEqual([{ agentId: "agent-new", conversationId: "default" }]);
  });

  it("binds selected conversations independently and leaves the primary unchanged", async () => {
    const invoke = vi.fn(async (call: CommandCall): Promise<CommandReply> => {
      if (call.capability === "agent.list") return answered({ agents: [{ id: "agent-a" }] });
      if (call.capability === "conversation.list") return answered({ conversations: [] });
      if (call.capability === "conversation.switch") return answered({ runtime: call.runtime });
      return answered({ accepted: true, disposition: "started" });
    });
    const controller = new RuntimeController(LAYOUT, depsFor(invoke));
    controller.ready(asHost());
    await controller.status();

    const first = { agentId: "agent-a", conversationId: "first" };
    const second = { agentId: "agent-a", conversationId: "second" };
    await expect(controller.send("Both panels", first)).resolves.toMatchObject({ ok: true });
    await expect(controller.send("A different conversation", second)).resolves.toMatchObject({
      ok: true,
    });
    await expect(controller.send("Reuse the first bind", first)).resolves.toMatchObject({
      ok: true,
    });

    const calls = invoke.mock.calls.map(([call]) => call);
    expect(
      calls.filter((call) => call.capability === "conversation.switch").map((call) => call.runtime),
    ).toEqual([
      { agent_id: "agent-a", conversation_id: "first" },
      { agent_id: "agent-a", conversation_id: "second" },
    ]);
    expect(
      calls.filter((call) => call.capability === "message.send").map((call) => call.runtime),
    ).toEqual([
      { agent_id: "agent-a", conversation_id: "first" },
      { agent_id: "agent-a", conversation_id: "second" },
      { agent_id: "agent-a", conversation_id: "first" },
    ]);
    await expect(controller.status()).resolves.toMatchObject({
      conversation: { agentId: "agent-a", conversationId: "default" },
    });
  });

  it("binds once for a second send in the same session", async () => {
    const invoke = vi.fn(commands());
    const controller = new RuntimeController(LAYOUT, depsFor(invoke));

    controller.ready(asHost());

    await controller.send("first");
    await controller.send("second");

    const switches = asked(invoke).filter((capability) => capability === "conversation.switch");

    expect(switches).toHaveLength(1);
  });

  it("publishes the pair on the ready status too", async () => {
    const controller = new RuntimeController(LAYOUT, depsFor(commands()));

    controller.ready(asHost());
    await controller.send("hello");

    // A window created after the first send paints its boot URL from the status
    // channel, so the pair has to travel there as well as to the live path. The
    // ready-time resolution asked while this home had no agent, and its "none"
    // answer must not overwrite the runtime the send then bound.
    await expect(controller.status()).resolves.toMatchObject({
      phase: "ready",
      conversation: { agentId: "agent-new", conversationId: "default" },
    });
  });

  it("returns a failed bind as a value instead of sending anyway", async () => {
    const invoke = vi.fn(async (call: CommandCall): Promise<CommandReply> => {
      if (call.capability === "conversation.switch") {
        return { ok: false, code: "REJECTED", engineText: "home is not writable" };
      }

      return answered({});
    });

    const controller = new RuntimeController(LAYOUT, depsFor(invoke));

    controller.ready(asHost());

    const result = await controller.send("hello");

    expect(result).toMatchObject({
      ok: false,
      code: "REJECTED",
      engineText: "home is not writable",
    });
    expect(asked(invoke)).not.toContain("message.send");
  });

  it("asks once more when the command channel is still dialling", async () => {
    let dialling = true;

    const invoke = vi.fn(async (call: CommandCall): Promise<CommandReply> => {
      if (dialling) {
        dialling = false;

        return { ok: false, code: "NOT_CONNECTED" };
      }

      return commands()(call);
    });

    const controller = new RuntimeController(LAYOUT, depsFor(invoke));

    controller.ready(asHost());

    // The channel opens asynchronously after the host is published, so the first
    // send of a session is the one call that can land before it does.
    await expect(controller.send("hello")).resolves.toMatchObject({ ok: true });
  });

  it("answers a send with no command path wired as a refusal", async () => {
    const { commands: _commands, ...withoutCommands } = depsFor(commands());
    const controller = new RuntimeController(LAYOUT, withoutCommands);

    controller.ready(asHost());

    await expect(controller.send("hello")).resolves.toMatchObject({
      ok: false,
      code: "COMMAND_CHANNEL_UNAVAILABLE",
    });
  });

  it("pushes the status a send changed, on the channel the window watches", async () => {
    const window = new FakeWindow();
    const controller = new RuntimeController(LAYOUT, depsFor(commands(), { window }));

    controller.ready(asHost());
    await controller.status();

    await controller.send("hello");

    // The window's watch stops on its first ready answer, and on a fresh home that
    // answer named no conversation. The first push is that settled `null`; the
    // second is the send's pair, and it is the only notice the page gets that the
    // send created one -- which keeps it off "history unavailable" without a reload.
    expect(window.sent.map((message) => message.channel)).toEqual([
      RUNTIME_CHANGED_CHANNEL,
      RUNTIME_CHANGED_CHANNEL,
    ]);
    expect(window.sent[0]?.payload).toMatchObject({ phase: "ready", conversation: null });

    const last = window.sent.at(-1);

    expect(last?.payload).toMatchObject({
      phase: "ready",
      conversation: { agentId: "agent-new", conversationId: "default" },
    });

    // Pushed and asked are one shape: the payload is the status the channel returns.
    await expect(controller.status()).resolves.toEqual(last?.payload);
  });

  it("keeps a non-default primary conversation id when sending to a newly created agent", async () => {
    const invoke = vi.fn(async (call: CommandCall): Promise<CommandReply> => {
      if (call.capability === "conversation.switch") {
        return answered({ runtime: call.runtime });
      }
      if (call.capability === "message.send") {
        return answered({ accepted: true, disposition: "started" });
      }

      return answered({});
    });
    const controller = new RuntimeController(LAYOUT, depsFor(invoke));
    const createdPair = { agentId: "agent-new", conversationId: "conv-1" };

    rememberShellConversation(createdPair);
    try {
      await expect(controller.send("hello first turn", createdPair)).resolves.toEqual({
        ok: true,
        disposition: "started",
      });
    } finally {
      rememberShellConversation(null);
    }

    const calls = invoke.mock.calls.map(([call]) => call as CommandCall);
    expect(
      calls.filter((call) => call.capability === "conversation.switch").map((call) => call.runtime),
    ).toEqual([{ agent_id: "agent-new", conversation_id: "conv-1" }]);
    expect(
      calls.filter((call) => call.capability === "message.send").map((call) => call.runtime),
    ).toEqual([{ agent_id: "agent-new", conversation_id: "conv-1" }]);
  });

  it("does not push a status while the runtime is not ready", async () => {
    const window = new FakeWindow();
    const controller = new RuntimeController(LAYOUT, depsFor(commands(), { window }));

    // A send can land before readiness; the pair it binds is real, but the status
    // it would push has no phase to describe and would tell the page the engine
    // went away. The poll is the one that announces readiness.
    await expect(controller.send("hello")).resolves.toMatchObject({ ok: true });

    expect(window.sent).toEqual([]);
  });
});
