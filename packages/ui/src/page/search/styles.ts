/**
 * Styles for the shared search body.
 *
 * Same mechanism as the rest of the page layer: one stylesheet emitted as a
 * string and injected once behind a fixed id, because the package ships
 * TypeScript source and cannot depend on a CSS loader. Every colour, size and
 * space names an existing `--ui-*` slot, and no reference carries a fallback.
 *
 * ## The one scroll axis
 *
 * The body is mounted in a `PageSurface` with `scroll="surface"`, so the
 * surface's own body is the only element allowed to scroll. Nothing in this
 * sheet declares `overflow`, which is load-bearing twice over: a results list
 * with its own `overflow-y` would be a second scrollbar inside the first, and
 * an `overflow-x` would appear as soon as a long snippet or a narrow window
 * made a row wider than the column. Long text wraps instead — `overflow-wrap:
 * anywhere` on every field a reader reads — and the flexible rows all carry
 * `min-width: var(--ui-space-0)`, because a flex item refuses to shrink below
 * its content width without it.
 *
 * ## Why the results region and, with an opener, the rows are focusable
 *
 * A keyboard user reaches the results with Tab and hears their accessible name
 * from the injected catalogue. The region is always a stop. A row is a stop only
 * while the host injects an opener: a focused row then answers Enter and Space,
 * and the open hint beside the snippet is what tells the reader so. Without an
 * opener there is no per-row tab stop and no hint, because a focus stop that
 * cannot do anything is a trap the reader has to Tab out of.
 *
 * The classes are prefixed `hz-search` so the page layer cannot collide with
 * the component layer's `ui-` namespace.
 */

import { installTokens } from "../../tokens/index.js";

/** Marks the style element these rules live in, so injection stays idempotent. */
export const SEARCH_STYLE_ELEMENT_ID = "haruyuki-ui-page-search";

/**
 * The search body's rules.
 *
 * Every flexible box repeats `min-width: var(--ui-space-0)`: without it a long
 * unbroken snippet, agent id or timestamp keeps its intrinsic width, and the
 * narrow-window failure is a horizontal scrollbar on one of those boxes rather
 * than on the page.
 */
export const SEARCH_CSS = `
@keyframes hz-search-enter {
  from {
    opacity: 0;
    transform: translateY(var(--ui-space-1));
  }
  to {
    opacity: 1;
    transform: translateY(var(--ui-space-0));
  }
}

.hz-search {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-5);
  box-sizing: border-box;
  min-width: var(--ui-space-0);
  max-width: 100%;
  padding: var(--ui-space-5) var(--ui-space-6);
  color: var(--ui-color-neutral-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-3);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-search__toolbar {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: var(--ui-space-3);
  min-width: var(--ui-space-0);
}

.hz-search__form {
  display: flex;
  flex: 1 1 auto;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--ui-space-3);
  min-width: var(--ui-space-0);
}

.hz-search__field {
  display: flex;
  flex: 1 1 var(--ui-space-12);
  flex-direction: column;
  gap: var(--ui-space-1);
  min-width: var(--ui-space-0);
}

/* The two date bounds sit in one row of their own, with the clear control. The
   row wraps instead of widening, like the query row above it. */
.hz-search__dates {
  display: flex;
  flex: 1 1 100%;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--ui-space-3);
  min-width: var(--ui-space-0);
}

.hz-search__date {
  flex: 1 1 var(--ui-space-10);
}

/* The conditions a reader set, stated back beside an empty or failed answer.
   Same card as the loss notes: the reader reads them as one aside. */
.hz-search__conditions {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
  box-sizing: border-box;
  min-width: var(--ui-space-0);
  padding: var(--ui-space-4);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-3);
  background-color: var(--ui-color-surface-2);
  animation: hz-search-enter var(--ui-motion-duration-2) var(--ui-motion-easing-1) both;
}

.hz-search__label {
  color: var(--ui-color-neutral-2);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-2);
  font-weight: var(--ui-font-weight-2);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-search__scope {
  flex: 1 1 100%;
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

/* A widened scope is a warning, not an error: the search is still a search,
   but the reader must be able to see that it now covers every agent. */
.hz-search__scope[data-all-agents="true"] {
  padding: var(--ui-space-2) var(--ui-space-3);
  border: 1px solid var(--ui-color-warning-1);
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-warning-2);
  color: var(--ui-color-warning-1);
  font-weight: var(--ui-font-weight-2);
}

.hz-search__status {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

.hz-search__results {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-4);
  box-sizing: border-box;
  min-width: var(--ui-space-0);
  border-radius: var(--ui-radius-3);
  animation: hz-search-enter var(--ui-motion-duration-2) var(--ui-motion-easing-1) both;
}

.hz-search__results:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: 2px;
}

.hz-search__agent {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-3);
  box-sizing: border-box;
  min-width: var(--ui-space-0);
  padding: var(--ui-space-4);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-3);
  background-color: var(--ui-color-surface-2);
  box-shadow: 0 1px 2px var(--ui-color-shadow-subtle);
  animation: hz-search-enter var(--ui-motion-duration-2) var(--ui-motion-easing-1) both;
}

.hz-search__conversation {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  min-width: var(--ui-space-0);
}

.hz-search__heading,
.hz-search__subheading {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-family: var(--ui-font-family-body);
  font-weight: var(--ui-font-weight-3);
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

.hz-search__heading {
  color: var(--ui-color-neutral-1);
  font-size: var(--ui-font-size-3);
  letter-spacing: var(--ui-font-letterSpacing-1);
}

.hz-search__subheading {
  font-size: var(--ui-font-size-1);
}

.hz-search__hits {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  margin: var(--ui-space-0);
  padding: var(--ui-space-0);
  list-style: none;
  min-width: var(--ui-space-0);
}

.hz-search__hit {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
  box-sizing: border-box;
  min-width: var(--ui-space-0);
  padding: var(--ui-space-3) var(--ui-space-4);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-surface-1);
  transition:
    background-color var(--ui-motion-duration-1) var(--ui-motion-easing-1),
    border-color var(--ui-motion-duration-1) var(--ui-motion-easing-1),
    transform var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

.hz-search__hit[tabindex="0"] {
  cursor: pointer;
}

.hz-search__hit[tabindex="0"]:hover {
  background-color: var(--ui-color-surface-hover);
  border-color: var(--ui-color-neutral-3);
}

.hz-search__hit[tabindex="0"]:active {
  transform: scale(0.99);
}

.hz-search__hit[tabindex="0"]:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: 2px;
}

.hz-search__snippet {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-3);
  line-height: var(--ui-font-lineHeight-2);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.hz-search__time {
  color: var(--ui-color-neutral-2);
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-1);
  font-variant-numeric: tabular-nums;
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

.hz-search__open {
  align-self: flex-start;
  color: var(--ui-color-accent-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-1);
  font-weight: var(--ui-font-weight-2);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-search__scope-control {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  box-sizing: border-box;
  min-width: var(--ui-space-0);
  padding: var(--ui-space-4);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-3);
  background-color: var(--ui-color-surface-2);
  animation: hz-search-enter var(--ui-motion-duration-2) var(--ui-motion-easing-1) both;
}

.hz-search__agents {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
  margin: var(--ui-space-0);
  padding: var(--ui-space-0);
  list-style: none;
  min-width: var(--ui-space-0);
}

.hz-search__agent-choice {
  border-radius: var(--ui-radius-2);
  color: var(--ui-color-neutral-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
  transition: background-color var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

.hz-search__agent-choice:hover {
  background-color: var(--ui-color-surface-hover);
}

.hz-search__agent-choice label {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ui-space-2);
  padding: var(--ui-space-1) var(--ui-space-2);
  cursor: pointer;
}

.hz-search__agent-choice input[type="checkbox"] {
  accent-color: var(--ui-color-accent-1);
}

.hz-search__agent-choice input[type="checkbox"]:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: 2px;
}

.hz-search__notes {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  box-sizing: border-box;
  min-width: var(--ui-space-0);
  padding: var(--ui-space-4);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-3);
  background-color: var(--ui-color-surface-2);
  animation: hz-search-enter var(--ui-motion-duration-2) var(--ui-motion-easing-1) both;
}

.hz-search__coverage {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
  margin: var(--ui-space-0);
  padding: var(--ui-space-0);
  list-style: none;
  min-width: var(--ui-space-0);
}

.hz-search__note {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-2);
  font-variant-numeric: tabular-nums;
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

.hz-search__note[data-coverage-state] {
  padding: var(--ui-space-1) var(--ui-space-3);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
}

.hz-search__note[data-coverage-state="with-hits"] {
  background-color: var(--ui-color-success-2);
  border-color: var(--ui-color-success-1);
  color: var(--ui-color-success-1);
}

.hz-search__note[data-coverage-state="no-hits"] {
  background-color: var(--ui-color-surface-1);
  color: var(--ui-color-neutral-2);
}

.hz-search__note[data-coverage-state="not-searched"] {
  background-color: var(--ui-color-warning-2);
  border-color: var(--ui-color-warning-1);
  color: var(--ui-color-warning-1);
}

@media (prefers-reduced-motion: reduce) {
  .hz-search__results,
  .hz-search__agent,
  .hz-search__scope-control,
  .hz-search__notes {
    animation: none;
  }

  .hz-search__hit,
  .hz-search__agent-choice {
    transition: none;
  }

  .hz-search__hit[tabindex="0"]:active {
    transform: none;
  }
}
`;

/**
 * Install the token sheet and the search sheet, once each.
 *
 * Called from the body's render. Repeating the call is one `getElementById`
 * after the first, which is cheaper than requiring every host to remember a
 * setup call -- and a host that forgot it would draw an unstyled body.
 *
 * @param doc target document, defaults to the ambient one
 * @returns the style element holding the search rules
 */
export function ensureSearchStyles(doc?: Document): HTMLStyleElement {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error("ensureSearchStyles needs a Document; none was passed and none is ambient");
  }

  installTokens(target);

  const existing = target.getElementById(SEARCH_STYLE_ELEMENT_ID);

  if (existing !== null) {
    return existing as HTMLStyleElement;
  }

  const style = target.createElement("style");
  style.id = SEARCH_STYLE_ELEMENT_ID;
  style.textContent = SEARCH_CSS;
  target.head.appendChild(style);

  return style;
}
