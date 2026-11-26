// @vitest-environment jsdom
/**
 * The block a compaction leaves in place of the history it folded away.
 *
 * Three promises are being kept here, and each of them is a way the block could
 * have gone wrong:
 *
 * - the text is the engine's, drawn as plain text with its own line breaks --
 *   not re-parsed as Markdown, and not summarised a second time by this layer;
 * - the summary is closed until asked for, so a long one does not push the
 *   messages that were kept off the screen;
 * - a measurement the engine did not record is absent, not zero.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { SummaryBlock } from "@haruyuki/protocol";

import { LocaleProvider } from "../../i18n/index.js";

import { SummaryBlockView } from "./summary.js";

/**
 * One summary block.
 *
 * @param summary the text the engine wrote
 * @param stats the measurements it recorded, when it recorded any
 * @returns the block
 */
function blockOf(summary: string, stats?: SummaryBlock["compactionStats"]): SummaryBlock {
  return {
    id: "su1:summary:0",
    messageId: "su1",
    runId: null,
    role: "system",
    type: "summary",
    summary,
    ...(stats === undefined ? {} : { compactionStats: stats }),
    raw: { id: "su1", message_type: "summary_message", summary },
  };
}

/**
 * Render one block inside the catalogue the page uses.
 *
 * @param block the block to draw
 * @returns the render result
 */
function renderSummary(block: SummaryBlock) {
  return render(
    <LocaleProvider locale="en">
      <SummaryBlockView block={block} />
    </LocaleProvider>,
  );
}

describe("SummaryBlockView", () => {
  it("names the block with the compaction surface's own title", () => {
    renderSummary(blockOf("Anything"));

    // The panel that asked for the compaction and the result of it read as one
    // feature, so the heading is the same name rather than a second one.
    expect(screen.getByText("Context compaction")).toBeDefined();
  });

  it("keeps the summary behind a disclosure until the reader asks for it", () => {
    renderSummary(blockOf("The folded history, in prose."));

    // Closed: a long summary must not push the kept messages off the screen.
    expect(screen.queryByTestId("summary-text")).toBeNull();

    fireEvent.click(screen.getByTestId("summary-toggle"));

    expect(screen.getByTestId("summary-text").textContent).toBe("The folded history, in prose.");
  });

  it("draws the text as written, with its own line breaks and no Markdown", () => {
    const text = "# Not a heading\n\n* not a list\nbody line";
    renderSummary(blockOf(text));
    fireEvent.click(screen.getByTestId("summary-toggle"));

    const drawn = screen.getByTestId("summary-text");

    // The characters are the engine's, unchanged: a summariser that emits `#`
    // must not be silently reinterpreted into a heading.
    expect(drawn.textContent).toBe(text);
    expect(drawn.querySelector("h1")).toBeNull();
    expect(drawn.querySelector("li")).toBeNull();
  });

  it("shows the recorded message counts and nothing it did not measure", () => {
    renderSummary(blockOf("s", { messagesCountBefore: 12, messagesCountAfter: 3 }));

    expect(screen.getByTestId("summary-counts").textContent).toBe("Messages: 12 → 3");
  });

  it("shows no counts when the engine recorded none", () => {
    renderSummary(blockOf("s"));

    // Absence is a fact; a zero would claim a measurement never taken.
    expect(screen.queryByTestId("summary-counts")).toBeNull();
  });

  it("shows no counts when only one side was recorded", () => {
    // "12 → nothing" would be a claim about a number nobody measured.
    renderSummary(blockOf("s", { messagesCountBefore: 12 }));

    expect(screen.queryByTestId("summary-counts")).toBeNull();
  });

  it("offers no disclosure when the summary is empty", () => {
    // A toggle that opens onto nothing is worse than no toggle.
    renderSummary(blockOf("   "));

    expect(screen.queryByTestId("summary-toggle")).toBeNull();
    expect(screen.queryByTestId("summary-text")).toBeNull();
    // The heading and the block itself are still the honest answer.
    expect(screen.getByText("Context compaction")).toBeDefined();
  });
});
