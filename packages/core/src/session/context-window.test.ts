/**
 * Reading the two places a context window is actually stated.
 *
 * Every case here pins one of the three readings in the module's header, because
 * each one is a place where the obvious implementation fabricates a denominator:
 *
 * - an absent key must not collapse into `null`, or a page that arrives without a
 *   window would clear one an earlier page stated;
 * - `llm_config.context_window` must never become a ceiling: it is a value the
 *   engine derives and fills with a fallback, so it is not a source of a window
 *   even when it carries a plausible number;
 * - a stated but unusable value must read as "no ceiling" rather than as a number
 *   coerced into one.
 */

import { describe, expect, it, vi } from "vitest";

import {
  agentWindow,
  contextLimitWrites,
  conversationWindow,
  conversationWindowOfStart,
  fileConversationWindows,
} from "./context-window.js";

/** The value the engine substitutes into the derived field when the model is unknown. */
const FALLBACK_VALUE = 128_000;

describe("conversationWindow", () => {
  it("reads the window a conversation record states", () => {
    expect(conversationWindow({ id: "c-1", context_window_limit: 400_000 })).toEqual({
      stated: true,
      window: 400_000,
    });
  });

  it("distinguishes an absent key from a stated null", () => {
    // The engine omits the field entirely for a conversation created without a
    // window; that is silence, not an instruction to clear anything.
    expect(conversationWindow({ id: "c-1" })).toEqual({ stated: false });

    // A key that is present says something even when it says "none".
    expect(conversationWindow({ id: "c-1", context_window_limit: null })).toEqual({
      stated: true,
      window: null,
    });
  });

  it("refuses every value that is not a usable ceiling instead of coercing it", () => {
    for (const value of ["400000", 0, -1, Number.NaN, Number.POSITIVE_INFINITY, true, {}]) {
      expect(conversationWindow({ id: "c-1", context_window_limit: value })).toEqual({
        stated: true,
        window: null,
      });
    }
  });

  it("never reads the derived config field beside the authoritative one", () => {
    // The reason is the field, not the number: `llm_config.context_window` is
    // something the engine derives and fills with a fallback when its catalog
    // does not know the model, so it is not a source of a window at all.
    expect(
      conversationWindow({ id: "c-1", llm_config: { context_window: FALLBACK_VALUE } }),
    ).toEqual({ stated: false });

    expect(conversationWindow({ id: "c-1", context_window: 400_000 })).toEqual({
      stated: false,
    });
  });

  it("reports a 128k window like any other number", () => {
    // Reading is not resolving: this module reports what the wire said. A model
    // whose window really is 128k states an ordinary ceiling, and the number is
    // not a reason to hold it back.
    expect(conversationWindow({ context_window_limit: FALLBACK_VALUE })).toEqual({
      stated: true,
      window: FALLBACK_VALUE,
    });
  });

  it("answers silence for anything that is not an object", () => {
    for (const value of [null, undefined, 3, "row", []]) {
      expect(conversationWindow(value)).toEqual({ stated: false });
    }
  });
});

describe("agentWindow", () => {
  it("reads the agent's effective settings out of a start answer", () => {
    expect(agentWindow({ agent: { model_settings: { context_window_limit: 1_000_000 } } })).toEqual(
      { stated: true, window: 1_000_000 },
    );
  });

  it("accepts the agent object on its own as the same reading", () => {
    expect(agentWindow({ model_settings: { context_window_limit: 1_000_000 } })).toEqual({
      stated: true,
      window: 1_000_000,
    });
  });

  it("ignores the derived config field the engine fills with the fallback", () => {
    expect(
      agentWindow({
        agent: {
          model_settings: {},
          llm_config: { context_window: FALLBACK_VALUE },
        },
      }),
    ).toEqual({ stated: false });
  });
});

describe("conversationWindowOfStart", () => {
  it("reads the echoed conversation's own window", () => {
    expect(
      conversationWindowOfStart({ conversation: { id: "c-1", context_window_limit: 400_000 } }),
    ).toEqual({ stated: true, window: 400_000 });
  });

  it("answers silence for a start answer that echoes no window", () => {
    expect(conversationWindowOfStart({ conversation: { id: "c-1" } })).toEqual({
      stated: false,
    });
  });
});

describe("contextLimitWrites", () => {
  it("orders the conversation's own window above the agent's configuration", () => {
    const writes = contextLimitWrites({
      conversation: { id: "c-1", context_window_limit: 400_000 },
      agent: { model_settings: { context_window_limit: 1_000_000 } },
    });

    expect(writes).toEqual([
      { limit: 400_000, source: "conversation-override" },
      { limit: 1_000_000, source: "agent-config" },
    ]);
  });

  it("files nothing for a layer that stated nothing", () => {
    expect(
      contextLimitWrites({ agent: { model_settings: { context_window_limit: 1_000_000 } } }),
    ).toEqual([{ limit: 1_000_000, source: "agent-config" }]);

    expect(contextLimitWrites({ conversation: { id: "c-1" }, agent: {} })).toEqual([]);
  });

  it("hands back an unusable stated value as a clearing write", () => {
    expect(contextLimitWrites({ conversation: { context_window_limit: "400000" } })).toEqual([
      { limit: null, source: "conversation-override" },
    ]);
  });

  it("answers an immutable empty list when the payload names no window", () => {
    const writes = contextLimitWrites(null);

    expect(writes).toEqual([]);
    expect(Object.isFrozen(writes)).toBe(true);
  });
});

describe("fileConversationWindows", () => {
  it("files only the rows that state a window, and counts them", () => {
    const write = vi.fn();

    const filed = fileConversationWindows(
      [
        { id: "c-1", context_window_limit: 400_000 },
        { id: "c-2" },
        { id: "c-3", context_window_limit: 8_000 },
      ],
      write,
    );

    expect(filed).toBe(2);
    expect(write.mock.calls).toEqual([
      ["c-1", 400_000, "conversation-override"],
      ["c-3", 8_000, "conversation-override"],
    ]);
  });

  it("skips a row it cannot address rather than dropping its neighbours", () => {
    const write = vi.fn();

    const filed = fileConversationWindows(
      [null, 3, {}, { id: "" }, { id: "c-9", context_window_limit: 4_000 }],
      write,
    );

    expect(filed).toBe(1);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith("c-9", 4_000, "conversation-override");
  });

  it("files nothing when no row states a window", () => {
    const write = vi.fn();

    expect(fileConversationWindows([{ id: "c-1" }, { id: "c-2" }], write)).toBe(0);
    expect(write).not.toHaveBeenCalled();
  });
});
