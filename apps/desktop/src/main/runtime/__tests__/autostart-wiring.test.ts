/**
 * The autostart composition: the route over a lazily built host.
 *
 * The host factory is injected, so no case reaches Electron, `schtasks` or a
 * machine. What is asserted is the laziness (no host is built until a page asks)
 * and the one-host-per-process rule, plus the fact that a failed build is not
 * remembered.
 */

import { describe, expect, it, vi } from "vitest";

import {
  AUTOSTART_RUN_CHANNEL,
  decodeAutostartRunReply,
} from "../../../shared/channels/autostart.js";
import type { AutostartHost, AutostartView } from "../../supervision/autostart-host.js";
import type { AutostartIpcMain } from "../autostart-ipc.js";
import { registerAutostartWiring } from "../autostart-wiring.js";

/** A recording `ipcMain` holding one handler. */
class FakeIpc implements AutostartIpcMain {
  readonly handlers = new Map<string, (event: unknown, payload?: unknown) => unknown>();
  readonly removed: string[] = [];

  handle(channel: string, listener: (event: unknown, payload?: unknown) => unknown): void {
    this.handlers.set(channel, listener);
  }

  removeHandler(channel: string): void {
    this.removed.push(channel);
    this.handlers.delete(channel);
  }

  invoke(payload?: unknown): unknown {
    const handler = this.handlers.get(AUTOSTART_RUN_CHANNEL);

    if (handler === undefined) throw new Error(`no handler for ${AUTOSTART_RUN_CHANNEL}`);

    return handler({}, payload);
  }
}

/** A host built by a factory in these cases. */
function fakeHost(): AutostartHost {
  return {
    readAutostartState: vi.fn(async (): Promise<AutostartView> => ({
      enabled: true,
      home: "C:\\home",
      supported: true,
    })),
    setAutostart: vi.fn(async (enabled: boolean): Promise<AutostartView> => ({
      enabled,
      home: "C:\\home",
      supported: true,
    })),
  };
}

describe("registerAutostartWiring", () => {
  it("mounts the route without building a host", () => {
    const ipc = new FakeIpc();
    const hostFactory = vi.fn(async () => fakeHost());

    registerAutostartWiring(ipc, { hostFactory });

    expect([...ipc.handlers.keys()]).toEqual([AUTOSTART_RUN_CHANNEL]);
    expect(hostFactory).not.toHaveBeenCalled();
  });

  it("builds one host on the first request and reuses it", async () => {
    const ipc = new FakeIpc();
    const host = fakeHost();
    const hostFactory = vi.fn(async () => host);

    registerAutostartWiring(ipc, { hostFactory });

    const read = decodeAutostartRunReply(await ipc.invoke({ operation: "read" }));

    expect(read?.ok).toBe(true);
    expect(hostFactory).toHaveBeenCalledTimes(1);

    await ipc.invoke({ operation: "set", enabled: false });

    expect(hostFactory).toHaveBeenCalledTimes(1);
    expect(host.readAutostartState).toHaveBeenCalledTimes(1);
    expect(host.setAutostart).toHaveBeenCalledWith(false);
  });

  it("forwards a supported reading the page can draw", async () => {
    const ipc = new FakeIpc();

    registerAutostartWiring(ipc, { hostFactory: async () => fakeHost() });

    expect(await ipc.invoke({ operation: "read" })).toEqual({
      ok: true,
      operation: "read",
      reading: { enabled: true, home: "C:\\home", supported: true },
    });
  });

  it("removes the route on dispose, and nothing twice", () => {
    const ipc = new FakeIpc();
    const dispose = registerAutostartWiring(ipc, {
      hostFactory: async () => fakeHost(),
      timeoutMs: 5,
    });

    dispose();
    dispose();

    expect(ipc.removed).toEqual([AUTOSTART_RUN_CHANNEL]);
  });

  it("quotes a factory that could not build the host, then retries", async () => {
    const ipc = new FakeIpc();
    const host = fakeHost();
    const hostFactory = vi
      .fn<() => Promise<AutostartHost>>()
      .mockRejectedValueOnce(new Error("Electron was not available"))
      .mockResolvedValue(host);

    registerAutostartWiring(ipc, { hostFactory });

    expect(await ipc.invoke({ operation: "read" })).toEqual({
      ok: false,
      code: "refused",
      detail: "Electron was not available",
    });

    const retry = decodeAutostartRunReply(await ipc.invoke({ operation: "read" }));

    expect(retry?.ok).toBe(true);
    expect(hostFactory).toHaveBeenCalledTimes(2);
  });

  it("answers a host-call budget the caller shortened", async () => {
    const ipc = new FakeIpc();
    const stuck: AutostartHost = {
      readAutostartState: () => new Promise<AutostartView>(() => undefined),
      setAutostart: () => new Promise<AutostartView>(() => undefined),
    };

    registerAutostartWiring(ipc, { hostFactory: async () => stuck, timeoutMs: 5 });

    expect(await ipc.invoke({ operation: "read" })).toEqual({
      ok: false,
      code: "timeout",
      detail: expect.stringContaining("5 ms"),
    });
  });
});
