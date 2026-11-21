/**
 * Prose blocks: a user turn and an agent turn.
 *
 * Inline markup is shown literally. There is deliberately no Markdown renderer
 * and no dependency that would add one in this increment: the block contract
 * promises the text is Markdown as written, not that it was sanitised into HTML,
 * so drawing the string as text is the one rendering that cannot invent a trust
 * boundary or lose a character. A later increment can change that decision
 * without changing the block shape.
 *
 * The two roles share one typographic scale. What separates them is placement
 * and weight, which is enough to answer "who said this" without introducing a
 * second set of sizes next to the page's.
 */

import type { TextBlock } from "@haruyuki/protocol";
import type { ReactElement } from "react";

import { ensureMessageStyles } from "./styles.js";

/** Props of {@link TextBlockView}. */
export interface TextBlockViewProps {
  /** The prose block to draw. */
  readonly block: TextBlock;
}

/**
 * Render one prose block.
 *
 * A missing `text` is drawn as empty rather than as an error: the parser may
 * hand over a thin object, and a blank turn is a smaller failure than a page
 * that stops rendering.
 *
 * @param props block props
 * @returns the prose element
 */
export function TextBlockView({ block }: TextBlockViewProps): ReactElement {
  ensureMessageStyles();

  const text = typeof block.text === "string" ? block.text : "";
  // `role` is a required field, but a thin object may omit it. Falling back to
  // the agent shape keeps the text readable; the role attribute still names the
  // known shape rather than a missing value the stylesheet cannot select.
  const role = typeof block.role === "string" ? block.role : "assistant";

  return (
    <p className="hz-message-text" data-role={role} data-testid="message-block-text">
      {text}
    </p>
  );
}
