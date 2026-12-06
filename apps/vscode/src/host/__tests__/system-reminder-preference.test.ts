/**
 * The editor shell's reminder switch over its own state store.
 *
 * The claims are the storage half's: a missing value is off, a write answers the
 * value the store reads back rather than the one it was handed, a refused write
 * leaves the store untouched, and a value stored once is the value the next
 * activation reads.
 *
 * A `Map` wrapper stands in for `context.globalState`; nothing here starts an
 * editor, so the module's two calls are the only surface exercised.
 */

import { describe, expect, it, vi } from "vitest";

import {
  createSystemReminderPreferenceHost,
  DEFAULT_SHOW_SYSTEM_REMINDERS,
  SYSTEM_REMINDER_SAVE_FAILED,
  SYSTEM_REMINDER_STATE_KEY,
  type MementoLike,
} from "../system-reminder-preference.js";

/** A memento over a map, with an optional coercion hook and an optional failure. */
function createMemento(
  options: {
    readonly store?: unknown;
    readonly coerce?: (show: boolean) => unknown;
    readonly failWith?: Error;
  } = {},
): { readonly state: MementoLike; readonly values: Map<string, unknown> } {
  const values = new Map<string, unknown>();

  if ("store" in options && options.store !== undefined) {
    values.set(SYSTEM_REMINDER_STATE_KEY, options.store);
  }

  const state: MementoLike = {
    get<T>(key: string, defaultValue?: T): T | undefined {
      return (values.has(key) ? values.get(key) : defaultValue) as T | undefined;
    },
    update(key: string, value: unknown): PromiseLike<void> {
      if (options.failWith !== undefined) return Promise.reject(options.failWith);

      values.set(key, options.coerce === undefined ? value : options.coerce(value as boolean));

      return Promise.resolve();
    },
  };

  return { state, values };
}

describe("the default", () => {
  it("is off when the store holds nothing", () => {
    expect(DEFAULT_SHOW_SYSTEM_REMINDERS).toBe(false);

    const host = createSystemReminderPreferenceHost(createMemento().state);

    expect(host.read()).toBe(false);
  });

  it("ignores a stored value that is not a boolean", () => {
    const { state, values } = createMemento({ store: "yes" });
    const host = createSystemReminderPreferenceHost(state);

    expect(host.read()).toBe(false);
    // The unusable value stays in the store: dropping it would be a write the
    // reader never asked for.
    expect(values.get(SYSTEM_REMINDER_STATE_KEY)).toBe("yes");
  });
});

describe("writing", () => {
  it("answers the value the store reads back, not the requested one", async () => {
    const { state, values } = createMemento({ coerce: (show) => !show });
    const host = createSystemReminderPreferenceHost(state);

    await expect(host.write(true)).resolves.toEqual({ ok: true, show: false });
    expect(values.get(SYSTEM_REMINDER_STATE_KEY)).toBe(false);
  });

  it("stores and reports the switch it was given", async () => {
    const { state } = createMemento();
    const host = createSystemReminderPreferenceHost(state);

    await expect(host.write(true)).resolves.toEqual({ ok: true, show: true });
    expect(host.read()).toBe(true);
  });

  it("keeps the stored value and reports the editor's sentence on a refusal", async () => {
    const { state } = createMemento({ store: true, failWith: new Error("Unable to write state.") });
    const host = createSystemReminderPreferenceHost(state);

    await expect(host.write(false)).resolves.toEqual({
      ok: false,
      message: "Unable to write state.",
    });
    expect(host.read()).toBe(true);
  });

  it("falls back to its own sentence when the refusal carries none", async () => {
    const { state } = createMemento({ failWith: new Error("") });
    const host = createSystemReminderPreferenceHost(state);

    await expect(host.write(true)).resolves.toEqual({
      ok: false,
      message: SYSTEM_REMINDER_SAVE_FAILED,
    });
  });
});

describe("across activations", () => {
  it("reads back the value a previous activation stored", async () => {
    const { state } = createMemento();
    const first = createSystemReminderPreferenceHost(state);

    await first.write(true);

    const second = createSystemReminderPreferenceHost(state);

    expect(second.read()).toBe(true);
  });
});

describe("the store surface", () => {
  it("uses one namespaced key and no second one", async () => {
    const { state, values } = createMemento();
    const update = vi.spyOn(state, "update");

    await createSystemReminderPreferenceHost(state).write(true);

    expect(update).toHaveBeenCalledWith(SYSTEM_REMINDER_STATE_KEY, true);
    expect([...values.keys()]).toEqual([SYSTEM_REMINDER_STATE_KEY]);
  });
});
