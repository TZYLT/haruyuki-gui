/**
 * A fenced code block.
 *
 * The block carries the raw fence info and the raw text. The info's first word
 * names a grammar; the highlighter decides whether that word names one it knows,
 * and a word it does not know leaves the code as plain monospace rather than
 * colouring it by a guess. The caption shows the author's own info string, so a
 * reader can still see what they asked for even when the grammar was not found.
 *
 * `closed` is a property of the source, not of this drawing: an unterminated
 * fence is a complete block once the message is complete, and the block shape
 * records that fact separately. It is surfaced as `data-closed` so the stylesheet
 * or a support bundle can tell the two apart without this renderer deciding that
 * an unterminated fence deserves a warning the parser did not ask for.
 *
 * Long lines wrap instead of scrolling horizontally. A nested horizontal
 * scroller inside the page's vertical scroller hides the end of every long line
 * behind a second interaction, and ordinary code already fits the reading
 * column; wrapping keeps all of it reachable with the one scroll the reader is
 * already using.
 */

import type { CodeBlock } from "@haruyuki/protocol";
import type { ReactElement } from "react";

import { useT } from "../../i18n/index.js";

import { codeFigure, ensureHighlightStyles } from "./markdown/highlight.js";
import { ensureMessageStyles } from "./styles.js";

/** Props of {@link CodeBlockView}. */
export interface CodeBlockViewProps {
  /** The fenced block to draw. */
  readonly block: CodeBlock;
}

/**
 * Render one fenced code block.
 *
 * @param props block props
 * @returns the code figure
 */
export function CodeBlockView({ block }: CodeBlockViewProps): ReactElement {
  ensureMessageStyles();
  ensureHighlightStyles();

  const t = useT();
  const info = typeof block.info === "string" ? block.info.trim() : "";
  const text = typeof block.text === "string" ? block.text : "";

  return codeFigure(
    text,
    info,
    "message-block-code",
    // The fence info is the author's own string (`ts`, `ts title=a.ts`), so it is
    // displayed verbatim when present; the label only fills the empty case.
    info.length > 0 ? info : t("component.message.codeLabel"),
    // A thin block may omit `closed`. Reporting it as open would claim the source
    // was unbounded when the renderer simply does not know, so an unknown state
    // is left off the element rather than guessed at.
    typeof block.closed === "boolean" ? block.closed : undefined,
  );
}
