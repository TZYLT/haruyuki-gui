// @vitest-environment jsdom
/**
 * The desktop shell's half of the display-preference seam.
 *
 * The claim being checked is the one the acceptance step makes: a change is applied
 * to the document immediately and sent through the preferences channel, and a boot
 * that names stored values adopts them. The channel is a fake here -- what is under
 * test is the wiring between the context, the document and the two channel names,
 * not Electron.
 */

import { fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useDisplayPrefs, type DisplayPrefs } from "@haruyuki/ui";

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import { DisplayPrefsHost, type DisplayPrefsBridge } from "../display-prefs-host.js";

/** The pair the boot URL resolved in these tests. */
const BOOT: DisplayPrefs = { theme: { mode: "light", contrast: "normal" }, fontScale: "m" };

/** A fake preload that records calls and answers from a table. */
function createBridge(answers: Readonly<Record<string, unknown>> = {}): DisplayPrefsBridge & {
  invoke: ReturnType<typeof vi.fn>;
} {
  return {
    invoke: vi.fn((channel: string) =>
      Promise.resolve(answers[channel] ?? { ok: false, code: "NOT_IMPLEMENTED" }),
    ),
  };
}

/**
 * A page-side consumer with one button per axis.
 *
 * The real consumer is the gallery; this is the smallest thing that exercises the
 * same two setters, so a failure here points at the host rather than at a page.
 *
 * @returns the switch buttons
 */
function Switches(): React.ReactElement {
  const { theme, fontScale, themePreset, setTheme, setFontScale, setThemePreset } =
    useDisplayPrefs();

  return (
    <div>
      <span data-testid="value">{`${theme.mode}/${theme.contrast}/${fontScale}/${themePreset}`}</span>
      <button type="button" onClick={() => setTheme({ ...theme, mode: "dark" })}>
        dark
      </button>
      <button type="button" onClick={() => setFontScale("l")}>
        large
      </button>
      <button type="button" onClick={() => setThemePreset("snow")}>
        snow
      </button>
    </div>
  );
}

/**
 * Read the three attributes the token layer paints from.
 *
 * @returns theme mode, contrast and density as the document carries them
 */
function painted(): [string | null, string | null, string | null, string | null] {
  const root = document.documentElement;

  return [
    root.getAttribute("data-theme"),
    root.getAttribute("data-contrast"),
    root.getAttribute("data-font-scale"),
    root.getAttribute("data-theme-preset"),
  ];
}

beforeEach(() => {
  // jsdom keeps one document for the whole file, so a test that leaves attributes
  // behind would make the next test pass for the previous test's reason.
  for (const attribute of ["data-theme", "data-contrast", "data-font-scale", "data-theme-preset"]) {
    document.documentElement.removeAttribute(attribute);
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the desktop display-preference host", () => {
  it("paints the boot pair before the channel answers", () => {
    const bridge = createBridge();

    render(
      <DisplayPrefsHost bridge={bridge} initial={BOOT}>
        <Switches />
      </DisplayPrefsHost>,
    );

    // The URL's values are the first frame: waiting for the channel would show the
    // default theme for a moment and then move the page.
    expect(painted()).toEqual(["light", "normal", "m", "neutral"]);
  });

  it("asks the read channel once with the shared channel name", () => {
    const bridge = createBridge();

    render(
      <DisplayPrefsHost bridge={bridge} initial={BOOT}>
        <Switches />
      </DisplayPrefsHost>,
    );

    expect(bridge.invoke).toHaveBeenCalledWith(BRIDGE_CHANNEL_NAMES.prefsState);
  });

  it("adopts the stored pair when the read channel reports one", async () => {
    const bridge = createBridge({
      [BRIDGE_CHANNEL_NAMES.prefsState]: {
        ok: true,
        fontScale: "l",
        theme: { mode: "dark", contrast: "high" },
        themePreset: "warm",
      },
    });

    render(
      <DisplayPrefsHost bridge={bridge} initial={BOOT}>
        <Switches />
      </DisplayPrefsHost>,
    );

    await waitFor(() => expect(document.documentElement.getAttribute("data-theme")).toBe("dark"));

    expect(painted()).toEqual(["dark", "high", "l", "warm"]);
  });

  it("keeps the boot pair when the read channel stores nothing", async () => {
    const bridge = createBridge({ [BRIDGE_CHANNEL_NAMES.prefsState]: { ok: true } });

    render(
      <DisplayPrefsHost bridge={bridge} initial={BOOT}>
        <Switches />
      </DisplayPrefsHost>,
    );

    await waitFor(() => expect(bridge.invoke).toHaveBeenCalled());

    expect(painted()).toEqual(["light", "normal", "m", "neutral"]);
  });

  it("applies a change to the document before the write is answered", () => {
    const bridge = createBridge({ [BRIDGE_CHANNEL_NAMES.prefsSave]: { ok: true } });

    render(
      <DisplayPrefsHost bridge={bridge} initial={BOOT}>
        <Switches />
      </DisplayPrefsHost>,
    );

    fireEvent.click(document.querySelector("button") as HTMLButtonElement);

    // The next frame must not wait for a file write.
    expect(painted()).toEqual(["dark", "normal", "m", "neutral"]);
  });

  it("sends the whole display state through the save channel", () => {
    const bridge = createBridge({ [BRIDGE_CHANNEL_NAMES.prefsSave]: { ok: true } });

    render(
      <DisplayPrefsHost bridge={bridge} initial={BOOT}>
        <Switches />
      </DisplayPrefsHost>,
    );

    fireEvent.click([...document.querySelectorAll("button")][1] as HTMLButtonElement);

    expect(bridge.invoke).toHaveBeenCalledWith(BRIDGE_CHANNEL_NAMES.prefsSave, {
      // All axes, not just the one the click changed: the store writes one display
      // state, so a density saved against an older mode would be a state nobody saw.
      fontScale: "l",
      theme: { mode: "light", contrast: "normal" },
      themePreset: "neutral",
    });
  });

  it("reports the change through the context as well", () => {
    const bridge = createBridge({ [BRIDGE_CHANNEL_NAMES.prefsSave]: { ok: true } });

    render(
      <DisplayPrefsHost bridge={bridge} initial={BOOT}>
        <Switches />
      </DisplayPrefsHost>,
    );

    fireEvent.click(document.querySelector("button") as HTMLButtonElement);

    expect(document.querySelector("[data-testid='value']")?.textContent).toBe(
      "dark/normal/m/neutral",
    );
  });

  it("applies and persists a tone preset change", () => {
    const bridge = createBridge({ [BRIDGE_CHANNEL_NAMES.prefsSave]: { ok: true } });

    render(
      <DisplayPrefsHost bridge={bridge} initial={BOOT}>
        <Switches />
      </DisplayPrefsHost>,
    );

    fireEvent.click([...document.querySelectorAll("button")][2] as HTMLButtonElement);

    expect(painted()).toEqual(["light", "normal", "m", "snow"]);
    expect(document.querySelector("[data-testid='value']")?.textContent).toBe(
      "light/normal/m/snow",
    );
    expect(bridge.invoke).toHaveBeenCalledWith(BRIDGE_CHANNEL_NAMES.prefsSave, {
      fontScale: "m",
      theme: { mode: "light", contrast: "normal" },
      themePreset: "snow",
    });
  });

  it("still applies a change when the preload did not load", () => {
    render(
      <DisplayPrefsHost bridge={null} initial={BOOT}>
        <Switches />
      </DisplayPrefsHost>,
    );

    fireEvent.click(document.querySelector("button") as HTMLButtonElement);

    // No bridge means no persistence, but the page must not present a control that
    // does nothing at all: the document follows the choice for this session.
    expect(painted()).toEqual(["dark", "normal", "m", "neutral"]);
  });

  it("logs a refused write instead of taking the change back", async () => {
    const bridge = createBridge({
      [BRIDGE_CHANNEL_NAMES.prefsSave]: { ok: false, code: "PREFS_UNAVAILABLE" },
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

    render(
      <DisplayPrefsHost bridge={bridge} initial={BOOT}>
        <Switches />
      </DisplayPrefsHost>,
    );

    fireEvent.click(document.querySelector("button") as HTMLButtonElement);

    await waitFor(() => expect(logged).toHaveBeenCalled());
    expect(painted()).toEqual(["dark", "normal", "m", "neutral"]);
  });
});
