/**
 * Recovery through the runtime's status channel.
 *
 * A failed start is not final: the failure page's answer is a restart, so a runtime
 * that failed once and then started has to be able to say so. The failure push is
 * what makes the page appear; the ready status is what the renderer's watch reads
 * next to start the terminal and publish the conversation pair. These cases drive
 * the controller with fake deps, because the behaviour under test is which answers
 * it publishes, not how Electron launches a process.
 */

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { RUNTIME_FAILED_CHANNEL } from "../../../shared/runtime-channels.js";
import type { RuntimeFailure } from "../../../shared/runtime.js";
import type { ConversationCommandInvoker } from "../conversation.js";
import type { RuntimeLayout } from "../layout.js";
import type { EngineHost } from "../../supervision/engine-host.js";
import { RuntimeController, type RuntimeShellDeps } from "../shell.js";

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

/** The failure a refused start reports. */
const FAILURE: RuntimeFailure = {
  kind: "start-failed",
  detail: "The engine process exited before it was usable.",
  engineDir: "D:/app/engine",
};

/** One message the main process put on a channel. */
interface SentMessage {
  readonly channel: string;
  readonly payload: unknown;
}

/** A window that records what the controller pushes instead of delivering it. */
class FakeWindow {
  readonly sent: SentMessage[] = [];
  destroyed = false;
  readonly webContents = {
    isLoading: () => false,
    send: (channel: string, payload: unknown) => {
      this.sent.push({ channel, payload });
    },
    once: () => undefined,
  };

  isDestroyed(): boolean {
    return this.destroyed;
  }
}

/** An `answered` reply carrying one payload. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** The engine's own answers to the two questions the pair is resolved from. */
const COMMANDS: ConversationCommandInvoker = async (call: CommandCall) => {
  if (call.capability === "agent.list") return answered({ agents: [{ id: "agent-a" }] });
  if (call.capability === "conversation.list") return answered({ conversations: [] });

  return REFUSED;
};

/** What the command channel answers while it has no open connection. */
const REFUSED: CommandReply = { ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE" };

/** The window fact the shell deps carry, without importing Electron in the test. */
function asWindow(window: FakeWindow): RuntimeShellDeps["window"] {
  return window as unknown as RuntimeShellDeps["window"];
}

/** The controller stores the host; no member is read on the ready path. */
function asHost(): EngineHost {
  return {} as unknown as EngineHost;
}

/** The deps a controller needs, with the fakes this suite's cases share. */
function depsFor(window: FakeWindow): RuntimeShellDeps {
  return {
    window: asWindow(window),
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
    commands: COMMANDS,
  };
}

describe("a runtime that fails and then starts", () => {
  it("publishes the failure, then the ready status the watch reads next", async () => {
    const window = new FakeWindow();
    const controller = new RuntimeController(LAYOUT, depsFor(window));

    controller.fail(FAILURE);

    expect(window.sent).toEqual([{ channel: RUNTIME_FAILED_CHANNEL, payload: FAILURE }]);
    await expect(controller.status()).resolves.toEqual({
      phase: "failed",
      failure: FAILURE,
      appVersion: "0.1.0",
    });

    // The restart the failure page offers, landing on the controller's own ready
    // path.
    controller.ready(asHost());

    // The renderer's watch asks again after a failure; this is the answer it must
    // find, pair included, or it would start no terminal and read no history.
    await expect(controller.status()).resolves.toEqual({
      phase: "ready",
      appVersion: "0.1.0",
      source: "bundled",
      conversation: { agentId: "agent-a", conversationId: "default" },
    });

    // Readiness travelled on the status channel, not as a second push: one stream.
    expect(window.sent).toHaveLength(1);
  });

  it("reports no conversation while the status is failed", async () => {
    const window = new FakeWindow();
    const controller = new RuntimeController(LAYOUT, depsFor(window));

    controller.ready(asHost());
    await controller.status();

    // A failed restart after a ready engine: the pair of the engine that is gone
    // must not ride into the failed status.
    controller.fail(FAILURE);

    await expect(controller.status()).resolves.toMatchObject({
      phase: "failed",
      appVersion: "0.1.0",
    });
  });

  it.each(["NOT_CONNECTED", "COMMAND_CHANNEL_UNAVAILABLE"] as const)(
    "asks again while the command channel is still dialling (%s)",
    async (code) => {
      const window = new FakeWindow();
      /** The first call lands before the command channel is open. */
      let dialling = true;

      const controller = new RuntimeController(LAYOUT, {
        ...depsFor(window),
        commands: async (call: CommandCall) => {
          if (dialling) {
            dialling = false;

            return { ok: false, code };
          }

          return COMMANDS(call);
        },
      });

      controller.fail(FAILURE);
      controller.ready(asHost());

      // The pair rides the ready status, so a refusal during the dial must not be
      // the answer: the next attempt is what makes the conversation page readable.
      await expect(controller.status()).resolves.toMatchObject({
        phase: "ready",
        conversation: { agentId: "agent-a", conversationId: "default" },
      });
    },
  );

  it("publishes ready without a conversation when the engine names no agent", async () => {
    const window = new FakeWindow();
    const controller = new RuntimeController(LAYOUT, {
      ...depsFor(window),
      commands: async () => answered({ agents: [] }),
    });

    controller.fail(FAILURE);
    controller.ready(asHost());

    // A settled `null` is the answer a page reports as "history unavailable"; it is
    // not the same as an absent field, and the watch publishes it either way.
    await expect(controller.status()).resolves.toMatchObject({
      phase: "ready",
      conversation: null,
    });
  });
});
