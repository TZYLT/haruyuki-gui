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
@keyframes hz-schedule-enter {
  from {
    opacity: 0;
    transform: translateY(var(--ui-space-1));
  }
  to {
    opacity: 1;
    transform: translateY(var(--ui-space-0));
  }
}

.hz-schedule {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  min-width: var(--ui-space-0);
  gap: var(--ui-space-4);
  padding: var(--ui-space-5) var(--ui-space-6);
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
  min-width: var(--ui-space-0);
}

.hz-schedule__task {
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
  transition:
    border-color var(--ui-motion-duration-1) var(--ui-motion-easing-1),
    background-color var(--ui-motion-duration-1) var(--ui-motion-easing-1);
  animation: hz-schedule-enter var(--ui-motion-duration-2) var(--ui-motion-easing-1) both;
}

.hz-schedule__task:hover {
  border-color: var(--ui-color-neutral-3);
}

.hz-schedule__head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--ui-space-2);
}

.hz-schedule__name {
  margin: var(--ui-space-0);
  font-size: var(--ui-font-size-4);
  font-weight: var(--ui-font-weight-3);
  line-height: var(--ui-font-lineHeight-1);
  letter-spacing: var(--ui-font-letterSpacing-1);
  overflow-wrap: anywhere;
}

.hz-schedule__expression {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--ui-space-2);
  margin: var(--ui-space-0);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  color: var(--ui-color-neutral-2);
}

.hz-schedule__cron {
  padding: var(--ui-space-1) var(--ui-space-2);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-1);
  background: var(--ui-color-surface-1);
  color: var(--ui-color-neutral-1);
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-1);
  font-variant-numeric: tabular-nums;
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

.hz-schedule__timezone {
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

.hz-schedule__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ui-space-2);
  font-size: var(--ui-font-size-2);
  font-variant-numeric: tabular-nums;
  line-height: var(--ui-font-lineHeight-2);
  color: var(--ui-color-neutral-2);
}

.hz-schedule__nextRun {
  font-variant-numeric: tabular-nums;
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

/* The read that answered "when does it run next". Drawn after the instant and
   quieter than it: the time is the answer, the source is the provenance. */
.hz-schedule__nextRunSource {
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
  color: var(--ui-color-neutral-2);
  overflow-wrap: anywhere;
}

/* The last finished run, in one of four states. The state is the first word; the
   engine's own reason and the failed-run count follow it, quieter, because they
   are evidence for the word rather than a second verdict. */
.hz-schedule__lastRun {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--ui-space-2);
  margin: var(--ui-space-0);
  font-size: var(--ui-font-size-2);
  font-variant-numeric: tabular-nums;
  line-height: var(--ui-font-lineHeight-2);
  color: var(--ui-color-neutral-2);
  overflow-wrap: anywhere;
}

.hz-schedule__lastRun--success {
  color: var(--ui-color-success-1);
}

.hz-schedule__lastRun--failed {
  color: var(--ui-color-danger-1);
}

.hz-schedule__lastRunAt,
.hz-schedule__lastRunDetail,
.hz-schedule__lastRunFailures {
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

/* The unattended-run note is prose every row carries, not a warning about this
   row: a scheduled run has no reader in front of it to approve a tool. */
.hz-schedule__unattended {
  margin: var(--ui-space-0);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
  color: var(--ui-color-neutral-2);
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
  padding: var(--ui-space-2) var(--ui-space-3);
  border: 1px solid var(--ui-color-warning-1);
  border-radius: var(--ui-radius-2);
  background: var(--ui-color-warning-2);
  color: var(--ui-color-warning-1);
  animation: hz-schedule-enter var(--ui-motion-duration-2) var(--ui-motion-easing-1) both;
}

.hz-schedule__notes {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
  padding-top: var(--ui-space-2);
  border-top: 1px solid var(--ui-color-border-subtle);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  color: var(--ui-color-neutral-2);
}

.hz-schedule__note {
  margin: var(--ui-space-0);
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

.hz-schedule__loading {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-3);
}

.hz-schedule__notice {
  margin: var(--ui-space-0);
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

/* Run history: one entry per record, each a wrapping column so a long engine
   sentence wraps instead of widening the dialog. */
.hz-schedule__runs {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-3);
  animation: hz-schedule-enter var(--ui-motion-duration-2) var(--ui-motion-easing-1) both;
}

.hz-schedule__runsMeta {
  font-size: var(--ui-font-size-2);
  font-variant-numeric: tabular-nums;
  line-height: var(--ui-font-lineHeight-2);
  color: var(--ui-color-neutral-2);
}

.hz-schedule__runsList {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  margin: var(--ui-space-0);
  padding: var(--ui-space-0);
  list-style: none;
}

.hz-schedule__run {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
  box-sizing: border-box;
  padding: var(--ui-space-3);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  background: var(--ui-color-surface-2);
  transition:
    background-color var(--ui-motion-duration-1) var(--ui-motion-easing-1),
    border-color var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

.hz-schedule__run:hover {
  background: var(--ui-color-surface-hover);
  border-color: var(--ui-color-neutral-3);
}

.hz-schedule__runHead {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--ui-space-2);
}

.hz-schedule__runTime {
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-2);
  font-variant-numeric: tabular-nums;
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

.hz-schedule__runId {
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-1);
  font-variant-numeric: tabular-nums;
  line-height: var(--ui-font-lineHeight-2);
  color: var(--ui-color-neutral-2);
  overflow-wrap: anywhere;
}

.hz-schedule__runReason {
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

/* The create line is a textarea, not an input: an add line carries quoted text
   that can be long, and one row would hide most of it. */
.hz-schedule__create {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  animation: hz-schedule-enter var(--ui-motion-duration-2) var(--ui-motion-easing-1) both;
}

.hz-schedule__edit {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  animation: hz-schedule-enter var(--ui-motion-duration-2) var(--ui-motion-easing-1) both;
}

.hz-schedule__createLabel {
  font-size: var(--ui-font-size-2);
  font-weight: var(--ui-font-weight-2);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-schedule__createLine {
  box-sizing: border-box;
  width: 100%;
  padding: var(--ui-space-3);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  background: var(--ui-color-surface-2);
  color: var(--ui-color-neutral-1);
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
  resize: vertical;
  transition:
    border-color var(--ui-motion-duration-2) var(--ui-motion-easing-1),
    background-color var(--ui-motion-duration-2) var(--ui-motion-easing-1);
}

.hz-schedule__createLine:hover:not([aria-invalid="true"]) {
  border-color: var(--ui-color-neutral-3);
}

.hz-schedule__createLine:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: 2px;
  border-color: var(--ui-color-accent-1);
}

.hz-schedule__createLine[aria-invalid="true"] {
  border-color: var(--ui-color-danger-1);
}

.hz-schedule__issues {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
  margin: var(--ui-space-0);
  padding-inline-start: var(--ui-space-4);
  color: var(--ui-color-danger-1);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

@media (prefers-reduced-motion: reduce) {
  .hz-schedule__task,
  .hz-schedule__outcome,
  .hz-schedule__runs,
  .hz-schedule__create,
  .hz-schedule__edit {
    animation: none;
  }

  .hz-schedule__task,
  .hz-schedule__run,
  .hz-schedule__createLine {
    transition: none;
  }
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
