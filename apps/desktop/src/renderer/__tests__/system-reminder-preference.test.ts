/**
 * The desktop preference's semantics: default, readback, refusal and staleness.
 *
 * Nothing here mounts React or Electron. The module is a small state machine
 * over an injected port, so a case hands it a fake host that answers on cue --
 * which is the only way to test "what the window shows while a write is still
 * travelling" without racing a real file write.
 *
 * What each group protects, and therefore what turns red when it is removed:
 *
 * - the default -- painting `show` from the requested value instead of the
 *   read-back makes the third and fourth groups fail;
 * - the refusal path -- a refused write that still flips the switch fails the
 *   fifth group, and a missing sentence fails its alert assertion;
 * - the sequence guard -- deleting it makes the last group's late read flip the
 *   window back to a value the reader already left.
 */

import { describe, expect, it, vi } from "vitest";

import {
  createPrefsSystemReminderPort,
  createSystemReminderPreference,
  DEFAULT_SHOW_SYSTEM_REMINDERS,
  SYSTEM_REMINDER_SAVE_FAILED,
  type SystemReminderPreferencePort,
} from "../system-reminder-preference.js";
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

/** A port whose two calls are scripted per case. */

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
): SystemReminderPreferencePort {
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
  it("is off before the host has answered", () => {
    expect(DEFAULT_SHOW_SYSTEM_REMINDERS).toBe(false);

    const preference = createSystemReminderPreference({ port: portFrom([]) });

    expect(preference.show).toBe(false);
    expect(preference.failure).toBeNull();
  });

  it("is marked as not the reader's choice until a read states one", async () => {
    // The surface has to be able to say "off by default" instead of drawing an
    // off switch that reads as a stored setting, so the handle reports whether
    // the value it draws was ever stated by the host.
    const preference = createSystemReminderPreference({ port: portFrom([]) });

    expect(preference.known).toBe(false);

    await preference.open();

    // The read answered nothing usable, which is not an answer.
    expect(preference.known).toBe(false);
  });

  it("is marked as a stated value once a read answers", async () => {
    const preference = createSystemReminderPreference({
      port: portFrom([{ ok: true, show: false }]),
    });

    await preference.open();

    // The value did not change -- off either way -- but it is now a fact rather
    // than a default, so the explanation has to stop.
    expect(preference.show).toBe(false);
    expect(preference.known).toBe(true);
  });

  it("republishes when a read confirms the default", async () => {
    const preference = createSystemReminderPreference({
      port: portFrom([{ ok: true, show: false }]),
    });
    const listener = vi.fn();

    preference.subscribe(listener);

    await preference.open();

    // A surface listening for the change from "default" to "stated" must be told
    // even though `show` itself never moved.
    expect(listener).toHaveBeenCalledTimes(1);
    expect(preference.snapshot()).toEqual({ show: false, failure: null });
  });
});

describe("reading at page open", () => {
  it("adopts the value the host reports", async () => {
    const preference = createSystemReminderPreference({
      port: portFrom([{ ok: true, show: true }]),
    });
    const listener = vi.fn();

    preference.subscribe(listener);

    await preference.open();

    expect(preference.show).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("keeps the default when the answer states nothing usable", async () => {
    for (const reply of [{ ok: false }, { ok: true }, { ok: true, show: "yes" }, null, 7]) {
      const preference = createSystemReminderPreference({ port: portFrom([reply]) });

      await preference.open();

      expect(preference.show).toBe(false);
      expect(preference.failure).toBeNull();
    }
  });

  it("keeps the default when the transport rejects", async () => {
    const log = vi.fn();
    const port: SystemReminderPreferencePort = {
      read: () => Promise.reject(new Error("no channel")),
      write: () => Promise.resolve(undefined),
    };
    const preference = createSystemReminderPreference({ port, log });

    await preference.open();

    expect(preference.show).toBe(false);
    expect(log).toHaveBeenCalledWith("SYSTEM_REMINDER_PREFERENCE_FAILED", "no channel");
  });
});

describe("toggling", () => {
  it("paints what the host read back, not the requested value", async () => {
    const preference = createSystemReminderPreference({
      port: portFrom([{ ok: true, show: false }], [{ ok: true }]),
    });

    // Asked for `true`; the host answers the readback with `false`, which is
    // the value the page must show.
    const settled = await preference.set(true);

    expect(settled).toBe(false);
    expect(preference.show).toBe(false);
    expect(preference.failure).toBeNull();
  });

  it("adopts the read-back value on a successful write", async () => {
    const write = vi.fn((_show: boolean): Promise<unknown> => Promise.resolve({ ok: true }));
    const preference = createSystemReminderPreference({
      port: {
        read: () => Promise.resolve({ ok: true, show: true }),
        write,
      },
    });

    expect(await preference.set(true)).toBe(true);
    expect(preference.show).toBe(true);
    expect(write).toHaveBeenCalledWith(true);
  });

  it("keeps the previous state and the host's own sentence on a refusal", async () => {
    const preference = createSystemReminderPreference({
      port: portFrom(
        [{ ok: true, show: true }],
        [{ ok: false, message: "The preferences file is read-only." }],
      ),
    });

    await preference.open();

    expect(await preference.set(false)).toBe(true);
    expect(preference.show).toBe(true);
    expect(preference.failure).toBe("The preferences file is read-only.");
  });

  it("falls back to its own sentence when a refusal carries none", async () => {
    const preference = createSystemReminderPreference({
      port: portFrom([], [{ ok: false }]),
    });

    await preference.set(true);

    expect(preference.show).toBe(false);
    expect(preference.failure).toBe(SYSTEM_REMINDER_SAVE_FAILED);
  });

  it("treats a rejected write as a refusal", async () => {
    const port: SystemReminderPreferencePort = {
      read: () => Promise.resolve(undefined),
      write: () => Promise.reject(new Error("PREFS_UNAVAILABLE")),
    };
    const preference = createSystemReminderPreference({ port });

    await preference.set(true);

    expect(preference.show).toBe(false);
    expect(preference.failure).toBe(SYSTEM_REMINDER_SAVE_FAILED);
  });

  it("retires the failure sentence when a later attempt starts", async () => {
    const preference = createSystemReminderPreference({
      port: portFrom(
        [
          { ok: true, show: true },
          { ok: true, show: true },
        ],
        [{ ok: false }, { ok: true }],
      ),
    });

    await preference.open();
    await preference.set(false);

    expect(preference.failure).toBe(SYSTEM_REMINDER_SAVE_FAILED);

    await preference.set(true);

    expect(preference.failure).toBeNull();
    expect(preference.show).toBe(true);
  });
});

describe("staleness", () => {
  it("drops a read that started before a change the host confirmed", async () => {
    const opening = deferred<unknown>();
    const port: SystemReminderPreferencePort = {
      read: vi
        .fn()
        .mockImplementationOnce(() => opening.promise)
        .mockImplementationOnce(() => Promise.resolve({ ok: true, show: true })),
      write: vi.fn(() => Promise.resolve({ ok: true })),
    };
    const preference = createSystemReminderPreference({ port });

    const opened = preference.open();

    await preference.set(true);

    expect(preference.show).toBe(true);

    // The page-open read answers late with the value another window still held,
    // or with this profile's previous value. It belongs to a state that was
    // already replaced, so it must not flip the page.
    opening.resolve({ ok: true, show: false });
    await opened;

    expect(preference.show).toBe(true);
  });

  it("drops a late answer after the window is disposed", async () => {
    const answer = deferred<unknown>();
    const port: SystemReminderPreferencePort = {
      read: () => answer.promise,
      write: () => Promise.resolve(undefined),
    };
    const preference = createSystemReminderPreference({ port });
    const opened = preference.open();

    preference.dispose();
    answer.resolve({ ok: true, show: true });
    await opened;

    expect(preference.show).toBe(false);
  });
});

describe("subscription", () => {
  it("stops reporting after the listener leaves", async () => {
    const preference = createSystemReminderPreference({
      port: portFrom([{ ok: true, show: true }]),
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
    const preference = createSystemReminderPreference({
      port: portFrom([{ ok: true, show: true }], [{ ok: false }]),
    });

    const before = preference.snapshot();

    expect(preference.snapshot()).toBe(before);

    await preference.open();

    const shown = preference.snapshot();

    expect(shown).not.toBe(before);
    expect(shown).toEqual({ show: true, failure: null });
    expect(preference.snapshot()).toBe(shown);

    await preference.set(false);

    const failed = preference.snapshot();

    expect(failed).not.toBe(shown);
    expect(failed).toEqual({ show: true, failure: SYSTEM_REMINDER_SAVE_FAILED });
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
      state: () => ({ ok: true, systemReminders: { show: true } }),
      save: () => ({ ok: true }),
    });
    const preference = createSystemReminderPreference({
      port: createPrefsSystemReminderPort(bridge),
    });

    await preference.open();

    expect(preference.show).toBe(true);
    expect(bridge.calls).toEqual([
      { channel: BRIDGE_CHANNEL_NAMES.prefsState, payload: undefined },
    ]);
  });

  it("writes the switch and paints the value the state channel reads back", async () => {
    // The save succeeds, but the store the state channel reports still holds
    // `false`. The page must show the store, not the request.
    const bridge = fakeBridge({
      state: () => ({ ok: true, systemReminders: { show: false } }),
      save: () => ({ ok: true, systemReminders: { show: true } }),
    });
    const preference = createSystemReminderPreference({
      port: createPrefsSystemReminderPort(bridge),
    });

    expect(await preference.set(true)).toBe(false);
    expect(bridge.calls).toEqual([
      {
        channel: BRIDGE_CHANNEL_NAMES.prefsSave,
        payload: { systemReminders: { show: true } },
      },
      { channel: BRIDGE_CHANNEL_NAMES.prefsState, payload: undefined },
    ]);
    expect(preference.show).toBe(false);
    expect(preference.failure).toBeNull();
  });

  it("carries the host's sentence back from a refused write", async () => {
    const bridge = fakeBridge({
      state: () => ({ ok: true, systemReminders: { show: false } }),
      save: () => ({
        ok: false,
        code: "PREFS_WRITE_FAILED",
        message: "Your reminder setting could not be saved.",
      }),
    });
    const preference = createSystemReminderPreference({
      port: createPrefsSystemReminderPort(bridge),
    });

    await preference.set(true);

    expect(preference.show).toBe(false);
    expect(preference.failure).toBe("Your reminder setting could not be saved.");
  });

  it("treats a reply that states no stored switch as a refusal", async () => {
    const bridge = fakeBridge({
      state: () => ({ ok: true }),
      save: () => ({ ok: true }),
    });
    const preference = createSystemReminderPreference({
      port: createPrefsSystemReminderPort(bridge),
    });

    await preference.set(true);

    expect(preference.show).toBe(false);
    expect(preference.failure).toBe(SYSTEM_REMINDER_SAVE_FAILED);
  });
});
