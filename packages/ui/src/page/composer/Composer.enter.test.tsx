// @vitest-environment jsdom
/**
 * Enter sends; it never accepts a suggestion.
 *
 * The send key and the accept key are not the same key. A reader who types a
 * message writes it to be sent, and a list that happens to be open above the box
 * -- because the line starts with a slash word, because a bare command is still
 * one letter short, because the command takes an argument -- must not turn that
 * Enter into an edit. The failure this file pins is exactly that: Enter with a
 * highlighted row rewrote the sentence being typed and sent nothing.
 *
 * Accepting a row is still there, on the keys and pointer that name it: Tab, a
 * click, and the arrow keys that move the highlight before either of them. The
 * IME keeps its Enter, because that Enter picks a candidate the reader has not
 * committed yet, and Shift+Enter keeps the line break.
 *
 * The composer does not decide what an unfinished command means. It hands the
 * line to the page as typed, and the page's submit path answers -- opening the
 * list for a bare slash, refusing an unknown word with a notice. That refusal
 * therefore arrives after the submit rather than in place of it, which is why
 * none of the cases below expects the box to swallow the key.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";

import { Composer, type ComposerProps } from "./Composer.js";

/** Render the composer inside the locale provider it always lives in. */
function show(overrides: Partial<ComposerProps> = {}): {
  readonly onChange: ReturnType<typeof vi.fn>;
  readonly onSend: ReturnType<typeof vi.fn>;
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
    onChange: props.onChange as ReturnType<typeof vi.fn>,
    onSend: props.onSend as ReturnType<typeof vi.fn>,
    rerender: (next) => {
      // A real re-render: the draft is controlled, so "the page handed a
      // different value back" is a render with a new prop.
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
 * Press a key on the box and report whether the page kept the browser default.
 *
 * @param key the `key` value of the keystroke
 * @param init extra keyboard state, such as `shiftKey`
 * @returns `false` when a handler called `preventDefault`
 */
function press(key: string, init: KeyboardEventInit = {}): boolean {
  let keptDefault = true;

  act(() => {
    keptDefault = input().dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
    );
  });

  return keptDefault;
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

/** Park the caret where a click or an arrow key would leave it. */
function setCaret(node: HTMLTextAreaElement, position: number): void {
  node.setSelectionRange(position, position);

  act(() => {
    node.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowLeft", bubbles: true }));
  });
}

describe("Composer Enter", () => {
  it("submits with a highlighted candidate and leaves the draft alone", () => {
    const { onChange, onSend } = show({ value: "/rec" });

    // The list is open on a prefix, so a row is highlighted and it is not the
    // word typed: this is the shape that used to be rewritten into `/recall`.
    expect(menu()).not.toBeNull();
    expect(highlighted()).toBe("recall");

    const keptDefault = press("Enter");

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
    expect(input().value).toBe("/rec");
    // The page owns the send, so the browser's newline must not also happen.
    expect(keptDefault).toBe(false);
  });

  it("submits a bare command whose next level is open", () => {
    const { onChange, onSend } = show({ value: "/compact " });

    // A finished command word with its trailing space opens the level below it.
    // Enter is still the send key: the page decides that `/compact` needs an
    // argument.
    expect(menu()).not.toBeNull();
    expect(highlighted()).toBe("config");

    press("Enter");

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
    expect(input().value).toBe("/compact ");
  });

  it("submits a complete command word with the list open", () => {
    const { onChange, onSend } = show({ value: "/recall" });

    expect(menu()).not.toBeNull();
    expect(highlighted()).toBe("recall");

    press("Enter");

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("submits a command line that already contains a space", () => {
    const { onChange, onSend } = show({ value: "/recall stat" });

    // The token under the caret is a prefix of a declared child, so the list
    // offers `status`. A sentence that starts with a slash word is still a
    // sentence: Enter sends it, and the page answers what `/recall stat` means.
    expect(menu()).not.toBeNull();
    expect(highlighted()).toBe("status");

    press("Enter");

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
    expect(input().value).toBe("/recall stat");
  });

  it("submits a plain sentence with no list at all", () => {
    const { onChange, onSend } = show({ value: "hello there" });

    expect(menu()).toBeNull();

    press("Enter");

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("keeps Tab as the accept key for the highlighted row", () => {
    const { onChange, onSend } = show({ value: "/compa" });

    press("Tab");

    // Filling the word is what Tab is for; it is not a send.
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("/compact ");
    expect(onSend).not.toHaveBeenCalled();
  });

  it("accepts the row the arrow keys moved the highlight to, on Tab", () => {
    const { onChange, onSend } = show({ value: "/re" });

    press("ArrowDown");

    expect(highlighted()).toBe("resume");

    press("Tab");

    expect(onChange).toHaveBeenCalledWith("/resume ");
    expect(onSend).not.toHaveBeenCalled();
  });

  it("keeps a click as an accept", () => {
    const { onChange, onSend } = show({ value: "/" });
    input().focus();

    fireEvent.mouseDown(screen.getByTestId("composer-command-help"));

    // The pointer names a row; it never sends.
    expect(onChange).toHaveBeenCalledWith("/help ");
    expect(onSend).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input());
  });

  it("keeps Shift+Enter a line break with the list open", () => {
    const { onChange, onSend } = show({ value: "/rec" });

    const keptDefault = press("Enter", { shiftKey: true });

    // Neither a pick nor a send: the browser inserts the newline.
    expect(keptDefault).toBe(true);
    expect(onSend).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("leaves Enter to the IME while a composition is open", () => {
    const { onChange, onSend } = show({ value: "/rec" });

    act(() => {
      input().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    });

    const keptDefault = press("Enter");

    // The IME's Enter picks its own candidate: no row is filled and nothing is
    // sent, and the page does not pretend to have consumed the key.
    expect(keptDefault).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();

    act(() => {
      input().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    });

    press("Enter");

    // Once the composition is over, Enter is the send key again.
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("keeps the draft and still sends after Escape closed the list", () => {
    const { onChange, onSend } = show({ value: "/rec" });

    press("Escape");

    expect(menu()).toBeNull();

    press("Enter");

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("sends the line as typed when the caret sits inside a word", () => {
    const { onChange, onSend } = show({ value: "/compa rest" });

    setCaret(input(), 6);

    press("Enter");

    // The page reads the whole line; a caret in the middle of it does not turn
    // Enter into a completion of the word around it.
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
    expect(input().value).toBe("/compa rest");
  });
});
