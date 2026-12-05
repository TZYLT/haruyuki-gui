/**
 * Schedule (cron) actions: typed request bodies, reply mapping, and the
 * read-back contract a page must follow after every write.
 *
 * ## `next_run_at` is a read-time value, never persisted
 *
 * The engine projects `next_run_at` while answering the `schedule.list` and `schedule.get` capabilities,
 * from its registered signal sources. It is not written to the schedule file, so
 * it cannot go stale after an edit and is recomputed on the next read. Two rules
 * follow and are encoded in the types below:
 *
 * 1. Only a list or a get may carry a value. `ScheduleNextRun` has a `derived`
 *    arm for those reads and a `not-in-receipt` arm for everything else.
 * 2. A write receipt (add, update, pause, resume, trigger) never carries it, so
 *    each write returns a `ScheduleReadback` naming the read that answers "when
 *    does this run next now?".
 *
 * Delete is the exception with no next run: its reply carries `found`, so
 * "deleted" and "was not there" are both answers.
 *
 * ## What this module is
 *
 * This is the entry point: it re-exports the shared contract, the request
 * builders, the action implementations, the reply codec and task-reference
 * resolution. The implementation modules sit below it, so nothing here forms a
 * cycle, and a page keeps importing one path.
 *
 * ## What this module does not do
 *
 * It owns no socket, opens no timer and reads no clock. A transport port is
 * injected; the port knows how an action becomes a wire command. The bodies are
 * the command bodies minus the frame fields the transport mints (its type tag
 * and request id), so a port adapts by forwarding the body unchanged.
 *
 * Trigger is the one action whose transport failure is not a failure: a timeout,
 * a dropped connection or an unreadable reply cannot say whether the run started.
 * Those answers are `state: "unknown"` values, never errors, and they never ask
 * for a retry - a repeated trigger is a second run.
 */

/** The module's own name, for logs and for the barrel-ownership gate. */
export const SCHEDULE_MODULE_NAME = "@haruyuki/core/engine/client/schedule" as const;

/* Codec: the schedule vocabulary and reply decoding. */
export {
  SCHEDULE_ADD_TASK_TYPES,
  SCHEDULE_PERMISSION_TIERS,
  SCHEDULE_TASK_TYPES,
  decodeScheduleRunPage,
  decodeScheduleTask,
} from "./schedule-codec.js";
export type {
  ScheduleAddTaskType,
  ScheduleNextRun,
  SchedulePermissionTier,
  ScheduleRunEntry,
  ScheduleRunOutcome,
  ScheduleRunPage,
  ScheduleTarget,
  ScheduleTargetBody,
  ScheduleTaskStatus,
  ScheduleTaskType,
  ScheduleTaskView,
} from "./schedule-codec.js";

/* Task-reference resolution. */
export {
  SCHEDULE_SHORT_ID_LENGTH,
  resolveScheduleTaskRef,
  scheduleShortId,
} from "./schedule-task-resolution.js";
export type { ScheduleRefMatch, ScheduleRefResolution } from "./schedule-task-resolution.js";

/* The shared contract: bodies, failures, receipts, inputs, action shape. */
export type {
  ScheduleAction,
  ScheduleAddBody,
  ScheduleAddInput,
  ScheduleActions,
  ScheduleCommandPort,
  ScheduleCommandRequest,
  ScheduleDeleteReceipt,
  ScheduleFailure,
  ScheduleFailureCode,
  ScheduleGetBody,
  ScheduleListBody,
  ScheduleListInput,
  ScheduleReadback,
  ScheduleRequestBody,
  ScheduleResult,
  ScheduleResumeBody,
  ScheduleRunsBody,
  ScheduleRunsInput,
  ScheduleTaskIdBody,
  ScheduleTriggerReceipt,
  ScheduleUpdateBody,
  ScheduleUpdateInput,
  ScheduleWriteReceipt,
} from "./schedule-contract.js";

/* Request construction. */
export {
  buildScheduleAddBody,
  buildScheduleRunsBody,
  buildScheduleUpdateBody,
} from "./schedule-request.js";

/* The actions. */
export { createScheduleActions } from "./schedule-actions.js";
