/**
 * The summary a compaction left in place of the history it folded away.
 *
 * A compaction removes messages and writes one summary where they used to start.
 * That summary is the only thing a reader has in place of what was dropped, so
 * this renderer's job is to make it readable and to say what it is -- not to
 * decorate it.
 *
 * Three decisions shape the implementation rather than the copy:
 *
 * - **The text is drawn as plain text, never as Markdown.** The engine generated
 *   prose; nothing marks it as Markdown, and a summariser that happened to emit
 *   `# ` or `*` would otherwise be silently reinterpreted into a heading or a
 *   list. The block's own line breaks are kept, because they are the paragraph
 *   breaks the summariser wrote.
 * - **It is a disclosure, closed by default.** A summary can run to several
 *   thousand characters. Opening every one on load would push the messages that
 *   were actually kept off the screen, which is the opposite of what the fold
 *   was for. The reader who wants the summary opens it.
 * - **The measurements are a fact list, not a headline.** When the engine
 *   recorded them, the message counts are the one number a reader can act on;
 *   everything else it measured is about the engine's own arithmetic. Only the
 *   counts are shown, and only when they were recorded -- a missing measurement
 *   is not a zero.
 *
 * The heading reuses the compaction surface's own title rather than adding a
 * second name for the same thing, so the panel that asked for the compaction and
 * the result of it read as one feature.
 */

import type { SummaryBlock } from "@haruyuki/protocol";
import { useState, type ReactElement } from "react";

import { useT } from "../../i18n/index.js";

import { ensureMessageStyles } from "./styles.js";

/** Props of {@link SummaryBlockView}. */
export interface SummaryBlockViewProps {
  /** The block to draw. */
  readonly block: SummaryBlock;
}

/**
 * Render one compaction summary.
 *
 * @param props block props
 * @returns the summary card
 */
export function SummaryBlockView({ block }: SummaryBlockViewProps): ReactElement {
  ensureMessageStyles();

  const t = useT();
  const [open, setOpen] = useState(false);

  const text = block.summary;
  // A summary that arrived empty has nothing to disclose. The heading and the
  // fact list are still the honest answer, so the disclosure is simply absent
  // rather than opening onto nothing.
  const hasText = text.trim().length > 0;

  const before = block.compactionStats?.messagesCountBefore;
  const after = block.compactionStats?.messagesCountAfter;
  const counts =
    before === undefined || after === undefined
      ? null
      : t("page.compaction.receipt.messages", { before, after });

  return (
    <div className="hz-message-summary" data-testid="message-block-summary">
      <h3 className="hz-message-summary__title">{t("page.compaction.title")}</h3>

      {counts === null ? null : (
        <p className="hz-message-summary__counts" data-testid="summary-counts">
          {counts}
        </p>
      )}

      {hasText ? (
        <>
          <button
            type="button"
            className="hz-message-summary__toggle"
            data-testid="summary-toggle"
            aria-expanded={open}
            onClick={() => {
              setOpen((current) => !current);
            }}
          >
            {open ? t("page.compaction.overview.collapse") : t("page.compaction.overview.expand")}
          </button>
          {open ? (
            <p className="hz-message-summary__text" data-testid="summary-text">
              {text}
            </p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
