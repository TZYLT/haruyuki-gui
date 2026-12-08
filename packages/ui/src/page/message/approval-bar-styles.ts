/**
 * Styles for the approval bar.
 *
 * Same mechanism as the tool-call sheet next door: one stylesheet emitted as a
 * string and injected once behind a fixed id, because the package ships
 * TypeScript source and cannot depend on a CSS loader. Every colour, font size,
 * space and radius names an existing `--ui-*` slot, and no reference carries a
 * fallback -- a fallback turns "this slot does not exist" into "this renders
 * roughly right", which is the case the token system exists to surface.
 *
 * Three decisions are worth reading before changing a rule:
 *
 * - **The frame is neutral, not a status colour.** The bar is not a warning and
 *   not a failure: it is a question, and it sits beside a composer for as long as
 *   the question stands. Painting it in a status tint would make every waiting
 *   request look like an alarm, and the one status that does deserve a tint -- the
 *   path the engine reports as blocked -- gets it on its own row instead.
 * - **The engine's offers and the reader's refusal are drawn apart.** Refusing is
 *   not one of the engine's answers, so it is not one more button in the same run:
 *   it is pushed to the far end of the action row and given a different treatment.
 *   A reader who scans the row can tell "these are the options I was given" from
 *   "this is me saying no" without reading every label.
 * - **Every control keeps a visible focus ring.** Both buttons are real controls,
 *   so a keyboard user must be able to see where focus is. The ring is the accent
 *   step the message layer's other controls use, and it is drawn on the bar's own
 *   surface, which is a pair the token gate checks.
 *
 * The classes are prefixed `hz-approval-bar`: the old one-line renderer owns
 * `hz-message-tool` and the card owns `hz-tool-call`, and a bar that reused either
 * would make "is this class styled?" unanswerable from the class alone. `hz-`
 * also keeps the page layer out of the component layer's `ui-` namespace.
 */

import { installTokens } from "../../tokens/index.js";

/** Marks the style element these rules live in, so injection stays idempotent. */
export const APPROVAL_BAR_STYLE_ELEMENT_ID = "haruyuki-ui-page-approval-bar";

/**
 * The approval bar's rules.
 *
 * The bar reads `surface-2` against the page's `surface-1` for the same reason the
 * tool card does: a panel that shares the page's fill has no visible edge in the
 * dark themes.
 */
export const APPROVAL_BAR_CSS = `
@keyframes hz-approval-enter {
  from {
    opacity: 0;
    transform: translateY(6px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.hz-approval-bar {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  box-sizing: border-box;
  width: 100%;
  max-width: 46rem;
  margin-inline: auto;
  min-width: var(--ui-space-0);
  padding: var(--ui-space-4);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-3);
  background-color: var(--ui-color-surface-2);
  color: var(--ui-color-neutral-1);
  box-shadow: 0 2px 8px var(--ui-color-shadow-subtle);
  animation: hz-approval-enter var(--ui-motion-duration-2) var(--ui-motion-easing-3);
}

/* The title is the bar's own sentence, in the body family. It is the caption step
   rather than a heading size: this is a status strip beside an input, not a page
   section, and a display size would compete with the conversation above it. */
.hz-approval-bar__title {
  margin: var(--ui-space-0);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-1);
  font-weight: var(--ui-font-weight-3);
  line-height: var(--ui-font-lineHeight-2);
}

/* The tool name is an identifier the engine chose, so it is drawn in the code
   family: a name such as Bash or read_file is read as a token, not as prose. It
   may be long enough to wrap, and wrapping is honest -- the name is what the
   reader is approving. */
.hz-approval-bar__tool {
  margin: var(--ui-space-0);
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-3);
  font-weight: var(--ui-font-weight-2);
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

.hz-approval-bar__label {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
}

/* The arguments are code the reader is being asked to approve, so they are drawn
   as code and may wrap inside the panel. The panel has no fixed height and no
   clipping: a truncated *rendering* is the component's decision, stated in words
   below the block, not a CSS overflow the reader cannot see. */
.hz-approval-bar__input {
  margin: var(--ui-space-0);
  padding: var(--ui-space-2) var(--ui-space-3);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-surface-1);
  color: var(--ui-color-neutral-1);
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

/* The truncation note and the sentence that says which call this request belongs
   to are both secondary: the reader has to be able to see them, but neither is
   the thing they are deciding about. */
.hz-approval-bar__note,
.hz-approval-bar__context {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

/* The engine's reason for asking gets the warning tint, and it is the only row
   that does: warning-1 on warning-2 is a pair the token gate measures, so the
   tint cannot drift into an unreadable one when a theme changes. */
.hz-approval-bar__blocked {
  margin: var(--ui-space-0);
  padding: var(--ui-space-2) var(--ui-space-3);
  border-radius: var(--ui-radius-1);
  background-color: var(--ui-color-warning-2);
  color: var(--ui-color-warning-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

.hz-approval-bar__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ui-space-2);
  margin-block-start: var(--ui-space-2);
}

.hz-approval-bar__offers {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ui-space-2);
}

/* Both controls share one geometry so they read as one row of equal halves. The
   assertion that refusal is not an offer is the class, the treatment and the
   place in the row, not a different size. */
.hz-approval-bar__suggestion,
.hz-approval-bar__allow-once,
.hz-approval-bar__deny {
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-2);
  font-weight: var(--ui-font-weight-2);
  line-height: var(--ui-font-lineHeight-2);
  padding: var(--ui-space-2) var(--ui-space-4);
  border-radius: var(--ui-radius-2);
  cursor: pointer;
  transition:
    background-color var(--ui-motion-duration-2) var(--ui-motion-easing-1),
    border-color var(--ui-motion-duration-2) var(--ui-motion-easing-1);
}

/* An offer is the engine's, so it takes the accent treatment: static-1 on
   accent-1 is the label pair the token gate measures for every filled control. */
.hz-approval-bar__suggestion {
  border: 1px solid var(--ui-color-accent-1);
  background-color: var(--ui-color-accent-1);
  color: var(--ui-color-static-1);
}

.hz-approval-bar__suggestion:hover,
.hz-approval-bar__allow-once:hover {
  border-color: var(--ui-color-accent-2);
  background-color: var(--ui-color-accent-2);
}

/* Approving once is an approval, so it takes the same filled treatment as an
   offer; it sits outside the offers because it is not one of the engine's. */
.hz-approval-bar__allow-once {
  border: 1px solid var(--ui-color-accent-1);
  background-color: var(--ui-color-accent-1);
  color: var(--ui-color-static-1);
}

/* Refusal is the reader's own act, so it is not filled: a filled control reads as
   "the recommended action", and refusing is available, not recommended. It sits
   at the far end of the row, away from the offers it is not part of. */
.hz-approval-bar__deny {
  margin-inline-start: auto;
  border: 1px solid var(--ui-color-danger-1);
  background-color: var(--ui-color-surface-1);
  color: var(--ui-color-danger-1);
}

.hz-approval-bar__deny:hover {
  background-color: var(--ui-color-danger-2);
}

/* The confirmation is a container of its own inside the action row, so it can
   hold two sentences and a pair of controls without pretending to be one more
   offer. It is set apart by a border rather than a status tint: the reader is
   being asked to read one more sentence, not shown an alarm. */
.hz-approval-bar__confirm {
  display: flex;
  flex: 1 1 100%;
  flex-direction: column;
  gap: var(--ui-space-2);
  box-sizing: border-box;
  min-width: var(--ui-space-0);
  padding: var(--ui-space-3);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-surface-1);
}

/* The engine's own sentence, quoted. It is the primary line of the confirmation
   and the only bold one: it is the thing being agreed to, and this component
   neither edits nor summarises it. Pre-wrap keeps whatever line breaks the
   engine's wording carries rather than collapsing them into a sentence that no
   longer reads as the button did. */
.hz-approval-bar__confirm-offer {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-2);
  font-weight: var(--ui-font-weight-3);
  line-height: var(--ui-font-lineHeight-2);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

/* The consequence: secondary, and the same weight as the other notes so it reads
   as an explanation rather than as a second headline. */
.hz-approval-bar__confirm-note {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

.hz-approval-bar__confirm-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ui-space-2);
}

/* Confirming is the reader taking the engine's standing rule, so it carries the
   danger treatment: it is the one control in this bar whose effect outlives the
   request. Cancel is the ordinary, unfilled control, because backing out is the
   choice that needs no emphasis and no consequence. */
.hz-approval-bar__confirm-accept,
.hz-approval-bar__confirm-cancel {
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-2);
  font-weight: var(--ui-font-weight-2);
  line-height: var(--ui-font-lineHeight-2);
  padding: var(--ui-space-2) var(--ui-space-4);
  border-radius: var(--ui-radius-2);
  cursor: pointer;
  transition:
    background-color var(--ui-motion-duration-2) var(--ui-motion-easing-1),
    border-color var(--ui-motion-duration-2) var(--ui-motion-easing-1);
}

.hz-approval-bar__confirm-accept {
  border: 1px solid var(--ui-color-danger-1);
  background-color: var(--ui-color-danger-1);
  color: var(--ui-color-static-1);
}

.hz-approval-bar__confirm-accept:hover {
  background-color: var(--ui-color-danger-2);
  color: var(--ui-color-danger-1);
}

.hz-approval-bar__confirm-cancel {
  border: 1px solid var(--ui-color-border-subtle);
  background-color: var(--ui-color-surface-1);
  color: var(--ui-color-neutral-1);
}

.hz-approval-bar__confirm-cancel:hover {
  background-color: var(--ui-color-surface-hover);
}

/* A keyboard user must be able to see where focus is. The ring is the accent step
   the message layer's other controls use, and the bar's surface is the pair the
   gate measures for it. */
.hz-approval-bar__suggestion:focus-visible,
.hz-approval-bar__deny:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: var(--ui-space-1);
}

.hz-approval-bar__allow-once:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: var(--ui-space-1);
}

.hz-approval-bar__confirm-accept:focus-visible,
.hz-approval-bar__confirm-cancel:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: var(--ui-space-1);
}
`;

/**
 * Install the token sheet and the approval-bar sheet, once each.
 *
 * The tokens are installed here rather than borrowed from the message sheet: the
 * bar can be placed outside a message list -- pinned beside the composer, or in a
 * host panel with no conversation above it -- so it cannot assume the list's sheet
 * has already been injected. A bar without tokens would render as unstyled text
 * with no border and no button fill, which reads as "the stylesheet is missing".
 *
 * @param doc target document, defaults to the ambient one
 * @returns the style element holding the bar rules
 */
export function ensureApprovalBarStyles(doc?: Document): HTMLStyleElement {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error(
      "ensureApprovalBarStyles needs a Document; none was passed and none is ambient",
    );
  }

  installTokens(target);

  const existing = target.getElementById(APPROVAL_BAR_STYLE_ELEMENT_ID);

  if (existing !== null) {
    return existing as HTMLStyleElement;
  }

  const style = target.createElement("style");
  style.id = APPROVAL_BAR_STYLE_ELEMENT_ID;
  style.textContent = APPROVAL_BAR_CSS;
  target.head.appendChild(style);

  return style;
}
