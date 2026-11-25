/**
 * The retention start table inside a compaction preview.
 *
 * What it draws
 *   One row per cut point the engine offered, six columns across: the engine's
 *   row number, the topic that ends there (or the open one), its message count,
 *   its tokens, who marked it, and when it starts. Exactly one row may be
 *   selected; the reader picks it with the pointer or the keyboard and the host
 *   is told the engine's row number.
 *
 * Why the row number is `block.index`, never the array position
 *   The engine's own `numbered_blocks` total is not the number of rows (measured
 *   to differ), so a row is identified by the number it carries. A table that
 *   renumbered the rows from zero or one would send a position back as if it were
 *   a cut point; the engine would then compact a different block. The number is
 *   therefore read straight from the block and nothing here counts rows.
 *
 * Why a suggestion is a default selection, and null selects nothing
 *   The engine names the cut it would keep, when it names one the preview has.
 *   That row is marked and is the selection until the reader picks another one.
 *   When the engine names no row, nothing is selected: selecting the first row
 *   would be a guess presented as the engine's advice, which is the confusion the
 *   mark exists to prevent.
 *
 * Why a sparse row is greyed rather than disabled
 *   "At most one message" is a hint about value, not a rule about permission:
 *   the row is still a valid cut, and a reader who wants it must be able to take
 *   it. The note is visible text inside the row rather than a `title` tooltip
 *   because a tooltip is unreachable by keyboard and touch, and this is a hint
 *   attached to a choice the reader is making.
 *
 * Why an unstated `createdBy` draws nothing
 *   `null` means the engine did not say who marked the topic, which is different
 *   from any of the three answers; a placeholder would turn "not stated" into a
 *   fourth name. The other five columns always carry a value.
 *
 * Keyboard
 *   The table is a single-select grid: one row is in the tab order, Up and Down
 *   move focus between rows, and Space or Enter selects the focused row. That is
 *   the same answer a pointer gives, and it works without a mouse for the whole
 *   flow.
 */

import type { CompactionBlockView } from "@haruyuki/core/compaction";
import { useRef, useState, type CSSProperties, type KeyboardEvent, type ReactElement } from "react";

import { useLocale, useT, type Translator } from "../../i18n/index.js";
import type { Locale } from "../../i18n/types.js";

/**
 * What the table needs from its host.
 *
 * `selectedIndex` and `suggestionIndex` are engine row numbers (`block.index`),
 * not array positions, and so is the value handed back through `onSelect`. A
 * host persists the number and gives it to the commit call unchanged.
 */
export interface CompactionPreviewTableProps {
  /** The cut points, in the engine's order. */
  readonly blocks: readonly CompactionBlockView[];
  /** The engine number of the selected row, or `null` before any pick. */
  readonly selectedIndex: number | null;
  /** The engine number of the engine's own pick, or `null` when it named none. */
  readonly suggestionIndex: number | null;
  /** Called with the engine number of the row the reader picked. */
  readonly onSelect: (index: number) => void;
}

/** The table keeps the page's own surface; only layout and tokens are set here. */
const TABLE: CSSProperties = {
  width: "100%",
  borderCollapse: "collapse",
  textAlign: "left",
};

/** The header reads as a label rather than as data. */
const HEADER: CSSProperties = {
  color: "var(--ui-color-neutral-2)",
};

/** The current pick, on the surface the panel itself already uses for facts. */
const SELECTED: CSSProperties = {
  backgroundColor: "var(--ui-color-surface-3)",
};

/** A sparse row is quieter, not unavailable. */
const SPARSE: CSSProperties = {
  color: "var(--ui-color-neutral-3)",
};

/**
 * The label for who marked a topic.
 *
 * @param createdBy the engine's answer, or `null` when it did not say
 * @param t the catalogue
 * @returns the label, or `null` for an unstated answer
 */
function createdByLabel(createdBy: CompactionBlockView["createdBy"], t: Translator): string | null {
  switch (createdBy) {
    case "agent":
      return t("page.compaction.by.agent");
    case "user":
      return t("page.compaction.by.user");
    case "summarizer":
      return t("page.compaction.by.summarizer");
    default:
      return null;
  }
}

/**
 * Draw a start time in the reader's locale, from the engine's timestamp.
 *
 * The exact value the engine wrote stays in the `<time dateTime>` attribute, so
 * the column is readable and the fact is still recoverable: a formatted cell
 * alone would lose the offset the engine actually sent, and the raw string alone
 * is a wall of digits in a six-column table.
 *
 * @param startsAt the ISO timestamp the engine wrote
 * @param locale the reader's locale
 * @returns the readable time, or the engine's string when it is not a date
 */
function startTime(startsAt: string, locale: Locale): string {
  const at = new Date(startsAt);

  if (Number.isNaN(at.getTime())) return startsAt;

  return new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" }).format(at);
}

/**
 * Draw the cut-point table.
 *
 * @param props the rows, the controlled pick and the pick callback
 * @returns the table, or nothing when the preview carries no row
 */
export function CompactionPreviewTable(props: CompactionPreviewTableProps): ReactElement | null {
  const t = useT();
  const locale = useLocale();
  const rows = useRef<Array<HTMLTableRowElement | null>>([]);
  const [focused, setFocused] = useState<number | null>(null);

  if (props.blocks.length === 0) return null;

  // The engine's pick is the default selection; an explicit pick wins over it.
  // Both are engine row numbers, so the comparison is against `block.index`.
  const selectedBlockIndex = props.selectedIndex ?? props.suggestionIndex;
  const selectedPosition =
    selectedBlockIndex === null
      ? -1
      : props.blocks.findIndex((block) => block.index === selectedBlockIndex);
  const derived = focused ?? selectedPosition;
  const activePosition = derived >= 0 && derived < props.blocks.length ? derived : 0;

  /**
   * Move focus by one row, clamped to the table.
   *
   * Focus is what moves; selection happens on Space or Enter (or a click), so an
   * arrow key never commits a cut the reader has not chosen.
   *
   * @param from the current row position
   * @param delta the direction and distance
   */
  function moveFocus(from: number, delta: number): void {
    const next = Math.min(props.blocks.length - 1, Math.max(0, from + delta));
    const row = rows.current[next];

    if (row !== undefined && row !== null) {
      row.focus();
      setFocused(next);
    }
  }

  /**
   * @param event the key event
   * @param position the row the event came from
   */
  function handleKeyDown(event: KeyboardEvent<HTMLTableRowElement>, position: number): void {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveFocus(position, 1);
      return;
    }

    if (event.key === "ArrowUp") {
      event.preventDefault();
      moveFocus(position, -1);
      return;
    }

    if (event.key !== " " && event.key !== "Enter") return;

    const block = props.blocks[position];

    if (block === undefined) return;

    event.preventDefault();
    props.onSelect(block.index);
  }

  return (
    <table
      role="grid"
      aria-label={t("page.compaction.title")}
      style={TABLE}
      data-testid="compaction-preview-table"
    >
      <thead>
        <tr style={HEADER}>
          <th scope="col">{t("page.compaction.column.index")}</th>
          <th scope="col">{t("page.compaction.column.title")}</th>
          <th scope="col">{t("page.compaction.column.messages")}</th>
          <th scope="col">{t("page.compaction.column.tokens")}</th>
          <th scope="col">{t("page.compaction.column.by")}</th>
          <th scope="col">{t("page.compaction.column.startsAt")}</th>
        </tr>
      </thead>
      <tbody>
        {props.blocks.map((block, position) => {
          const selected = block.index === selectedBlockIndex;
          const suggested = block.index === props.suggestionIndex;
          const by = createdByLabel(block.createdBy, t);

          return (
            <tr
              key={block.index}
              ref={(node) => {
                rows.current[position] = node;
              }}
              role="row"
              aria-selected={selected}
              tabIndex={position === activePosition ? 0 : -1}
              data-testid="compaction-preview-row"
              data-block-index={block.index}
              data-selected={selected ? "true" : undefined}
              data-suggested={suggested ? "true" : undefined}
              data-sparse={block.sparse ? "true" : undefined}
              style={{ ...(selected ? SELECTED : {}), ...(block.sparse ? SPARSE : {}) }}
              onClick={() => props.onSelect(block.index)}
              onFocus={() => setFocused(position)}
              onKeyDown={(event) => handleKeyDown(event, position)}
            >
              <td role="gridcell" data-testid="compaction-row-index">
                {block.index}
              </td>
              <td role="gridcell" data-testid="compaction-row-title">
                {block.title ?? t("page.compaction.untitled")}
                {suggested ? (
                  <span data-testid="compaction-row-suggested">
                    {" "}
                    {t("page.compaction.suggested")}
                  </span>
                ) : null}
                {block.sparse ? (
                  <span data-testid="compaction-row-sparse-hint" style={SPARSE}>
                    {" "}
                    {t("page.compaction.sparse")}
                  </span>
                ) : null}
              </td>
              <td role="gridcell">{block.messageCount}</td>
              <td role="gridcell">{block.tokens}</td>
              <td role="gridcell" data-testid="compaction-row-created-by">
                {by}
              </td>
              <td role="gridcell" data-testid="compaction-row-starts-at">
                <time dateTime={block.startsAt}>{startTime(block.startsAt, locale)}</time>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
