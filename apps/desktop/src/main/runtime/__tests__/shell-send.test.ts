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

import type { RuntimeConversation } from "../../../shared/runtime.js";
import type { ConversationCommandInvoker } from "../conversation.js";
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

/** The deps a controller needs, with a fake window and the given command path. */
function depsFor(
  invoke: ConversationCommandInvoker,
  onConversation?: (pair: RuntimeConversation) => void,
): RuntimeShellDeps {
  return {
    window: {} as unknown as RuntimeShellDeps["window"],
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
    ...(onConversation === undefined ? {} : { onConversation }),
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
  it("binds a runtime before the message goes out, and publishes the pair", async () => {
    const published: RuntimeConversation[] = [];
    const invoke = vi.fn(commands());

    const controller = new RuntimeController(
      LAYOUT,
      depsFor(invoke, (pair) => published.push(pair)),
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
});
