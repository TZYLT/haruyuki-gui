import { describe, expect, it, vi } from "vitest";

import { APP_PING, FRAME_SUBMIT, LAYOUT_SAVE, TERMINAL_ACK } from "../channels.js";
import {
  BAD_PAYLOAD,
  LAYOUT_STATE,
  LAYOUT_UNAVAILABLE,
  PREFS_SAVE,
  PREFS_STATE,
  PREFS_UNAVAILABLE,
  registerBridgeIpc,
  registerPrefsIpc,
  type IpcMainLike,
  type PrefsChannelLike,
} from "../register.js";
import type { BridgeSessionHost } from "../types.js";
import type { PrefsSaveRequest } from "../../../shared/bridge.js";

/** A recording `ipcMain`. */
function createFakeIpc(): {
  ipc: IpcMainLike;
  handlers: Map<string, (event: unknown, ...args: unknown[]) => unknown>;
  removed: string[];
} {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const removed: string[] = [];

  const ipc: IpcMainLike = {
    handle(channel, listener) {
      handlers.set(channel, listener);
    },
    removeHandler(channel) {
      removed.push(channel);
      handlers.delete(channel);
    },
  };

  return { ipc, handlers, removed };
}

/** A host whose two channels are spies; the rest is inert. */
function createFakeHost(): BridgeSessionHost {
  return {
    send: vi.fn(),
    stats: {
      generation: 0,
      accepted: false,
      rejected: false,
      beforeAccept: 0,
      noSession: 0,
      closeFailures: 0,
    },
    attach: vi.fn(),
    detach: vi.fn(),
    submit: vi.fn(),
    ack: vi.fn(),
    dispose: vi.fn(),
  };
}

describe("registerBridgeIpc", () => {
  it("registers the five handlers once", () => {
    const { ipc, handlers } = createFakeIpc();
    const host = createFakeHost();

    registerBridgeIpc({ ipc, host });

    expect([...handlers.keys()].sort()).toEqual(
      [APP_PING, FRAME_SUBMIT, LAYOUT_SAVE, LAYOUT_STATE, TERMINAL_ACK].sort(),
    );
  });

  it("answers ping with ok", () => {
    const { ipc, handlers } = createFakeIpc();
    registerBridgeIpc({ ipc, host: createFakeHost() });

    expect(handlers.get(APP_PING)?.(null)).toEqual({ ok: true });
  });

  it("hands a submit payload to the host unchanged", () => {
    const { ipc, handlers } = createFakeIpc();
    const host = createFakeHost();
    registerBridgeIpc({ ipc, host });

    expect(handlers.get(FRAME_SUBMIT)?.(null, "{}")).toEqual({ ok: true });
    expect(host.submit).toHaveBeenCalledWith("{}");
  });

  it("refuses a non-string submit payload without calling the host", () => {
    const { ipc, handlers } = createFakeIpc();
    const host = createFakeHost();
    registerBridgeIpc({ ipc, host });

    expect(handlers.get(FRAME_SUBMIT)?.(null, 42)).toEqual({ ok: false, code: BAD_PAYLOAD });
    expect(host.submit).not.toHaveBeenCalled();
  });

  it("forwards an ack by terminal and byte count", () => {
    const { ipc, handlers } = createFakeIpc();
    const host = createFakeHost();
    registerBridgeIpc({ ipc, host });

    expect(handlers.get(TERMINAL_ACK)?.(null, { terminal_id: "t1", bytes: 8192 })).toEqual({
      ok: true,
    });
    expect(host.ack).toHaveBeenCalledWith("t1", 8192);
  });

  it("refuses malformed acks", () => {
    const { ipc, handlers } = createFakeIpc();
    const host = createFakeHost();
    registerBridgeIpc({ ipc, host });

    for (const payload of [
      null,
      {},
      { terminal_id: "", bytes: 1 },
      { terminal_id: "t", bytes: -1 },
    ]) {
      expect(handlers.get(TERMINAL_ACK)?.(null, payload)).toEqual({
        ok: false,
        code: BAD_PAYLOAD,
      });
    }

    expect(host.ack).not.toHaveBeenCalled();
  });

  it("refuses layout.save explicitly when C4 has not injected a handler", async () => {
    const { ipc, handlers } = createFakeIpc();
    registerBridgeIpc({ ipc, host: createFakeHost() });

    await expect(handlers.get(LAYOUT_SAVE)?.(null, {})).resolves.toEqual({
      ok: false,
      code: LAYOUT_UNAVAILABLE,
    });
  });

  it("uses the injected layout.save and turns a throw into a refusal", async () => {
    const { ipc, handlers } = createFakeIpc();
    const layoutSave = vi
      .fn()
      .mockResolvedValueOnce({ ok: true })
      .mockRejectedValueOnce(new Error("x"));
    registerBridgeIpc({ ipc, host: createFakeHost(), layoutSave });

    await expect(handlers.get(LAYOUT_SAVE)?.(null, { a: 1 })).resolves.toEqual({ ok: true });
    expect(layoutSave).toHaveBeenCalledWith({ a: 1 });

    await expect(handlers.get(LAYOUT_SAVE)?.(null, {})).resolves.toEqual({
      ok: false,
      code: "LAYOUT_SAVE_FAILED",
    });
  });

  it("removes every handler and is idempotent", () => {
    const { ipc, removed } = createFakeIpc();
    const dispose = registerBridgeIpc({ ipc, host: createFakeHost() });

    dispose();
    dispose();

    expect(removed.sort()).toEqual(
      [APP_PING, FRAME_SUBMIT, LAYOUT_SAVE, LAYOUT_STATE, TERMINAL_ACK].sort(),
    );
  });
});

describe("registerBridgeIpc control-frame hook", () => {
  it("stops a consumed frame from reaching the host, and answers ok", () => {
    const { ipc, handlers } = createFakeIpc();
    const host = createFakeHost();
    const payload = '{"t":"session.subscribe"}';
    const onControlFrame = vi.fn(() => true);

    registerBridgeIpc({ ipc, host, onControlFrame });

    expect(handlers.get(FRAME_SUBMIT)?.(null, payload)).toEqual({ ok: true });
    expect(onControlFrame).toHaveBeenCalledWith(payload);
    expect(host.submit).not.toHaveBeenCalled();
  });

  it("hands the raw payload over untouched and forwards an unconsumed frame", () => {
    const { ipc, handlers } = createFakeIpc();
    const host = createFakeHost();
    const payload = '{ "t" : "bridge.ready", "body":{"a":1} }';
    const onControlFrame = vi.fn(() => false);

    registerBridgeIpc({ ipc, host, onControlFrame });

    expect(handlers.get(FRAME_SUBMIT)?.(null, payload)).toEqual({ ok: true });
    // Byte for byte: no re-serialization happened on the way to the hook or out
    // of it, so the existing path sees exactly what the renderer sent.
    expect(onControlFrame).toHaveBeenCalledWith(payload);
    expect(host.submit).toHaveBeenCalledWith(payload);
  });

  it("leaves the submit path alone when no hook is injected", () => {
    const { ipc, handlers } = createFakeIpc();
    const host = createFakeHost();

    registerBridgeIpc({ ipc, host });

    expect(handlers.get(FRAME_SUBMIT)?.(null, "{}")).toEqual({ ok: true });
    expect(host.submit).toHaveBeenCalledWith("{}");
  });

  it("forwards the frame when the hook throws instead of failing the invoke", () => {
    const { ipc, handlers } = createFakeIpc();
    const host = createFakeHost();

    registerBridgeIpc({
      ipc,
      host,
      onControlFrame: () => {
        throw new Error("bad hook");
      },
    });

    expect(handlers.get(FRAME_SUBMIT)?.(null, "{}")).toEqual({ ok: true });
    expect(host.submit).toHaveBeenCalledWith("{}");
  });
});

describe("registerPrefsIpc", () => {
  /** A store surface with nothing stored; the tests override the half they need. */
  function emptyStore(): PrefsChannelLike {
    return { fontScale: () => null, setFontScale: vi.fn(), theme: () => null, setTheme: vi.fn() };
  }

  it("registers exactly the two preference channels", () => {
    const { ipc, handlers } = createFakeIpc();

    registerPrefsIpc({ ipc, prefs: emptyStore() });

    expect([...handlers.keys()].sort()).toEqual([PREFS_SAVE, PREFS_STATE].sort());
  });

  it("reports what is stored without inventing a default", () => {
    const { ipc, handlers } = createFakeIpc();

    registerPrefsIpc({ ipc, prefs: emptyStore() });

    // No field rather than `"m"` or `"light"`: the token layer owns the defaults,
    // and a second copy of them in the main process is the drift this shape avoids.
    expect(handlers.get(PREFS_STATE)?.(null)).toEqual({ ok: true });
  });

  it("reports the stored density", () => {
    const { ipc, handlers } = createFakeIpc();

    registerPrefsIpc({ ipc, prefs: { ...emptyStore(), fontScale: () => "l" } });

    expect(handlers.get(PREFS_STATE)?.(null)).toEqual({ ok: true, fontScale: "l" });
  });

  it("reports the stored theme pair", () => {
    const { ipc, handlers } = createFakeIpc();

    registerPrefsIpc({
      ipc,
      prefs: { ...emptyStore(), theme: () => ({ mode: "dark", contrast: "high" }) },
    });

    expect(handlers.get(PREFS_STATE)?.(null)).toEqual({
      ok: true,
      theme: { mode: "dark", contrast: "high" },
    });
  });

  it("reports the two axes together, because a reader applies them together", () => {
    const { ipc, handlers } = createFakeIpc();

    registerPrefsIpc({
      ipc,
      prefs: {
        ...emptyStore(),
        fontScale: () => "s",
        theme: () => ({ mode: "light", contrast: "high" }),
      },
    });

    expect(handlers.get(PREFS_STATE)?.(null)).toEqual({
      ok: true,
      fontScale: "s",
      theme: { mode: "light", contrast: "high" },
    });
  });

  it("stores the whole display state a write carried", () => {
    const { ipc, handlers } = createFakeIpc();
    const setFontScale = vi.fn();
    const setTheme = vi.fn();
    // The payload grew from one field to three: the density a write names is now
    // always accompanied by the theme combination the renderer is painting, so the
    // store cannot end up with a density from one moment and a mode from another.
    const request: PrefsSaveRequest = {
      fontScale: "s",
      theme: { mode: "dark", contrast: "normal" },
    };

    registerPrefsIpc({ ipc, prefs: { ...emptyStore(), setFontScale, setTheme } });

    expect(handlers.get(PREFS_SAVE)?.(null, request)).toEqual({ ok: true });
    expect(setFontScale).toHaveBeenCalledWith("s");
    expect(setTheme).toHaveBeenCalledWith({ mode: "dark", contrast: "normal" });
  });

  it("refuses a write that names no density, and stores nothing", () => {
    const { ipc, handlers } = createFakeIpc();
    const setFontScale = vi.fn();
    const setTheme = vi.fn();

    registerPrefsIpc({ ipc, prefs: { ...emptyStore(), setFontScale, setTheme } });

    for (const payload of [null, "", {}, { fontScale: "xl" }, { fontScale: true }]) {
      expect(handlers.get(PREFS_SAVE)?.(null, payload)).toEqual({
        ok: false,
        code: BAD_PAYLOAD,
      });
    }

    expect(setFontScale).not.toHaveBeenCalled();
    expect(setTheme).not.toHaveBeenCalled();
  });

  it("refuses a half-written display state instead of completing it with a guess", () => {
    const { ipc, handlers } = createFakeIpc();
    const setFontScale = vi.fn();
    const setTheme = vi.fn();

    registerPrefsIpc({ ipc, prefs: { ...emptyStore(), setFontScale, setTheme } });

    for (const payload of [
      // A density alone: the theme half is missing, so the file would keep an
      // older mode under a newer density.
      { fontScale: "l" },
      // A theme half with one axis missing, or with an axis this build has no rule
      // for. Both are the same refusal, because both would store a combination
      // nobody chose.
      { fontScale: "l", theme: { mode: "dark" } },
      { fontScale: "l", theme: { contrast: "high" } },
      { fontScale: "l", theme: { mode: "sepia", contrast: "high" } },
      { fontScale: "l", theme: "dark" },
    ]) {
      expect(handlers.get(PREFS_SAVE)?.(null, payload)).toEqual({
        ok: false,
        code: BAD_PAYLOAD,
      });
    }

    expect(setFontScale).not.toHaveBeenCalled();
    expect(setTheme).not.toHaveBeenCalled();
  });

  it("refuses both channels explicitly when the store is absent", () => {
    const { ipc, handlers } = createFakeIpc();

    registerPrefsIpc({ ipc, prefs: null });

    // An absent provider is a refusal, never a silent success: a renderer that
    // stored a value nothing persisted would believe the choice took effect.
    expect(handlers.get(PREFS_STATE)?.(null)).toEqual({ ok: false, code: PREFS_UNAVAILABLE });
    expect(
      handlers.get(PREFS_SAVE)?.(null, {
        fontScale: "l",
        theme: { mode: "light", contrast: "normal" },
      }),
    ).toEqual({
      ok: false,
      code: PREFS_UNAVAILABLE,
    });
  });

  it("removes every handler and is idempotent", () => {
    const { ipc, removed } = createFakeIpc();
    const dispose = registerPrefsIpc({ ipc, prefs: null });

    dispose();
    dispose();

    expect(removed.sort()).toEqual([PREFS_SAVE, PREFS_STATE].sort());
  });

  it("reads, saves, validates and notifies on themePreset", () => {
    const { ipc, handlers } = createFakeIpc();
    const setFontScale = vi.fn();
    const setTheme = vi.fn();
    const setThemePreset = vi.fn();
    const onThemeChange = vi.fn();

    registerPrefsIpc({
      ipc,
      prefs: {
        ...emptyStore(),
        themePreset: () => "warm",
        setFontScale,
        setTheme,
        setThemePreset,
      },
      onThemeChange,
    });

    expect(handlers.get(PREFS_STATE)?.(null)).toEqual({ ok: true, themePreset: "warm" });

    expect(
      handlers.get(PREFS_SAVE)?.(null, {
        fontScale: "m",
        theme: { mode: "dark", contrast: "normal" },
        themePreset: "snow",
      }),
    ).toEqual({ ok: true });
    expect(setThemePreset).toHaveBeenCalledWith("snow");
    expect(onThemeChange).toHaveBeenCalledWith({ mode: "dark", contrast: "normal" }, "snow");

    expect(
      handlers.get(PREFS_SAVE)?.(null, {
        fontScale: "m",
        theme: { mode: "dark", contrast: "normal" },
        themePreset: "invalid",
      }),
    ).toEqual({ ok: false, code: BAD_PAYLOAD });
  });
});
