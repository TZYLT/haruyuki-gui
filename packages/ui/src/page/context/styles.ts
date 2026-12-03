/**
 * Styles for the context page.
 *
 * ## What belongs here and what does not
 *
 * Only the page's own composition: how its four sections stack, how a heading
 * relates to the block under it, and the one grid that lines a figure up with its
 * label. The usage strip is a component-layer primitive with its rules in the
 * shared component sheet, and the four states are drawn by the shared
 * components, so nothing here re-styles them.
 *
 * The grouped presentation's extra composition -- the primary reading group and
 * the secondary qualifier block -- is scoped under `[data-presentation="grouped"]`.
 * A classic page never renders those classes, and the scope is the second lock:
 * the rules cannot reach a page whose host did not ask for them.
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
 * The section headings are `h2`: the surface draws the page's `h1`, so a section
 * that used another `h1` would give a screen reader two page titles.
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
  gap: var(--ui-space-7);
  padding: var(--ui-space-6);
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
  gap: var(--ui-space-4);
  min-width: var(--ui-space-0);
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

/* The primary reading, grouped presentation only: the strip and the three figures
   it measures, in one group. The section's own gap separates blocks; this one's
   is tighter, so the numbers read as the strip's caption rather than as the
   first row of a table. */
[data-presentation="grouped"] .hz-context__primary {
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
   a narrow pane wraps them rather than crushing a count. Grouped only. */
[data-presentation="grouped"] .hz-context__figures--primary {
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

/* What qualifies the reading rather than measuring it, grouped presentation only:
   the sentence about what the total counts, and the layer that supplied the
   ceiling. Kept below the numbers and apart from them by the section's gap. */
[data-presentation="grouped"] .hz-context__secondary {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  min-width: var(--ui-space-0);
}

/* A qualifier line, not a figure: caption size and the secondary tone, so it
   cannot be read as a fourth measurement. The label and the value stay separate
   spans because each is its own catalogue message. Grouped only. */
[data-presentation="grouped"] .hz-context__meta {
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
  gap: var(--ui-space-2);
  margin: var(--ui-space-0);
  padding: var(--ui-space-0);
  list-style: none;
}

.hz-context__legend-row {
  display: flex;
  align-items: center;
  gap: var(--ui-space-3);
  min-width: var(--ui-space-0);
  padding: var(--ui-space-2) var(--ui-space-0);
  border-bottom: 1px solid var(--ui-color-neutral-3);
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
