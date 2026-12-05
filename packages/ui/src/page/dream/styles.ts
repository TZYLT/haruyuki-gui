/**
 * Styles for the dream page.
 *
 * One stylesheet emitted as a string and injected once behind a fixed id, the
 * same mechanism as the surface and the topic divider: the package ships
 * TypeScript source and cannot depend on a CSS loader. Every colour, space, size
 * and radius names an existing `--ui-*` slot, and no reference carries a
 * fallback -- a fallback turns "this token does not exist" into "this renders
 * roughly right", which is the case the token system exists to surface.
 *
 * Three decisions are worth reading before changing a rule:
 *
 * - **The page owns no scroll container.** The surface's body is the one scroll
 *   axis (`scroll="surface"` in the component), so neither this sheet nor any
 *   element it styles sets `overflow`. A second `overflow: auto` here would be a
 *   second scrollbar in a narrow window, which is the defect the shared page
 *   shell exists to prevent.
 * - **The engine's text may be long and unbroken.** A refusal sentence and a
 *   note are the engine's or the reader's words; they wrap anywhere rather than
 *   being clipped or pushing the column wider. There is no ellipsis on a note,
 *   because a truncated note is a note the reader cannot recognise.
 * - **The layout is a column of sections, not a grid of cards.** Sections are
 *   separated by a hairline rather than a raised surface, so the page has one
 *   background and the host's panel keeps deciding elevation.
 *
 * Classes are prefixed `hz-dream`, which keeps the page layer out of the
 * component layer's `ui-` namespace, so "is this class styled?" stays answerable
 * from the class name alone.
 */

import { installTokens } from "../../tokens/index.js";

/** Marks the style element these rules live in, so injection stays idempotent. */
export const DREAM_STYLE_ELEMENT_ID = "haruyuki-ui-page-dream";

/** The page's rules. */
export const DREAM_CSS = `
.hz-dream {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  min-width: 0;
  padding: var(--ui-space-4) var(--ui-space-6) var(--ui-space-8);
  color: var(--ui-color-neutral-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-3);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-dream__section {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-3);
  min-width: 0;
  padding-block: var(--ui-space-4);
  border-block-start: 1px solid var(--ui-color-neutral-3);
}

.hz-dream__section:first-child {
  border-block-start: 0;
  padding-block-start: var(--ui-space-0);
}

.hz-dream__heading {
  margin: var(--ui-space-0);
  font-size: var(--ui-font-size-4);
  font-weight: var(--ui-font-weight-3);
  line-height: var(--ui-font-lineHeight-2);
  color: var(--ui-color-neutral-1);
}

.hz-dream__rows {
  display: grid;
  grid-template-columns: minmax(0, max-content) minmax(0, 1fr);
  gap: var(--ui-space-2) var(--ui-space-4);
  margin: var(--ui-space-0);
}

.hz-dream__row-label {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-2);
}

.hz-dream__row-value {
  margin: var(--ui-space-0);
  min-width: 0;
  overflow-wrap: anywhere;
}

.hz-dream__muted {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-2);
}

.hz-dream__field {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
  min-width: 0;
}

.hz-dream__field-label {
  font-size: var(--ui-font-size-2);
  font-weight: var(--ui-font-weight-2);
  color: var(--ui-color-neutral-1);
}

.hz-dream__budget {
  max-width: 16rem;
}

.hz-dream__tiers {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ui-space-3);
}

.hz-dream__tier {
  display: inline-flex;
  align-items: center;
  gap: var(--ui-space-2);
  font-size: var(--ui-font-size-2);
}

.hz-dream__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ui-space-2);
}

.hz-dream__notice {
  margin: var(--ui-space-0);
  padding: var(--ui-space-2) var(--ui-space-3);
  border-inline-start: 3px solid var(--ui-color-neutral-3);
  background: var(--ui-color-surface-2);
  border-radius: var(--ui-radius-1);
  font-size: var(--ui-font-size-2);
  overflow-wrap: anywhere;
}

.hz-dream__notice[data-tone="success"] {
  border-inline-start-color: var(--ui-color-success-1);
}

.hz-dream__notice[data-tone="warning"] {
  border-inline-start-color: var(--ui-color-warning-1);
}

.hz-dream__notice[data-tone="danger"] {
  border-inline-start-color: var(--ui-color-danger-1);
}

.hz-dream__notice-title {
  margin: var(--ui-space-0);
  font-weight: var(--ui-font-weight-2);
}

.hz-dream__detail {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-2);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.hz-dream__note-input {
  box-sizing: border-box;
  width: 100%;
  min-height: 5rem;
  resize: vertical;
  padding: var(--ui-space-2) var(--ui-space-3);
  color: var(--ui-color-neutral-1);
  background: var(--ui-color-surface-1);
  border: 1px solid var(--ui-color-neutral-3);
  border-radius: var(--ui-radius-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-3);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-dream__note-input:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: 1px;
}

.hz-dream__counter {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
  font-variant-numeric: tabular-nums;
}

.hz-dream__notes {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  margin: var(--ui-space-0);
  padding: var(--ui-space-0);
  list-style: none;
}

.hz-dream__note {
  display: flex;
  align-items: flex-start;
  gap: var(--ui-space-3);
  min-width: 0;
  padding: var(--ui-space-2) var(--ui-space-3);
  background: var(--ui-color-surface-2);
  border-radius: var(--ui-radius-1);
}

.hz-dream__note-body {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
  flex: 1 1 auto;
  min-width: 0;
}

.hz-dream__note-text {
  margin: var(--ui-space-0);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.hz-dream__note-meta {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
}

.hz-dream__note-remove {
  flex: 0 0 auto;
}

.hz-dream__run-hint {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-2);
}
`;

/**
 * Install the token sheet and the dream sheet, once each.
 *
 * @param doc target document, defaults to the ambient one
 * @returns the style element holding the page rules
 */
export function ensureDreamStyles(doc?: Document): HTMLStyleElement {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error("ensureDreamStyles needs a Document; none was passed and none is ambient");
  }

  installTokens(target);

  const existing = target.getElementById(DREAM_STYLE_ELEMENT_ID);

  if (existing !== null) {
    return existing as HTMLStyleElement;
  }

  const style = target.createElement("style");
  style.id = DREAM_STYLE_ELEMENT_ID;
  style.textContent = DREAM_CSS;
  target.head.appendChild(style);

  return style;
}
