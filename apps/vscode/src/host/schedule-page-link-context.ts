/**
 * What the schedule page link's handlers are handed.
 *
 * ## Why a handler is not written inside the link
 *
 * The link owns four decisions a handler never makes for itself: which pair an
 * operation is attributed to, whether the panel is closed, whether an answer is
 * void because the panel moved while it was out, and which run-open verb this
 * build has. Those stay in the closure that builds the link. A handler only
 * reads a task, sends one write, reads it back and answers one request, so it is
 * handed the actions, the three answer paths and the diagnostic sink instead of
 * reaching back into that closure.
 *
 * ## Why this file exists rather than the handlers importing the link
 *
 * The link builds the handlers and the handlers answer through the link, so a
 * direct import in either direction is a cycle the module graph gate refuses.
 * The type is the seam: it is a leaf that imports nothing from the link's own
 * modules, so read, write and task handlers can depend on it in one direction
 * only.
 *
 * ## What the type deliberately omits
 *
 * `post`, `publishBinding` and the open-run verb are absent. A handler that
 * needed any of them would be answering outside the request it was given, or
 * announcing a pair it does not read -- and that is the link's job, not a
 * handler's.
 */

import type { ScheduleActions, ScheduleTaskView } from "@haruyuki/core";
import type {
  SchedulePageCreateAnswer,
  SchedulePageFailure,
  SchedulePageResult,
} from "@haruyuki/ui";

import type { TrustedBinding } from "./command-path.js";
import type { SchedulePageAnswerValue } from "./schedule-page-messages.js";

/** Diagnostic sink: codes only, never a task id, a body or a binding. */
type SchedulePageLinkLog = (code: string, detail?: Record<string, unknown>) => void;

/** The three ways one handler answers the request it ran. */
interface SchedulePageLinkAnswers {
  /**
   * Post one result under the pair the operation was produced for.
   *
   * A result whose panel has moved is dropped by the link rather than painted
   * under the new pair, so a handler never decides that for itself.
   */
  readonly answer: (
    requestId: string,
    asked: TrustedBinding | null,
    result: SchedulePageResult<SchedulePageAnswerValue>,
  ) => void;
  /** Post one create's answer, with the same late-answer rule. */
  readonly answerCreated: (
    requestId: string,
    asked: TrustedBinding | null,
    created: SchedulePageCreateAnswer,
  ) => void;
  /** Answer one operation that produced no result, with a sentence this host owns. */
  readonly answerFailure: (
    requestId: string,
    asked: TrustedBinding | null,
    failure: SchedulePageFailure,
  ) => void;
}

/** What every schedule page handler is handed. */
export interface SchedulePageLinkContext extends SchedulePageLinkAnswers {
  /** The data plane over this panel's command route. */
  readonly actions: ScheduleActions;
  /** The link's diagnostic sink. */
  readonly log: SchedulePageLinkLog;
  /**
   * Feed one successful listing to this build's notification half.
   *
   * Absent means this build raises no notices for schedule runs, so the one reader
   * of a listing simply does not call it.
   */
  readonly observe?: (tasks: readonly ScheduleTaskView[]) => void;
}

/** What one read of an item-addressed task is handed. */
export interface ScheduleTaskReadContext {
  /** The data plane, read through `get` only. */
  readonly actions: ScheduleActions;
  /** Where a failed read-back is reported: a code, never the task. */
  readonly log: SchedulePageLinkLog;
}
