/**
 * The boot URL and the precedence between the sources that fill it.
 *
 * The shell loads the renderer with `theme`, `contrast`, `locale`, the bridge's
 * version fields and the stored display preferences in one query string, and the
 * first frame paints from those values. The order matters and is not visible in a
 * single object literal at the call site: a stored theme has to override the
 * platform's own combination, which is exactly the precedence this file pins.
 */

import { describe, expect, it } from "vitest";

import { bootUrl } from "../boot-url.js";

/**
 * Parse the query string out of a built URL.
 *
 * @param url the built URL
 * @returns its parameters, in query order
 */
function paramsOf(url: string): [string, string][] {
  return [...new URL(url).searchParams.entries()];
}

describe("the boot URL", () => {
  it("opens the renderer document of the shell", () => {
    // The scheme and the host are the protocol module's, not this module's: the
    // assertion pins that the builder did not invent its own.
    expect(bootUrl([{}])).toBe("app://haruyuki/index.html?");
  });

  it("carries every source in the order it was given", () => {
    const url = bootUrl([{ theme: "light", contrast: "normal", locale: "en" }, { fontScale: "m" }]);

    expect(paramsOf(url)).toEqual([
      ["theme", "light"],
      ["contrast", "normal"],
      ["locale", "en"],
      ["fontScale", "m"],
    ]);
  });

  it("lets a later source replace an earlier one instead of repeating the name", () => {
    const url = bootUrl([
      { theme: "light", contrast: "normal", locale: "en" },
      { theme: "dark", contrast: "high" },
    ]);

    // The stored preference wins, and the query string names each parameter once:
    // a duplicate would leave the renderer to guess which of the two counts.
    expect(paramsOf(url)).toEqual([
      ["theme", "dark"],
      ["contrast", "high"],
      ["locale", "en"],
    ]);
  });

  it("leaves an unset preference out, so the renderer's default applies", () => {
    const url = bootUrl([{ theme: "light", contrast: "normal", locale: "en" }, {}]);

    expect(paramsOf(url).map(([name]) => name)).toEqual(["theme", "contrast", "locale"]);
  });
});
