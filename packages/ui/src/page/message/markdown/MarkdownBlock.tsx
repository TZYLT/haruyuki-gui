/**
 * The prose block, when its text is Markdown.
 *
 * `TextBlock.flavor` is a promise about the text, not a request to render it, so
 * this component is the one place that answers what the promise means today.
 * Keeping it beside the renderer rather than inside `text.tsx` puts the Markdown
 * decision -- parser options, link filtering, prose rules -- in files that a
 * reader looking for "how is a message drawn" can find, and leaves the text
 * renderer small enough to read in one screen.
 *
 * The wrapper keeps the same test id and role attribute the plain-text path uses.
 * A reader of the page cannot tell which path drew a turn, and neither should a
 * test: only the presence of Markdown structure differs, which is exactly the
 * variable the renderer tests vary.
 */

import type { TextBlock } from "@haruyuki/protocol";
import type { ReactElement } from "react";

import { ensureMathStyles } from "./math.js";
import { MarkdownContent, ensureMarkdownStyles } from "./renderer.js";

/** Props of {@link MarkdownBlockView}. */
export interface MarkdownBlockViewProps {
  /** The prose block whose text is Markdown. */
  readonly block: TextBlock;
}

/**
 * Render one Markdown prose block.
 *
 * A missing `text` is drawn as empty rather than as an error, matching the plain
 * text path: the parser may hand over a thin object, and a blank turn is a
 * smaller failure than a page that stops rendering.
 *
 * @param props block props
 * @returns the prose element
 */
export function MarkdownBlockView({ block }: MarkdownBlockViewProps): ReactElement {
  ensureMarkdownStyles();
  ensureMathStyles();

  const source = typeof block.text === "string" ? block.text : "";
  // `role` is a required field, but a thin object may omit it. Falling back to the
  // agent shape keeps the text readable; the attribute still names a known shape
  // rather than a missing value the stylesheet cannot select.
  const role = typeof block.role === "string" ? block.role : "assistant";

  // A `div` rather than the plain path's `p`: rendered Markdown contains block
  // elements, and a paragraph inside a paragraph is invalid HTML that browsers
  // silently rearrange. The rule that carries the prose scale is the same.
  return (
    <div
      className="hz-message-text hz-message-text--markdown"
      data-role={role}
      data-testid="message-block-text"
    >
      <MarkdownContent source={source} />
    </div>
  );
}
