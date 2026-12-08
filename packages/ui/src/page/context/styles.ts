/**
 * Styles for the context page.
 *
 * ## What belongs here and what does not
 *
 * Only the page's own composition: how its four sections stack, how a heading
 * relates to the block under it, the primary reading group, and the qualifier
 * lines below it. The usage strip is a component-layer primitive with its rules
 * in the shared component sheet, and the four states are drawn by the shared
 * components, so nothing here re-styles them.
 *
 * Every value is a token and no token carries a fallback. A fallback would turn
 * "the theme is missing this slot" into "it renders roughly right", which is the
 * one case nobody looks at -- and the same rule the component layer states.
 *
 * The focus ring for controls is not set here: every interactive element on the
 * page is a shared `Button`, and that sheet already draws a `:focus-visible`
 * ring. A second one would be a second ring to keep in step. The one exception
 * is the section a request can land on: it is not a control, so nothing in the
 * shared sheets draws for it, and a landing with no visible ring would leave the
 * reader unable to see where their keyboard went.
 *
 * The section headings are `h2`: the page draws no title of its own -- a native
 * tab already names it -- so the sections are the page's only headings, and
 * giving one of them an `h1` would start a second outline for the shell's tab.
 */

import { installTokens } from "../../tokens/index.js";

/** Marks the style element these rules live in, so injection stays idempotent. */
export const CONTEXT_PAGE_STYLE_ELEMENT_ID = "haruyuki-ui-page-context";

/** The page's rules. */
export const CONTEXT_PAGE_CSS = `
.hz-context {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  width: 100%;
  max-width: 52rem;
  margin-inline: auto;
  gap: var(--ui-space-4);
  padding: var(--ui-space-5);
  min-width: var(--ui-space-0);
  color: var(--ui-color-neutral-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-3);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-context__section {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  gap: var(--ui-space-3);
  min-width: var(--ui-space-0);
  padding: var(--ui-space-4) var(--ui-space-5);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-3);
  background-color: var(--ui-color-surface-2);
  box-shadow: 0 1px 4px var(--ui-color-shadow-subtle);
}

.hz-context__section-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--ui-space-3);
}

.hz-context__tabs {
  display: inline-flex;
  align-items: center;
  gap: var(--ui-space-1);
  padding: var(--ui-space-1);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-surface-1);
}

.hz-context__tab {
  appearance: none;
  border: none;
  background: transparent;
  padding: var(--ui-space-1) var(--ui-space-3);
  border-radius: var(--ui-radius-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-2);
  font-weight: var(--ui-font-weight-2);
  line-height: var(--ui-font-lineHeight-2);
  color: var(--ui-color-neutral-2);
  cursor: pointer;
  transition:
    background-color var(--ui-motion-duration-1) var(--ui-motion-easing-1),
    color var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

.hz-context__tab:hover {
  color: var(--ui-color-neutral-1);
  background-color: var(--ui-color-surface-hover);
}

.hz-context__tab[data-active="true"] {
  background-color: var(--ui-color-accent-3);
  color: var(--ui-color-accent-1);
}

.hz-context__tab:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: 2px;
}

/* The section a request lands on takes focus so the reader's keyboard starts
   there. The ring is drawn on :focus, not :focus-visible: the only way this
   element ever receives focus is the page's own landing, and the reader has to
   see it whatever input opened the tab. */
.hz-context__section:focus {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: var(--ui-space-1);
}

.hz-context__heading {
  margin: var(--ui-space-0);
  font-size: var(--ui-font-size-4);
  font-weight: var(--ui-font-weight-3);
  line-height: var(--ui-font-lineHeight-2);
  color: var(--ui-color-neutral-1);
}

/* The primary reading: the strip and the three figures it measures, in one
   group. The section's own gap separates blocks; this one's is tighter, so the
   numbers read as the strip's caption rather than as the first row of a table. */
.hz-context__primary {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  gap: var(--ui-space-2);
  min-width: var(--ui-space-0);
}

/* One figure under its label. A grid rather than a table: these are label/value
   pairs, and a table would claim a column structure that does not exist. */
.hz-context__figures {
  display: grid;
  /* Wide enough for "1,000,000 tokens" in the code face: below that the value
     wraps between the digits and the noun and reads as two figures. Four
     columns fit the pane's usual width and two fit a narrow one. */
  grid-template-columns: repeat(auto-fit, minmax(calc(var(--ui-space-12) * 2 + var(--ui-space-9)), 1fr));
  gap: var(--ui-space-4) var(--ui-space-6);
  margin: var(--ui-space-0);
}

/* The figures inside the primary group are read together, so they take their own
   width and sit side by side as one line instead of stretching across the pane;
   a narrow pane wraps them rather than crushing a count. */
.hz-context__figures--primary {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: var(--ui-space-2) var(--ui-space-6);
}

.hz-context__figure {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
  min-width: var(--ui-space-0);
  padding: var(--ui-space-3) var(--ui-space-4);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-surface-1);
}

.hz-context__label {
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  color: var(--ui-color-neutral-2);
}

.hz-context__value {
  /* A definition description carries a 40px indent in the browser default sheet,
     which would push every figure away from its label. */
  margin: var(--ui-space-0);
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-4);
  font-weight: var(--ui-font-weight-3);
  font-variant-numeric: tabular-nums;
  line-height: var(--ui-font-lineHeight-2);
  color: var(--ui-color-neutral-1);
}

/* A non-numeric value is a name, not a count: the code face would make
   "model catalog" read like an identifier. */
.hz-context__figure[data-numeric="false"] .hz-context__value {
  font-family: var(--ui-font-family-body);
}

/* A figure that is not a figure: "not reported" and "upper limit unknown" are
   set in the secondary tone so they cannot be mistaken for a measured count. */
.hz-context__value[data-unknown="true"] {
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-3);
  font-weight: var(--ui-font-weight-1);
  color: var(--ui-color-neutral-2);
}

.hz-context__notes {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ui-space-3);
  margin: var(--ui-space-0);
}

.hz-context__note {
  margin: var(--ui-space-0);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  color: var(--ui-color-neutral-2);
}

/* What qualifies the reading rather than measuring it: the sentence about what
   the total counts, and the layer that supplied the ceiling. Kept below the
   numbers and apart from them by the section's gap. */
.hz-context__secondary {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  min-width: var(--ui-space-0);
}

/* A qualifier line, not a figure: caption size and the secondary tone, so it
   cannot be read as a fourth measurement. The label and the value stay separate
   spans because each is its own catalogue message. */
.hz-context__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--ui-space-2);
  margin: var(--ui-space-0);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
  color: var(--ui-color-neutral-2);
}

/* The legend under a composition bar: one row per category, the name on the left
   and the figure with its share on the right, so the rows can be compared by eye
   and read in the same order as the slices above them. The swatch is the only
   coloured part of the row; everything it means is also in words beside it. */
.hz-context__legend {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
  margin: var(--ui-space-0);
  padding: var(--ui-space-0);
  list-style: none;
}

.hz-context__legend-row {
  display: flex;
  align-items: center;
  gap: var(--ui-space-3);
  min-width: var(--ui-space-0);
  padding: var(--ui-space-2) var(--ui-space-3);
  border-bottom: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-1);
  transition: background-color var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

.hz-context__legend-row:hover {
  background-color: var(--ui-color-surface-hover);
}

.hz-context__legend-row:last-child {
  border-bottom: none;
}

.hz-context__legend-label {
  flex: 1 1 auto;
  min-width: var(--ui-space-0);
  color: var(--ui-color-neutral-1);
}

.hz-context__legend-value {
  font-family: var(--ui-font-family-code);
  font-variant-numeric: tabular-nums;
  color: var(--ui-color-neutral-1);
}

.hz-context__legend-value[data-unknown="true"] {
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-2);
  color: var(--ui-color-neutral-2);
}

/* A category's figure and its share of the measured total. The two are one cell
   so the share reads as a property of the figure, not as a fourth column. */
.hz-context__legend-figures {
  display: flex;
  align-items: baseline;
  flex-shrink: 0;
  gap: var(--ui-space-3);
}

.hz-context__legend-share {
  min-width: calc(var(--ui-space-6) + var(--ui-space-3));
  font-size: var(--ui-font-size-2);
  font-variant-numeric: tabular-nums;
  color: var(--ui-color-neutral-2);
  text-align: end;
}

/* The engine's money estimate and the sentence that marks it as an estimate.
   Grouped so the note cannot drift away from the figure it qualifies. */
.hz-context__cost {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  min-width: var(--ui-space-0);
}

.hz-context__actions {
  display: flex;
  align-items: center;
  gap: var(--ui-space-3);
}

.hz-context__compaction-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--ui-space-3);
}

.hz-context__compaction-copy {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
  min-width: var(--ui-space-0);
  flex: 1 1 16rem;
}

.hz-context__panel {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-3);
  padding: var(--ui-space-4);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-surface-1);
}

.hz-context__panel-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--ui-space-2);
}

.hz-context__panel-title {
  font-size: var(--ui-font-size-2);
  font-weight: var(--ui-font-weight-3);
  color: var(--ui-color-neutral-1);
}

.hz-context__heatmap {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
  min-width: var(--ui-space-0);
}

.hz-context__heatmap-row {
  display: grid;
  grid-template-columns: 3rem repeat(7, minmax(0, 1fr));
  align-items: center;
  gap: var(--ui-space-1);
}

.hz-context__heatmap-week,
.hz-context__heatmap-weekday {
  font-size: var(--ui-font-size-1);
  color: var(--ui-color-neutral-2);
  text-align: center;
}

.hz-context__heatmap-week {
  text-align: end;
  padding-inline-end: var(--ui-space-2);
  font-family: var(--ui-font-family-code);
}

.hz-context__heatmap-cell {
  display: block;
  box-sizing: border-box;
  height: var(--ui-space-5);
  border-radius: var(--ui-radius-1);
  border: 1px solid var(--ui-color-border-subtle);
  background-color: var(--ui-color-surface-2);
  transition: transform var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

.hz-context__heatmap-cell[data-level="1"] {
  background-color: var(--ui-color-accent-1);
  opacity: 0.28;
}

.hz-context__heatmap-cell[data-level="2"] {
  background-color: var(--ui-color-accent-1);
  opacity: 0.52;
}

.hz-context__heatmap-cell[data-level="3"] {
  background-color: var(--ui-color-accent-1);
  opacity: 0.76;
}

.hz-context__heatmap-cell[data-level="4"] {
  background-color: var(--ui-color-accent-1);
  opacity: 1;
}

.hz-context__heatmap-cell[data-today="true"] {
  box-shadow: 0 0 0 1px var(--ui-color-neutral-1);
}

.hz-context__heatmap-cell[data-future="true"] {
  border-style: dashed;
  opacity: 0.35;
}

.hz-context__heatmap-legend {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--ui-space-2);
  font-size: var(--ui-font-size-1);
  color: var(--ui-color-neutral-2);
}

.hz-context__heatmap-swatches {
  display: inline-flex;
  align-items: center;
  gap: var(--ui-space-1);
}

.hz-context__heatmap-swatches .hz-context__heatmap-cell {
  width: var(--ui-space-3);
  height: var(--ui-space-3);
}

.hz-context__table-wrap {
  width: 100%;
  overflow-x: auto;
}

.hz-context__table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--ui-font-size-2);
}

.hz-context__table th,
.hz-context__table td {
  padding: var(--ui-space-2) var(--ui-space-2);
  border-bottom: 1px solid var(--ui-color-border-subtle);
  text-align: start;
  white-space: nowrap;
}

.hz-context__table thead th {
  font-size: var(--ui-font-size-1);
  font-weight: var(--ui-font-weight-2);
  color: var(--ui-color-neutral-2);
}

.hz-context__table tfoot th,
.hz-context__table tfoot td {
  border-bottom: none;
  font-weight: var(--ui-font-weight-3);
}

.hz-context__table-num {
  text-align: end;
  font-family: var(--ui-font-family-code);
  font-variant-numeric: tabular-nums;
}

.hz-context__table th.hz-context__table-num,
.hz-context__table td.hz-context__table-num {
  text-align: end;
}

.hz-context__table-label {
  display: inline-flex;
  align-items: center;
  gap: var(--ui-space-2);
}

.hz-context__meta-grid {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ui-space-2) var(--ui-space-5);
  padding-top: var(--ui-space-1);
}

.hz-context__history-chart {
  display: flex;
  align-items: stretch;
  gap: var(--ui-space-1);
  height: 7.5rem;
  padding-top: var(--ui-space-2);
}

.hz-context__history-col {
  display: flex;
  flex-direction: column;
  align-items: center;
  flex: 1 1 0;
  min-width: var(--ui-space-0);
  gap: var(--ui-space-1);
}

.hz-context__history-bar-slot {
  display: flex;
  align-items: flex-end;
  justify-content: center;
  width: 100%;
  flex: 1 1 auto;
}

.hz-context__history-bar {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 1.5rem;
  min-height: 2px;
  overflow: hidden;
  border-radius: var(--ui-radius-1);
  border: 1px solid var(--ui-color-border-subtle);
}

.hz-context__history-empty-bar {
  width: 100%;
  max-width: 1.5rem;
  height: 2px;
  border-radius: var(--ui-radius-1);
  background-color: var(--ui-color-border-subtle);
}

.hz-context__history-segment {
  width: 100%;
}

.hz-context__history-segment[data-tone="accent"] {
  background-color: var(--ui-color-accent-1);
}

.hz-context__history-segment[data-tone="info"] {
  background-color: var(--ui-color-info-1);
}

.hz-context__history-segment[data-tone="warning"] {
  background-color: var(--ui-color-warning-1);
}

.hz-context__history-segment[data-tone="success"] {
  background-color: var(--ui-color-success-1);
}

.hz-context__history-label {
  font-size: var(--ui-font-size-1);
  font-family: var(--ui-font-family-code);
  color: var(--ui-color-neutral-2);
  height: var(--ui-space-4);
  line-height: var(--ui-font-lineHeight-1);
  white-space: nowrap;
}

.hz-context__usage-hero {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--ui-space-3);
  padding: var(--ui-space-4) var(--ui-space-5);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-surface-1);
}

.hz-context__hero-figure {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
  margin: var(--ui-space-0);
}

.hz-context__hero-label {
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  color: var(--ui-color-neutral-2);
}

.hz-context__hero-value {
  margin: var(--ui-space-0);
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-6);
  font-weight: var(--ui-font-weight-3);
  font-variant-numeric: tabular-nums;
  line-height: var(--ui-font-lineHeight-1);
  color: var(--ui-color-neutral-1);
}

.hz-context__kpi-strip {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(8.5rem, 1fr));
  gap: var(--ui-space-3);
  margin: var(--ui-space-0);
}

.hz-context__proportion-wrap {
  width: 100%;
  min-width: 0;
}

.hz-context__proportion-bar .ui-stacked-bar__track {
  height: 3.5rem;
  gap: 2px;
  padding: 2px;
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-surface-1);
  border: 1px solid var(--ui-color-border-subtle);
  box-sizing: border-box;
}

.hz-context__proportion-bar .ui-stacked-bar__segment {
  flex: 0 1 auto;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: flex-start;
  padding: 0;
  border-radius: var(--ui-radius-1);
  border: 1px solid transparent;
  overflow: hidden;
  box-sizing: border-box;
  min-width: 2px;
}

.hz-context__proportion-bar .ui-stacked-bar__segment[data-tone="accent"] {
  background-color: var(--ui-color-accent-3);
  border-color: var(--ui-color-accent-1);
  color: var(--ui-color-accent-1);
}

.hz-context__proportion-bar .ui-stacked-bar__segment[data-tone="info"] {
  background-color: var(--ui-color-info-2);
  border-color: var(--ui-color-info-1);
  color: var(--ui-color-info-1);
}

.hz-context__proportion-bar .ui-stacked-bar__segment[data-tone="warning"] {
  background-color: var(--ui-color-warning-2);
  border-color: var(--ui-color-warning-1);
  color: var(--ui-color-warning-1);
}

.hz-context__proportion-bar .ui-stacked-bar__segment[data-tone="success"] {
  background-color: var(--ui-color-success-2);
  border-color: var(--ui-color-success-1);
  color: var(--ui-color-success-1);
}

.hz-context__proportion-bar .ui-stacked-bar__segment[data-tone="neutral"] {
  background-color: var(--ui-color-surface-2);
  border-color: var(--ui-color-neutral-3);
  color: var(--ui-color-neutral-1);
}

.hz-context__proportion-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-width: 100%;
  min-width: 0;
  padding: 0 var(--ui-space-2);
  box-sizing: border-box;
  overflow: hidden;
}

.hz-context__proportion-title {
  font-size: var(--ui-font-size-2);
  font-weight: var(--ui-font-weight-3);
  line-height: var(--ui-font-lineHeight-1);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.hz-context__proportion-meta {
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-1);
  font-variant-numeric: tabular-nums;
  line-height: var(--ui-font-lineHeight-1);
  color: var(--ui-color-neutral-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
`;

/**
 * Install the token sheet and the page sheet, once each.
 *
 * @param doc target document, defaults to the ambient one
 * @returns the style element holding the page's rules
 */
export function ensureContextPageStyles(doc?: Document): HTMLStyleElement {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error(
      "ensureContextPageStyles needs a Document; none was passed and none is ambient",
    );
  }

  installTokens(target);

  const existing = target.getElementById(CONTEXT_PAGE_STYLE_ELEMENT_ID);

  if (existing !== null) {
    return existing as HTMLStyleElement;
  }

  const style = target.createElement("style");
  style.id = CONTEXT_PAGE_STYLE_ELEMENT_ID;
  style.textContent = CONTEXT_PAGE_CSS;
  target.head.appendChild(style);

  return style;
}
