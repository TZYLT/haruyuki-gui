/**
 * Styles for one tool call.
 *
 * Same mechanism as the message sheet next door: one stylesheet emitted as a
 * string and injected once behind a fixed id, because the package ships
 * TypeScript source and cannot depend on a CSS loader. Every colour, font size,
 * space and radius names an existing `--ui-*` slot, and no reference carries a
 * fallback -- a fallback turns "this slot does not exist" into "this renders
 * roughly right", which is the case the token system exists to surface.
 *
 * Two decisions are worth reading before changing a rule:
 *
 * - **The folded row is one line by construction, not by a pixel height.** It is
 *   `nowrap`, every child ellipsises, and its vertical padding is one existing
 *   step. A fixed height would be a rendered-pixel assumption this layer cannot
 *   verify in jsdom, and it would also clip the row in a host that shrinks the
 *   text. At the current scale the row is 13px * 1.5 + 2 * 2px padding + 2 * 1px
 *   border = 25.5px, comfortably inside a 32px ceiling; that arithmetic is a
 *   property of the tokens, not a rule that needs a literal.
 * - **The treatment colour is the state, and state is an attribute.** The root
 *   carries `data-outcome`, so one `[data-outcome="..."]` selector per treatment
 *   changes the frame and the text colour together. The card's markup has one
 *   place that says which state it is in, and an unknown value falls back to the
 *   neutral frame instead of an unstyled element.
 *
 * The classes are prefixed `hz-tool-call` rather than `hz-message-tool`: the old
 * one-line renderer used that name for a different structure, and reusing it
 * would make "is this class styled?" unanswerable from the class alone while the
 * two rulesets coexist. `hz-` also keeps the page layer out of the component
 * layer's `ui-` namespace.
 */

import { ensureMessageStyles } from "./styles.js";

/** Marks the style element these rules live in, so injection stays idempotent. */
export const TOOL_STYLE_ELEMENT_ID = "haruyuki-ui-page-message-tool";

/**
 * The tool-call rules.
 *
 * The neutral frame is the default because `data-outcome` may carry a value this
 * build has never heard of; the three treatments are the three things a reader
 * has to be able to tell apart at a glance.
 */
export const TOOL_CSS = `
.hz-tool-call {
  min-width: var(--ui-space-0);
  overflow: hidden;
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-3);
  background-color: var(--ui-color-surface-2);
  color: var(--ui-color-neutral-1);
  transition:
    border-color var(--ui-motion-duration-1) var(--ui-motion-easing-1),
    background-color var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

/* A command that ran and reported a problem in its content is a warning, not a
   failure: nothing crashed, the answer is "it did not apply". */
.hz-tool-call[data-outcome="non-zero"],
.hz-tool-call[data-outcome="content-error"] {
  border-color: var(--ui-color-warning-1);
  background-color: var(--ui-color-warning-2);
  color: var(--ui-color-warning-1);
}

/* A call that did not produce a usable result is the danger treatment, and it is
   the one state that starts expanded. */
.hz-tool-call[data-outcome="failed"] {
  border-color: var(--ui-color-danger-1);
  background-color: var(--ui-color-danger-2);
  color: var(--ui-color-danger-1);
}

/* Something in flight is an informational state: the reader is waiting on it
   rather than reading a result. */
.hz-tool-call[data-state="running"],
.hz-tool-call[data-state="awaiting_approval"] {
  border-color: var(--ui-color-info-1);
  background-color: var(--ui-color-info-2);
  color: var(--ui-color-info-1);
}

/* The folded row and the pending row are the same geometry on purpose: a call
   keeps its height when it finishes, so a list of them does not jump as results
   arrive. Only one of the two is a control, and that is the only difference. */
.hz-tool-call__toggle,
.hz-tool-call__line {
  display: flex;
  align-items: baseline;
  gap: var(--ui-space-3);
  box-sizing: border-box;
  width: 100%;
  margin: var(--ui-space-0);
  padding: var(--ui-space-1) var(--ui-space-4);
  border: none;
  background: transparent;
  color: inherit;
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  text-align: start;
  white-space: nowrap;
}

.hz-tool-call__toggle {
  cursor: pointer;
  transition: background-color var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

.hz-tool-call__toggle:hover {
  background-color: var(--ui-color-surface-hover);
}

/* The three text roles of a folded row. Each one may be clipped, and each one
   says so itself: a child that relies on the parent to clip would push the row
   wider than the column and defeat the ellipsis. */
.hz-tool-call__name {
  flex: 0 1 auto;
  min-width: var(--ui-space-0);
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: var(--ui-font-weight-2);
}

.hz-tool-call__summary,
.hz-tool-call__content {
  flex: 1 1 auto;
  min-width: var(--ui-space-0);
  overflow: hidden;
  text-overflow: ellipsis;
}

/* A state label and an exit code are short and load-bearing: they may not be
   the first thing the row gives up when the column is narrow. */
.hz-tool-call__state,
.hz-tool-call__exit {
  flex: 0 0 auto;
  font-weight: var(--ui-font-weight-2);
}

@keyframes hz-tool-running-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.55;
  }
}

.hz-tool-call[data-state="running"] .hz-tool-call__state {
  animation: hz-tool-running-pulse 1.6s var(--ui-motion-easing-1) infinite;
}

@media (prefers-reduced-motion: reduce) {
  .hz-tool-call[data-state="running"] .hz-tool-call__state {
    animation: none;
  }
}

.hz-tool-call__duration {
  flex: 0 0 auto;
  font-weight: var(--ui-font-weight-1);
}

@keyframes hz-tool-body-open {
  from {
    opacity: 0;
    transform: translateY(-4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

/* The body inherits the treatment's text colour, so a failure's original error
   text is drawn in the danger tone without a second rule to keep in step. The
   divider follows the treatment too: a neutral hairline on a tinted panel is
   the one place the default frame would leak through. */
.hz-tool-call__body {
  padding: var(--ui-space-2) var(--ui-space-4) var(--ui-space-3);
  border-top: 1px solid var(--ui-color-border-subtle);
  animation: hz-tool-body-open var(--ui-motion-duration-2) var(--ui-motion-easing-3);
}

.hz-tool-call[data-outcome="non-zero"] .hz-tool-call__body,
.hz-tool-call[data-outcome="content-error"] .hz-tool-call__body {
  border-top-color: var(--ui-color-warning-1);
}

.hz-tool-call[data-outcome="failed"] .hz-tool-call__body {
  border-top-color: var(--ui-color-danger-1);
}

/* A label is the card's own words, so it takes the body family and the caption
   step; the payload below it is monospace because a stack or a wire fragment
   read as prose is not the thing that was captured. */
.hz-tool-call__label {
  margin: var(--ui-space-0) var(--ui-space-0) var(--ui-space-1);
  color: inherit;
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-1);
  font-weight: var(--ui-font-weight-2);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-tool-call__output,
.hz-tool-call__args {
  margin: var(--ui-space-0);
  color: inherit;
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

/* The second label sits directly under a payload, so it takes the same gap as a
   label above one. */
.hz-tool-call__output + .hz-tool-call__label,
.hz-tool-call__empty + .hz-tool-call__label {
  margin-block-start: var(--ui-space-4);
}

.hz-tool-call__empty {
  margin: var(--ui-space-0);
  color: inherit;
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
}

/* The toggle is the card's only control, so a keyboard user must be able to see
   where focus is. The ring is the accent step the message layer's other two
   disclosures use, and it is the one colour the token gate checks against the
   surfaces an outline can fall on. */
.hz-tool-call__toggle:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: var(--ui-space-1);
}
`;

/**
 * Install the token sheet, the message sheet and the tool sheet, once each.
 *
 * Delegates the token sheet to {@link ensureMessageStyles} rather than installing
 * it here: a tool call is only ever drawn inside a message list, and the tokens
 * reach it through the sheet that list already needs. Repeating the call is one
 * `getElementById` after the first.
 *
 * @param doc target document, defaults to the ambient one
 * @returns the style element holding the tool rules
 */
export function ensureToolStyles(doc?: Document): HTMLStyleElement {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error("ensureToolStyles needs a Document; none was passed and none is ambient");
  }

  ensureMessageStyles(target);

  const existing = target.getElementById(TOOL_STYLE_ELEMENT_ID);

  if (existing !== null) {
    return existing as HTMLStyleElement;
  }

  const style = target.createElement("style");
  style.id = TOOL_STYLE_ELEMENT_ID;
  style.textContent = TOOL_CSS;
  target.head.appendChild(style);

  return style;
}
