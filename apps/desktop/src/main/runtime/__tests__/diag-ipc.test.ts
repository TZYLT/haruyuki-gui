/**
 * The renderer's one-way diagnostic route.
 *
 * Its whole value is that a fault inside the renderer leaves a line in the log a
 * support bundle collects, so the cases here are about what it refuses as much as
 * what it writes: an unbounded code or a free-form payload would let a page write
 * whatever it liked into the maintainer's log.
 */

import { describe, expect, it, vi } from "vitest";

import type { IpcMain } from "electron";

import { BRIDGE_CHANNEL_NAMES } from "../../../shared/bridge.js";
import { registerDiagIpc } from "../page-channels.js";

/** An IPC registry that keeps the handler it was given. */
function fakeIpc(): {
  readonly ipc: IpcMain;
  readonly handlerOf: (channel: string) => ((event: unknown, raw: unknown) => unknown) | undefined;
} {
  const handlers = new Map<string, (event: unknown, raw: unknown) => unknown>();

  return {
    ipc: {
      handle: (channel: string, handler: (event: unknown, raw: unknown) => unknown) => {
        handlers.set(channel, handler);
      },
      removeHandler: (channel: string) => {
        handlers.delete(channel);
      },
    } as unknown as IpcMain,
    handlerOf: (channel) => handlers.get(channel),
  };
}

describe("registerDiagIpc", () => {
  it("writes the code, prefixed, into the shell's log", () => {
    const { ipc, handlerOf } = fakeIpc();
    const log = vi.fn();

    registerDiagIpc({ ipc, log });
    handlerOf(BRIDGE_CHANNEL_NAMES.diagEvent)?.({}, { code: "content.refused", detail: { n: 1 } });

    expect(log).toHaveBeenCalledWith("renderer.content.refused", { n: 1 });
  });

  it("refuses a code that is missing, empty or too long", () => {
    const { ipc, handlerOf } = fakeIpc();
    const log = vi.fn();

    registerDiagIpc({ ipc, log });

    const registered = handlerOf(BRIDGE_CHANNEL_NAMES.diagEvent);

    expect(registered).toBeDefined();
    expect(registered?.({}, {})).toEqual({ ok: false });
    expect(registered?.({}, { code: "" })).toEqual({ ok: false });
    expect(registered?.({}, { code: "x".repeat(65) })).toEqual({ ok: false });
    expect(registered?.({}, "not an object")).toEqual({ ok: false });
    expect(log).not.toHaveBeenCalled();
  });

  it("keeps the listener when the log sink throws", () => {
    // The sink writes a file. A failing disk must not cost the page its listener,
    // because the next line may be the one that explains the failure.
    const { ipc, handlerOf } = fakeIpc();

    registerDiagIpc({
      ipc,
      log: () => {
        throw new Error("disk full");
      },
    });

    expect(() =>
      handlerOf(BRIDGE_CHANNEL_NAMES.diagEvent)?.({}, { code: "content.refused" }),
    ).not.toThrow();
  });

  it("releases the handler on dispose, and only once", () => {
    const { ipc, handlerOf } = fakeIpc();
    const dispose = registerDiagIpc({ ipc, log: vi.fn() });

    dispose();
    dispose();

    expect(handlerOf(BRIDGE_CHANNEL_NAMES.diagEvent)).toBeUndefined();
  });
});
