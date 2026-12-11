/**
 * The order the initial start publishes things in.
 *
 * On a first launch the window is already open when the engine finishes starting,
 * so the renderer's next status read is what carries the conversation pair. That
 * pair is resolved through the command path, which the composition root owns: if
 * the controller asks before the composition root has been given the host, the
 * command channel answers "unavailable" and the ready status settles on "no
 * conversation" for an engine that has one. The renderer then reports history as
 * unavailable for the rest of the session.
 *
 * Electron, startup verification and the engine start are faked here: the seam
 * under test is the publication order, not a spawned process.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { RUNTIME_STATUS_CHANNEL, type RuntimeIpcMain } from "../../../shared/runtime-channels.js";
import { startRuntimeShell } from "../runtime-boot.js";
import type { RuntimeShellDeps } from "../shell.js";

const fakes = vi.hoisted(() => ({
  /** A verified plan, as `prepareRuntime` would return it for the dev layout. */
  plan: {
    ok: true,
    source: "bundled",
    bundlePath: "D:/app/engine/haruyuki.js",
    watchdogPath: "D:/app/runtime/watchdog.cjs",
    engineVersion: "0.6.0",
    state: { stateVersion: 1, lastAppVersion: "0.1.0", lastVerifiedAt: "", lastResult: "ok" },
    treeChecked: true,
  },
}));

vi.mock("electron", () => ({
  app: { isPackaged: false, getPath: (name: string) => `D:/user-data/${name}` },
  dialog: {},
  shell: {},
}));

vi.mock("../startup.js", () => ({ prepareRuntime: async () => fakes.plan }));

vi.mock("../../supervision/engine-lifecycle.js", () => {
  /** The host the faked start produced; no member is read on the ready path. */
  const host = { pid: 1234 };

  return {
    startShellEngine: async (deps: { onHost: (host: unknown) => void }) => {
      deps.onHost(host);

      return { ok: true, host };
    },
  };
});

/** A window nothing is pushed to in these cases. */
const WINDOW = {
  isDestroyed: () => false,
  webContents: { isLoading: () => false, send: () => undefined, once: () => undefined },
};

/** An `answered` reply carrying one payload. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** The refusal the command channel gives while it has no engine. */
const UNAVAILABLE: CommandReply = { ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE" };

/** A fake `ipcMain` that keeps every handler by channel. */
function fakeIpc(): {
  ipc: RuntimeIpcMain;
  handlers: Map<string, (event?: unknown, request?: unknown) => Promise<unknown> | unknown>;
} {
  const handlers = new Map<
    string,
    (event?: unknown, request?: unknown) => Promise<unknown> | unknown
  >();

  return {
    handlers,
    ipc: {
      handle(channel, listener) {
        handlers.set(channel, listener);
      },
    },
  };
}

beforeAll(() => {
  // `process.resourcesPath` is Electron's, and it is empty under vitest. The layout
  // needs a path there even in dev mode, because it validates the facts it is given.
  Object.defineProperty(process, "resourcesPath", {
    value: "D:/app/resources",
    configurable: true,
  });
});

afterAll(() => {
  Reflect.deleteProperty(process, "resourcesPath");
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("the initial start's publication order", () => {
  it("gives the composition root the host before the pair is resolved", async () => {
    const { ipc, handlers } = fakeIpc();
    const order: string[] = [];
    /** Whether the composition root has had the host yet. */
    let announced = false;

    const deps: RuntimeShellDeps = {
      window: WINDOW as unknown as RuntimeShellDeps["window"],
      ipcMain: ipc as unknown as RuntimeShellDeps["ipcMain"],
      userData: "D:/user-data",
      appVersion: "0.1.0",
      appPath: "D:/app",
      here: "D:/app/dist/main",
      logsDir: "D:/logs",
      onLog: () => undefined,
      onCrash: () => undefined,
      quitSupervisor: null,
      onHost: () => {
        order.push("onHost");
        announced = true;
      },
      commands: async (call: CommandCall) => {
        order.push(call.capability);

        // Exactly what the real command service does before a host is published:
        // refuse the call, which would settle the pair on "no conversation".
        if (!announced) return UNAVAILABLE;

        if (call.capability === "agent.list") return answered({ agents: [{ id: "agent-a" }] });
        if (call.capability === "conversation.list") return answered({ conversations: [] });

        return UNAVAILABLE;
      },
    };

    await startRuntimeShell(deps);

    // The pair resolution is asynchronous, so wait for the question to be asked;
    // the assertions are about what happened before it was.
    await vi.waitFor(() => {
      expect(order).toEqual(["onHost", "agent.list", "conversation.list"]);
    });

    // The renderer's ready read gets the pair, not the failure of asking too early.
    const status = await handlers.get(RUNTIME_STATUS_CHANNEL)!();

    expect(status).toMatchObject({
      phase: "ready",
      source: "bundled",
      conversation: { agentId: "agent-a", conversationId: "default" },
    });
  });
});
