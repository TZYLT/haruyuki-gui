/**
 * The settings page's registration, as the shared contract sees it.
 *
 * These assertions are about the page being one page rather than a module: a
 * frozen-catalogue id, a single allowed instance, and a title and icon the
 * catalogue and the icon layer actually define. A page registered under an id
 * the catalogue does not list, or titled with a key that does not exist, would
 * compile and then show an unknown tab in both shells.
 */

import { describe, expect, it } from "vitest";

import { ICON_NAMES } from "../../icons/index.js";
import { en } from "../../i18n/locales/en.js";
import { unknownPageDefinitions } from "../contract.js";
import { createPageRegistry } from "../registry.js";

import { SETTINGS_PAGE_ID, settingsPage, SettingsPage } from "./settings-page.js";

describe("the settings page definition", () => {
  it("registers under the frozen catalogue's id", () => {
    expect(settingsPage.id).toBe(SETTINGS_PAGE_ID);
    expect(settingsPage.id).toBe("settings");
  });

  it("may exist once and names no instance", () => {
    // The contract pairs these two statements: a page whose key names no
    // instance must also refuse a second copy. A settings page that could open
    // twice would be two answers to "what is this session set to".
    expect(settingsPage.allowMultiple).toBe(false);
    expect(settingsPage.instanceKey?.({})).toBeNull();
  });

  it("uses a catalogue title and a registered icon", () => {
    expect(typeof en[settingsPage.titleKey]).toBe("string");
    expect(ICON_NAMES).toContain(settingsPage.icon);
  });

  it("registers without widening the page catalogue", () => {
    const registry = createPageRegistry();

    registry.register(settingsPage);

    expect(registry.get("settings")?.component).toBe(SettingsPage);
    expect(unknownPageDefinitions(registry)).toEqual([]);
  });
});
