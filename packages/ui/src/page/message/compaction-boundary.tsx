/**
 * The line that says a compaction folded everything above it.
 *
 * A compaction removes history from the conversation: the engine writes a
 * summary of what it dropped and keeps what follows. A reader scrolling that
 * conversation needs one mark where the fold happened, or the jump from an old
 * topic straight into a summary reads as messages having been lost.
 *
 * Why it is a sibling of the topic divider rather than the same component
 *   The two marks say different things. A topic divider names the topic that
 *   *ended* above it and is placed by the engine's topic index; this one names no
 *   topic and states one fact about the position -- everything from here down is
 *   what the compaction kept. Sharing the component would put a "keep" sentence
 *   where the topic layer expects a title, and the next change to either wording
 *   would have to edit a component that serves both.
 *
 * Why it is not a control
 *   Nothing is built to open, close or re-run a compaction from here: the
 *   compaction surface lives beside the composer, where the reader asked for it.
 *   A mark with a button that did nothing would be worse than a plain line, and
 *   a focusable element that goes nowhere is a dead end in the keyboard order.
 *
 * Why it takes no props
 *   The sentence is the catalogue's and names no conversation-specific value, so
 *   there is nothing for a caller to decide. A prop would be a second place
 *   where the wording could drift.
 */

import type { ReactElement } from "react";

import { useT } from "../../i18n/index.js";

import { ensureMessageStyles } from "./styles.js";

/**
 * Render the mark at one compaction's cut point.
 *
 * @returns the boundary line
 */
export function CompactionBoundary(): ReactElement {
  ensureMessageStyles();

  const t = useT();

  return (
    <p className="hz-message-boundary" data-testid="compaction-boundary">
      {t("page.compaction.boundary.kept")}
    </p>
  );
}
