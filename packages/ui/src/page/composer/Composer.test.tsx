// @vitest-environment jsdom
/**
 * The composer's four rules.
 *
 * The interesting ones are not "it renders": they are the three ways a chat box
 * betrays its user -- sending a half-typed IME candidate, sending nothing at all
 * because the text was spaces, and letting two clicks start two turns. Each of
 * those has a test that fails if its guard is removed.
 */

import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";

import { Composer, type ComposerProps } from "./Composer.js";

/** Render the composer inside the locale provider it always lives in. */
function show(overrides: Partial<ComposerProps> = {}): {
  readonly props: ComposerProps;
  readonly rerender: (next: Partial<ComposerProps>) => void;
} {
  const props: ComposerProps = {
    value: "",
    onChange: vi.fn(),
    onSend: vi.fn(),
    onStop: vi.fn(),
    state: "idle",
    ...overrides,
  };

  const element = (next: ComposerProps) => (
    <LocaleProvider locale="zh-CN">
      <Composer {...next} />
    </LocaleProvider>
  );

  const { rerender: rerenderTree } = render(element(props));

  return {
    props,
    rerender: (next) => {
      // A real re-render, not just a bookkeeping update: the draft is controlled,
      // so "the page handed a different value back" is a render with a new prop,
      // and a test that only rewrote the object would assert against a component
      // that never saw the keystroke.
      const merged = { ...props, ...next };

      Object.assign(props, merged);
      rerenderTree(element(merged));
    },
  };
}

/** The textarea the test types into. */
function input(): HTMLTextAreaElement {
  return screen.getByTestId("composer-input") as HTMLTextAreaElement;
}

/**
 * Put text into the box the way a keystroke would.
 *
 * A plain assignment does not reach a controlled input: React tracks the DOM
 * value it last wrote, so the prototype setter is used to make the element look
 * changed before the input event is dispatched.
 *
 * @param node the textarea to fill
 * @param text the text it should hold
 */
function setText(node: HTMLTextAreaElement, text: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;

  setter?.call(node, text);
}

describe("Composer", () => {
  it("sends on Enter and reports the text it holds", () => {
    const onSend = vi.fn();

    show({ value: "hello", onSend });

    input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("does not send on Shift+Enter", () => {
    const onSend = vi.fn();

    show({ value: "hello", onSend });

    input().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true }),
    );

    expect(onSend).not.toHaveBeenCalled();
  });

  it("does not send while an IME is composing a candidate", () => {
    const onSend = vi.fn();

    show({ value: "nihao", onSend });

    input().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    expect(onSend).not.toHaveBeenCalled();

    // A later Enter, after the candidate was committed, is a send again.
    input().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("disables sending for whitespace-only text", () => {
    show({ value: "   \n " });

    expect((screen.getByTestId("composer-send") as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows the stop control instead of send while a turn is running", () => {
    show({ value: "", state: "streaming" });

    expect(screen.queryByTestId("composer-send")).toBeNull();
    expect(screen.getByTestId("composer-stop")).toBeTruthy();
  });

  it("disables the box while a turn is running", () => {
    show({ value: "held", state: "streaming" });

    expect(input().disabled).toBe(true);
  });

  it("keeps the text after a failed send", () => {
    // The value is the draft, so a failure must not be represented by clearing
    // it: the page passes the same string back and the box shows it.
    show({ value: "please retry", state: "idle", error: "the channel closed" });

    expect(input().value).toBe("please retry");
    expect(screen.getByTestId("composer-hint").textContent).toContain("the channel closed");
  });

  it("says a turn was stopped rather than showing a stale error", () => {
    show({ value: "", state: "stopped" });

    expect(screen.getByTestId("composer-hint").textContent).toContain("已中断");
  });

  it("locks the box and both actions without adding a sentence", () => {
    show({ value: "held", locked: true });

    // Read-only rather than disabled: the text is still there to select and
    // copy, and the reader can put the caret in it.
    expect(input().readOnly).toBe(true);
    expect(input().disabled).toBe(false);
    expect((screen.getByTestId("composer-send") as HTMLButtonElement).disabled).toBe(true);

    // The focused panel is the explanation. A sentence such as "the input is in
    // another panel" would describe a focus the reader can already see.
    expect(screen.queryByTestId("composer-hint")).toBeNull();
  });

  it("does not send from a locked box", () => {
    const onSend = vi.fn();

    show({ value: "held", locked: true, onSend });

    input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    expect(onSend).not.toHaveBeenCalled();
  });

  it("disables stopping while locked", () => {
    show({ value: "", state: "streaming", locked: true });

    expect((screen.getByTestId("composer-stop") as HTMLButtonElement).disabled).toBe(true);
  });

  it("marks an unread draft instead of drawing it as an empty one", () => {
    show({ value: undefined });

    expect(input().getAttribute("data-draft-state")).toBe("unread");
    expect(input().getAttribute("aria-busy")).toBe("true");

    // No placeholder: an empty draft invites typing, and this box has not been
    // read yet. It is still typeable, because a host that never answers the read
    // must not leave the reader with a keyboard that goes nowhere.
    expect(input().placeholder).toBe("");
    expect(input().readOnly).toBe(false);
  });

  it("draws a completed read of nothing as a known, empty box", () => {
    show({ value: null });

    expect(input().getAttribute("data-draft-state")).toBe("absent");
    expect(input().getAttribute("aria-busy")).toBeNull();
    expect(input().placeholder).not.toBe("");
    expect(input().readOnly).toBe(false);
  });

  it("draws an empty draft as text the reader cleared", () => {
    show({ value: "" });

    expect(input().getAttribute("data-draft-state")).toBe("empty");
    expect(input().value).toBe("");
    expect(input().readOnly).toBe(false);
  });

  it("does not report a composing string, only the committed text", () => {
    const onChange = vi.fn();

    show({ value: "", onChange });

    const box = input();

    box.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));

    act(() => {
      setText(box, "nihao");
      // A candidate step says so itself; the browser reports `isComposing` on
      // every change a composition makes, and that flag -- not this component's
      // memory of the composition -- is what tells a candidate from a commit.
      box.dispatchEvent(
        new InputEvent("input", { bubbles: true, data: "nihao", isComposing: true }),
      );
    });

    // The candidate is the IME's, not the draft's: mirroring it would put half a
    // word into the shared store and into every other panel.
    expect(onChange).not.toHaveBeenCalled();

    act(() => {
      setText(box, "你好");
      box.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    });

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("你好");
  });

  it("hands the page its own textarea, already focused-able", () => {
    const ref: { current: HTMLTextAreaElement | null } = { current: null };

    show({ inputRef: ref });

    // The page reaches the box through this ref rather than by querying for a
    // test id, so it must be the live element and not a copy of one.
    expect(ref.current).toBe(input());
    expect(ref.current?.isConnected).toBe(true);

    ref.current?.focus();

    expect(document.activeElement).toBe(input());
  });
});

/**
 * Press a key on the box, the way a reader would.
 *
 * Wrapped in `act` because the handlers move React state (the highlight, the
 * open flag) as well as calling back: a bare dispatch leaves those updates
 * unflushed, and the next query would read the render from before the key.
 *
 * @param key the `key` value of the keystroke
 * @param init extra keyboard state, such as `shiftKey`
 */
function press(key: string, init: KeyboardEventInit = {}): void {
  const target = input();

  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...init }));
  });
}

/** The candidate list, or `null` when it is closed. */
function menu(): HTMLElement | null {
  return screen.queryByTestId("composer-commands");
}

/** The highlighted row's word, or `null` when nothing is open. */
function highlighted(): string | null {
  const active_ = menu()?.querySelector('[data-active="true"] .hz-composer__command-name');

  return active_?.textContent?.replace("/", "") ?? null;
}

describe("Composer command completion", () => {
  it("opens on a bare slash and offers the tree's roots in menu order", () => {
    show({ value: "/" });

    expect(menu()).not.toBeNull();
    // The tree's order, not an alphabetical list: the first root is the one the
    // keyboard starts on.
    expect(highlighted()).toBe("agent");

    // The tree's declared order is the menu order, including the settings row the
    // flat table grew late: it sits after config and before messages.
    const words = screen
      .getAllByRole("option")
      .map((option) => option.querySelector(".hz-composer__command-name")?.textContent);

    expect(words.indexOf("/config")).toBeGreaterThanOrEqual(0);
    expect(words.indexOf("/config")).toBeLessThan(words.indexOf("/settings"));
    expect(words.indexOf("/settings")).toBeLessThan(words.indexOf("/messages"));

    expect(screen.getByTestId("composer-command-compact")).toBeTruthy();
    // The engine command is still hidden by the transition property: the runtime
    // has not advertised it, and the old rule did not show it either.
    expect(screen.queryByTestId("composer-command-reload")).toBeNull();
  });

  it("never offers the engine command before the runtime advertises it", () => {
    show({ value: "/", commandSupport: { reload: "unknown" } });

    expect(screen.queryByTestId("composer-command-reload")).toBeNull();
  });

  it("offers the engine command once the runtime supports it", () => {
    show({ value: "/", commandSupport: { reload: "supported" } });

    expect(screen.getByTestId("composer-command-reload")).toBeTruthy();
  });

  it("narrows the list as the word grows", () => {
    show({ value: "/hel" });

    expect(screen.getAllByRole("option")).toHaveLength(1);
    expect(highlighted()).toBe("help");
  });

  it("moves the highlight with the arrow keys and wraps", () => {
    show({ value: "/", commandSupport: { reload: "supported" } });

    expect(highlighted()).toBe("agent");

    press("ArrowDown");
    expect(highlighted()).toBe("model");

    press("ArrowUp");
    expect(highlighted()).toBe("agent");

    // The list opens on the first root, so an Up from the top lands on the last
    // one rather than going nowhere.
    press("ArrowUp");
    expect(highlighted()).toBe("topic");
  });

  it("submits on Enter without writing the highlighted word", () => {
    const onSend = vi.fn();
    const onChange = vi.fn();

    show({ value: "/", onChange, onSend });

    // The list is open on the full root list and the first row is highlighted.
    // Enter is still the send key: the page reads `/` and answers with its own
    // list opening, not with a word the reader never picked.
    press("Enter");

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
    expect(input().value).toBe("/");
  });

  it("submits on the Enter after Tab accepted a row", () => {
    const onSend = vi.fn();
    const onChange = vi.fn();
    const { rerender } = show({ value: "/hel", onChange, onSend });

    press("Tab");

    // The pick wrote `/help ` into the draft; the page hands it back, the list
    // has closed for that text, and the next Enter is an ordinary submit.
    expect(onChange).toHaveBeenCalledWith("/help ");

    rerender({ value: "/help " });
    press("Enter");

    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("closes on Escape and keeps the draft", () => {
    const onChange = vi.fn();

    show({ value: "/c", onChange });

    press("Escape");

    expect(menu()).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    expect(input().value).toBe("/c");
  });

  it("reopens the list once the draft changes after a dismissal", () => {
    const { rerender } = show({ value: "/c" });

    press("Escape");
    expect(menu()).toBeNull();

    // The dismissal is scoped to that exact draft, so the next keystroke -- a
    // different draft -- asks the question again.
    rerender({ value: "/co" });

    expect(menu()).not.toBeNull();
  });

  it("keeps Shift+Enter a line break even while the list is open", () => {
    const onSend = vi.fn();
    const onChange = vi.fn();

    show({ value: "/", onChange, onSend });

    press("Enter", { shiftKey: true });

    expect(onSend).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("lets the IME keep its Enter while the list is open", () => {
    const onSend = vi.fn();
    const onChange = vi.fn();

    show({ value: "/", onChange, onSend });

    input().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    press("Enter");

    // The candidate pick belongs to the IME: no word is inserted and nothing is
    // sent, even though the list is open.
    expect(onChange).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();

    input().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));

    press("Enter");

    // The composition is over, so the same key is the send key again -- and it
    // still does not write the highlighted row into the draft.
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("ignores the arrow keys while an IME is composing", () => {
    show({ value: "/", commandSupport: { reload: "supported" } });

    input().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    press("ArrowDown");

    // The IME owns the arrows during composition; moving our highlight would
    // desynchronise the candidate window from the word it is composing.
    expect(highlighted()).toBe("agent");
  });

  it("does not open on a path", () => {
    show({ value: "/tmp/test" });

    expect(menu()).toBeNull();
  });

  it("does not open on a multi-line draft", () => {
    show({ value: "/help\nmore" });

    expect(menu()).toBeNull();
  });

  it("does not open on a padded draft", () => {
    show({ value: " /help" });

    expect(menu()).toBeNull();
  });

  it("stays closed in the read-only panel", () => {
    show({ value: "/", locked: true });

    expect(menu()).toBeNull();
  });

  it("keeps the list's accessible name from the caller", () => {
    show({ value: "/", commandMenuLabel: "Commands" });

    expect(menu()?.getAttribute("aria-label")).toBe("Commands");
    expect(input().getAttribute("aria-controls")).toBe(menu()?.id);
    expect(input().getAttribute("aria-expanded")).toBe("true");
    expect(input().getAttribute("aria-activedescendant")).toBe(
      screen.getAllByRole("option")[0]?.id,
    );
  });

  it("opens on the signal without a slash, as /help needs", () => {
    show({ value: "", openCommandMenuSignal: 1 });

    expect(menu()).not.toBeNull();
    // The draft is untouched: opening a list is not typing.
    expect(input().value).toBe("");
  });

  it("closes the signal-opened list when the reader types a message", () => {
    const onSend = vi.fn();
    const onChange = vi.fn();
    const { rerender } = show({ value: "", openCommandMenuSignal: 1, onChange, onSend });

    expect(menu()).not.toBeNull();

    // The page cleared the box after /help; the reader now writes a sentence.
    rerender({ value: "hello" });

    expect(menu()).toBeNull();

    press("Enter");

    // The hard failure this guards is a leftover flag: Enter would have run the
    // pick branch and replaced "hello" with "/compact" instead of sending it.
    expect(onChange).not.toHaveBeenCalled();
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("keeps the signal-opened list usable for a slash word", () => {
    const { rerender } = show({
      value: "",
      openCommandMenuSignal: 1,
      commandSupport: { reload: "supported" },
    });

    expect(menu()).not.toBeNull();

    // Typing a slash after the signal is a command draft again, so the list
    // narrows by the prefix rather than staying on the full offer. Root matching
    // is containment, so every root that carries the typed run is offered, in
    // the tree's order.
    rerender({ value: "/re" });

    expect(screen.getAllByRole("option")).toHaveLength(6);
    expect(highlighted()).toBe("recall");
    expect(screen.getByTestId("composer-command-reload")).toBeTruthy();
    expect(screen.getByTestId("composer-command-reflect")).toBeTruthy();
  });

  it("does not reopen a signal-opened list after the draft moved on and back", () => {
    const { rerender } = show({ value: "", openCommandMenuSignal: 1 });

    expect(menu()).not.toBeNull();

    rerender({ value: "hello" });
    expect(menu()).toBeNull();

    // The opening belonged to the empty draft. Returning to it by backspacing is
    // a new draft, not a replay of the signal.
    rerender({ value: "" });
    expect(menu()).toBeNull();
  });
});

/**
 * A line the list would rewrite still reaches the page as typed.
 *
 * The failure these cases cover is the one a reader hits by writing a command
 * with an argument: the list stays open over the word being typed, and a key that
 * rewrote the line would drop the argument before the page could refuse it. Every
 * case below drives the keyboard, because what the box sends is decided in a key
 * handler and a parser-level test would not see the difference.
 */
describe("Composer command lines with arguments", () => {
  it.each(["/compact invalid-arg", "/comp foo", "/COMPACT x", "/Compact x"])(
    "offers no candidate for %s",
    (value) => {
      show({ value, commandSupport: { reload: "supported" } });

      // Nothing is offered, because every row the list could show would be
      // written in place of the whole line.
      expect(menu()).toBeNull();
    },
  );

  it("keeps the text and submits instead of picking", () => {
    const onSend = vi.fn();
    const onChange = vi.fn();

    show({ value: "/compact invalid-arg", onChange, onSend });

    press("Enter");

    // The refusal is the submit path's answer, not a rewrite: the page decides
    // what an argument-carrying command means, and it needs the line as typed.
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
    expect(input().value).toBe("/compact invalid-arg");
  });

  it("keeps the arguments when the name is only a prefix", () => {
    const onSend = vi.fn();
    const onChange = vi.fn();

    // `/comp` alone completes; `/comp foo` does not, and the argument is what the
    // unknown-command answer has to quote back.
    show({ value: "/comp foo", onChange, onSend });

    expect(menu()).toBeNull();

    press("Enter");

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("does not fold a capitalised command into a command", () => {
    const onSend = vi.fn();
    const onChange = vi.fn();

    show({ value: "/COMPACT x", onChange, onSend });

    press("Enter");

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("keeps Shift+Enter a line break on a finished command line", () => {
    const onSend = vi.fn();
    const onChange = vi.fn();

    show({ value: "/compact invalid-arg", onChange, onSend });

    press("Enter", { shiftKey: true });

    // Neither a pick nor a submit: a reader may want a second line in the draft.
    expect(onSend).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("submits on Enter after a bare command and a space", () => {
    const onSend = vi.fn();
    const onChange = vi.fn();

    // A trailing space moves the list to the next level: the word is finished and
    // what follows it is a declared subcommand. Enter still sends the line as it
    // stands; the page decides that `/compact` is missing its argument.
    show({ value: "/compact ", onChange, onSend });

    expect(menu()).not.toBeNull();

    press("Enter");

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
    expect(input().value).toBe("/compact ");
  });

  it("submits a word that has no arguments yet instead of completing it", () => {
    const onChange = vi.fn();
    const onSend = vi.fn();

    show({ value: "/compa", onChange, onSend });

    expect(menu()).not.toBeNull();

    press("Enter");

    // The list exists to offer the word, but Enter is not the key that takes it:
    // the line goes to the page as typed.
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
    expect(input().value).toBe("/compa");
  });

  it("does not open the /help list over a line with arguments", () => {
    const { rerender } = show({ value: "/compact invalid-arg", openCommandMenuSignal: 1 });

    // The explicit opening is for a draft with no line to protect. It must not
    // turn a finished command line into a list Enter can rewrite.
    expect(menu()).toBeNull();

    rerender({ value: "/compact" });
    expect(menu()).not.toBeNull();
  });
});

/**
 * A Windows IME commit, in the order the browser really delivers it.
 *
 * The tail of this sequence is what a reader loses text to. The compositor's
 * text is never the draft's, so the box has to hold it while it exists, and the
 * commit has to be written exactly once -- the `compositionend` may report the
 * box's *old* value while the chosen text arrives in the input that follows, or
 * the chosen text may be there already and the following input repeat it.
 */
describe("Composer Windows IME commits", () => {
  /** Start a composition and report candidate steps the way an IME does. */
  function compose(box: HTMLTextAreaElement, steps: readonly string[]): void {
    act(() => {
      box.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
    });

    for (const step of steps) {
      act(() => {
        setText(box, step);
        box.dispatchEvent(
          new InputEvent("input", { bubbles: true, data: step, isComposing: true }),
        );
      });
    }
  }

  it("keeps the candidate on screen across a render, and commits it once", () => {
    const onChange = vi.fn();
    const { rerender } = show({ value: "", onChange });

    const box = input();

    compose(box, ["n", "ni"]);

    // Nothing reached the draft while the candidate was open.
    expect(onChange).not.toHaveBeenCalled();

    // A streaming tick: the page re-renders with the same draft while the
    // candidate window is open. The controlled value must not win here, or the
    // reader's composition disappears from the box mid-word.
    rerender({});

    expect(box.value).toBe("ni");

    // The commit. This build reports the box's old value at `compositionend`,
    // and the chosen text arrives in the input that follows.
    act(() => {
      setText(box, "");
      box.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "你" }));
    });

    act(() => {
      setText(box, "你");
      box.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          data: "你",
          isComposing: false,
          inputType: "insertText",
        }),
      );
    });

    // One write, for the one keystroke that chose the candidate.
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("你");
  });

  it("commits when the chosen text is already there at compositionend", () => {
    const onChange = vi.fn();

    show({ value: "", onChange });

    const box = input();

    compose(box, ["n", "ni"]);

    act(() => {
      setText(box, "你");
      box.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "你" }));
    });

    // The input that repeats the same text is the same keystroke, not a second.
    act(() => {
      setText(box, "你");
      box.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          data: "你",
          isComposing: false,
          inputType: "insertText",
        }),
      );
    });

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("你");
  });

  it("commits when the build never sends compositionend at all", () => {
    const onChange = vi.fn();

    show({ value: "", onChange });

    const box = input();

    act(() => {
      box.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
    });
    act(() => {
      setText(box, "ni");
      box.dispatchEvent(new InputEvent("input", { bubbles: true, data: "ni", isComposing: true }));
    });

    // The chosen text arrives with the composing flag already cleared and no
    // `compositionend` around it. Dropping it is the bug: the box would fall
    // back to the empty draft and the candidate would vanish.
    act(() => {
      setText(box, "你");
      box.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          data: "你",
          isComposing: false,
          inputType: "insertText",
        }),
      );
    });

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("你");
  });

  it("sends on the Enter after a candidate was chosen", () => {
    const onChange = vi.fn();
    const onSend = vi.fn();
    const { rerender } = show({ value: "", onChange, onSend });

    const box = input();

    compose(box, ["n", "ni"]);

    act(() => {
      setText(box, "你");
      box.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "你" }));
    });

    // The page hands the committed text back, as it does in the app.
    rerender({ value: "你" });

    expect(onChange).toHaveBeenCalledTimes(1);

    press("Enter");

    // The pick's Enter is not a send; the Enter after it is.
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("leaves nothing behind when the composition is cancelled", () => {
    const onChange = vi.fn();

    show({ value: "", onChange });

    const box = input();

    compose(box, ["n", "ni"]);

    act(() => {
      setText(box, "");
      box.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));
    });

    // Esc in the candidate window abandons the composition: no text, no write.
    expect(onChange).not.toHaveBeenCalled();
    expect(box.value).toBe("");
  });
});

/**
 * A composition that never ends.
 *
 * The box used to keep the IME's state in a ref that only `compositionend`
 * cleared. That event is not guaranteed: a blur, an outside focus change, or an
 * IME that cancels itself can all end a composition without it, and the ref then
 * stayed `true` for the life of the panel -- refusing every keystroke, English
 * included, until the page was remounted. The event's own `isComposing` is the
 * authority here; the ref is only a hint for the keys that arrive outside a
 * change event.
 */
describe("Composer IME state that never ends", () => {
  /** Start a composition and report one candidate step. */
  function startComposing(box: HTMLTextAreaElement): void {
    act(() => {
      box.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
    });
    act(() => {
      setText(box, "ni");
      box.dispatchEvent(new InputEvent("input", { bubbles: true, data: "ni", isComposing: true }));
    });
  }

  it("accepts English typing after a composition that never ended", () => {
    const onChange = vi.fn();

    show({ value: "", onChange });

    const box = input();

    startComposing(box);

    expect(onChange).not.toHaveBeenCalled();

    // No compositionend ever arrives; the reader types a plain command. The
    // change says it is not composing, so it is theirs.
    act(() => {
      setText(box, "/compact");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("/compact");
  });

  it("accepts typing after the box loses focus mid-composition", () => {
    const onChange = vi.fn();

    show({ value: "", onChange });

    const box = input();

    startComposing(box);

    // Switching away mid-candidate: the IME will never commit this text, and
    // the box must stop waiting for an event that is not coming.
    act(() => {
      box.dispatchEvent(new FocusEvent("blur", { bubbles: true }));
    });

    act(() => {
      setText(box, "hi");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("hi");
  });

  it("does not keep the IME's text after a cancelled composition", () => {
    const onChange = vi.fn();

    show({ value: "", onChange });

    const box = input();

    startComposing(box);

    act(() => {
      setText(box, "");
      box.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));
    });

    // Esc abandoned the candidate: nothing was committed, nothing is shown.
    expect(onChange).not.toHaveBeenCalled();
    expect(box.value).toBe("");

    // And the box still takes the reader's next keystroke.
    act(() => {
      setText(box, "/help");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("/help");
  });

  it("still refuses to send on the Enter that picks a candidate", () => {
    const onSend = vi.fn();

    show({ value: "", onSend });

    const box = input();

    startComposing(box);

    press("Enter");

    // The IME owns that Enter.
    expect(onSend).not.toHaveBeenCalled();
  });
});
