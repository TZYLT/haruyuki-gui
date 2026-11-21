/**
 * A reasoning segment.
 *
 * Collapsed by default. The text is the provider's own stream and is usually
 * longer than the answer it produced, so showing it open would push the actual
 * reply below the fold. The label is the entire collapsed control, which keeps
 * the closed state to one short line.
 *
 * The disclosure is a button with `aria-expanded` for the same reason as the
 * tool call: one state value, visible to assistive technology, assertable in a
 * test.
 */

import type { ReasoningBlock } from "@haruyuki/protocol";
import { useState, type ReactElement } from "react";

import { useT } from "../../i18n/index.js";

import { ensureMessageStyles } from "./styles.js";

/** Props of {@link ReasoningBlockView}. */
export interface ReasoningBlockViewProps {
  /** The reasoning segment to draw. */
  readonly block: ReasoningBlock;
}

/**
 * Render one reasoning segment.
 *
 * @param props block props
 * @returns the reasoning element
 */
export function ReasoningBlockView({ block }: ReasoningBlockViewProps): ReactElement {
  ensureMessageStyles();

  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const text = typeof block.text === "string" ? block.text : "";

  return (
    <div className="hz-message-reasoning" data-testid="message-block-reasoning">
      <button
        type="button"
        className="hz-message-reasoning__toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
      >
        {t("component.message.reasoningLabel")}
      </button>
      {expanded ? <div className="hz-message-reasoning__text">{text}</div> : null}
    </div>
  );
}
