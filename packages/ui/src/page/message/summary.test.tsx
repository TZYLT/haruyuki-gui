// @vitest-environment jsdom
/**
 * The block a compaction leaves in place of the history it folded away.
 *
 * Four promises are being kept here, and each of them is a way the block could
 * have gone wrong:
 *
 * - the text is the engine's, drawn as plain text with its own line breaks --
 *   not re-parsed as Markdown, and not summarised a second time by this layer;
 * - the summary is closed until asked for, so a long one does not push the
 *   messages that were kept off the screen;
 * - a measurement the engine did not record is absent, not zero;
 * - the card is painted the way the palette asks to be painted: a surface step
 *   for its fill and the text steps for its words, so it reads as a light card
 *   in the light theme and a dark one in the dark.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { SummaryBlock } from "@haruyuki/protocol";

import { LocaleProvider } from "../../i18n/index.js";
import { NEUTRAL_SLOTS, SURFACE_SLOTS } from "../../tokens/index.js";

import { SummaryBlockView } from "./summary.js";
import { MESSAGE_CSS } from "./styles.js";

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

/** The fills a card may take: the palette's surfaces, which follow the theme. */
const SURFACE_FILLS = new Set<string>(SURFACE_SLOTS);

/** The steps solved as text on every surface. */
const TEXT_STEPS = new Set<string>(NEUTRAL_SLOTS);

/**
 * Read one rule's declarations out of the emitted message stylesheet.
 *
 * jsdom resolves no CSS, so the part a colour token plays in a rule is asserted
 * against the text the stylesheet emits -- the same way the stylesheet's own
 * suite reads a rule.
 *
 * @param selector the rule's selector, matched exactly
 * @returns property name to declared value
 */
function declarationsOf(selector: string): Map<string, string> {
  const start = MESSAGE_CSS.indexOf(`${selector} {`);

  if (start === -1) throw new Error(`the stylesheet has no ${selector} rule`);

  const open = MESSAGE_CSS.indexOf("{", start);
  const close = MESSAGE_CSS.indexOf("}", open);
  const declared = new Map<string, string>();

  for (const part of MESSAGE_CSS.slice(open + 1, close).split(";")) {
    const colon = part.indexOf(":");

    if (colon === -1) continue;

    declared.set(part.slice(0, colon).trim(), part.slice(colon + 1).trim());
  }

  return declared;
}

/**
 * The custom property a declaration names.
 *
 * @param value a declaration value
 * @returns the token name, or undefined when the value names none
 */
function tokenOf(value: string | undefined): string | undefined {
  return /var\(\s*(--ui-[A-Za-z0-9-]+)\s*\)/.exec(value ?? "")?.[1];
}

describe("summary card colour", () => {
  it("fills the card from a surface token, never from a text token", () => {
    const token = tokenOf(declarationsOf(".hz-message-summary").get("background-color"));

    // The neutral steps are solved as text on a surface. That ratio is not a
    // property a fill needs, and a text step used as one is how this card became
    // a near-black slab in the light theme with the second text step heaped on
    // it. A surface step follows the theme instead: light where the page is
    // light, dark where the page is dark.
    expect(token).toBeDefined();
    expect(SURFACE_FILLS.has(token ?? "")).toBe(true);
    expect(TEXT_STEPS.has(token ?? "")).toBe(false);
  });

  it("paints the card's words with the steps the palette reserves for text", () => {
    const card = declarationsOf(".hz-message-summary");
    const counts = declarationsOf(".hz-message-summary__counts");

    // Primary text for the heading and the prose it discloses, the secondary
    // step for the recorded counts, and the non-text step only for the border:
    // a stroke is measured at 3:1, which is not a ratio to write words in.
    expect(card.get("color")).toBe("var(--ui-color-neutral-1)");
    expect(counts.get("color")).toBe("var(--ui-color-neutral-2)");
    expect(card.get("border")).toBe("1px solid var(--ui-color-neutral-3)");
  });
});
