/** @vitest-environment jsdom */
/**
 * The display preference in the webview: one message in, one message out.
 *
 * Three claims, and each one is a way this can look finished while being wrong:
 *
 * - a change a page's control produces reaches the document before it reaches
 *   the host, because the next frame is the user's and a slow write is not;
 * - a pair the host published reaches the document too, because it is a choice
 *   made in an earlier session and nothing else would restore it;
 * - the editor's theme does not take a chosen pair back. That is the whole point
 *   of the shell pinning a preference over the `body` class the editor swaps.
 *
 * The shell is mounted over a session of its own. The entry's session listens on
 * `window`, so a message delivered there would reach both stores and a failure
 * would be attributed to the wrong one.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement, type ReactElement } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  FONT_SCALE_ATTRIBUTE,
  THEME_CONTRAST_ATTRIBUTE,
  THEME_MODE_ATTRIBUTE,
  THEME_PRESET_ATTRIBUTE,
  useDisplayPrefs,
} from "@haruyuki/ui";

import { resetWebviewApi, type VsCodeApi } from "../bridge.js";
import type { DisplayPrefsShell as Shell } from "../main.js";
import { applyShellTheme } from "../theme.js";
import { createTransport, type WebviewTransport } from "../transport.js";

/** A no-op observer: jsdom never resizes anything, so nothing has to fire. */
class StubResizeObserver implements ResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

/** The shell module, loaded once the document has the container the entry needs. */
let shell: typeof Shell | null = null;

/**
 * The page a test draws: one control per axis, and what the page reads.
 *
 * @returns the probe
 */
function Probe(): ReactElement {
  const { theme, fontScale, themePreset, setTheme, setFontScale, setThemePreset } =
    useDisplayPrefs();

  return (
    <div>
      <output data-testid="theme">{`${theme.mode}/${theme.contrast}`}</output>
      <output data-testid="scale">{fontScale}</output>
      <output data-testid="preset">{themePreset}</output>
      <button type="button" onClick={() => setTheme({ mode: "dark", contrast: "high" })}>
        dark
      </button>
      <button type="button" onClick={() => setFontScale("l")}>
        large
      </button>
      <button type="button" onClick={() => setThemePreset("warm")}>
        warm
      </button>
    </div>
  );
}

/**
 * One session with a page handle and an event target it alone listens on.
 *
 * @returns the transport, the messages it posted, and a way to deliver one
 */
function createSession(): {
  readonly transport: WebviewTransport;
  readonly posted: Record<string, unknown>[];
  deliver(data: unknown): void;
} {
  const posted: Record<string, unknown>[] = [];

  const api: VsCodeApi = {
    postMessage(message: unknown): void {
      posted.push(message as Record<string, unknown>);
    },
  };

  const target = new EventTarget();

  const transport = createTransport({
    api,
    events: target as unknown as Pick<Window, "addEventListener" | "removeEventListener">,
  });

  return {
    transport,
    posted,
    deliver(data: unknown): void {
      target.dispatchEvent(new MessageEvent("message", { data }));
    },
  };
}

/**
 * Mount the shell over one session, importing the entry first when needed.
 *
 * @param session the transport the shell talks through
 * @returns the element to render
 */
async function shellElement(session: WebviewTransport): Promise<ReactElement> {
  // The entry mounts into the template's container on import, so the document
  // has to look like the template before that runs.
  if (document.getElementById("root") === null) {
    const container = document.createElement("div");

    container.id = "root";
    document.body.append(container);
  }

  shell ??= (await import("../main.js")).DisplayPrefsShell;

  return createElement(shell, { session, children: <Probe /> });
}

/**
 * @param name the attribute to read
 * @returns its value on the document root, or `null` when absent
 */
function rootAttribute(name: string): string | null {
  return document.documentElement.getAttribute(name);
}

/**
 * Wait for the theme observer to deliver a pending class change.
 *
 * The observer is asynchronous by contract, so an assertion right after the
 * class change would pass before the repaint it is meant to catch.
 *
 * @returns once a macrotask has run
 */
async function settle(): Promise<void> {
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

beforeAll(() => {
  Reflect.set(globalThis, "ResizeObserver", StubResizeObserver);
});

afterEach(() => {
  // One document is shared by every case, and the binding remembers what it was
  // told to show. Dropping both keeps the next case's first paint its own.
  applyShellTheme(document).dispose();
  document.body.className = "";
  document.documentElement.removeAttribute(THEME_MODE_ATTRIBUTE);
  document.documentElement.removeAttribute(THEME_CONTRAST_ATTRIBUTE);
  document.documentElement.removeAttribute(FONT_SCALE_ATTRIBUTE);
  document.documentElement.removeAttribute(THEME_PRESET_ATTRIBUTE);
  resetWebviewApi();
});

describe("the display preference in the panel", () => {
  it("paints a change on the document and posts it to the host", async () => {
    const session = createSession();

    render(await shellElement(session.transport));

    fireEvent.click(screen.getByRole("button", { name: "dark" }));

    // The document first: this is what the user's next frame shows.
    expect(rootAttribute(THEME_MODE_ATTRIBUTE)).toBe("dark");
    expect(rootAttribute(THEME_CONTRAST_ATTRIBUTE)).toBe("high");
    expect(screen.getByTestId("theme").textContent).toBe("dark/high");

    // Then the one message, carrying both axes: the host stores a pair, never
    // one axis from one moment and another from the next.
    expect(session.posted).toEqual([
      { kind: "display.prefs.set", theme: { mode: "dark", contrast: "high" }, fontScale: "m" },
    ]);

    session.transport.dispose();
  });

  it("adopts a pair the host publishes and does not post it back", async () => {
    const session = createSession();

    render(await shellElement(session.transport));

    const before = session.transport.displayPrefs.getSnapshot();

    session.deliver({
      kind: "display.prefs",
      theme: { mode: "dark", contrast: "normal" },
      fontScale: "l",
    });

    await waitFor(() => {
      expect(screen.getByTestId("theme").textContent).toBe("dark/normal");
      expect(screen.getByTestId("scale").textContent).toBe("l");
    });

    // A pair that arrived from the host has to reach the document as well: the
    // page reads it, and the page is not what the user looks at.
    expect(rootAttribute(THEME_MODE_ATTRIBUTE)).toBe("dark");
    expect(rootAttribute(THEME_CONTRAST_ATTRIBUTE)).toBe("normal");
    expect(rootAttribute(FONT_SCALE_ATTRIBUTE)).toBe("l");

    // One object per change and the same object between changes, which is the
    // contract `useSyncExternalStore` compares against.
    const after = session.transport.displayPrefs.getSnapshot();

    expect(after).not.toBe(before);
    expect(session.transport.displayPrefs.getSnapshot()).toBe(after);

    // Nothing is echoed: the host is the one that sent this.
    expect(session.posted).toEqual([]);

    session.transport.dispose();
  });

  it("paints a pair that arrived before the shell mounted", async () => {
    // The panel announces itself while the module loads, and the host can answer
    // before this component's first effect runs. A subscription registered later
    // never hears about that answer, so the document would keep the editor's own
    // theme while the controls already showed the remembered pair.
    const session = createSession();

    session.deliver({
      kind: "display.prefs",
      theme: { mode: "dark", contrast: "high" },
      fontScale: "l",
    });

    document.documentElement.removeAttribute(THEME_MODE_ATTRIBUTE);
    document.documentElement.removeAttribute(THEME_CONTRAST_ATTRIBUTE);
    document.documentElement.removeAttribute(FONT_SCALE_ATTRIBUTE);

    render(await shellElement(session.transport));

    await waitFor(() => {
      expect(rootAttribute(THEME_MODE_ATTRIBUTE)).toBe("dark");
      expect(rootAttribute(THEME_CONTRAST_ATTRIBUTE)).toBe("high");
      expect(rootAttribute(FONT_SCALE_ATTRIBUTE)).toBe("l");
    });

    session.transport.dispose();
  });

  it("keeps the pair a click chose when the editor switches its theme", async () => {
    const session = createSession();

    render(await shellElement(session.transport));

    fireEvent.click(screen.getByRole("button", { name: "dark" }));

    // The editor repaints by swapping a class on `body`. The shell's theme
    // binding notices and would otherwise put the editor's combination back,
    // which is the failure a display control must not have.
    document.body.className = "vscode-light";

    await settle();

    expect(rootAttribute(THEME_MODE_ATTRIBUTE)).toBe("dark");
    expect(rootAttribute(THEME_CONTRAST_ATTRIBUTE)).toBe("high");

    session.transport.dispose();
  });

  it("refuses a published pair this build cannot paint", async () => {
    const session = createSession();

    render(await shellElement(session.transport));

    session.deliver({ kind: "display.prefs", theme: { mode: "sepia", contrast: "high" } });

    await settle();

    // The invalid half must not be dropped in favour of the valid one: a pair
    // nobody sent would be worse than no change at all.
    expect(screen.getByTestId("theme").textContent).toBe("light/normal");
    expect(rootAttribute(THEME_MODE_ATTRIBUTE)).not.toBe("sepia");

    session.transport.dispose();
  });

  it("paints and posts a tone preset change, and adopts a published preset", async () => {
    const session = createSession();

    render(await shellElement(session.transport));

    expect(screen.getByTestId("preset").textContent).toBe("neutral");

    fireEvent.click(screen.getByRole("button", { name: "warm" }));

    expect(rootAttribute(THEME_PRESET_ATTRIBUTE)).toBe("warm");
    expect(screen.getByTestId("preset").textContent).toBe("warm");
    expect(session.posted).toEqual([
      {
        kind: "display.prefs.set",
        theme: { mode: "light", contrast: "normal" },
        fontScale: "m",
        themePreset: "warm",
      },
    ]);

    session.deliver({ kind: "display.prefs", themePreset: "snow" });

    await waitFor(() => {
      expect(screen.getByTestId("preset").textContent).toBe("snow");
      expect(rootAttribute(THEME_PRESET_ATTRIBUTE)).toBe("snow");
    });

    session.deliver({ kind: "display.prefs", themePreset: "sepia" });
    await settle();

    expect(screen.getByTestId("preset").textContent).toBe("snow");

    session.transport.dispose();
  });
});
