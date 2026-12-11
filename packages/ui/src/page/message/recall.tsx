/**
 * A passive memory recall block, collapsed by default like TUI's summary view.
 */

import type { RecallBlock } from "@haruyuki/protocol";
import { useState, type ReactElement } from "react";

import { useT } from "../../i18n/index.js";
import { Icon } from "../../icons/index.js";
import { ensureMessageStyles } from "./styles.js";

/** Props of {@link RecallBlockView}. */
export interface RecallBlockViewProps {
  /** The passive recall block to render. */
  readonly block: RecallBlock;
}

/**
 * Render one passive memory recall disclosure card.
 */
export function RecallBlockView({ block }: RecallBlockViewProps): ReactElement {
  ensureMessageStyles();

  const t = useT();
  const [expanded, setExpanded] = useState(false);

  const parts: string[] = [t("component.message.recallSummary", { items: block.items })];
  if (block.transcript > 0) {
    parts.push(t("component.message.recallTranscript", { count: block.transcript }));
  }
  if (block.memory > 0) {
    parts.push(t("component.message.recallMemory", { count: block.memory }));
  }
  const summary = parts.join(" · ");

  return (
    <div
      className="hz-message-recall"
      data-testid="message-block-recall"
      data-expanded={expanded ? "true" : "false"}
    >
      <button
        type="button"
        className="hz-message-recall__toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
      >
        <span className="hz-message-recall__chevron" aria-hidden="true">
          <Icon name="chevronDown" size={14} />
        </span>
        <span className="hz-message-recall__summary">{summary}</span>
      </button>
      {expanded ? <div className="hz-message-recall__body">{block.text}</div> : null}
    </div>
  );
}
