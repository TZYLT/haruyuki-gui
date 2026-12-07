/**
 * The editor shell's formula switch over its own state store.
 *
 * The claims are the storage half's: a missing value is the build default and is
 * reported as unknown, a stored one is reported as known, a write answers the
 * value the store reads back rather than the one it was handed, and a refused
 * write leaves the store untouched.
 *
 * A `Map` wrapper stands in for `context.globalState`; nothing here starts an
 * editor, so the module's two calls are the only surface exercised.
 */

import { describe, expect, it, vi } from "vitest";

import { DEFAULT_RENDER_MATH as SHARED_DEFAULT } from "@haruyuki/ui";

import {
  createRenderMathPreferenceHost,
  DEFAULT_RENDER_MATH,
  RENDER_MATH_SAVE_FAILED,
  RENDER_MATH_STATE_KEY,
} from "../render-math-preference.js";
import type { MementoLike } from "../system-reminder-preference.js";

/** A memento over a map, with an optional coercion hook and an optional failure. */
function createMemento(
  options: {
    readonly store?: unknown;
    readonly coerce?: (render: boolean) => unknown;
    readonly failWith?: Error;
  } = {},
): { readonly state: MementoLike; readonly values: Map<string, unknown> } {
  const values = new Map<string, unknown>();

  if ("store" in options) values.set(RENDER_MATH_STATE_KEY, options.store);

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
  it("is on when the store holds nothing, and is reported as unknown", () => {
    const host = createRenderMathPreferenceHost(createMemento().state);

    expect(host.read()).toEqual({ render: true, known: false });
  });

  it("is the value the shared page states", () => {
    // The host process cannot import React, so the default is restated here. A
    // shared page and a host that disagreed about it would paint one state and
    // report another before the first read.
    expect(DEFAULT_RENDER_MATH).toBe(SHARED_DEFAULT);
  });

  it("ignores a stored value that is not a boolean", () => {
    const { state, values } = createMemento({ store: "yes" });
    const host = createRenderMathPreferenceHost(state);

    expect(host.read()).toEqual({ render: true, known: false });
    // The unusable value stays in the store: dropping it would be a write the
    // reader never asked for.
    expect(values.get(RENDER_MATH_STATE_KEY)).toBe("yes");
  });

  it("reports a stored value as known", () => {
    const host = createRenderMathPreferenceHost(createMemento({ store: false }).state);

    expect(host.read()).toEqual({ render: false, known: true });
  });
});

describe("writing", () => {
  it("stores the switch and reports the value it was given", async () => {
    const { state } = createMemento();
    const host = createRenderMathPreferenceHost(state);

    await expect(host.write(false)).resolves.toEqual({ ok: true, render: false });
    expect(host.read()).toEqual({ render: false, known: true });
  });

  it("answers the value the store reads back, not the requested one", async () => {
    const { state, values } = createMemento({ coerce: (render) => !render });
    const host = createRenderMathPreferenceHost(state);

    await expect(host.write(true)).resolves.toEqual({ ok: true, render: false });
    expect(values.get(RENDER_MATH_STATE_KEY)).toBe(false);
  });

  it("keeps the stored value and reports the editor's sentence on a refusal", async () => {
    const { state } = createMemento({ store: true, failWith: new Error("Unable to write state.") });
    const host = createRenderMathPreferenceHost(state);

    await expect(host.write(false)).resolves.toEqual({
      ok: false,
      message: "Unable to write state.",
    });
    expect(host.read()).toEqual({ render: true, known: true });
  });

  it("falls back to its own sentence when the refusal carries none", async () => {
    const { state } = createMemento({ failWith: new Error("") });
    const host = createRenderMathPreferenceHost(state);

    await expect(host.write(true)).resolves.toEqual({
      ok: false,
      message: RENDER_MATH_SAVE_FAILED,
    });
  });
});

describe("across activations", () => {
  it("reads back the value a previous activation stored", async () => {
    const { state } = createMemento();

    await createRenderMathPreferenceHost(state).write(false);

    expect(createRenderMathPreferenceHost(state).read()).toEqual({ render: false, known: true });
  });
});

describe("the store surface", () => {
  it("uses one namespaced key and no second one", async () => {
    const { state, values } = createMemento();
    const update = vi.spyOn(state, "update");

    await createRenderMathPreferenceHost(state).write(true);

    expect(update).toHaveBeenCalledWith(RENDER_MATH_STATE_KEY, true);
    expect([...values.keys()]).toEqual([RENDER_MATH_STATE_KEY]);
  });
});
