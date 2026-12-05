/**
 * The composition root's own claim: that its teardown chain reaches the session.
 *
 * `lifecycle.test.ts` proves the mechanism (a `dispose()` runs the injected hook
 * once). This file proves the wiring: that `createShellServices` actually
 * installs the session's disposer on it, and that the subscription the renderer
 * opened is gone after the shell's one teardown call.
 *
 * The claim needs the real `createShellServices` rather than a hand-assembled
 * pair, because the bug it guards against is precisely a missing line in the
 * assembly -- a session built, returned, and never released.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { EngineState } from "@haruyuki/core";
import type { Frame } from "@haruyuki/protocol";
import type { IpcMain } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";

// The composed graph reads Electron directly, and the memory route's lifecycle
// ports take the backup root from the application profile. A real main process
// is not the subject here, so this test stands in for the module: `getPath`
// answers with a fixed path (nothing is written), and the members the graph
// imports at load time answer inertly. Hoisted because `vi.mock` runs before the
// file's own bindings exist.
const electronDouble = vi.hoisted(() => ({
  app: {
    isPackaged: false,
    getVersion: () => "0.0.0-test",
    getAppPath: () => "D:/app",
    getPath: (name: string) => `D:/user-data/${name}`,
  },
  BrowserWindow: class {
    static getAllWindows(): readonly unknown[] {
      return [];
    }
  },
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] as string[] }),
    showSaveDialog: async () => ({ canceled: true }),
    showMessageBox: async () => ({ response: 0 }),
  },
  ipcMain: {
    handle: () => undefined,
    removeHandler: () => undefined,
    on: () => undefined,
    removeListener: () => undefined,
  },
  Menu: {
    buildFromTemplate: () => ({}),
    setApplicationMenu: () => undefined,
  },
  safeStorage: { isEncryptionAvailable: () => false },
  shell: { openExternal: async () => undefined, openPath: async () => "" },
}));

vi.mock("electron", () => ({ ...electronDouble, default: electronDouble }));

import { createShellServices } from "../services.js";
import type { EngineHost } from "../supervision/engine-host.js";
import type { BridgeWiring } from "../bridge/wire.js";
import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import { CONTEXT_PENDING_CHANNEL } from "../../shared/channels/context-pending.js";

const created: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "w18-services-"));

  created.push(dir);

  return dir;
}

afterEach(async () => {
  while (created.length > 0) {
    const dir = created.pop();

    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
});

/** An `ipcMain` that records the handlers it is given and the ones removed. */
function createFakeIpc(): IpcMain & { readonly handlers: Map<string, unknown> } {
  const handlers = new Map<string, unknown>();

  return {
    handlers,
    handle(channel: string, listener: unknown): void {
      handlers.set(channel, listener);
    },
    removeHandler(channel: string): void {
      handlers.delete(channel);
    },
  } as unknown as IpcMain & { readonly handlers: Map<string, unknown> };
}

/** A `BridgeWiring` stand-in; the sink records and the hook is a spy. */
function createFakeHost(): { host: BridgeWiring; frames: Frame[]; hooks: unknown[] } {
  const frames: Frame[] = [];
  const hooks: unknown[] = [];

  const host = {
    send: (frame: Frame): void => {
      frames.push(frame);
    },
    setControlFrameHook: (hook: ((payload: string) => boolean) | null): void => {
      hooks.push(hook);
    },
    attachWindow: (): void => undefined,
    bootParams: (): Record<string, string> => ({}),
    dispose: (): void => undefined,
  } as unknown as BridgeWiring;

  return { host, frames, hooks };
}

/**
 * A host shaped like the one the supervision layer hands over.
 *
 * The engine is the only member this path reads, and it reads two: the endpoint
 * (absent, so the pool reports the channel unavailable instead of dialing) and the
 * lifecycle subscription.
 */
function createFakeEngineHost(): EngineHost & { emitState(state: EngineState): void } {
  const listeners = new Set<(state: EngineState) => void>();

  return {
    engine: {
      endpoint: null,
      onState: (callback: (state: EngineState) => void) => {
        listeners.add(callback);

        return () => {
          listeners.delete(callback);
        };
      },
    },
    emitState(state: EngineState) {
      for (const listener of [...listeners]) listener(state);
    },
    pid: 1,
    bundlePath: "/bundle",
    watchdog: "unknown",
    markerPath: "/marker",
    tokenFile: "/token",
    startedAt: "0",
    restartWithSpec: () => Promise.resolve({ ok: false, reason: "start-failed" }),
  } as unknown as EngineHost & { emitState(state: EngineState): void };
}

const SUBSCRIBE = JSON.stringify({
  v: 1,
  ch: "control",
  seq: 0,
  t: "session.subscribe",
  body: { instanceId: "tab-1", selector: "entity.agents", params: {} },
  reqId: "req-1",
});

describe("createShellServices", () => {
  it("hands the session's consume hook to the bridge and releases it on dispose", async () => {
    const userData = await tempDir();
    const { host, hooks, frames } = createFakeHost();

    const services = await createShellServices({
      userData,
      ipc: createFakeIpc(),
      host,
      log: () => undefined,
    });

    // The bridge was pointed at this session, and at a live function rather than
    // a snapshot of one: the hook it holds must dispatch into the store.
    expect(hooks).toHaveLength(1);
    expect(hooks[0]).toBe(services.session.onControlFrame);

    expect(services.session.onControlFrame(SUBSCRIBE)).toBe(true);
    expect(frames.filter((frame) => frame.t === "session.view")).toHaveLength(1);

    // The effect is the assertion, not a spy on the method: the assembly passes
    // the function itself, so a spy installed afterwards would replace a property
    // the lifecycle no longer reads. A disposed session refuses the next frame
    // and pushes nothing, which is what "released" means here.
    services.command.dispose();

    expect(services.session.onControlFrame(SUBSCRIBE)).toBe(false);
    expect(frames.filter((frame) => frame.t === "session.view")).toHaveLength(1);
  });

  it("removes the context-window and pending-report channels on teardown", async () => {
    const userData = await tempDir();
    const { host } = createFakeHost();
    const ipc = createFakeIpc();

    const services = await createShellServices({
      userData,
      ipc,
      host,
      log: () => undefined,
    });

    // Both registrars answer a disposer, and the shell's one teardown call is the
    // only place that can run them: a handler left installed after teardown would
    // answer on a channel whose dependencies are gone.
    expect(ipc.handlers.has(BRIDGE_CHANNEL_NAMES.contextLimit)).toBe(true);
    expect(ipc.handlers.has(CONTEXT_PENDING_CHANNEL)).toBe(true);

    services.command.dispose();

    expect(ipc.handlers.has(BRIDGE_CHANNEL_NAMES.contextLimit)).toBe(false);
    expect(ipc.handlers.has(CONTEXT_PENDING_CHANNEL)).toBe(false);
  });

  it("re-primes the open panes when a new engine host begins", async () => {
    const userData = await tempDir();
    const { host } = createFakeHost();

    const services = await createShellServices({
      userData,
      ipc: createFakeIpc(),
      host,
      log: () => undefined,
    });

    // A verified claim needs a live engine, which this file does not have: the
    // registry's verifier asks `conversation.list` through the command service, and
    // with no endpoint the pool answers `COMMAND_CHANNEL_UNAVAILABLE`. What can be
    // proven here is the boundary itself -- that the real lifecycle callback crosses
    // into the registry and then into the session -- so the registry's answer is
    // supplied and the two calls are observed. Nothing else about `onHostBegin` is
    // replaced: the body that runs is `services.ts`'s own.
    const pairs = vi
      .spyOn(services.bindings, "pairs")
      .mockReturnValue([{ agentId: "agent-a", conversationId: "conv-1" }]);
    const primed = vi.spyOn(services.session, "reprime");

    try {
      services.command.onHost(createFakeEngineHost());

      expect(pairs).toHaveBeenCalledTimes(1);
      expect(primed).toHaveBeenCalledWith([{ agentId: "agent-a", conversationId: "conv-1" }]);

      // A second host is a second boundary: the next engine has published nothing
      // yet, so the panes that are still open are asked for again.
      services.command.onHost(createFakeEngineHost());

      expect(pairs).toHaveBeenCalledTimes(2);
      expect(primed).toHaveBeenCalledTimes(2);
    } finally {
      services.command.dispose();
    }
  });

  it("re-primes the open panes when the engine becomes usable again", async () => {
    const userData = await tempDir();
    const { host } = createFakeHost();

    const services = await createShellServices({
      userData,
      ipc: createFakeIpc(),
      host,
      log: () => undefined,
    });

    // The same two observations as above, for the signal a host handover does not
    // produce: a runtime that went away and came back inside the same host. The
    // state is emitted by the engine facade the real service subscribed to, so the
    // path from here to the composition root's own callback is production code.
    const pairs = vi
      .spyOn(services.bindings, "pairs")
      .mockReturnValue([{ agentId: "agent-a", conversationId: "conv-1" }]);
    const primed = vi.spyOn(services.session, "reprime");
    const engine = createFakeEngineHost();

    try {
      services.command.onHost(engine);

      // The handover itself already asks once.
      expect(pairs).toHaveBeenCalledTimes(1);

      // Then the runtime comes back inside the same host: no new window, no new
      // claim, no new host -- only this transition.
      engine.emitState("ready");

      expect(pairs).toHaveBeenCalledTimes(2);
      expect(primed).toHaveBeenCalledTimes(2);
      expect(primed).toHaveBeenLastCalledWith([{ agentId: "agent-a", conversationId: "conv-1" }]);
    } finally {
      services.command.dispose();
    }
  });

  it("survives a teardown with nothing subscribed", async () => {
    const userData = await tempDir();
    const { host } = createFakeHost();

    const services = await createShellServices({
      userData,
      ipc: createFakeIpc(),
      host,
      log: () => undefined,
    });

    expect(() => services.command.dispose()).not.toThrow();
  });
});
