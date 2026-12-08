/**
 * Styles for a collapsed answer.
 *
 * Same mechanism as the message sheet next door: one stylesheet emitted as a
 * string and injected once behind a fixed id, because the package ships
 * TypeScript source and cannot depend on a CSS loader. Every colour, size, space
 * and radius names an existing `--ui-*` slot, and no reference carries a
 * fallback -- a fallback turns "this slot does not exist" into "this renders
 * roughly right", which is exactly the case the token system exists to surface.
 *
 * Two rules carry the state, and both are worth reading before changing:
 *
 * - The body step is the message prose step, not a new one. A stub is the first
 *   lines of the answer, so it has to look like the answer; drawing it at a
 *   smaller size would make the collapsed state read as a summary of something
 *   else, and expanding would then look like a font change rather than the
 *   arrival of text.
 * - The stub is marked by a hairline, not by a fade or a height. A gradient would
 *   need a colour mixed against a background this layer does not own, and a
 *   fixed height would be a rendered-pixel assumption that the module deciding
 *   whether to collapse cannot make. A rule at the last shown line says "the text
 *   stops here" without pretending the block ends here.
 *
 * The classes are prefixed `hz-message-` for the same reason the rest of the
 * layer is: `ui-` belongs to the component layer, and a page that painted with
 * it would make "is this class styled?" unanswerable from the name alone.
 */

import { ensureMessageStyles } from "./styles.js";

/** Marks the style element these rules live in, so injection stays idempotent. */
export const COLLAPSE_STYLE_ELEMENT_ID = "haruyuki-ui-page-message-collapse";

/**
 * The collapsed/expanded answer rules.
 *
 * The wrapper is a column with one gap step, so the toggle sits the same distance
 * below the stub as it does below an expanded body: expanding moves text, not the
 * control, and the reader's pointer does not have to chase it.
 */
export const COLLAPSE_CSS = `
.hz-message-collapse {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  min-width: var(--ui-space-0);
}

/* The same step, weight and line height as message prose. A stub is the answer's
   own first lines, so it must render as those lines and not as a preview of
   them; anything smaller would turn expanding into a type change. */
.hz-message-collapse__body {
  margin: var(--ui-space-0);
  font-size: var(--ui-font-size-3);
  font-weight: var(--ui-font-weight-1);
  line-height: var(--ui-font-lineHeight-2);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

@keyframes hz-collapse-reveal {
  from {
    opacity: 0;
    transform: translateY(-4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

/* The cut. Selected by state rather than by a second class so the markup has one
   place that says which state it is in, and a missing state leaves the body
   drawn as plain prose rather than unstyled. */
.hz-message-collapse[data-state="collapsed"] .hz-message-collapse__body {
  padding-block-end: var(--ui-space-2);
  border-block-end: 1px solid var(--ui-color-neutral-3);
}

.hz-message-collapse[data-state="expanded"] .hz-message-collapse__body {
  animation: hz-collapse-reveal var(--ui-motion-duration-2) var(--ui-motion-easing-3);
}

/* A real control, so it is a button with no chrome of its own: the accent colour,
   hover surface, and pointer are the signals that it is interactive. */
.hz-message-collapse__toggle {
  display: inline-flex;
  align-items: baseline;
  align-self: flex-start;
  gap: var(--ui-space-2);
  margin: var(--ui-space-0);
  padding: var(--ui-space-1) var(--ui-space-2);
  border: none;
  border-radius: var(--ui-radius-2);
  background: transparent;
  color: var(--ui-color-accent-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-2);
  font-weight: var(--ui-font-weight-2);
  line-height: var(--ui-font-lineHeight-2);
  cursor: pointer;
  transition:
    background-color var(--ui-motion-duration-1) var(--ui-motion-easing-1),
    color var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

.hz-message-collapse__toggle:hover {
  background-color: var(--ui-color-surface-hover);
  color: var(--ui-color-accent-2);
}

/* How much is hidden, in the secondary tone. It is part of the control because
   the count is a reason to press it, but it is quieter than the verb: the verb
   is what the reader does, the number is what they are missing. */
.hz-message-collapse__count {
  color: var(--ui-color-neutral-2);
  font-weight: var(--ui-font-weight-1);
}

/* Keyboard users must be able to see where focus is. The ring matches the
   message sheet's other disclosures; it is not removed without a replacement. */
.hz-message-collapse__toggle:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: var(--ui-space-1);
}
`;

/**
 * Install the token sheet and the collapse sheet, once each.
 *
 * Delegates the token sheet to {@link ensureMessageStyles} rather than installing
 * it here: the collapse rules are only ever drawn next to message prose, and two
 * callers racing to insert the same stylesheet is the kind of duplicated setup
 * that eventually disagrees with itself. Repeating the call is one
 * `getElementById` after the first.
 *
 * @param doc target document, defaults to the ambient one
 * @returns the style element holding the collapse rules
 */
export function ensureCollapseStyles(doc?: Document): HTMLStyleElement {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error("ensureCollapseStyles needs a Document; none was passed and none is ambient");
  }

  ensureMessageStyles(target);

  const existing = target.getElementById(COLLAPSE_STYLE_ELEMENT_ID);

  if (existing !== null) {
    return existing as HTMLStyleElement;
  }

  const style = target.createElement("style");
  style.id = COLLAPSE_STYLE_ELEMENT_ID;
  style.textContent = COLLAPSE_CSS;
  target.head.appendChild(style);

  return style;
}
