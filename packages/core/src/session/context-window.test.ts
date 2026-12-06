/**
 * Reading the places a context window is actually stated.
 *
 * Every case here pins one of the readings in the module's header, because each
 * one is a place where the obvious implementation fabricates a denominator:
 *
 * - an absent key must not collapse into `null`, or a page that arrives without a
 *   window would clear one an earlier page stated;
 * - `llm_config.context_window` is not a denominator field: the engine fills it
 *   with its own 128000 fallback, so it reads as "not stated" rather than as a
 *   ceiling a page may divide by;
 * - a stated but unusable value must read as "no ceiling" rather than as a number
 *   coerced into one.
 *
 * The catalogue layer is read by its own module and pinned by its own cases; this
 * file covers the two fields a `runtime_start` answer states.
 */

import { describe, expect, it, vi } from "vitest";

import {
  agentWindow,
  contextLimitWrites,
  conversationWindow,
  conversationWindowOfStart,
  fileConversationWindows,
} from "./context-window.js";

/** A window the engine may substitute into a derived field when the model is unknown. */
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

  it("reads only the field a conversation record spells its window with", () => {
    // A conversation's own window has one spelling. `llm_config.context_window`
    // is the agent's resolved configuration and is never read as a denominator.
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

  it("does not read llm_config.context_window as a ceiling", () => {
    // The engine resolves `llm_config.context_window` itself and writes its own
    // 128000 fallback there when the user set nothing. A fallback is not a
    // denominator, so the field answers "not stated" - in either nesting, and
    // whether or not the model settings say anything.
    expect(
      agentWindow({
        agent: {
          model_settings: {},
          llm_config: { context_window: FALLBACK_VALUE },
        },
      }),
    ).toEqual({ stated: false });

    expect(agentWindow({ llm_config: { context_window: 200_000 } })).toEqual({ stated: false });
  });

  it("keeps the agent's own field when llm_config states something else", () => {
    expect(
      agentWindow({
        agent: {
          model_settings: { context_window_limit: 1_000_000 },
          llm_config: { context_window: 200_000 },
        },
      }),
    ).toEqual({ stated: true, window: 1_000_000 });
  });

  it("reports a stated model setting that names no ceiling as unusable", () => {
    // The engine said something about the field that outranks everything else,
    // and `llm_config` does not win just because its number looks better.
    expect(
      agentWindow({
        agent: {
          model_settings: { context_window_limit: 0 },
          llm_config: { context_window: 200_000 },
        },
      }),
    ).toEqual({ stated: true, window: null });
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

  it("files the agent's value as its own layer, not as a resolution of the model", () => {
    // The engine writes `model_settings.context_window_limit` itself, from the
    // catalog entry, when it creates an agent. Filing it as the agent's layer is
    // what keeps it separate from the catalog layer in the resolver; merging the
    // two into one write would make a stale copy answer as the model's current
    // window.
    const writes = contextLimitWrites({
      agent: { model_settings: { context_window_limit: 128_000 } },
    });

    expect(writes).toEqual([{ limit: 128_000, source: "agent-config" }]);
    expect(writes[0]?.source).not.toBe("model-catalog");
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
