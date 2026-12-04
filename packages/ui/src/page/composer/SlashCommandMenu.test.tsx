// @vitest-environment jsdom
/**
 * The completion list's accessible shape and its secondary slot.
 *
 * Three things are asserted, and they fail for different reasons. The listbox
 * pairing is what a screen reader reads: a row that is not marked selected is a
 * row the reader cannot tell apart from its neighbours, and a textarea that does
 * not point at its list is a textarea whose user hears nothing when the list
 * opens. The pointer path is what a mouse user gets: `mousedown` without a
 * prevented default steals the focus from the box, so the next keystroke goes to
 * the list instead of to the draft. The secondary slot is where a row's
 * description and its refusal live; they are text under the label, never a
 * second bar.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { commandOptionId, SlashCommandMenu, type SlashCommandItem } from "./SlashCommandMenu.js";

const ITEMS: readonly SlashCommandItem[] = [
  { id: "compact", label: "/compact" },
  { id: "help", label: "/help", detail: "Show the command list" },
];

/** Render the list at one highlight. */
function show(
  items: readonly SlashCommandItem[] = ITEMS,
  activeIndex = 0,
): {
  readonly onPick: ReturnType<typeof vi.fn>;
  readonly onActivate: ReturnType<typeof vi.fn>;
} {
  const onPick = vi.fn();
  const onActivate = vi.fn();

  render(
    <SlashCommandMenu
      id="list"
      items={items}
      activeIndex={activeIndex}
      onPick={onPick}
      onActivate={onActivate}
      label="Commands"
    />,
  );

  return { onPick, onActivate };
}

describe("SlashCommandMenu", () => {
  it("draws one option per row, labelled by the caller's words", () => {
    show();

    const options = screen.getAllByRole("option");

    expect(options).toHaveLength(2);
    expect(options[0]?.textContent).toContain("/compact");
    expect(options[1]?.textContent).toContain("/help");
  });

  it("marks exactly the highlighted row as selected", () => {
    show(ITEMS, 1);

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

  it("draws a detail line only when the caller supplied one", () => {
    show();

    const options = screen.getAllByRole("option");

    expect(options[0]?.querySelector(".hz-composer__command-desc")).toBeNull();
    expect(options[1]?.querySelector(".hz-composer__command-desc")?.textContent).toBe(
      "Show the command list",
    );
  });

  it("draws an unavailable reason in the secondary slot and marks the row", () => {
    show([{ id: "limit", label: "limit", unavailableReason: "Not available in this build" }]);

    const option = screen.getAllByRole("option")[0];

    expect(option?.getAttribute("data-unavailable")).toBe("true");
    expect(option?.querySelector(".hz-composer__command-reason")?.textContent).toBe(
      "Not available in this build",
    );
  });

  it("translates the reason through the caller's function", () => {
    render(
      <SlashCommandMenu
        id="list"
        items={[{ id: "limit", label: "limit", unavailableReason: "not-wired" }]}
        activeIndex={0}
        onPick={vi.fn()}
        onActivate={vi.fn()}
        reasonText={(reason) => (reason === "not-wired" ? "尚未接通" : reason)}
      />,
    );

    expect(screen.getByText("尚未接通")).toBeTruthy();
  });

  it("picks on mousedown by position and keeps the focus where it was", () => {
    const { onPick } = show();

    const cancelled = fireEvent.mouseDown(screen.getAllByRole("option")[1] as Element);

    expect(onPick).toHaveBeenCalledWith(1);

    // `fireEvent` returns false when a handler called `preventDefault`, which is
    // the mechanism that stops the browser moving the focus to the row.
    expect(cancelled).toBe(false);
  });

  it("moves the highlight when a pointer enters a row", () => {
    const { onActivate } = show();

    fireEvent.mouseEnter(screen.getAllByRole("option")[1] as Element);

    expect(onActivate).toHaveBeenCalledWith(1);
  });

  it("keeps the highlighted row in view when the highlight moves", () => {
    const scrollIntoView = vi.fn();
    const original = Element.prototype.scrollIntoView;

    Element.prototype.scrollIntoView = scrollIntoView;

    try {
      const { rerender } = render(
        <SlashCommandMenu
          id="list"
          items={ITEMS}
          activeIndex={0}
          onPick={vi.fn()}
          onActivate={vi.fn()}
          label="Commands"
        />,
      );

      expect(scrollIntoView).toHaveBeenCalledTimes(1);

      rerender(
        <SlashCommandMenu
          id="list"
          items={ITEMS}
          activeIndex={1}
          onPick={vi.fn()}
          onActivate={vi.fn()}
          label="Commands"
        />,
      );

      // The highlight moved, and the effect keeps it visible rather than
      // leaving Enter's row scrolled out of the list.
      expect(scrollIntoView).toHaveBeenCalledTimes(2);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});
