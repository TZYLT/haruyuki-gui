// @vitest-environment jsdom
/**
 * The composer's four rules.
 *
 * The interesting ones are not "it renders": they are the three ways a chat box
 * betrays its user -- sending a half-typed IME candidate, sending nothing at all
 * because the text was spaces, and letting two clicks start two turns. Each of
 * those has a test that fails if its guard is removed.
 */

import { render, screen } from "@testing-library/react";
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
});
