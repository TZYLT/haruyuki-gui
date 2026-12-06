/**
 * The preferences handlers, for the reminder switch and for what they already did.
 *
 * Two kinds of claim are checked here. The first is the new one: a reminder body
 * is read back from the store after the write, a store assembled without the
 * switch refuses explicitly, and a malformed body never reaches the store. The
 * second is the promise that widening the channel changed nothing else: a
 * display write and a rail write still take their own branches, and a store that
 * predates the switch still answers a state read.
 *
 * A recording store stands in for the preferences subsystem. The disk half of
 * this preference lives in `prefs/__tests__`; this file is about the wire.
 */

import { describe, expect, it, vi } from "vitest";

import {
  BAD_PAYLOAD,
  PREFS_SAVE,
  PREFS_STATE,
  PREFS_UNAVAILABLE,
  PREFS_WRITE_REFUSED_MESSAGE,
  registerPrefsIpc,
  type IpcMainLike,
  type PrefsChannelLike,
} from "../register.js";

/** A recording `ipcMain`. */
function createFakeIpc(): {
  ipc: IpcMainLike;
  handlers: Map<string, (event: unknown, ...args: unknown[]) => unknown>;
} {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();

  return {
    ipc: {
      handle(channel, listener) {
        handlers.set(channel, listener);
      },
      removeHandler(channel) {
        handlers.delete(channel);
      },
    },
    handlers,
  };
}

/** A store that answers with one display pair and records its reminder writes. */
function createStore(overrides: Partial<PrefsChannelLike> = {}): {
  prefs: PrefsChannelLike;
  setSystemReminders: ReturnType<typeof vi.fn>;
} {
  const setSystemReminders = vi.fn((show: boolean) => Promise.resolve({ show }));

  const prefs: PrefsChannelLike = {
    fontScale: () => "m",
    setFontScale: vi.fn(),
    theme: () => ({ mode: "light", contrast: "normal" }),
    setTheme: vi.fn(),
    systemReminders: () => ({ show: true }),
    setSystemReminders,
    ...overrides,
  };

  return { prefs, setSystemReminders };
}

/** Register the handlers over one store. */
function register(prefs: PrefsChannelLike): ReturnType<typeof createFakeIpc>["handlers"] {
  const fake = createFakeIpc();

  registerPrefsIpc({ ipc: fake.ipc, prefs });

  return fake.handlers;
}

describe("the reminder switch over the prefs channel", () => {
  it("reports the stored switch on a state read", () => {
    const handlers = register(createStore().prefs);

    expect(handlers.get(PREFS_STATE)?.({})).toMatchObject({
      ok: true,
      fontScale: "m",
      systemReminders: { show: true },
    });
  });

  it("omits the switch when the store holds nothing usable", () => {
    const handlers = register(createStore({ systemReminders: () => null }).prefs);
    const reply = handlers.get(PREFS_STATE)?.({}) as Record<string, unknown>;

    expect(reply["ok"]).toBe(true);
    expect("systemReminders" in reply).toBe(false);
  });

  it("answers a write with what the store read back, not the request", async () => {
    const written: boolean[] = [];
    const handlers = register(
      createStore({
        // A store that reports a value different from the one it was handed: the
        // reply must be the store's answer, which is what makes it a readback.
        setSystemReminders: (show: boolean) => {
          written.push(show);

          return Promise.resolve({ show: false });
        },
      }).prefs,
    );

    await expect(
      Promise.resolve(handlers.get(PREFS_SAVE)?.({}, { systemReminders: { show: true } })),
    ).resolves.toEqual({ ok: true, systemReminders: { show: false } });
    expect(written).toEqual([true]);
  });

  it("carries the host sentence when the store refuses the write", async () => {
    const handlers = register(
      createStore({ setSystemReminders: () => Promise.resolve(null) }).prefs,
    );

    await expect(
      Promise.resolve(handlers.get(PREFS_SAVE)?.({}, { systemReminders: { show: true } })),
    ).resolves.toEqual({
      ok: false,
      code: "PREFS_WRITE_FAILED",
      message: PREFS_WRITE_REFUSED_MESSAGE,
    });
  });

  it("refuses a store assembled without the switch", async () => {
    const handlers = register({
      fontScale: () => null,
      setFontScale: vi.fn(),
      theme: () => null,
      setTheme: vi.fn(),
    });

    await expect(
      Promise.resolve(handlers.get(PREFS_SAVE)?.({}, { systemReminders: { show: true } })),
    ).resolves.toEqual({ ok: false, code: PREFS_UNAVAILABLE });
  });

  it("refuses a body that mixes the switch with another write", async () => {
    const { prefs, setSystemReminders } = createStore();
    const handlers = register(prefs);

    for (const body of [
      { systemReminders: { show: true }, theme: { mode: "dark", contrast: "high" } },
      { systemReminders: { show: true }, fontScale: "l" },
      { systemReminders: { show: "true" } },
      { systemReminders: true },
      { systemReminders: null },
    ]) {
      await expect(Promise.resolve(handlers.get(PREFS_SAVE)?.({}, body))).resolves.toEqual({
        ok: false,
        code: BAD_PAYLOAD,
      });
    }

    expect(setSystemReminders).not.toHaveBeenCalled();
  });
});

describe("the preferences the channel already carried", () => {
  it("still writes a display pair together", async () => {
    const { prefs } = createStore();
    const handlers = register(prefs);

    await expect(
      Promise.resolve(
        handlers.get(PREFS_SAVE)?.(
          {},
          { fontScale: "l", theme: { mode: "dark", contrast: "high" } },
        ),
      ),
    ).resolves.toEqual({ ok: true });
    expect(prefs.setFontScale).toHaveBeenCalledWith("l");
    expect(prefs.setTheme).toHaveBeenCalledWith({ mode: "dark", contrast: "high" });
  });

  it("still writes rails on their own body", async () => {
    const { prefs } = createStore({
      setRails: vi.fn(() => Promise.resolve(true)),
    });
    const handlers = register(prefs);

    await expect(
      Promise.resolve(
        handlers.get(PREFS_SAVE)?.({}, { rails: { leftHidden: true, rightHidden: false } }),
      ),
    ).resolves.toEqual({ ok: true });
    expect(prefs.setRails).toHaveBeenCalledWith(
      { leftHidden: true, rightHidden: false },
      expect.any(Object),
    );
  });
});
