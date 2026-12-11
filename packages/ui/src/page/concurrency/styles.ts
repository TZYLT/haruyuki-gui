/**
 * Styles for the concurrent-work page.
 *
 * Only this page's composition belongs here: how the two sections stack, how a
 * row lays out its text, status and progress, and how a nested run indents. The
 * buttons, tags, alerts and state blocks are component-layer primitives and keep
 * their rules in the shared sheets, so nothing here re-styles them.
 *
 * Every colour, space and type step names an existing `--ui-*` token and no
 * reference carries a fallback: a fallback turns "the theme is missing this slot"
 * into "it renders roughly right", which is the case the token system exists to
 * surface.
 *
 * The nesting indent is written as `data-depth` rules rather than as an inline
 * style. A row's depth is data the host read, so it belongs in an attribute a
 * test can also assert, and the three steps below cover the delegations a
 * conversation actually nests -- a deeper chain keeps the deepest indent rather
 * than walking off the panel.
 */

import { installTokens } from "../../tokens/index.js";

/** Marks the style element these rules live in, so injection stays idempotent. */
export const CONCURRENCY_STYLE_ELEMENT_ID = "haruyuki-ui-page-concurrency";

/** The page's rules. */
export const CONCURRENCY_CSS = `
.hz-concurrency {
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

.hz-concurrency__section {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  gap: var(--ui-space-3);
  min-width: var(--ui-space-0);
  padding: var(--ui-space-4) var(--ui-space-5);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-3);
  background-color: var(--ui-color-surface-2);
}

.hz-concurrency__heading {
  margin: var(--ui-space-0);
  font-size: var(--ui-font-size-4);
  font-weight: var(--ui-font-weight-3);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-concurrency__queue {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--ui-space-2);
  min-width: var(--ui-space-0);
  width: 100%;
}

.hz-concurrency__rows {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  width: 100%;
  margin: var(--ui-space-0);
  padding: var(--ui-space-0);
  list-style: none;
}

.hz-concurrency__row {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  gap: var(--ui-space-2);
  min-width: var(--ui-space-0);
  padding: var(--ui-space-3);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-surface-1);
}

.hz-concurrency__row[data-depth="1"] {
  padding-inline-start: var(--ui-space-6);
}

.hz-concurrency__row[data-depth="2"] {
  padding-inline-start: var(--ui-space-8);
}

.hz-concurrency__row[data-depth="3"] {
  padding-inline-start: var(--ui-space-10);
}

.hz-concurrency__row-main {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ui-space-2);
  min-width: var(--ui-space-0);
}

.hz-concurrency__row-text {
  min-width: var(--ui-space-0);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.hz-concurrency__progress {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-concurrency__muted {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-concurrency__engine-text {
  margin: var(--ui-space-0);
  color: var(--ui-color-danger-1);
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
`;

/**
 * Inject the page's rules once per document.
 *
 * @param doc the document to write into; the ambient one when omitted
 * @returns the style element, whether it was just created or already there
 */
export function ensureConcurrencyStyles(doc?: Document): HTMLStyleElement {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error(
      "ensureConcurrencyStyles needs a Document; none was passed and none is ambient",
    );
  }

  installTokens(target);

  const existing = target.getElementById(CONCURRENCY_STYLE_ELEMENT_ID);

  if (existing !== null) {
    return existing as HTMLStyleElement;
  }

  const style = target.createElement("style");
  style.id = CONCURRENCY_STYLE_ELEMENT_ID;
  style.textContent = CONCURRENCY_CSS;
  target.head.appendChild(style);

  return style;
}
