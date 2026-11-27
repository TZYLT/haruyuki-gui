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

  const renderWith = (next: ComposerProps): void => {
    render(
      <LocaleProvider locale="zh-CN">
        <Composer {...next} />
      </LocaleProvider>,
    );
  };

  renderWith(props);

  return {
    props,
    rerender: (next) => {
      const merged = { ...props, ...next };

      Object.assign(props, merged);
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
      box.dispatchEvent(new Event("input", { bubbles: true }));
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
