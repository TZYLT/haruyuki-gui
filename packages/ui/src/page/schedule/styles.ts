/**
 * Styles for the schedule page.
 *
 * The same mechanism as the rest of the page layer: one stylesheet emitted as a
 * string and injected once behind a fixed id, because the package ships
 * TypeScript source and cannot depend on a CSS loader. Every value names an
 * `--ui-*` token, and no reference carries a fallback -- a fallback turns "this
 * slot does not exist" into "this renders roughly right", which is the case the
 * token system exists to surface.
 *
 * Two decisions are worth reading before changing a rule:
 *
 * - **No rule declares `overflow`.** The surface owns the page's one scroll axis
 *   (`scroll="surface"`), and a page-level scroller would give a narrow window
 *   two ways to scroll the same content. Long names, expressions and engine text
 *   wrap with `overflow-wrap: anywhere` instead of pushing the reading column
 *   wider or clipping.
 * - **The row is a wrapping flex column, not a fixed grid.** The columns are
 *   metadata and a deliberate action row; a fixed track would either clip a long
 *   task name or force a horizontal scrollbar in a narrow pane.
 *
 * Classes are prefixed `hz-schedule`: the `hz-` prefix keeps the page layer out
 * of the component layer's `ui-` namespace, so "is this class styled?" stays
 * answerable from the class name alone.
 */

import { installTokens } from "../../tokens/index.js";

/** Marks the style element these rules live in, so injection stays idempotent. */
export const SCHEDULE_STYLE_ELEMENT_ID = "haruyuki-ui-page-schedule";

/** The schedule page's rules. */
export const SCHEDULE_CSS = `
.hz-schedule {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  gap: var(--ui-space-4);
  padding: var(--ui-space-4) var(--ui-space-6);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-3);
  line-height: var(--ui-font-lineHeight-2);
  color: var(--ui-color-neutral-1);
}

.hz-schedule__toolbar {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  align-items: center;
  gap: var(--ui-space-2);
}

.hz-schedule__list {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-3);
  margin: var(--ui-space-0);
  padding: var(--ui-space-0);
  list-style: none;
}

.hz-schedule__task {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  box-sizing: border-box;
  padding: var(--ui-space-3) var(--ui-space-4);
  border: 1px solid var(--ui-color-neutral-3);
  border-radius: var(--ui-radius-2);
  background: var(--ui-color-surface-2);
}

.hz-schedule__head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--ui-space-2);
}

.hz-schedule__name {
  margin: var(--ui-space-0);
  font-size: var(--ui-font-size-4);
  font-weight: var(--ui-font-weight-3);
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

.hz-schedule__expression {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--ui-space-2);
  margin: var(--ui-space-0);
  font-size: var(--ui-font-size-2);
  color: var(--ui-color-neutral-2);
}

.hz-schedule__cron {
  font-family: var(--ui-font-family-code);
  overflow-wrap: anywhere;
}

.hz-schedule__timezone {
  overflow-wrap: anywhere;
}

.hz-schedule__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ui-space-2);
  font-size: var(--ui-font-size-2);
  color: var(--ui-color-neutral-2);
}

.hz-schedule__nextRun {
  overflow-wrap: anywhere;
}

.hz-schedule__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ui-space-2);
}

/* One unknown-result status line with its run-records entry beside it. The line
   wraps before the entry, so a narrow window stacks them instead of squeezing
   the sentence into a column. */
.hz-schedule__outcome {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ui-space-2);
}

.hz-schedule__notes {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
  font-size: var(--ui-font-size-2);
  color: var(--ui-color-neutral-2);
}

.hz-schedule__note {
  margin: var(--ui-space-0);
  overflow-wrap: anywhere;
}

.hz-schedule__loading {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-3);
}

.hz-schedule__notice {
  margin: var(--ui-space-0);
  overflow-wrap: anywhere;
}
`;

/**
 * Install the token sheet and the schedule sheet, once each.
 *
 * The tokens are installed here rather than assumed: a schedule page may be the
 * first page a host mounts, and its rules name token slots directly.
 *
 * @param doc target document, defaults to the ambient one
 * @returns the style element holding the page rules
 */
export function ensureScheduleStyles(doc?: Document): HTMLStyleElement {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error("ensureScheduleStyles needs a Document; none was passed and none is ambient");
  }

  installTokens(target);

  const existing = target.getElementById(SCHEDULE_STYLE_ELEMENT_ID);

  if (existing !== null) {
    return existing as HTMLStyleElement;
  }

  const style = target.createElement("style");
  style.id = SCHEDULE_STYLE_ELEMENT_ID;
  style.textContent = SCHEDULE_CSS;
  target.head.appendChild(style);

  return style;
}
