/**
 * The desktop preference's semantics: default, boot value, readback, refusal and
 * staleness.
 *
 * Nothing here mounts React or Electron. The module is a small state machine over
 * an injected port, so a case hands it a fake host that answers on cue -- which is
 * the only way to test "what the window shows while a write is still travelling"
 * without racing a real file write.
 *
 * What each group protects, and therefore what turns red when it is removed:
 *
 * - the default -- painting `render` from the requested value instead of the
 *   read-back makes the third and fourth groups fail;
 * - the boot value -- a stored choice that the first frame ignores fails the
 *   second group, which is the flash a reload would show;
 * - the refusal path -- a refused write that still flips the switch fails the
 *   fifth group, and a missing sentence fails its alert assertion;
 * - the sequence guard -- deleting it makes the last group's late read flip the
 *   window back to a value the reader already left.
 */

import { describe, expect, it, vi } from "vitest";

import { DEFAULT_RENDER_MATH } from "@haruyuki/ui";

import {
  createPrefsRenderMathPort,
  createRenderMathPreference,
  RENDER_MATH_SAVE_FAILED,
  type RenderMathPreferencePort,
} from "../render-math-preference.js";
import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";

/** One answer a fake host will give, and the promise a case can settle. */
interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

/**
 * Build one promise a test settles by hand.
 *
 * @returns the promise and its resolver
 */
function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });

  return { promise, resolve };
}

/**
 * Build a port that answers with the given values, in order.
 *
 * @param reads the read answers
 * @param writes the write answers
 * @returns the port
 */
function portFrom(
  reads: readonly unknown[],
  writes: readonly unknown[] = [],
): RenderMathPreferencePort {
  const readQueued = [...reads];
  const writeQueued = [...writes];

  return {
    read: vi.fn((): Promise<unknown> =>
      Promise.resolve(readQueued.length === 0 ? undefined : readQueued.shift()),
    ),
    write: vi.fn((): Promise<unknown> =>
      Promise.resolve(writeQueued.length === 0 ? undefined : writeQueued.shift()),
    ),
  };
}

describe("the default", () => {
  it("is on before the host has answered, as the page layer states", () => {
    expect(DEFAULT_RENDER_MATH).toBe(true);

    const preference = createRenderMathPreference({ port: portFrom([]) });

    expect(preference.render).toBe(true);
    expect(preference.failure).toBeNull();
  });

  it("is marked as not the reader's choice until a read states one", async () => {
    const preference = createRenderMathPreference({ port: portFrom([]) });

    expect(preference.known).toBe(false);

    await preference.open();

    // The read answered nothing usable, which is not an answer.
    expect(preference.known).toBe(false);
  });

  it("is marked as a stated value once a read answers", async () => {
    const preference = createRenderMathPreference({
      port: portFrom([{ ok: true, render: true }]),
    });

    await preference.open();

    // The value did not change -- on either way -- but it is now a fact rather
    // than a default, so the explanation has to stop.
    expect(preference.render).toBe(true);
    expect(preference.known).toBe(true);
  });

  it("republishes when a read confirms the default", async () => {
    const preference = createRenderMathPreference({
      port: portFrom([{ ok: true, render: true }]),
    });
    const listener = vi.fn();

    preference.subscribe(listener);

    await preference.open();

    expect(listener).toHaveBeenCalledTimes(1);
    expect(preference.snapshot()).toEqual({ render: true, failure: null });
  });
});

describe("the boot value", () => {
  it("is the first frame when the URL carried a stored choice", () => {
    // The main process read the file before the window loaded, so the first paint
    // is the reader's choice; a window that painted the default first and then
    // corrected itself would flash a setting nobody holds.
    const preference = createRenderMathPreference({ port: portFrom([]), initial: false });

    expect(preference.render).toBe(false);
    expect(preference.known).toBe(true);
  });

  it("is confirmed rather than replaced by a matching read", async () => {
    const preference = createRenderMathPreference({
      port: portFrom([{ ok: true, render: false }]),
      initial: false,
    });
    const listener = vi.fn();

    preference.subscribe(listener);

    await preference.open();

    expect(preference.render).toBe(false);
    expect(preference.known).toBe(true);
    // Nothing moved and nothing new was stated, so there is nothing to redraw.
    expect(listener).not.toHaveBeenCalled();
  });

  it("is corrected by a read that states another value", async () => {
    const preference = createRenderMathPreference({
      port: portFrom([{ ok: true, render: true }]),
      initial: false,
    });

    await preference.open();

    // The URL can be stale -- a direct load, a second window, another profile --
    // so the channel stays the source and the parameter only the first paint.
    expect(preference.render).toBe(true);
    expect(preference.known).toBe(true);
  });

  it("treats `null` as no stored choice rather than as the default stated", () => {
    const preference = createRenderMathPreference({ port: portFrom([]), initial: null });

    expect(preference.render).toBe(DEFAULT_RENDER_MATH);
    expect(preference.known).toBe(false);
  });
});

describe("reading at page open", () => {
  it("adopts the value the host reports", async () => {
    const preference = createRenderMathPreference({
      port: portFrom([{ ok: true, render: false }]),
    });
    const listener = vi.fn();

    preference.subscribe(listener);

    await preference.open();

    expect(preference.render).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("keeps the default when the answer states nothing usable", async () => {
    for (const reply of [{ ok: false }, { ok: true }, { ok: true, render: "yes" }, null, 7]) {
      const preference = createRenderMathPreference({ port: portFrom([reply]) });

      await preference.open();

      expect(preference.render).toBe(true);
      expect(preference.failure).toBeNull();
    }
  });

  it("keeps the default when the transport rejects", async () => {
    const log = vi.fn();
    const port: RenderMathPreferencePort = {
      read: () => Promise.reject(new Error("no channel")),
      write: () => Promise.resolve(undefined),
    };
    const preference = createRenderMathPreference({ port, log });

    await preference.open();

    expect(preference.render).toBe(true);
    expect(log).toHaveBeenCalledWith("RENDER_MATH_PREFERENCE_FAILED", "no channel");
  });
});

describe("toggling", () => {
  it("paints what the host read back, not the requested value", async () => {
    const preference = createRenderMathPreference({
      port: portFrom([{ ok: true, render: true }], [{ ok: true }]),
    });

    // Asked for `false`; the host answers the readback with `true`, which is the
    // value the page must show.
    const settled = await preference.set(false);

    expect(settled).toBe(true);
    expect(preference.render).toBe(true);
    expect(preference.failure).toBeNull();
  });

  it("adopts the read-back value on a successful write", async () => {
    const write = vi.fn((_render: boolean): Promise<unknown> => Promise.resolve({ ok: true }));
    const preference = createRenderMathPreference({
      port: {
        read: () => Promise.resolve({ ok: true, render: false }),
        write,
      },
    });

    expect(await preference.set(false)).toBe(false);
    expect(preference.render).toBe(false);
    expect(write).toHaveBeenCalledWith(false);
  });

  it("keeps the previous state and the host's own sentence on a refusal", async () => {
    const preference = createRenderMathPreference({
      port: portFrom(
        [{ ok: true, render: true }],
        [{ ok: false, message: "The preferences file is read-only." }],
      ),
    });

    await preference.open();

    expect(await preference.set(false)).toBe(true);
    expect(preference.render).toBe(true);
    expect(preference.failure).toBe("The preferences file is read-only.");
  });

  it("falls back to its own sentence when a refusal carries none", async () => {
    const preference = createRenderMathPreference({
      port: portFrom([], [{ ok: false }]),
    });

    await preference.set(true);

    expect(preference.render).toBe(true);
    expect(preference.failure).toBe(RENDER_MATH_SAVE_FAILED);
  });

  it("treats a rejected write as a refusal", async () => {
    const port: RenderMathPreferencePort = {
      read: () => Promise.resolve(undefined),
      write: () => Promise.reject(new Error("PREFS_UNAVAILABLE")),
    };
    const preference = createRenderMathPreference({ port });

    await preference.set(true);

    expect(preference.render).toBe(true);
    expect(preference.failure).toBe(RENDER_MATH_SAVE_FAILED);
  });

  it("keeps the previous state when the write landed but cannot be read back", async () => {
    const preference = createRenderMathPreference({
      port: portFrom([{ ok: true, render: true }], [{ ok: true }]),
    });

    // The write said yes; the read after it states nothing. The page must not
    // claim a change it cannot see anywhere.
    await preference.open();

    expect(await preference.set(false)).toBe(true);
    expect(preference.render).toBe(true);
    expect(preference.failure).toBe(RENDER_MATH_SAVE_FAILED);
  });

  it("retires the failure sentence when a later attempt starts", async () => {
    const preference = createRenderMathPreference({
      port: portFrom(
        [
          { ok: true, render: true },
          { ok: true, render: true },
        ],
        [{ ok: false }, { ok: true }],
      ),
    });

    await preference.open();
    await preference.set(false);

    expect(preference.failure).toBe(RENDER_MATH_SAVE_FAILED);

    await preference.set(true);

    expect(preference.failure).toBeNull();
    expect(preference.render).toBe(true);
  });
});

describe("staleness", () => {
  it("drops a read that started before a change the host confirmed", async () => {
    const opening = deferred<unknown>();
    const port: RenderMathPreferencePort = {
      read: vi
        .fn()
        .mockImplementationOnce(() => opening.promise)
        .mockImplementationOnce(() => Promise.resolve({ ok: true, render: false })),
      write: vi.fn(() => Promise.resolve({ ok: true })),
    };
    const preference = createRenderMathPreference({ port });

    const opened = preference.open();

    await preference.set(false);

    expect(preference.render).toBe(false);

    // The page-open read answers late with the value another window still held.
    // It belongs to a state that was already replaced, so it must not flip the
    // page.
    opening.resolve({ ok: true, render: true });
    await opened;

    expect(preference.render).toBe(false);
  });

  it("drops a late answer after the window is disposed", async () => {
    const answer = deferred<unknown>();
    const port: RenderMathPreferencePort = {
      read: () => answer.promise,
      write: () => Promise.resolve(undefined),
    };
    const preference = createRenderMathPreference({ port });
    const opened = preference.open();

    preference.dispose();
    answer.resolve({ ok: true, render: false });
    await opened;

    expect(preference.render).toBe(true);
  });
});

describe("subscription", () => {
  it("stops reporting after the listener leaves", async () => {
    const preference = createRenderMathPreference({
      port: portFrom([{ ok: true, render: false }]),
    });
    const listener = vi.fn();
    const unsubscribe = preference.subscribe(listener);

    unsubscribe();
    unsubscribe();

    await preference.open();

    expect(listener).not.toHaveBeenCalled();
  });
});

describe("the drawn snapshot", () => {
  it("stays the same object until a fact changes", async () => {
    const preference = createRenderMathPreference({
      port: portFrom([{ ok: true, render: false }], [{ ok: false }]),
    });

    const before = preference.snapshot();

    expect(preference.snapshot()).toBe(before);

    await preference.open();

    const shown = preference.snapshot();

    expect(shown).not.toBe(before);
    expect(shown).toEqual({ render: false, failure: null });
    expect(preference.snapshot()).toBe(shown);

    await preference.set(true);

    const failed = preference.snapshot();

    expect(failed).not.toBe(shown);
    expect(failed).toEqual({ render: false, failure: RENDER_MATH_SAVE_FAILED });
  });
});

/** A fake bridge whose two preference channels are answered by a case. */
interface RecordingBridge {
  readonly calls: { readonly channel: string; readonly payload: unknown }[];
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/**
 * Build a bridge that answers the prefs pair and records every call.
 *
 * @param answers the two channel answers
 * @returns the bridge, with its calls inspectable
 */
function fakeBridge(answers: {
  readonly state: () => unknown;
  readonly save: (payload: unknown) => unknown;
}): RecordingBridge {
  const calls: { channel: string; payload: unknown }[] = [];

  return {
    calls,
    invoke(channel: string, payload?: unknown): Promise<unknown> {
      calls.push({ channel, payload });

      if (channel === BRIDGE_CHANNEL_NAMES.prefsSave) {
        return Promise.resolve(answers.save(payload));
      }

      if (channel === BRIDGE_CHANNEL_NAMES.prefsState) {
        return Promise.resolve(answers.state());
      }

      return Promise.resolve({ ok: false });
    },
  };
}

describe("the preferences channel port", () => {
  it("reads the stored switch out of the state reply", async () => {
    const bridge = fakeBridge({
      state: () => ({ ok: true, renderMath: { render: false } }),
      save: () => ({ ok: true }),
    });
    const preference = createRenderMathPreference({
      port: createPrefsRenderMathPort(bridge),
    });

    await preference.open();

    expect(preference.render).toBe(false);
    expect(bridge.calls).toEqual([
      { channel: BRIDGE_CHANNEL_NAMES.prefsState, payload: undefined },
    ]);
  });

  it("writes the switch and paints the value the state channel reads back", async () => {
    // The save succeeds, but the store the state channel reports still holds
    // `true`. The page must show the store, not the request.
    const bridge = fakeBridge({
      state: () => ({ ok: true, renderMath: { render: true } }),
      save: () => ({ ok: true, renderMath: { render: false } }),
    });
    const preference = createRenderMathPreference({
      port: createPrefsRenderMathPort(bridge),
    });

    expect(await preference.set(false)).toBe(true);
    expect(bridge.calls).toEqual([
      {
        channel: BRIDGE_CHANNEL_NAMES.prefsSave,
        payload: { renderMath: { render: false } },
      },
      { channel: BRIDGE_CHANNEL_NAMES.prefsState, payload: undefined },
    ]);
    expect(preference.render).toBe(true);
    expect(preference.failure).toBeNull();
  });

  it("carries the host's sentence back from a refused write", async () => {
    const bridge = fakeBridge({
      state: () => ({ ok: true, renderMath: { render: true } }),
      save: () => ({
        ok: false,
        code: "PREFS_WRITE_FAILED",
        message: "Your formula setting could not be saved.",
      }),
    });
    const preference = createRenderMathPreference({
      port: createPrefsRenderMathPort(bridge),
    });

    await preference.set(false);

    expect(preference.render).toBe(true);
    expect(preference.failure).toBe("Your formula setting could not be saved.");
  });

  it("treats a reply that states no stored switch as a refusal", async () => {
    const bridge = fakeBridge({
      state: () => ({ ok: true }),
      save: () => ({ ok: true }),
    });
    const preference = createRenderMathPreference({
      port: createPrefsRenderMathPort(bridge),
    });

    await preference.set(false);

    expect(preference.render).toBe(true);
    expect(preference.failure).toBe(RENDER_MATH_SAVE_FAILED);
  });
});
