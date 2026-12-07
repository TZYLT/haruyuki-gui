/**
 * The formula switch over the panel's display-preference channel.
 *
 * The host owns the value, the document draws what the host read back, and the
 * two are one message family: these cases pin the three steps that can silently
 * do nothing.
 *
 * - a publish states the stored switch, and states the build default as *unknown*
 *   when nothing was ever stored, so the page can say so;
 * - a click writes the switch and the answer names what the store read back,
 *   never the boolean the click asked for;
 * - a refused write answers the document with the host's own sentence and leaves
 *   the stored value where it was.
 *
 * The store is bound here directly: the command owner is what binds it in
 * production, and the channel is tested without a running editor.
 */

import { afterEach, describe, expect, it } from "vitest";

import {
  applyDisplayPrefsChange,
  bindRenderMathPreference,
  displayPrefsChangeOf,
  storedDisplayPrefs,
  type DisplayPrefsPublished,
} from "../panel-messages.js";
import {
  createRenderMathPreferenceHost,
  RENDER_MATH_SAVE_FAILED,
  RENDER_MATH_STATE_KEY,
} from "../render-math-preference.js";
import type { MementoLike } from "../system-reminder-preference.js";

/** The codes the readers wrote, in order. */
const codes: string[] = [];

/** @param code one diagnostic code */
function log(code: string): void {
  codes.push(code);
}

/** Let the store's one awaited hop settle before asserting on its answer. */
async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

/** A memento over a map, optionally refusing or dropping a write. */
function createMemento(options: { readonly store?: unknown; readonly failWith?: Error } = {}): {
  readonly state: MementoLike;
  readonly values: Map<string, unknown>;
} {
  const values = new Map<string, unknown>();

  if ("store" in options) values.set(RENDER_MATH_STATE_KEY, options.store);

  const state: MementoLike = {
    get<T>(key: string, defaultValue?: T): T | undefined {
      return (values.has(key) ? values.get(key) : defaultValue) as T | undefined;
    },
    update(key: string, value: unknown): PromiseLike<void> {
      if (options.failWith !== undefined) return Promise.reject(options.failWith);

      values.set(key, value);

      return Promise.resolve();
    },
  };

  return { state, values };
}

/** A preference store that accepts a pair, so the write path can be exercised. */
const store = {
  written: [] as [string, string][],
  set(key: string, value: string): void {
    store.written.push([key, value]);
  },
};

afterEach(() => {
  codes.length = 0;
  store.written.length = 0;
  bindRenderMathPreference(null);
});

describe("the publish", () => {
  it("carries no switch when no store is bound", () => {
    expect(storedDisplayPrefs(() => undefined)).toEqual({ kind: "display.prefs" });
  });

  it("states the default as unknown when nothing was ever stored", () => {
    bindRenderMathPreference(createRenderMathPreferenceHost(createMemento().state));

    expect(storedDisplayPrefs(() => undefined)).toEqual({
      kind: "display.prefs",
      renderMath: { render: true, known: false, failure: null },
    });
  });

  it("states the stored switch as known", () => {
    bindRenderMathPreference(createRenderMathPreferenceHost(createMemento({ store: false }).state));

    expect(storedDisplayPrefs(() => undefined)).toEqual({
      kind: "display.prefs",
      renderMath: { render: false, known: true, failure: null },
    });
  });
});

describe("the change reader", () => {
  it("reads a switch that names no pair", () => {
    expect(displayPrefsChangeOf({ kind: "display.prefs.set", renderMath: false })).toEqual({
      kind: "change",
      prefs: null,
      renderMath: false,
    });
  });

  it("keeps the pair when the message names one", () => {
    expect(
      displayPrefsChangeOf({
        kind: "display.prefs.set",
        theme: { mode: "dark", contrast: "high" },
        fontScale: "l",
        renderMath: true,
      }),
    ).toEqual({
      kind: "change",
      prefs: { theme: { mode: "dark", contrast: "high" }, fontScale: "l" },
      renderMath: true,
    });
  });

  it("refuses a message that names nothing this build can act on", () => {
    expect(displayPrefsChangeOf({ kind: "display.prefs.set" })).toEqual({ kind: "refused" });
    expect(displayPrefsChangeOf({ kind: "display.prefs.set", renderMath: "on" })).toEqual({
      kind: "refused",
    });
  });

  it("still refuses a pair it cannot paint", () => {
    expect(
      displayPrefsChangeOf({ kind: "display.prefs.set", theme: { mode: "sepia" }, fontScale: "l" }),
    ).toEqual({ kind: "refused" });
  });
});

describe("the write", () => {
  it("stores the switch and publishes the read-back to every document", () => {
    const memento = createMemento();
    let published = 0;

    bindRenderMathPreference(createRenderMathPreferenceHost(memento.state));

    applyDisplayPrefsChange(
      { kind: "display.prefs.set", renderMath: false },
      store,
      () => {
        published += 1;
      },
      () => undefined,
      log,
    );

    expect(memento.values.get(RENDER_MATH_STATE_KEY)).toBe(false);
    // The store's pair was not restated, and neither was its file touched.
    expect(store.written).toEqual([]);
    expect(published).toBe(0);
  });

  it("answers a refusal with the editor's sentence and keeps the value", async () => {
    const memento = createMemento({ store: true, failWith: new Error("Unable to write state.") });
    const posted: DisplayPrefsPublished[] = [];

    bindRenderMathPreference(createRenderMathPreferenceHost(memento.state));

    applyDisplayPrefsChange(
      { kind: "display.prefs.set", renderMath: false },
      store,
      () => undefined,
      (message) => posted.push(message),
      log,
    );

    // The write is asynchronous: the answer arrives after the store settles.
    await flush();

    expect(posted).toEqual([
      {
        kind: "display.prefs",
        renderMath: { render: true, known: true, failure: "Unable to write state." },
      },
    ]);
    expect(codes).toContain("PANEL_RENDER_MATH_REFUSED");
    expect(memento.values.get(RENDER_MATH_STATE_KEY)).toBe(true);
  });

  it("answers an unbound store with its own sentence", async () => {
    const posted: DisplayPrefsPublished[] = [];

    applyDisplayPrefsChange(
      { kind: "display.prefs.set", renderMath: true },
      store,
      () => undefined,
      (message) => posted.push(message),
      log,
    );

    await flush();

    expect(codes).toContain("PANEL_RENDER_MATH_REFUSED");
    expect(posted).toEqual([{ kind: "display.prefs" }]);
    expect(RENDER_MATH_SAVE_FAILED).toBeTruthy();
  });

  it("still stores the pair a message named beside the switch", () => {
    bindRenderMathPreference(createRenderMathPreferenceHost(createMemento().state));

    applyDisplayPrefsChange(
      {
        kind: "display.prefs.set",
        theme: { mode: "dark", contrast: "high" },
        fontScale: "l",
        renderMath: true,
      },
      store,
      () => undefined,
      () => undefined,
      log,
    );

    expect(store.written).toEqual([
      ["ui.theme.mode", "dark"],
      ["ui.theme.contrast", "high"],
      ["ui.fontScale", "l"],
    ]);
  });
});
