/**
 * Prose blocks: a user turn and an agent turn.
 *
 * Which rendering a block gets is decided by its `flavor` field, and only by it.
 * The block contract says the text is Markdown as written and never promises it
 * was sanitised, so a surface that draws it as text stays correct -- and a
 * surface that interprets it has to build the trust boundary itself. The
 * interpreter lives next door, in the Markdown renderer, and is reached only when
 * the block says its text is Markdown; everything else keeps the literal path
 * below, which cannot invent structure or lose a character.
 *
 * The two roles share one typographic scale. What separates them is placement
 * and weight, which is enough to answer "who said this" without introducing a
 * second set of sizes next to the page's.
 */

import type { TextBlock } from "@haruyuki/protocol";
import type { ReactElement } from "react";

import { MarkdownBlockView } from "./markdown/index.js";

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
  // `flavor` is typed as the literal "markdown", but a thin object may omit it,
  // and an object from a newer engine may carry a flavour this build does not
  // interpret. Both fall through to the literal path: drawing markup as text is
  // the degradation that stays truthful, while interpreting a flavour nobody
  // defined would be guessing at structure.
  if (block.flavor === "markdown") {
    return <MarkdownBlockView block={block} />;
  }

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
