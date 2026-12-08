// @vitest-environment jsdom
/**
 * Tests for the Display settings section and backward-compatible tone preset wiring.
 */

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import { ALL_TOKEN_SLOTS, DEFAULT_THEME_PRESET } from "../../tokens/index.js";
import { DisplayPrefsProvider, useDisplayPrefs, type DisplayPrefs } from "../display-prefs.js";
import type { SettingsMainActions } from "../settings-main/index.js";
import { SETTINGS_MAIN_CSS } from "../settings-main/styles.js";

import { DisplaySettingsSection } from "./display-section.js";
import { SettingsPageProvider } from "./provider.js";
import { SettingsPage } from "./settings-page.js";
import { SETTINGS_PAGE_CSS } from "./styles.js";

function mainActions(): SettingsMainActions {
  return {
    readProviders: vi.fn(async () => ({ ok: true as const, value: [] })),
    connectProvider: vi.fn(async () => ({ ok: true as const, value: [] })),
    disconnectProvider: vi.fn(async () => ({ ok: true as const, value: [] })),
    readModels: vi.fn(async () => ({ ok: true as const, value: [] })),
    readAgents: vi.fn(async () => ({ ok: true as const, value: [] })),
    createAgent: vi.fn(async () => ({ ok: true as const, value: { agentId: "a", name: null } })),
    readAllowAllNotice: vi.fn(async () => ({ ok: true as const, value: "dismissed" as const })),
    dismissAllowAllNotice: vi.fn(async () => ({ ok: true as const, value: "dismissed" as const })),
    readSession: vi.fn(async () => {
      throw new Error("not used");
    }),
    writeCwd: vi.fn(async () => {
      throw new Error("not used");
    }),
    writeToolset: vi.fn(async () => {
      throw new Error("not used");
    }),
    writePermissionMode: vi.fn(async () => {
      throw new Error("not used");
    }),
    openComposer: vi.fn(),
  };
}

function Probe(): React.ReactElement {
  const { theme, fontScale, themePreset, setTheme, setFontScale, setThemePreset } =
    useDisplayPrefs();

  return (
    <div>
      <output data-testid="probe">{`${theme.mode}/${theme.contrast}/${fontScale}/${themePreset}`}</output>
      <button type="button" onClick={() => setTheme({ mode: "dark", contrast: "normal" })}>
        set-dark
      </button>
      <button type="button" onClick={() => setFontScale("l")}>
        set-large
      </button>
      <button type="button" onClick={() => setThemePreset("snow")}>
        set-snow
      </button>
    </div>
  );
}

describe("DisplayPrefsProvider themePreset compatibility", () => {
  it("defaults themePreset in context and preserves legacy payload shape when omitted", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();

    render(
      <DisplayPrefsProvider
        theme={{ mode: "light", contrast: "normal" }}
        fontScale="m"
        onChange={onChange}
      >
        <Probe />
      </DisplayPrefsProvider>,
    );

    expect(screen.getByTestId("probe").textContent).toBe(`light/normal/m/${DEFAULT_THEME_PRESET}`);

    await user.click(screen.getByRole("button", { name: "set-dark" }));
    expect(onChange).toHaveBeenLastCalledWith({
      theme: { mode: "dark", contrast: "normal" },
      fontScale: "m",
    });

    await user.click(screen.getByRole("button", { name: "set-large" }));
    expect(onChange).toHaveBeenLastCalledWith({
      theme: { mode: "light", contrast: "normal" },
      fontScale: "l",
    });

    await user.click(screen.getByRole("button", { name: "set-snow" }));
    expect(onChange).toHaveBeenLastCalledWith({
      theme: { mode: "light", contrast: "normal" },
      fontScale: "m",
      themePreset: "snow",
    });
  });

  it("preserves explicit themePreset across theme and fontScale updates", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();

    render(
      <DisplayPrefsProvider
        theme={{ mode: "light", contrast: "normal" }}
        fontScale="m"
        themePreset="warm"
        onChange={onChange}
      >
        <Probe />
      </DisplayPrefsProvider>,
    );

    expect(screen.getByTestId("probe").textContent).toBe("light/normal/m/warm");

    await user.click(screen.getByRole("button", { name: "set-dark" }));
    expect(onChange).toHaveBeenLastCalledWith({
      theme: { mode: "dark", contrast: "normal" },
      fontScale: "m",
      themePreset: "warm",
    });

    await user.click(screen.getByRole("button", { name: "set-large" }));
    expect(onChange).toHaveBeenLastCalledWith({
      theme: { mode: "light", contrast: "normal" },
      fontScale: "l",
      themePreset: "warm",
    });
  });
});

describe("DisplaySettingsSection", () => {
  it("renders theme, tone preset, contrast, and text size controls and forwards selections", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const initial: DisplayPrefs = {
      theme: { mode: "light", contrast: "normal" },
      fontScale: "m",
      themePreset: "warm",
    };

    render(
      <LocaleProvider locale="en">
        <DisplayPrefsProvider {...initial} onChange={onChange}>
          <DisplaySettingsSection />
        </DisplayPrefsProvider>
      </LocaleProvider>,
    );

    const toneGroup = screen.getByRole("group", { name: "Tone preset" });
    expect(
      within(toneGroup).getByRole("button", { name: "Neutral" }).getAttribute("aria-pressed"),
    ).toBe("false");
    expect(
      within(toneGroup).getByRole("button", { name: "Warm" }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      within(toneGroup).getByRole("button", { name: "Snow" }).getAttribute("aria-pressed"),
    ).toBe("false");

    await user.click(within(toneGroup).getByRole("button", { name: "Snow" }));
    expect(onChange).toHaveBeenLastCalledWith({
      theme: { mode: "light", contrast: "normal" },
      fontScale: "m",
      themePreset: "snow",
    });

    const themeGroup = screen.getByRole("group", { name: "Theme" });
    await user.click(within(themeGroup).getByRole("button", { name: "Dark" }));
    expect(onChange).toHaveBeenLastCalledWith({
      theme: { mode: "dark", contrast: "normal" },
      fontScale: "m",
      themePreset: "warm",
    });
  });

  it("renders Chinese labels for Tone preset and its three options", () => {
    render(
      <LocaleProvider locale="zh-CN">
        <DisplayPrefsProvider
          theme={{ mode: "light", contrast: "normal" }}
          fontScale="m"
          themePreset="snow"
          onChange={vi.fn()}
        >
          <DisplaySettingsSection />
        </DisplayPrefsProvider>
      </LocaleProvider>,
    );

    const toneGroup = screen.getByRole("group", { name: "色调预设" });
    expect(within(toneGroup).getByRole("button", { name: "中性" })).toBeTruthy();
    expect(within(toneGroup).getByRole("button", { name: "暖白" })).toBeTruthy();
    expect(
      within(toneGroup).getByRole("button", { name: "冷雪灰" }).getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("mounts under SettingsPage Display route when DisplayPrefsProvider is present", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();

    render(
      <LocaleProvider locale="en">
        <DisplayPrefsProvider
          theme={{ mode: "light", contrast: "normal" }}
          fontScale="m"
          themePreset="neutral"
          onChange={onChange}
        >
          <SettingsPageProvider value={{ actions: { main: mainActions() }, scope: null }}>
            <SettingsPage />
          </SettingsPageProvider>
        </DisplayPrefsProvider>
      </LocaleProvider>,
    );

    await user.click(await screen.findByRole("button", { name: "Display" }));
    const toneGroup = await screen.findByRole("group", { name: "Tone preset" });
    await user.click(within(toneGroup).getByRole("button", { name: "Warm" }));

    expect(onChange).toHaveBeenCalledWith({
      theme: { mode: "light", contrast: "normal" },
      fontScale: "m",
      themePreset: "warm",
    });
  });
});

describe("settings stylesheets token compliance", () => {
  it("uses only declared tokens with no fallbacks or raw colour literals", () => {
    const known = new Set(ALL_TOKEN_SLOTS);

    for (const css of [SETTINGS_PAGE_CSS, SETTINGS_MAIN_CSS]) {
      for (const match of css.matchAll(/var\(\s*(--ui-[A-Za-z0-9-]+)/g)) {
        const slot = match[1];
        if (slot !== undefined) {
          expect(known.has(slot)).toBe(true);
        }
      }

      expect(css).not.toMatch(/var\(\s*--ui-[A-Za-z0-9-]+\s*,/);
      expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\s*\(/);
    }
  });
});
