// @vitest-environment jsdom
/**
 * The retention start table, as the reader meets it.
 *
 * What these cases protect
 *   The table's one job is to send back the engine's own row number, so the
 *   cases are written around that: a fixture whose row numbers are deliberately
 *   not 0, 1, 2, 3 and pairs of assertions that would pass on array positions.
 *   Greyed-but-selectable sparse rows, an unselected table when the engine
 *   suggests nothing, and a suggestion that is a mark rather than a silent
 *   default are each a case here, because getting any of them wrong produces a
 *   compaction of the wrong block -- the failure that is hardest to notice later.
 *
 * Why the fixture is small and hand-written
 *   Every row is a value the table must draw verbatim. A generator would hide the
 *   one thing under test: which number ends up in the cell and in the callback.
 */

import type { CompactionBlockView } from "@haruyuki/core/compaction";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";

import { CompactionPreviewTable } from "./preview-table.js";

/** One cut-point row; every field is stated so the table has nothing to invent. */
function block(overrides: Partial<CompactionBlockView> = {}): CompactionBlockView {
  return {
    index: 1,
    title: "Session start and greeting",
    createdBy: "summarizer",
    messageCount: 2,
    tokens: 456,
    startsAt: "2026-11-25T10:44:54.290Z",
    sparse: false,
    ...overrides,
  };
}

/**
 * Three rows whose numbers are not their positions.
 *
 * `index` 3, 7 and 11 are the values the engine wrote. A table that renumbered
 * rows would draw 1, 2, 3 and send 0 or 2 for the last one, so every assertion
 * about a number below is also an assertion about not counting.
 */
const BLOCKS: readonly CompactionBlockView[] = [
  block({ index: 3, title: "Session start and greeting", messageCount: 4, tokens: 1200 }),
  block({
    index: 7,
    title: "Double bass background",
    createdBy: "user",
    messageCount: 2,
    tokens: 640,
  }),
  block({
    index: 11,
    title: null,
    createdBy: "agent",
    messageCount: 1,
    tokens: 90,
    sparse: true,
  }),
];

/**
 * Mount the table under a locale.
 *
 * @param overrides the props a case wants to differ in
 * @returns the `onSelect` spy so a case can read what the table sent back
 */
function draw(
  overrides: Partial<Parameters<typeof CompactionPreviewTable>[0]> = {},
): ReturnType<typeof vi.fn<(index: number) => void>> {
  const onSelect = vi.fn<(index: number) => void>();

  render(
    <LocaleProvider locale="en">
      <CompactionPreviewTable
        blocks={BLOCKS}
        selectedIndex={null}
        suggestionIndex={null}
        onSelect={onSelect}
        {...overrides}
      />
    </LocaleProvider>,
  );

  return onSelect;
}

/** The body rows, in document order. */
function rows(): HTMLElement[] {
  return screen.getAllByTestId("compaction-preview-row");
}

/** @param position the row's position in the rendered table */
function rowAt(position: number): HTMLElement {
  const row = rows()[position];

  if (row === undefined) throw new Error(`no row at position ${String(position)}`);

  return row;
}

/** @param position the row's position in the rendered table */
function cellOf(position: number, testId: string): HTMLElement {
  return within(rowAt(position)).getByTestId(testId);
}

describe("the six columns", () => {
  it("heads the table with every column the reader needs", () => {
    draw();

    const headers = screen.getAllByRole("columnheader").map((header) => header.textContent ?? "");

    expect(headers).toEqual(["#", "Title", "Messages", "Tokens", "Marked by", "Started"]);
  });

  it("draws one row per block, in the engine's order", () => {
    draw();

    expect(rows()).toHaveLength(BLOCKS.length);
  });

  it("gives every row all six cells", () => {
    draw();

    for (const row of rows()) {
      expect(within(row).getAllByRole("gridcell")).toHaveLength(6);
    }
  });

  it("counts nothing of its own: the row number is the block's index", () => {
    draw();

    expect(cellOf(0, "compaction-row-index").textContent).toBe("3");
    expect(cellOf(1, "compaction-row-index").textContent).toBe("7");
    expect(cellOf(2, "compaction-row-index").textContent).toBe("11");

    // The numbers are not the positions: a table that numbered rows would draw
    // 1, 2, 3 here and every later assertion would still pass on `onSelect`
    // being called -- with the wrong value.
    expect(rowAt(2).getAttribute("data-block-index")).toBe("11");
  });

  it("draws the title, and names the open topic instead of leaving the cell empty", () => {
    draw();

    expect(within(rowAt(0)).getByText("Session start and greeting")).toBeDefined();
    expect(within(rowAt(2)).getByText("Current topic, not marked as ended")).toBeDefined();
  });

  it("draws the message count, the tokens and the start time", () => {
    draw();

    const first = rowAt(0);

    expect(within(first).getByText("4")).toBeDefined();
    expect(within(first).getByText("1200")).toBeDefined();

    // The cell is readable, and the engine's exact timestamp stays with the
    // element, so formatting the column does not lose the fact it was drawn from.
    const time = within(first).getByText(/2026|11\/2[45]\/26/);

    expect(time.getAttribute("datetime")).toBe("2026-11-25T10:44:54.290Z");
  });

  it("keeps an unreadable timestamp as the engine wrote it", () => {
    draw({ blocks: [block({ index: 5, startsAt: "not a date" })] });

    // A cell that said "Invalid Date" would be this table inventing a fact.
    expect(within(rowAt(0)).getByText("not a date")).toBeDefined();
  });

  it("names who marked each row, and says nothing when the engine did not", () => {
    draw();

    expect(cellOf(0, "compaction-row-created-by").textContent).toBe("Summarizer");
    expect(cellOf(1, "compaction-row-created-by").textContent).toBe("You");
    expect(cellOf(2, "compaction-row-created-by").textContent).toBe("Agent");
  });

  it("leaves the creator cell empty when the answer carried none", () => {
    draw({ blocks: [block({ index: 5, createdBy: null })] });

    // "Not stated" is not a fourth name for who marked it.
    expect(cellOf(0, "compaction-row-created-by").textContent).toBe("");
  });

  it("draws nothing at all when the preview carries no row", () => {
    draw({ blocks: [] });

    // An empty table would offer a header with no choice under it.
    expect(screen.queryByTestId("compaction-preview-table")).toBeNull();
  });
});

describe("which row is selected", () => {
  it("selects the engine's suggestion", () => {
    draw({ suggestionIndex: 7 });

    expect(rowAt(1).getAttribute("aria-selected")).toBe("true");
    expect(rowAt(0).getAttribute("aria-selected")).toBe("false");
    expect(rowAt(2).getAttribute("aria-selected")).toBe("false");
  });

  it("selects nothing when the engine suggests no row", () => {
    draw({ suggestionIndex: null });

    // Defaulting to the first row would present a guess as the engine's advice.
    expect(rows().map((row) => row.getAttribute("aria-selected"))).toEqual([
      "false",
      "false",
      "false",
    ]);
  });

  it("lets an explicit pick win over the suggestion", () => {
    draw({ suggestionIndex: 7, selectedIndex: 11 });

    expect(rowAt(2).getAttribute("aria-selected")).toBe("true");
    expect(rowAt(1).getAttribute("aria-selected")).toBe("false");
  });

  it("marks the suggested row whether or not it is the selected one", () => {
    draw({ suggestionIndex: 7, selectedIndex: 3 });

    expect(cellOf(0, "compaction-row-index").textContent).toBe("3");
    expect(within(rowAt(1)).getByTestId("compaction-row-suggested").textContent).toBe(" Suggested");
    expect(within(rowAt(0)).queryByTestId("compaction-row-suggested")).toBeNull();
  });
});

describe("picking a row", () => {
  it("sends the block's own index, not its position", async () => {
    const onSelect = draw();

    await userEvent.click(rowAt(2));

    // The third row carries index 11. A table built on positions would send 2,
    // and the engine would compact the block it numbers 2 instead.
    expect(onSelect).toHaveBeenCalledWith(11);
    expect(onSelect).not.toHaveBeenCalledWith(2);
  });

  it("moves focus with the arrow keys, and selects on Space", async () => {
    const onSelect = draw({ suggestionIndex: 3 });

    rowAt(0).focus();

    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(rowAt(1));

    await userEvent.keyboard(" ");
    expect(onSelect).toHaveBeenCalledWith(7);
  });

  it("moves focus up as well, and selects on Enter", async () => {
    const onSelect = draw({ suggestionIndex: 3 });

    rowAt(2).focus();

    await userEvent.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(rowAt(1));

    await userEvent.keyboard("{Enter}");
    expect(onSelect).toHaveBeenCalledWith(7);
  });

  it("keeps one row in the tab order", () => {
    draw({ suggestionIndex: 7 });

    expect(rows().map((row) => row.getAttribute("tabindex"))).toEqual(["-1", "0", "-1"]);
  });

  it("stops at the ends instead of wrapping around", async () => {
    draw();

    rowAt(0).focus();
    await userEvent.keyboard("{ArrowUp}");

    expect(document.activeElement).toBe(rowAt(0));

    rowAt(2).focus();
    await userEvent.keyboard("{ArrowDown}");

    expect(document.activeElement).toBe(rowAt(2));
  });
});

describe("a sparse row", () => {
  it("is marked and quiet, and still takes a pick", async () => {
    const onSelect = draw();

    const sparse = rowAt(2);

    expect(sparse.getAttribute("data-sparse")).toBe("true");
    expect(within(sparse).getByTestId("compaction-row-sparse-hint").textContent).toBe(
      " Only one message — compacting it alone gains little",
    );

    await userEvent.click(sparse);

    // Greyed is advice about value, not a refusal: the row is a valid cut.
    expect(onSelect).toHaveBeenCalledWith(11);
  });

  it("explains itself in text, not only in a tooltip", () => {
    draw();

    // The note is a text node inside the row, so it is reachable by keyboard and
    // by touch. A `title` attribute would be neither.
    expect(rowAt(2).getAttribute("title")).toBeNull();
    expect(within(rowAt(2)).getByTestId("compaction-row-sparse-hint").textContent).not.toBe("");
  });

  it("does not mark a row that holds more than one message", () => {
    draw();

    expect(rowAt(0).getAttribute("data-sparse")).toBeNull();
    expect(within(rowAt(0)).queryByTestId("compaction-row-sparse-hint")).toBeNull();
  });
});
