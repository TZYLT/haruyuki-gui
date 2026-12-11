/**
 * Public surface of the schedule page body.
 *
 * A host imports the page, its translator helpers and its stylesheet from here
 * rather than reaching into one file, so the way a schedule is drawn is a thing
 * somebody chose. The page is not registered here: a page definition belongs to
 * the catalogue its shell owns, and this layer only draws the body it is handed.
 *
 * The layer constant is local on purpose: a module that only forwards other
 * modules owns no behaviour, which is what the repository's ownership rule
 * rejects.
 */

/** Identifies the schedule page layer in diagnostics. */
export const SCHEDULE_PAGE_LAYER = "page/schedule" as const;

export { SchedulePageBody } from "./page-body.js";
export type { SchedulePageBodyProps } from "./page-body.js";

export { ScheduleTaskRow } from "./task-row.js";
export type { ScheduleTaskRowProps } from "./task-row.js";

export {
  ScheduleEditForm,
  scheduleEditDraftOf,
  scheduleEditInputOf,
  scheduleMinutesOf,
} from "./edit-form.js";
export type { ScheduleEditDraft, ScheduleEditFormProps } from "./edit-form.js";

export { scheduleLastRunStateOf } from "./last-run.js";

export {
  SCHEDULE_PAGE_COPY,
  createSchedulePageTranslate,
  formatSchedulePageCopy,
  schedulePageSentenceOf,
  schedulePageTranslateOf,
} from "./copy.js";
export type {
  SchedulePageKey,
  SchedulePageTranslate,
  SchedulePageTranslateInput,
  SchedulePageValues,
} from "./copy.js";

export { SCHEDULE_CSS, SCHEDULE_STYLE_ELEMENT_ID, ensureScheduleStyles } from "./styles.js";

export type {
  SchedulePageActions,
  SchedulePageCreateAnswer,
  SchedulePageCreateIssue,
  SchedulePageDeleteReceipt,
  SchedulePageEditView,
  SchedulePageFailure,
  SchedulePageFailureCode,
  SchedulePageLastRun,
  SchedulePageLastRunState,
  SchedulePageNextRun,
  SchedulePageOperation,
  SchedulePagePauseReason,
  SchedulePagePermission,
  SchedulePageReadInput,
  SchedulePageReadback,
  SchedulePageResult,
  SchedulePageRunEntry,
  SchedulePageRunOpenOutcome,
  SchedulePageRunOpenRequest,
  SchedulePageRunOutcome,
  SchedulePageRunPage,
  SchedulePageRunQuery,
  SchedulePageStatus,
  SchedulePageTarget,
  SchedulePageTask,
  SchedulePageTaskType,
  SchedulePageTriggerOutcome,
  SchedulePageUpdateInput,
  SchedulePageWriteReceipt,
} from "./types.js";
