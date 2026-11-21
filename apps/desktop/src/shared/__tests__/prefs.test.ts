/**
 * The display-preference contract.
 *
 * Two things here cannot be checked by reading one file: that the three density
 * strings the transport accepts are the three the renderer's token layer defines,
 * and that both channels are in the one allowlist the preload compares against. A
 * typo in either is invisible until a user's density silently stops surviving a
 * restart, so both are asserted against the real tables rather than copies.
 */

import { DEFAULT_FONT_SCALE, FONT_SCALES } from "@haruyuki/ui";
import { describe, expect, it } from "vitest";

import {
  BRIDGE_CHANNEL_NAMES,
  CHANNEL_ALLOWLIST,
  PREF_FONT_SCALES,
  PREF_FONT_SCALE_KEY,
  asPrefFontScale,
  guardChannel,
  isPrefFontScale,
} from "../bridge.js";

describe("the display-preference channels", () => {
  it("are allowlisted, so the preload will pass them through", () => {
    expect(CHANNEL_ALLOWLIST).toContain(BRIDGE_CHANNEL_NAMES.prefsState);
    expect(CHANNEL_ALLOWLIST).toContain(BRIDGE_CHANNEL_NAMES.prefsSave);
  });

  it("pass both the naming grammar and the allowlist guard", () => {
    for (const name of [BRIDGE_CHANNEL_NAMES.prefsState, BRIDGE_CHANNEL_NAMES.prefsSave]) {
      expect(guardChannel(name)).toEqual({ ok: true, channel: "control" });
    }
  });

  it("carry the preference key the store writes", () => {
    expect(PREF_FONT_SCALE_KEY).toBe("ui.fontScale");
  });
});

describe("the density values the transport accepts", () => {
  it("are exactly the token layer's three", () => {
    // The renderer applies density through `applyFontScale` and nothing else; this
    // is the drift check that keeps the transport from accepting a string the
    // token layer has no step for.
    expect([...PREF_FONT_SCALES]).toEqual([...FONT_SCALES]);
    expect(PREF_FONT_SCALES).toContain(DEFAULT_FONT_SCALE);
  });

  it("are accepted, and nothing else is", () => {
    for (const value of ["s", "m", "l"]) {
      expect(isPrefFontScale(value)).toBe(true);
      expect(asPrefFontScale(value)).toBe(value);
    }

    for (const value of ["", "s ", "S", "xl", 1, null, undefined, ["s"], { scale: "s" }]) {
      expect(isPrefFontScale(value)).toBe(false);
      expect(asPrefFontScale(value)).toBeNull();
    }
  });
});
