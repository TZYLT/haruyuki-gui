// @vitest-environment jsdom
/**
 * The completion list's accessible shape.
 *
 * Two things are asserted, and they fail for different reasons. The listbox
 * pairing is what a screen reader reads: a row that is not marked selected is a
 * row the reader cannot tell apart from its neighbours, and a textarea that does
 * not point at its list is a textarea whose user hears nothing when the list
 * opens. The pointer path is what a mouse user gets: `mousedown` without a
 * prevented default steals the focus from the box, so the next keystroke goes to
 * the list instead of to the draft.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { commandOptionId, SlashCommandMenu, type SlashCommandItem } from "./SlashCommandMenu.js";

const ITEMS: readonly SlashCommandItem[] = [
  { name: "compact" },
  { name: "help", description: "Show the command list" },
];

/** Render the list at one highlight. */
function show(activeIndex = 0): {
  readonly onPick: ReturnType<typeof vi.fn>;
  readonly onActivate: ReturnType<typeof vi.fn>;
} {
  const onPick = vi.fn();
  const onActivate = vi.fn();

  render(
    <SlashCommandMenu
      id="list"
      items={ITEMS}
      activeIndex={activeIndex}
      onPick={onPick}
      onActivate={onActivate}
      label="Commands"
    />,
  );

  return { onPick, onActivate };
}

describe("SlashCommandMenu", () => {
  it("draws one option per row, named by its canonical spelling", () => {
    show();

    const options = screen.getAllByRole("option");

    expect(options).toHaveLength(2);
    expect(options[0]?.textContent).toContain("/compact");
    expect(options[1]?.textContent).toContain("/help");
  });

  it("marks exactly the highlighted row as selected", () => {
    show(1);

    const options = screen.getAllByRole("option");

    expect(options[0]?.getAttribute("aria-selected")).toBe("false");
    expect(options[1]?.getAttribute("aria-selected")).toBe("true");
    expect(options[1]?.getAttribute("data-active")).toBe("true");
  });

  it("gives each row the id the textarea points at", () => {
    show();

    expect(screen.getAllByRole("option")[0]?.id).toBe(commandOptionId("list", 0));
    expect(screen.getByRole("listbox").getAttribute("aria-label")).toBe("Commands");
  });

  it("draws a description only when the caller supplied one", () => {
    show();

    const options = screen.getAllByRole("option");

    expect(options[0]?.textContent).not.toContain("Show the command list");
    expect(options[1]?.textContent).toContain("Show the command list");
  });

  it("picks on mousedown and keeps the focus where it was", () => {
    const { onPick } = show();

    const cancelled = fireEvent.mouseDown(screen.getAllByRole("option")[1] as Element);

    expect(onPick).toHaveBeenCalledWith("help");

    // `fireEvent` returns false when a handler called `preventDefault`, which is
    // the mechanism that stops the browser moving the focus to the row.
    expect(cancelled).toBe(false);
  });

  it("moves the highlight when a pointer enters a row", () => {
    const { onActivate } = show();

    fireEvent.mouseEnter(screen.getAllByRole("option")[1] as Element);

    expect(onActivate).toHaveBeenCalledWith(1);
  });
});
