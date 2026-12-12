/**
 * Styles for the memory page body.
 *
 * One stylesheet emitted as a string and injected once behind a fixed id,
 * because the package ships TypeScript source and cannot depend on a CSS loader.
 * Every colour, size and radius names an existing `--ui-*` slot, and no reference
 * carries a fallback -- a fallback would turn "this slot does not exist" into
 * "this renders roughly right", which is the case the token system exists to
 * surface.
 *
 * Three decisions are worth reading before changing a rule:
 *
 * - **One scroll axis.** The page body is drawn inside `PageSurface` with
 *   `scroll="surface"`, which owns the scroll. No rule here declares
 *   `overflow-y`, so neither the file column nor the reader column can become a
 *   second scrollbar beside the page's own. A long file scrolls the page, which
 *   is the position the reader is already holding.
 * - **Two columns that stack.** The folder listing and the reader sit side by
 *   side on a wide window and one above the other on a narrow one. Neither
 *   column is a card: they are sections of one page body, so they carry a
 *   hairline and spacing rather than a border and a fill of their own.
 * - **The engine's text is a plain paragraph.** A failure sentence is relayed
 *   as the engine wrote it; styling it as code would suggest it is a path or a
 *   command.
 *
 * The classes are prefixed `hz-memory` so the page layer cannot collide with the
 * component layer's `ui-` namespace.
 */

import { installTokens } from "../../tokens/index.js";

/** Marks the style element these rules live in, so injection stays idempotent. */
export const MEMORY_PAGE_STYLE_ELEMENT_ID = "haruyuki-ui-page-memory";

/** The memory page body's rules. */
export const MEMORY_PAGE_CSS = `
@keyframes hz-memory-enter {
  from {
    opacity: 0;
    transform: translateY(var(--ui-space-1));
  }
  to {
    opacity: 1;
    transform: translateY(var(--ui-space-0));
  }
}

.hz-memory {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-5);
  box-sizing: border-box;
  min-width: var(--ui-space-0);
  padding: var(--ui-space-5) var(--ui-space-6);
  color: var(--ui-color-neutral-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-3);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-memory__toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--ui-space-3);
  padding-bottom: var(--ui-space-3);
  border-bottom: 1px solid var(--ui-color-border-subtle);
}

.hz-memory__scope {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--ui-space-2);
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-memory__agent-id {
  padding: var(--ui-space-1) var(--ui-space-2);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-1);
  background: var(--ui-color-surface-2);
  color: var(--ui-color-neutral-1);
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

.hz-memory__controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ui-space-2);
}

.hz-memory__layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--ui-space-4);
  align-items: start;
  min-width: var(--ui-space-0);
}

.hz-memory__files,
.hz-memory__reader,
.hz-memory__graph,
.hz-memory > .hz-memory__history {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-3);
  box-sizing: border-box;
  min-width: var(--ui-space-0);
  padding: var(--ui-space-4);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-3);
  background: var(--ui-color-surface-2);
  box-shadow: 0 1px 2px var(--ui-color-shadow-subtle);
  transition: border-color var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

.hz-memory__reader .hz-memory__history {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-3);
  min-width: var(--ui-space-0);
  padding-top: var(--ui-space-4);
  border-top: 1px solid var(--ui-color-border-subtle);
}

.hz-memory__history h3,
.hz-memory__history h4 {
  margin: var(--ui-space-0);
  font-weight: var(--ui-font-weight-3);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-memory__section-title {
  margin: var(--ui-space-0);
  font-size: var(--ui-font-size-4);
  font-weight: var(--ui-font-weight-3);
  line-height: var(--ui-font-lineHeight-1);
  letter-spacing: var(--ui-font-letterSpacing-1);
  overflow-wrap: anywhere;
}

.hz-memory__file-rows {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  margin: var(--ui-space-0);
  padding: var(--ui-space-0);
  list-style: none;
}

.hz-memory__file {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
  box-sizing: border-box;
  width: 100%;
  padding: var(--ui-space-3);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  background: var(--ui-color-surface-1);
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    background-color var(--ui-motion-duration-1) var(--ui-motion-easing-1),
    border-color var(--ui-motion-duration-1) var(--ui-motion-easing-1),
    transform var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

.hz-memory__file:not(.hz-memory__file--static):hover {
  background: var(--ui-color-surface-hover);
  border-color: var(--ui-color-neutral-3);
}

.hz-memory__file:not(.hz-memory__file--static):active {
  transform: scale(0.99);
}

.hz-memory__file--static {
  cursor: default;
}

.hz-memory__file[aria-pressed="true"],
.hz-memory__file[data-selected="true"] {
  background: var(--ui-color-accent-3);
  border-color: var(--ui-color-accent-1);
}

.hz-memory__file:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: 2px;
}

.hz-memory__file-path {
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-2);
  font-weight: var(--ui-font-weight-2);
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

.hz-memory__file-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ui-space-2);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
  font-variant-numeric: tabular-nums;
  line-height: var(--ui-font-lineHeight-2);
}

.hz-memory__file-description {
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

.hz-memory__content {
  margin: var(--ui-space-0);
  padding: var(--ui-space-4);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  background: var(--ui-color-surface-1);
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  animation: hz-memory-enter var(--ui-motion-duration-2) var(--ui-motion-easing-1) both;
}

.hz-memory__editor {
  box-sizing: border-box;
  width: 100%;
  min-height: 12rem;
  padding: var(--ui-space-4);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  background: var(--ui-color-surface-1);
  color: inherit;
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  resize: vertical;
  transition: border-color var(--ui-motion-duration-2) var(--ui-motion-easing-1);
}

.hz-memory__editor:hover {
  border-color: var(--ui-color-neutral-3);
}

.hz-memory__editor:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: 2px;
  border-color: var(--ui-color-accent-1);
}

.hz-memory__write,
.hz-memory__confirm-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ui-space-2);
}

.hz-memory__confirm {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  padding: var(--ui-space-4);
  border: 1px solid var(--ui-color-danger-1);
  border-radius: var(--ui-radius-2);
  background: var(--ui-color-danger-2);
  color: var(--ui-color-danger-1);
  animation: hz-memory-enter var(--ui-motion-duration-2) var(--ui-motion-easing-1) both;
}

.hz-memory__confirm-title {
  margin: var(--ui-space-0);
  font-weight: var(--ui-font-weight-3);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-memory__confirm-body {
  margin: var(--ui-space-0);
  color: inherit;
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-memory__confirm-path {
  margin: var(--ui-space-0);
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

.hz-memory__working {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-2);
  font-variant-numeric: tabular-nums;
  line-height: var(--ui-font-lineHeight-2);
}

.hz-memory__engine-text {
  margin: var(--ui-space-0);
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

.hz-memory__commits {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  margin: var(--ui-space-0);
  padding: var(--ui-space-0);
  list-style: none;
}

.hz-memory__commit {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--ui-space-2);
  padding: var(--ui-space-2) var(--ui-space-3);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  background: var(--ui-color-surface-1);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-memory__commit-sha {
  color: var(--ui-color-accent-1);
  font-family: var(--ui-font-family-code);
  font-variant-numeric: tabular-nums;
}

.hz-memory__commit-message {
  overflow-wrap: anywhere;
}

.hz-memory__commit-meta {
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
  font-variant-numeric: tabular-nums;
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

.hz-memory__graph {
  animation: hz-memory-enter var(--ui-motion-duration-2) var(--ui-motion-easing-1) both;
}

.hz-memory__graph-agent {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--ui-space-2);
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-memory__graph-drawing {
  display: block;
  width: 100%;
  max-width: 100%;
  height: auto;
  align-self: flex-start;
  padding: var(--ui-space-2);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  background: var(--ui-color-surface-1);
  touch-action: none;
  user-select: none;
}

.hz-memory__graph-link {
  stroke: var(--ui-color-neutral-3);
  stroke-width: 1.5;
  transition:
    stroke var(--ui-motion-duration-1) var(--ui-motion-easing-1),
    stroke-width var(--ui-motion-duration-1) var(--ui-motion-easing-1),
    opacity var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

.hz-memory__graph-link[data-highlighted="true"] {
  stroke: var(--ui-color-accent-1);
  stroke-width: 2.25;
}

.hz-memory__graph-link[data-dimmed="true"] {
  opacity: 0.25;
}

.hz-memory__graph-node-dot {
  fill: var(--ui-color-neutral-2);
  stroke: var(--ui-color-neutral-1);
  stroke-width: 1;
  transition:
    stroke var(--ui-motion-duration-1) var(--ui-motion-easing-1),
    stroke-width var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

.hz-memory__graph-node-dot[data-system="true"] {
  fill: var(--ui-color-accent-1);
}

.hz-memory__graph-node-label {
  fill: var(--ui-color-neutral-2);
  font-family: var(--ui-font-family-code);
  pointer-events: none;
  transition: fill var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

.hz-memory__graph-node {
  cursor: grab;
  outline: none;
  transition: opacity var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

.hz-memory__graph-node[data-dragging="true"] {
  cursor: grabbing;
}

.hz-memory__graph-node[data-dimmed="true"] {
  opacity: 0.35;
}

.hz-memory__graph-node[data-highlighted="true"] .hz-memory__graph-node-dot,
.hz-memory__graph-node:not(.hz-memory__graph-node--static):hover .hz-memory__graph-node-dot {
  stroke: var(--ui-color-accent-1);
  stroke-width: 2.5;
}

.hz-memory__graph-node[data-highlighted="true"] .hz-memory__graph-node-label {
  fill: var(--ui-color-neutral-1);
}

.hz-memory__graph-node:focus-visible .hz-memory__graph-node-dot {
  stroke: var(--ui-color-accent-1);
  stroke-width: 3;
}

.hz-memory__graph-node--static {
  cursor: grab;
}

.hz-memory__graph-node--static[data-dragging="true"] {
  cursor: grabbing;
}

.hz-memory__graph-note-rows {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
  margin: var(--ui-space-0);
  padding: var(--ui-space-0);
  list-style: none;
}

.hz-memory__graph-path {
  display: block;
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

.hz-memory__graph-note {
  display: block;
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

@media (max-width: 720px) {
  .hz-memory {
    padding: var(--ui-space-4);
  }

  /* Two columns of a diff need a reading width each; on a narrow window the
     side-by-side drawing stacks instead of becoming two slivers. */
  .hz-memory__diff-split {
    grid-template-columns: minmax(0, 1fr);
  }
}

/* --- version panel ------------------------------------------------------- */

.hz-memory__commit[data-selected="true"] {
  border-color: var(--ui-color-accent-1);
  background: var(--ui-color-surface-2);
}

/* The row's box stays on the list item, so a plain row and a selectable row are
   the same rectangle; only the control inside it changes. */
.hz-memory__commit-button {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--ui-space-2);
  width: 100%;
  padding: var(--ui-space-0);
  border: none;
  background: none;
  color: inherit;
  font: inherit;
  text-align: start;
  cursor: pointer;
}

.hz-memory__commit-button:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: var(--ui-space-1);
}

.hz-memory__version {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-3);
  padding-top: var(--ui-space-4);
  border-top: 1px solid var(--ui-color-border-subtle);
}

.hz-memory__version-head,
.hz-memory__diff-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--ui-space-3);
}

.hz-memory__version-ref {
  display: flex;
  align-items: baseline;
  gap: var(--ui-space-2);
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
}

.hz-memory__version-content {
  margin: var(--ui-space-0);
  padding: var(--ui-space-4);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  background: var(--ui-code-bg);
  color: var(--ui-code-fg);
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-3);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.hz-memory__version-choice {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ui-space-1);
}

.hz-memory__diff {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-3);
}

.hz-memory__diff-file {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
}

.hz-memory__diff-path {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-1);
  overflow-wrap: anywhere;
}

.hz-memory__diff-split {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: var(--ui-space-2);
  align-items: start;
}

@media (prefers-reduced-motion: reduce) {
  .hz-memory__content,
  .hz-memory__confirm,
  .hz-memory__graph {
    animation: none;
  }

  .hz-memory__files,
  .hz-memory__reader,
  .hz-memory__graph,
  .hz-memory > .hz-memory__history,
  .hz-memory__file,
  .hz-memory__editor,
  .hz-memory__graph-link,
  .hz-memory__graph-node,
  .hz-memory__graph-node-dot,
  .hz-memory__graph-node-label {
    transition: none;
  }

  .hz-memory__file:not(.hz-memory__file--static):active {
    transform: none;
  }
}
`;

/**
 * Install the token sheet and the page sheet, once each.
 *
 * @param doc target document, defaults to the ambient one
 * @returns the style element holding the page's rules
 */
export function ensureMemoryPageStyles(doc?: Document): HTMLStyleElement {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error("ensureMemoryPageStyles needs a Document; none was passed and none is ambient");
  }

  installTokens(target);

  const existing = target.getElementById(MEMORY_PAGE_STYLE_ELEMENT_ID);

  if (existing !== null) {
    return existing as HTMLStyleElement;
  }

  const style = target.createElement("style");
  style.id = MEMORY_PAGE_STYLE_ELEMENT_ID;
  style.textContent = MEMORY_PAGE_CSS;
  target.head.appendChild(style);

  return style;
}
