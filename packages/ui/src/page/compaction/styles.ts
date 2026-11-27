/**
 * Styles for the compaction panel.
 *
 * Same mechanism as the page surface and the approval bar: one stylesheet
 * emitted as a string and injected once behind a fixed id, because the package
 * ships TypeScript source and cannot depend on a CSS loader. Every colour, size
 * and radius names an existing `--ui-*` slot, and no reference carries a
 * fallback -- a fallback would turn "this slot does not exist" into "this
 * renders roughly right", which is the case the token system exists to surface.
 *
 * Three decisions are worth reading before changing a rule:
 *
 * - **The panel is in normal flow, but it is not unbounded.** It is a footer
 *   strip, not an overlay: it has no `position` and no `z-index`, so it takes its
 *   place in the footer's flex column and shortens the conversation above it. A
 *   panel that floated over the messages would cover the text the reader is
 *   choosing a cut point in, and the page would lose the scroll anchor the
 *   specification says must not jump. It does carry a ceiling, measured from the
 *   viewport and never from a literal: the composer sits below this strip, and a
 *   summary the reader expanded must not be able to grow the footer until the
 *   strip's own confirm row -- or the box the answer is typed in -- is past the
 *   bottom edge with nothing to scroll back to it.
 * - **The border carries the tone, and only two tones have one.** A real fault
 *   gets the danger edge, a transient refusal gets the warning edge, and a normal
 *   outcome -- nothing to compact, a cancelled run, an expired preview -- keeps
 *   the neutral edge the approval bar uses. Painting a normal result in the error
 *   colour is the defect this split exists to prevent.
 * - **The two regions carry no chrome of their own.** The overview and the
 *   cut-point table are separate regions -- a summary of what will be kept and
 *   the rows a cut is picked from -- and neither gets a border, a minimum height
 *   or padding of its own: a second edge inside the panel would read as a nested
 *   alert, and a reserved box would read as a loading state the panel never
 *   claims. The one box that scrolls is the overview's text, and only after the
 *   reader asked for the rest; the control that folds it back is a sibling of that
 *   box rather than a part of it, because a control inside a scroller is only
 *   reachable while it happens to be scrolled into view. The overview is folded by
 *   one class whose line count is pinned to the constant that decides whether the
 *   toggle is offered.
 *
 * The classes are prefixed `hz-compaction-panel` so the page layer cannot collide
 * with the component layer's `ui-` namespace.
 */

import { installTokens } from "../../tokens/index.js";

/** Marks the style element these rules live in, so injection stays idempotent. */
export const COMPACTION_PANEL_STYLE_ELEMENT_ID = "haruyuki-ui-page-compaction-panel";

/**
 * The compaction panel's rules.
 *
 * The panel reads `surface-2` against the page's `surface-1` for the same reason
 * the approval bar does: a strip that shares the page's fill has no visible edge
 * in the dark themes.
 */
export const COMPACTION_PANEL_CSS = `
.hz-compaction-panel {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-3);
  box-sizing: border-box;
  min-width: var(--ui-space-0);
  /* The ceiling is the smaller of the room left after the composer and a share of
     the viewport: the composer sits below this strip and must keep its place, and
     the conversation the reader is choosing a cut point in must not disappear
     behind the summary either. Both halves are read from the viewport, never from
     a literal, so a short window gets a shorter overview rather than a strip that
     runs off the bottom. */
  max-height: min(calc(100vh - var(--ui-space-12) * 4), 60vh);
  /* The last resort, for a window so short that even the rows which must keep
     their height do not fit. It is not a second scrollbar in ordinary use: the
     rows below hold their size and the overview gives up the difference, so this
     only ever scrolls when the panel cannot be made to fit at all. */
  overflow-y: auto;
  padding: var(--ui-space-4);
  border: 1px solid var(--ui-color-neutral-3);
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-surface-2);
  color: var(--ui-color-neutral-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-3);
  line-height: var(--ui-font-lineHeight-2);
}

/* Every row but the overview keeps its natural height. A row allowed to shrink
   would clip a table cell or the confirm button, and neither can scroll itself
   back into view; the overview is therefore the one child that gives up height
   when the panel reaches its ceiling. */
.hz-compaction-panel > * {
  flex: 0 0 auto;
}

.hz-compaction-panel > .hz-compaction-panel__overview {
  flex: 0 1 auto;
  /* The region never shrinks past its own two text rows and the gaps between
     them. Squeezed further, the heading and the toggle would spill onto the table
     below and take the way back with them; the panel's own scrollbar is the seam
     for a window too short even for this. */
  min-height: calc(var(--ui-font-size-2) * var(--ui-font-lineHeight-2) * 2 + var(--ui-space-2) * 2);
}

/* A fault and a transient refusal are told apart by the edge alone. The body
   text stays the ordinary foreground colour so the panel is still readable in
   both themes and in high contrast. */
.hz-compaction-panel[data-tone="warning"] {
  border-color: var(--ui-color-warning-1);
}

.hz-compaction-panel[data-tone="danger"] {
  border-color: var(--ui-color-danger-1);
}

.hz-compaction-panel__title {
  margin: var(--ui-space-0);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-3);
  font-weight: var(--ui-font-weight-3);
  line-height: var(--ui-font-lineHeight-2);
}

/* Status lines are the panel's own sentence about what it is waiting for. The
   secondary step is deliberate: the title says what the panel is, this says what
   it is doing. */
.hz-compaction-panel__status {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

/* The downgrade notice is a warning, never an error: a degraded summary was
   still produced and may still be usable. It is separated from the ordinary
   status lines by its own surface and a warning edge. */
.hz-compaction-panel__downgrade {
  margin: var(--ui-space-0);
  padding: var(--ui-space-2) var(--ui-space-3);
  border: 1px solid var(--ui-color-warning-1);
  border-radius: var(--ui-radius-1);
  background-color: var(--ui-color-surface-3);
  color: var(--ui-color-warning-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

/* The overview is the engine's own prose, not markup: it is drawn as text with
   its line breaks intact, and it can run to thousands of characters. */
.hz-compaction-panel__overview {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
}

/* The label names what the text below is, so it takes the secondary step. */
.hz-compaction-panel__overview-heading {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

/* Overflow wrapping is what keeps the fold from reaching a glyph: the clamped
   box hides its overflow, so a token that cannot wrap would be clipped at the
   edge. Breaking it is the lesser evil, and no character is ever half drawn. */
.hz-compaction-panel__overview-text {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

/* The fold. A line clamp clips along complete rendered lines, which is the only
   way to hide the tail of a paragraph without measuring the layout in script;
   the count is pinned to the panel's fold constant by a test. The folded box is
   fixed at that count: if it were allowed to shrink, a short panel would show
   fewer lines than the constant promises while the toggle claimed there was
   more, and the fold would hide text the reader was never offered. */
.hz-compaction-panel__overview-text--folded {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 6;
  flex: 0 0 auto;
  overflow: hidden;
}

/* Expanded, the body is the one thing that scrolls. It takes the height the panel
   has left and scrolls its own text inside that box, so the toggle, the table and
   the action row below keep their size and stay on screen however long the
   overview is. The zero min-height is what lets a flex child go below its content
   height at all: without it the body keeps its full height and pushes the control
   that folds it back out of the panel, which is the state the reader could not
   leave. */
.hz-compaction-panel__overview-text--expanded {
  min-height: var(--ui-space-0);
  overflow-y: auto;
}

.hz-compaction-panel__overview-toggle {
  align-self: flex-start;
  margin: var(--ui-space-0);
  padding: var(--ui-space-0);
  border: none;
  background: none;
  color: var(--ui-color-accent-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  text-decoration: underline;
  cursor: pointer;
}

/* The failed arm's sentence. It is the panel's own words; the engine's sentence,
   when there is one, is drawn apart below in the code family so the two are
   never mistaken for each other. */
.hz-compaction-panel__outcome {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-compaction-panel[data-tone="warning"] .hz-compaction-panel__outcome {
  color: var(--ui-color-warning-1);
}

.hz-compaction-panel[data-tone="danger"] .hz-compaction-panel__outcome {
  color: var(--ui-color-danger-1);
}

/* The engine's own sentence is quoted, not rewritten: the code family marks it
   as something said elsewhere, and wrapping keeps a long one readable inside the
   footer instead of pushing the panel wider. */
.hz-compaction-panel__engine-text {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

/* Receipt facts are a short list beside a label; they are not a second status
   message, so they use the secondary step. */
.hz-compaction-panel__facts {
  margin: var(--ui-space-0);
  padding-inline-start: var(--ui-space-5);
  color: var(--ui-color-neutral-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

.hz-compaction-panel__facts-label {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

/* One receipt fact that carries a number or a name. It is foreground rather than
   secondary, because the reader is being told what actually happened, not what
   the panel is about to do. */
.hz-compaction-panel__fact {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

/* Actions sit at the far end, in the order the reader reads them: the way out
   first, the committing act last. The row wraps rather than shrinking a label
   into an ellipsis. */
.hz-compaction-panel__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ui-space-4);
  justify-content: flex-end;
}
`;

/**
 * Install the token sheet and the compaction panel's sheet, once each.
 *
 * Called from the panel's render. Repeating the call is one `getElementById`
 * after the first, which is cheaper than requiring every host to remember a
 * setup call -- and a host that forgot it would draw an unstyled strip.
 *
 * @param doc target document, defaults to the ambient one
 * @returns the style element holding the panel rules
 */
export function ensureCompactionPanelStyles(doc?: Document): HTMLStyleElement {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error(
      "ensureCompactionPanelStyles needs a Document; none was passed and none is ambient",
    );
  }

  installTokens(target);

  const existing = target.getElementById(COMPACTION_PANEL_STYLE_ELEMENT_ID);

  if (existing !== null) {
    return existing as HTMLStyleElement;
  }

  const style = target.createElement("style");
  style.id = COMPACTION_PANEL_STYLE_ELEMENT_ID;
  style.textContent = COMPACTION_PANEL_CSS;
  target.head.appendChild(style);

  return style;
}
