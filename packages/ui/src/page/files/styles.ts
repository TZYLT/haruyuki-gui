/**
 * Styles for the shared file tree.
 *
 * One stylesheet emitted as a string and injected once behind a fixed id, because
 * the package ships TypeScript source and cannot depend on a CSS loader. Every
 * colour, size and radius names an existing `--ui-*` slot, and no reference carries
 * a fallback -- a fallback would turn "this slot does not exist" into "this renders
 * roughly right", which is the case the token system exists to surface.
 *
 * Three decisions are worth reading before changing a rule:
 *
 * - **Two densities, one structure.** `compact` is the narrow card's rhythm: small
 *   type, tight rows, no gap between the tool row and the tree. `comfortable` is
 *   the middle-area page's: the same rows with room to breathe. Neither changes
 *   what is drawn, only the space it takes, so a row that fits in one fits in the
 *   other and a test can assert the same DOM at both.
 * - **Indentation is a padding step, not nesting margins.** A row's depth is drawn
 *   by one additive padding, which the view computes from the row's level, so a
 *   deep tree does not accumulate fractional offsets and the step stays a token
 *   multiple rather than a pixel literal.
 * - **The notice is a paragraph block, not a card.** Empty, permission, truncated
 *   and failed all say something about the folder; drawing each as a bordered box
 *   inside the tree would read as nested alerts. The tree keeps one left hairline
 *   and the notice sits in the flow, so a reader scans rows and explanations on one
 *   axis.
 *
 * The classes are prefixed `hz-files` so the page layer cannot collide with the
 * component layer's `ui-` namespace.
 */

import { installTokens } from "../../tokens/index.js";

/** Marks the style element these rules live in, so injection stays idempotent. */
export const FILES_STYLE_ELEMENT_ID = "haruyuki-ui-page-files";

/** The tree's rules, shared by both densities. */
export const FILES_CSS = `
.hz-files {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  box-sizing: border-box;
  min-width: var(--ui-space-0);
  font-family: var(--ui-font-family-body);
  color: var(--ui-color-neutral-1);
}

.hz-files-sources {
  display: flex;
  gap: var(--ui-space-1);
  flex-wrap: wrap;
}

.hz-files-source {
  appearance: none;
  border: 0;
  border-radius: var(--ui-radius-1);
  background: transparent;
  color: var(--ui-color-neutral-2);
  font: inherit;
  font-size: var(--ui-font-size-1);
  padding: var(--ui-space-1) var(--ui-space-2);
  cursor: pointer;
}

.hz-files-source[aria-pressed="true"] {
  background: var(--ui-color-surface-2);
  color: var(--ui-color-neutral-1);
  font-weight: var(--ui-font-weight-2);
}

.hz-files-source:hover {
  background: var(--ui-color-surface-hover);
}

.hz-files-source:focus-visible,
.hz-files-row-button:focus-visible,
.hz-files-retry:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: 1px;
}

.hz-files-tree {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  min-width: var(--ui-space-0);
  border-left: 1px solid var(--ui-color-border-subtle);
}

.hz-files-group {
  display: flex;
  flex-direction: column;
  min-width: var(--ui-space-0);
}

.hz-files-row {
  display: flex;
  flex-direction: column;
  min-width: var(--ui-space-0);
}

.hz-files-row-button {
  display: flex;
  align-items: center;
  gap: var(--ui-space-1);
  width: 100%;
  appearance: none;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  padding-right: var(--ui-space-2);
}

.hz-files-row-button:hover {
  background: var(--ui-color-surface-hover);
}

.hz-files-row[aria-selected="true"] > .hz-files-row-button {
  background: var(--ui-color-surface-2);
  color: var(--ui-color-neutral-1);
  font-weight: var(--ui-font-weight-2);
  box-shadow: inset 2px 0 0 var(--ui-color-accent-1);
}

.hz-files-chevron {
  flex: none;
  width: 1em;
  color: var(--ui-color-neutral-3);
  font-size: var(--ui-font-size-1);
}

.hz-files-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: var(--ui-space-0);
}

.hz-files-notice {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
  margin: var(--ui-space-1) var(--ui-space-2) var(--ui-space-2) var(--ui-space-2);
  color: var(--ui-color-neutral-2);
}

.hz-files-notice-title {
  margin: 0;
  font-size: var(--ui-font-size-1);
  font-weight: var(--ui-font-weight-2);
}

.hz-files-notice-body {
  margin: 0;
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-files-retry {
  align-self: flex-start;
  appearance: none;
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-1);
  background: transparent;
  color: var(--ui-color-neutral-1);
  font: inherit;
  font-size: var(--ui-font-size-1);
  padding: var(--ui-space-1) var(--ui-space-2);
  cursor: pointer;
}

.hz-files-retry:hover {
  background: var(--ui-color-surface-hover);
}

.hz-files-compact .hz-files-row-button {
  min-height: calc(var(--ui-space-3) + var(--ui-space-1));
  font-size: var(--ui-font-size-1);
}

.hz-files-comfortable .hz-files-row-button {
  min-height: calc(var(--ui-space-4) + var(--ui-space-1));
  font-size: var(--ui-font-size-2);
  gap: var(--ui-space-2);
}

.hz-files-compact .hz-files-notice {
  gap: var(--ui-space-0);
}
`;

/**
 * Inject the tree's rules once.
 *
 * @param doc the document to install into; defaults to the ambient one
 * @returns the style element, whether it was created now or already present
 */
export function ensureFilesStyles(doc?: Document): HTMLStyleElement {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error("ensureFilesStyles needs a Document; none was passed and none is ambient");
  }

  installTokens(target);

  const existing = target.getElementById(FILES_STYLE_ELEMENT_ID);

  if (existing !== null) {
    return existing as HTMLStyleElement;
  }

  const style = target.createElement("style");
  style.id = FILES_STYLE_ELEMENT_ID;
  style.textContent = FILES_CSS;
  target.head.appendChild(style);

  return style;
}
