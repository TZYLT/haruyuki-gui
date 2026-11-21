/**
 * A fenced code block.
 *
 * There is deliberately no syntax highlighter. The block carries the raw fence
 * info and the raw text, and this increment draws both as plain monospace: a
 * highlighter is a parser with its own failure modes, and a wrong or missing
 * grammar would change the text a reader sees. The code slots from the token
 * layer still give the block its own surface, so it reads as code rather than as
 * a paragraph in a monospace face.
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

  const t = useT();
  const info = typeof block.info === "string" ? block.info.trim() : "";
  const text = typeof block.text === "string" ? block.text : "";

  return (
    <figure className="hz-message-code" data-testid="message-block-code">
      {/* The fence info is the author's own string (`ts`, `ts title=a.ts`), so it
          is displayed verbatim when present; the label only fills the empty
          case. */}
      <figcaption className="hz-message-code__info">
        {info.length > 0 ? info : t("component.message.codeLabel")}
      </figcaption>
      <pre className="hz-message-code__pre">
        <code>{text}</code>
      </pre>
    </figure>
  );
}
