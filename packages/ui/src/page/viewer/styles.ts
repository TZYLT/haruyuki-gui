/**
 * Styles for the project file viewer.
 *
 * One stylesheet emitted as a string and injected once behind a fixed id,
 * because the package ships TypeScript source and cannot depend on a CSS loader.
 * Every colour, size and radius names an existing `--ui-*` slot, and no reference
 * carries a fallback -- a fallback would turn "this slot does not exist" into
 * "this renders roughly right".
 *
 * Two decisions worth reading before changing a rule:
 *
 * - **One scroll axis.** The page is drawn inside `PageSurface` with
 *   `scroll="surface"`, which owns the scroll. No rule here declares
 *   `overflow-y`, so a long file scrolls the page rather than growing a second
 *   scrollbar inside the viewer.
 * - **The path is code, not prose.** The reported path is drawn in the code face
 *   with `overflow-wrap: anywhere`, so a long Windows path wraps instead of
 *   forcing the column wider. It is never shortened or re-separated: the string
 *   is the one the host will open.
 *
 * The classes are prefixed `hz-viewer` so the page layer cannot collide with the
 * component layer's `ui-` namespace.
 */

import { installTokens } from "../../tokens/index.js";

/** Marks the style element these rules live in, so injection stays idempotent. */
export const VIEWER_PAGE_STYLE_ELEMENT_ID = "haruyuki-ui-page-viewer";

/** The project file viewer's rules. */
export const VIEWER_PAGE_CSS = `
.hz-viewer {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-4);
  box-sizing: border-box;
  min-width: var(--ui-space-0);
  padding: var(--ui-space-5) var(--ui-space-6);
  color: var(--ui-color-neutral-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-3);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-viewer__toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--ui-space-3);
}

.hz-viewer__path {
  margin: var(--ui-space-0);
  padding: var(--ui-space-2) var(--ui-space-3);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  background: var(--ui-color-surface-1);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

.hz-viewer__path-label {
  margin-inline-end: var(--ui-space-2);
  color: var(--ui-color-neutral-2);
}

.hz-viewer__native-path {
  color: var(--ui-color-neutral-1);
  font-family: var(--ui-font-family-code);
}

.hz-viewer__content {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-3);
  min-width: var(--ui-space-0);
}

.hz-viewer__text {
  margin: var(--ui-space-0);
  padding: var(--ui-space-4);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-3);
  background: var(--ui-code-bg);
  color: var(--ui-code-fg);
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-3);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.hz-viewer__image {
  display: block;
  max-width: 100%;
  height: auto;
  box-sizing: border-box;
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-3);
  background: var(--ui-diff-bg);
}

.hz-viewer__failure {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
}

.hz-viewer__failure-path {
  margin: var(--ui-space-0);
  padding: var(--ui-space-2) var(--ui-space-3);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  color: var(--ui-color-neutral-2);
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-2);
  overflow-wrap: anywhere;
}

@media (max-width: 720px) {
  .hz-viewer {
    padding: var(--ui-space-4);
  }
}
`;

/**
 * Install the token sheet and the page sheet, once each.
 *
 * @param doc target document, defaults to the ambient one
 * @returns the style element holding the page's rules
 */
export function ensureViewerPageStyles(doc?: Document): HTMLStyleElement {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error("ensureViewerPageStyles needs a Document; none was passed and none is ambient");
  }

  installTokens(target);

  const existing = target.getElementById(VIEWER_PAGE_STYLE_ELEMENT_ID);

  if (existing !== null) {
    return existing as HTMLStyleElement;
  }

  const style = target.createElement("style");
  style.id = VIEWER_PAGE_STYLE_ELEMENT_ID;
  style.textContent = VIEWER_PAGE_CSS;
  target.head.appendChild(style);

  return style;
}
