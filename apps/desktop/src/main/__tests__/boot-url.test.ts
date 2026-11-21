/**
 * The boot URL and the precedence between the sources that fill it.
 *
 * The shell loads the renderer with `theme`, `contrast`, `locale`, the bridge's
 * version fields and the stored display preferences in one query string, and the
 * first frame paints from those values. The order matters and is not visible in a
 * single object literal at the call site: a stored theme has to override the
 * platform's own combination, which is exactly the precedence this file pins.
 *
 * The conversation pair is not a source: it is the runtime's own answer, so it is
 * read from the module that resolved it and carried last.
 */

import { beforeEach, describe, expect, it } from "vitest";

import { bootUrl } from "../boot-url.js";
import { rememberShellConversation } from "../runtime/conversation.js";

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
  // The remembered pair is module state, so every case starts from "the runtime has
  // resolved nothing yet" rather than from whatever the previous case left behind.
  beforeEach(() => {
    rememberShellConversation(null);
  });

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

  it("carries the pair the runtime resolved, after every source", () => {
    rememberShellConversation({ agentId: "agent-a", conversationId: "default" });

    const url = bootUrl([{ theme: "light", locale: "en" }]);

    // Last, so a source cannot name a conversation the engine did not: the pair is the
    // runtime's fact, and the renderer reads it from these two names.
    expect(paramsOf(url)).toEqual([
      ["theme", "light"],
      ["locale", "en"],
      ["agentId", "agent-a"],
      ["conversationId", "default"],
    ]);
  });

  it("carries no pair when the runtime settled on none", () => {
    const url = bootUrl([{ theme: "light" }]);

    expect(paramsOf(url).map(([name]) => name)).toEqual(["theme"]);
  });

  it("lets a caller state that there is no pair for this window", () => {
    rememberShellConversation({ agentId: "agent-a", conversationId: "default" });

    // An explicit `null` overrides the remembered pair: a caller that knows this window
    // must not carry one does not have to clear the runtime's memory to say so.
    expect(paramsOf(bootUrl([{ theme: "light" }], null)).map(([name]) => name)).toEqual(["theme"]);
  });
});
