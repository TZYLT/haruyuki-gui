/**
 * Capability IO for the `schedule` family.
 *
 * Ten capabilities over the engine's cron store. `schedule.list` and
 * `schedule.get` read; `schedule.add`, `schedule.update`, `schedule.delete`,
 * `schedule.deleteAll`, `schedule.pause`, `schedule.resume` and
 * `schedule.trigger` write; `schedule.runs` pages the run log of one task.
 *
 * ## Why every row is unscoped
 *
 * None of the ten wires carries a nested `runtime` object, so none is filed
 * under a runtime scope. The address is either the task id or a flat body
 * field: `cron_add` requires `agent_id` and accepts `conversation_id`,
 * `cron_list` accepts both as optional filters, `cron_delete_all` requires
 * `agent_id`, and the remaining seven name a `task_id` that resolves the owner
 * themselves. `memory.list` and `topic.list` are filed the same way for the
 * same reason: an id in the body is a resource address, not a runtime scope.
 *
 * ## `next_run_at` is a read-time projection
 *
 * The engine projects `next_run_at` while answering `cron_list` and `cron_get`,
 * from its registered signal sources. It is never persisted, so it cannot go
 * stale after an edit and must not be read off a plain write receipt. The receipt
 * types below therefore carry the stored task without that field, and a client
 * that needs the next wake re-reads the task. The one exception is the trigger
 * receipt: the engine awaits the run and then reads the task back through the
 * same projection, so that reply carries it as a post-run read, never as a
 * stored field.
 *
 * ## A trigger is a receipt, not a run
 *
 * `cron_trigger` answers the task it found. The engine's launcher reports
 * `started: false` as a refusal (disabled launcher, scheduler not running),
 * which travels as `success: false` with `found: true` - so "found but not
 * started" is distinguishable from "not found", and neither is a started run.
 * The run itself is a separate record the caller reads through
 * `schedule.runs`. The receipt now also names the run it produced when the
 * engine wrote one: `run_id` is the value `cron_runs` accepts, so a caller can
 * follow exactly the run this request started instead of guessing by time. An
 * absent `run_id` is unknown attribution (not found, no scheduler, lease held),
 * not a failed run.
 */

/** Lifecycle status the engine stores on a task. */
export type ScheduleTaskStatus = "active" | "paused" | "fired" | "missed" | "cancelled";

/** Why a task was cancelled rather than deleted. */
export type ScheduleCancelReason = "conversation_not_found" | "expired";

/** Terminal outcome of one run, as the run log records it. */
export type ScheduleRunOutcome = "queued" | "missed" | "failed" | "skipped";

/** Why a run ended the way it did. */
export type ScheduleRunReason =
  | "scheduled_time_matched"
  | "one_off_due"
  | "scheduler_inactive"
  | "started_too_late"
  | "queue_full"
  | "runtime_unavailable"
  | "task_cancelled"
  | "invalid_cron"
  | "scheduler_error";

/** Execution permission tier a run inherits. */
export type SchedulePermissionTier = "standard" | "acceptEdits" | "unrestricted";

/**
 * What a due occurrence runs.
 *
 * `prompt` sends the text as a turn, `command` runs the command string, and
 * `dream` asks the scheduler to start a dream run instead of either.
 */
export type ScheduleTaskType = "prompt" | "command" | "dream";

/**
 * Where a run goes.
 *
 * `new` opens a fresh conversation (`hidden` keeps it out of the session list);
 * `existing` targets one non-hidden conversation.
 */
export type ScheduleTarget =
  | { readonly kind: "new"; readonly hidden: boolean }
  | { readonly kind: "existing"; readonly conversation_id: string };

/** Which finish reason the run log records for an outcome. */
export type ScheduleRunLogStatus = "ok" | "error" | "skipped";

/**
 * One schedule task, as both the store and the write receipts answer it.
 *
 * The optional block at the end is the engine's own vocabulary for the task
 * body, permission and retry knobs; a task written before those fields shipped
 * simply omits them.
 */
export interface ScheduleTask {
  readonly id: string;
  readonly agent_id: string;
  readonly conversation_id: string;
  readonly name: string;
  readonly description: string;
  readonly cron: string;
  readonly timezone: string;
  readonly recurring: boolean;
  readonly prompt: string;
  readonly status: ScheduleTaskStatus;
  readonly created_at: string;
  readonly expires_at: string | null;
  readonly last_fired_at: string | null;
  readonly fire_count: number;
  readonly cancel_reason: ScheduleCancelReason | null;
  readonly jitter_offset_ms: number;
  readonly last_run_at: string | null;
  readonly last_run_outcome: ScheduleRunOutcome | null;
  readonly last_run_reason: ScheduleRunReason | null;
  readonly last_run_error: string | null;
  readonly last_missed_at: string | null;
  readonly missed_count: number;
  readonly failed_count: number;
  readonly scheduled_for: string | null;
  readonly fired_at: string | null;
  readonly missed_at: string | null;
  readonly type?: ScheduleTaskType;
  readonly payload?: string;
  readonly target?: ScheduleTarget;
  readonly permission?: SchedulePermissionTier;
  readonly catch_up?: boolean;
  readonly timeout_minutes?: number;
  readonly wait_minutes?: number;
  readonly paused_reason?: "manual" | "auto_failures" | null;
  readonly last_outcome_v2?: ScheduleRunOutcome | null;
  readonly last_run_reason_v2?: string | null;
  /**
   * Present on `schedule.list` / `schedule.get` replies and on the trigger
   * receipt, which re-reads the task after the run. `null` when no signal source
   * owns the task's wake. A plain write receipt never carries it.
   */
  readonly next_run_at?: string | null;
}

/** One row of the run log. */
export interface ScheduleRunLogEntry {
  /** Epoch milliseconds of the terminal record. */
  readonly ts: number;
  readonly jobId: string;
  readonly action: "finished";
  readonly status?: ScheduleRunLogStatus;
  readonly outcome?: ScheduleRunOutcome;
  /** The authoritative terminal outcome beside the legacy enum. */
  readonly runOutcome?: ScheduleRunOutcome;
  readonly reason?: ScheduleRunReason;
  readonly error?: string;
  readonly summary?: string;
  readonly agentId?: string;
  readonly conversationId?: string;
  readonly runId?: string;
  readonly host?: "long-lived" | "short-lived";
  readonly durationMs?: number;
  readonly runAtMs?: number;
  readonly queueItemId?: string;
  readonly scheduledFor?: string | null;
  readonly firedAt?: string;
  readonly missedCount?: number;
}

/** One page of a task's run log. */
export interface ScheduleRunLogPage {
  readonly entries: readonly ScheduleRunLogEntry[];
  readonly total: number;
  readonly offset: number;
  readonly limit: number;
  readonly hasMore: boolean;
  /** The next `offset` to ask for; `null` on the last page. */
  readonly nextOffset: number | null;
}

/* Reads ------------------------------------------------------------------- */

/** `cron_list`: both filters are optional, so a bare list reads the whole store. */
export interface ScheduleListInput {
  readonly agent_id?: string;
  readonly conversation_id?: string;
}

export interface ScheduleGetInput {
  readonly task_id: string;
}

export interface ScheduleRunsInput {
  readonly task_id: string;
  readonly limit?: number;
  readonly offset?: number;
  readonly run_id?: string;
}

export interface ScheduleListOutput {
  readonly tasks: readonly ScheduleTask[];
  readonly success: boolean;
  readonly error?: string;
}

export interface ScheduleGetOutput {
  readonly success: boolean;
  /** `false` when no task holds the id; `task` is then `null`. */
  readonly found: boolean;
  readonly task: ScheduleTask | null;
  readonly error?: string;
}

export interface ScheduleRunsOutput {
  readonly success: boolean;
  /** Absent when the read failed; an empty log is a page with no entries. */
  readonly page?: ScheduleRunLogPage;
  readonly error?: string;
}

/* Writes ------------------------------------------------------------------ */

/**
 * `cron_add`.
 *
 * `agent_id` is required and `conversation_id` is an optional target filter;
 * both travel in the body because the wire declares no runtime object.
 */
export interface ScheduleAddInput {
  readonly agent_id: string;
  readonly conversation_id?: string;
  readonly name: string;
  readonly description: string;
  readonly cron: string;
  readonly timezone?: string;
  readonly recurring: boolean;
  readonly prompt: string;
  readonly scheduled_for?: string | null;
  readonly task_type?: ScheduleTaskType;
  readonly payload?: string;
  readonly target?: ScheduleTarget;
  readonly permission?: SchedulePermissionTier;
  readonly catch_up?: boolean;
  readonly timeout_minutes?: number;
  readonly wait_minutes?: number;
}

/** `cron_update`: a partial patch; every field but the id is optional. */
export interface ScheduleUpdateInput {
  readonly task_id: string;
  readonly name?: string;
  readonly description?: string;
  readonly conversation_id?: string;
  readonly cron?: string;
  readonly timezone?: string;
  readonly recurring?: boolean;
  readonly prompt?: string;
  readonly scheduled_for?: string | null;
  readonly task_type?: ScheduleTaskType;
  readonly payload?: string;
  readonly target?: ScheduleTarget;
  readonly permission?: SchedulePermissionTier;
  readonly catch_up?: boolean;
  readonly timeout_minutes?: number;
  readonly wait_minutes?: number;
}

export interface ScheduleDeleteInput {
  readonly task_id: string;
}

export interface ScheduleDeleteAllInput {
  readonly agent_id: string;
}

/** The pause, resume and trigger bodies differ only in the resume instant. */
export interface ScheduleTaskIdInput {
  readonly task_id: string;
}

/** `cron_resume`: `scheduled_for` is the new instant for an overdue one-off. */
export interface ScheduleResumeInput {
  readonly task_id: string;
  readonly scheduled_for?: string;
}

export interface ScheduleAddOutput {
  readonly success: boolean;
  /** The stored task, with the fields the engine wrote back. */
  readonly task?: ScheduleTask;
  /** A non-fatal note the engine attaches to the create. */
  readonly warning?: string;
  readonly error?: string;
}

export interface ScheduleUpdateOutput {
  readonly success: boolean;
  readonly task?: ScheduleTask;
  readonly error?: string;
}

export interface ScheduleDeleteOutput {
  readonly success: boolean;
  /** `false` when no task held the id, so a delete is answered either way. */
  readonly found: boolean;
  readonly error?: string;
}

export interface ScheduleDeleteAllOutput {
  readonly success: boolean;
  /** The agent whose store was cleared, echoed by the engine. */
  readonly agent_id: string;
  readonly deleted: number;
  readonly error?: string;
}

export interface ScheduleFoundTaskOutput {
  readonly success: boolean;
  /** `false` when no task holds the id. */
  readonly found: boolean;
  readonly task?: ScheduleTask;
  readonly error?: string;
}

/**
 * `cron_trigger`'s receipt.
 *
 * The command awaits the run, so the task is read after it finished and carries
 * the terminal state plus the same derived `next_run_at` a list/get read would
 * show. `run_id` names the run this request produced: it is the id the run log
 * and `cron_runs` use, present whenever the engine wrote a record - a pre-start
 * failure included, which is why `success: false` may still carry one. Absent
 * means the engine could not attribute a run; treat that as unknown rather than
 * inventing an id or retrying blindly.
 */
export interface ScheduleTriggerOutput {
  readonly success: boolean;
  readonly found: boolean;
  readonly task?: ScheduleTask;
  readonly run_id?: string;
  readonly error?: string;
}

/* Rows -------------------------------------------------------------------- */

export interface ScheduleIo {
  readonly "schedule.add": {
    readonly input: ScheduleAddInput;
    readonly output: ScheduleAddOutput;
  };
  readonly "schedule.delete": {
    readonly input: ScheduleDeleteInput;
    readonly output: ScheduleDeleteOutput;
  };
  readonly "schedule.deleteAll": {
    readonly input: ScheduleDeleteAllInput;
    readonly output: ScheduleDeleteAllOutput;
  };
  readonly "schedule.get": {
    readonly input: ScheduleGetInput;
    readonly output: ScheduleGetOutput;
  };
  readonly "schedule.list": {
    readonly input: ScheduleListInput;
    readonly output: ScheduleListOutput;
  };
  readonly "schedule.pause": {
    readonly input: ScheduleTaskIdInput;
    readonly output: ScheduleFoundTaskOutput;
  };
  readonly "schedule.resume": {
    readonly input: ScheduleResumeInput;
    readonly output: ScheduleFoundTaskOutput;
  };
  readonly "schedule.runs": {
    readonly input: ScheduleRunsInput;
    readonly output: ScheduleRunsOutput;
  };
  readonly "schedule.trigger": {
    readonly input: ScheduleTaskIdInput;
    readonly output: ScheduleTriggerOutput;
  };
  readonly "schedule.update": {
    readonly input: ScheduleUpdateInput;
    readonly output: ScheduleUpdateOutput;
  };
}
