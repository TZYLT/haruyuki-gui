// @vitest-environment jsdom
/**
 * Accepting a completion candidate edits the word, not the line.
 *
 * The failure these cases cover is the one a reader hits with the caret in the
 * middle of a command: a pick that rewrote the whole draft would delete text
 * parked after the caret, and one that forgot the separator would leave `/help`
 * glued to the next word. The caret is part of the contract too -- after a fill
 * the reader must be able to keep typing where the word ends, not where the line
 * starts. The IME cases are here because a composition owns the pointer as well
 * as the keyboard.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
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

/** Press a key on the box, the way a reader would. */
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

/**
 * Park the caret where a click or an arrow key would leave it.
 *
 * The component reads the caret from the element, so a test has to make the
 * element carry one: `setSelectionRange` is what the browser does, and a keyup --
 * the event after the arrow key that moved the caret -- is what reports it.
 *
 * @param node the textarea to move the caret in
 * @param position offset from the start of its text
 */
function setCaret(node: HTMLTextAreaElement, position: number): void {
  node.setSelectionRange(position, position);

  act(() => {
    node.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowLeft", bubbles: true }));
  });
}

describe("Composer candidate insertion", () => {
  it("fills the word and its separating space on Tab", () => {
    const onChange = vi.fn();
    const onSend = vi.fn();

    show({ value: "/compa", onChange, onSend });

    press("Tab");

    expect(onChange).toHaveBeenCalledWith("/compact ");
    expect(onSend).not.toHaveBeenCalled();
  });

  it("fills the word and its separating space on a click", () => {
    const onChange = vi.fn();
    const onSend = vi.fn();

    show({ value: "/", onChange, onSend });
    input().focus();

    const cancelled = fireEvent.mouseDown(screen.getByTestId("composer-command-help"));

    expect(onChange).toHaveBeenCalledWith("/help ");
    expect(onSend).not.toHaveBeenCalled();
    // `mousedown` default was prevented, so the box keeps the keyboard.
    expect(cancelled).toBe(false);
    expect(document.activeElement).toBe(input());
  });

  it("submits on Enter and keeps text after the caret", () => {
    const onChange = vi.fn();
    const onSend = vi.fn();

    show({ value: "/compa rest", onChange, onSend });

    // The caret sits at the end of the word being typed, with another token
    // parked after it. Enter is the send key even so: the word is not completed,
    // and the line reaches the page exactly as typed.
    setCaret(input(), 6);
    press("Enter");

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
    expect(input().value).toBe("/compa rest");
  });

  it("keeps text after the token and places the caret after the word", () => {
    const onChange = vi.fn();
    const { rerender } = show({ value: "/compa rest", onChange });

    setCaret(input(), 6);
    press("Tab");

    expect(onChange).toHaveBeenCalledWith("/compact rest");

    rerender({ value: "/compact rest" });

    // The word ends before the existing space, so the separator was not doubled
    // and the caret sits at the end of the completed word.
    expect(input().selectionStart).toBe("/compact".length);
  });

  it("keeps the caret where it was when Escape closes the list", () => {
    show({ value: "/comp" });

    setCaret(input(), 3);
    press("Escape");

    expect(menu()).toBeNull();
    expect(input().selectionStart).toBe(3);
  });

  it("does not fill on Tab or a click while an IME is composing", () => {
    const onChange = vi.fn();

    show({ value: "/comp", onChange });

    input().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));

    press("Tab");
    fireEvent.mouseDown(screen.getByTestId("composer-command-compact"));

    expect(onChange).not.toHaveBeenCalled();
  });

  it("leaves Escape to the IME while the list is open", () => {
    show({ value: "/context" });

    input().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    press("Escape");

    // The IME's Escape cancels its candidate window; the list must not close
    // underneath it.
    expect(menu()).not.toBeNull();

    input().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    press("Escape");

    expect(menu()).toBeNull();
  });
});

/**
 * The command tree below the first word.
 *
 * The flat table this composer grew up on had one level: every row replaced the
 * command word and nothing followed it. The tree adds declared children and flag
 * windows, and these cases pin the two things a list cannot guess: which token an
 * accept rewrites, and that Enter sends the line instead of filling it.
 */
describe("Composer command tree", () => {
  it("opens the next level after a finished word and fills it with a space", () => {
    const onChange = vi.fn();
    const onSend = vi.fn();
    const { rerender } = show({ value: "/context ", onChange, onSend });

    expect(screen.getAllByRole("option")).toHaveLength(2);
    expect(screen.getByTestId("composer-command-context.limit")).toBeTruthy();
    expect(screen.getByTestId("composer-command-context.pending")).toBeTruthy();

    press("Tab");

    expect(onChange).toHaveBeenCalledWith("/context limit ");
    expect(onSend).not.toHaveBeenCalled();

    // The page hands the filled draft back, and the list has moved down a level
    // on its own: the separator is what opened it.
    rerender({ value: "/context limit " });

    expect(menu()).not.toBeNull();
    expect(screen.getByTestId("composer-command-context.limit.--override")).toBeTruthy();
  });

  it("offers a flag from the command's own window", () => {
    const onChange = vi.fn();
    const onSend = vi.fn();

    show({ value: "/context limit --o", onChange, onSend });

    expect(screen.getAllByRole("option")).toHaveLength(1);

    press("Tab");

    expect(onChange).toHaveBeenCalledWith("/context limit --override ");
    expect(onSend).not.toHaveBeenCalled();
  });

  it("submits when the highlighted word is already complete", () => {
    const onSend = vi.fn();
    const onChange = vi.fn();

    show({ value: "/context limit --override", onChange, onSend });

    // The token already spells the only candidate; the list is open on it, and
    // Enter still sends the line rather than re-writing a word it already holds.
    expect(menu()).not.toBeNull();

    press("Enter");

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("rewrites the token under the caret, not the whole line", () => {
    const onChange = vi.fn();
    const { rerender } = show({ value: "/context li more", onChange });

    // The caret is at the end of `li`, with another token after it.
    setCaret(input(), 11);
    press("Tab");

    expect(onChange).toHaveBeenCalledWith("/context limit more");

    rerender({ value: "/context limit more" });

    expect(input().selectionStart).toBe("/context limit".length);
  });

  it("translates an unavailable reason through the caller's function", () => {
    // The runtime is the only source of a reason the menu can show: no offered
    // word carries a barrier of its own any more, so the caller's readiness
    // answer is what this row carries, and its translator renders it.
    show({
      value: "/dream ",
      commandReadiness: (path) => (path === "dream config" ? "not-wired" : undefined),
      commandReasonText: (reason) => (reason === "not-wired" ? "尚未接通" : "不可用"),
    });

    const reason = screen
      .getByTestId("composer-command-dream.config")
      .querySelector(".hz-composer__command-reason");

    expect(reason?.textContent).toBe("尚未接通");
  });

  it("still explains an unavailable row when no translator was supplied", () => {
    show({
      value: "/dream ",
      commandReadiness: (path) => (path === "dream config" ? "not-wired" : undefined),
    });

    const reason = screen
      .getByTestId("composer-command-dream.config")
      .querySelector(".hz-composer__command-reason");

    // The host's catalogue is not here to translate the code, so the row says the
    // generic word rather than showing a raw code or nothing.
    expect(reason?.textContent).toBe("不可用");
  });

  it("takes the runtime's reason codes from commandReadiness", () => {
    const readiness = vi.fn((path: string) => (path === "reload" ? "engine-offline" : undefined));

    show({
      value: "/",
      commandReadiness: readiness,
      commandReasonText: (reason) => (reason === "engine-offline" ? "引擎未连接" : "不可用"),
    });

    // A caller that answers readiness has taken availability over, so the
    // transition filter steps aside and the row appears with the reason.
    const reason = screen
      .getByTestId("composer-command-reload")
      .querySelector(".hz-composer__command-reason");

    expect(reason?.textContent).toBe("引擎未连接");
    expect(readiness).toHaveBeenCalledWith("reload");
  });

  it("offers no candidate for a terminal-only word", () => {
    // The tree keeps these words as accepted input with a scope reason, and never
    // as menu rows: teaching a word the shell owns would send the reader to a key
    // that is not there.
    show({ value: "/terminal" });

    expect(menu()).toBeNull();
  });

  it.each(["reload-unconfirmed", "reload-unsupported"])(
    "keeps the engine command out of the root list for %s",
    (code) => {
      show({
        value: "/",
        commandReadiness: (path) => (path === "reload" ? code : undefined),
      });

      // The menu still opens, on the other roots; only the engine command is held
      // back while the runtime has not confirmed it.
      expect(menu()).not.toBeNull();
      expect(screen.queryByTestId("composer-command-reload")).toBeNull();
      expect(screen.getByTestId("composer-command-memory")).toBeTruthy();
    },
  );

  it("still reaches the submit path for a typed engine command", () => {
    const onSend = vi.fn();
    const onChange = vi.fn();

    show({
      value: "/reload",
      onChange,
      onSend,
      commandReadiness: (path) => (path === "reload" ? "reload-unsupported" : undefined),
    });

    // No row to fill, so the word goes to the page as typed and the page explains
    // why it cannot run.
    expect(menu()).toBeNull();

    press("Enter");

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("offers the engine command once readiness has no objection", () => {
    show({ value: "/", commandReadiness: () => undefined });

    expect(screen.getByTestId("composer-command-reload")).toBeTruthy();
  });

  it("runs /settings as a complete root word", () => {
    const onSend = vi.fn();
    const onChange = vi.fn();

    show({ value: "/settings", onChange, onSend });

    expect(menu()).not.toBeNull();
    expect(highlighted()).toBe("settings");

    press("Enter");

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });
});
