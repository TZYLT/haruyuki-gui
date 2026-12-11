/**
 * The schedule page's contract: what it is handed, what it may ask the host to
 * do, and what it answers back.
 *
 * ## Why the page owns a view model instead of importing the engine's
 *
 * The shared page must run in both shells, and neither shell may be the source of
 * the wording or the state machine. The engine client already decodes a schedule
 * reply into a rich record (`next_run_at` projected at read time, a `found` flag
 * on delete, a trigger receipt whose transport failures are `unknown` rather than
 * errors). This module restates exactly the part of that record the page draws,
 * so a host narrows its engine view into it and the page never depends on a
 * package barrel that may not exist yet.
 *
 * The restated shapes are deliberately structural twins: same field names, same
 * unions, same meaning. A record that satisfies the engine's schedule view
 * satisfies {@link SchedulePageTask} without a mapping function, and the one
 * place a host has to adapt is the trigger answer (it carries a run id, which the
 * engine receipt does not).
 *
 * ## What the page does not do
 *
 * It sends nothing and opens no socket: every read and every write arrives as an
 * injected action, and every sentence arrives through an injected translator.
 * That is what lets the component tests drive the whole state machine with plain
 * functions and a fake catalogue.
 */

/** A task kind a schedule record may carry. `dream` is engine-owned. */
export type SchedulePageTaskType = "prompt" | "command" | "dream";

/** The permission tiers a scheduled run may use. */
export type SchedulePagePermission = "standard" | "acceptEdits" | "unrestricted";

/** One task lifecycle state, as the engine reports it. */
export type SchedulePageStatus = "active" | "paused" | "fired" | "missed" | "cancelled";

/** Why a paused task is paused; `auto_failures` is the engine's own decision. */
export type SchedulePagePauseReason = "manual" | "auto_failures";

/** Where a scheduled run goes. */
export type SchedulePageTarget =
  | { readonly kind: "new"; readonly hidden: boolean }
  | { readonly kind: "existing"; readonly conversationId: string };

/**
 * The engine's read-time answer to "when does this run next".
 *
 * `derived` is a value the engine projected while answering a list or a get;
 * `at: null` means the task has no wake (not active, or a kind no signal source
 * owns), not "now". `not-in-receipt` means the page holds no derivation: a write
 * receipt never carries one, so the page must say unknown rather than guess.
 */
export type SchedulePageNextRun =
  | { readonly state: "derived"; readonly at: string | null; readonly readVia: "list" | "get" }
  | { readonly state: "not-in-receipt" };

/**
 * One task, as far as the page is concerned.
 *
 * The fields are the list's columns and nothing more. A host may pass the
 * engine's own decoded record: it carries these fields with these types, and
 * extra fields are simply not drawn here.
 */
export interface SchedulePageTask {
  /** Stable engine id; the row key and the target of every action. */
  readonly id: string;
  /** The task's name, engine text, untrusted and rendered as text. */
  readonly name: string;
  /** The cron or one-off expression exactly as the engine reported it. */
  readonly cron: string;
  /** The IANA zone the expression is read in. */
  readonly timezone: string;
  /** The task kind, or `null` when an older record did not report one. */
  readonly type: SchedulePageTaskType | null;
  /** The destination of a run, or `null` when the record did not report one. */
  readonly target: SchedulePageTarget | null;
  /** The permission tier the run uses, or `null` when unreported. */
  readonly permission: SchedulePagePermission | null;
  /** The lifecycle state the engine reported. */
  readonly status: SchedulePageStatus;
  /** The reason the engine paused it, when `status` is `paused`. */
  readonly pausedReason: SchedulePagePauseReason | null;
  /** When the engine says it runs next, or why it cannot say. */
  readonly nextRun: SchedulePageNextRun;
  /**
   * The last finished run the engine recorded, or `null` when the record carried
   * no run at all.
   *
   * A host that forwards the engine's decoded record fills this from the four
   * projection fields the read carries (`last_run_at`, the authoritative
   * terminal outcome, its reason, its error and `failed_count`); the row draws
   * one of the four states {@link SchedulePageLastRunState} names.
   */
  readonly lastRun: SchedulePageLastRun | null;
  /**
   * The editable current values, or `null` when the host did not narrow them.
   *
   * The row never draws these; the edit form prefills from them so an edit sends
   * only what the reader changed. A host that passes `null` still gets a working
   * edit form: its fields then start blank and a blank field is left alone.
   */
  readonly edit: SchedulePageEditView | null;
}

/**
 * The last finished run, as an engine read projected it.
 *
 * Two outcome spellings travel beside each other and both are kept: `outcome` is
 * the authoritative terminal outcome the engine records beside the legacy enum,
 * and `legacyOutcome` is the older `last_run_outcome` text, which cannot express
 * `success`, `timeout` or `cancelled` and therefore records nothing for the
 * first. Neither is parsed; {@link scheduleLastRunStateOf} is the one place that
 * classifies them.
 */
export interface SchedulePageLastRun {
  /** When the run finished, as the engine recorded it. */
  readonly at: string | null;
  /** The authoritative terminal outcome, when the record carries one. */
  readonly outcome: SchedulePageRunOutcome | null;
  /** The legacy `last_run_outcome` text, verbatim; `null` when it wrote none. */
  readonly legacyOutcome: string | null;
  /** The engine's own reason for the outcome, verbatim. */
  readonly reason: string | null;
  /** The engine's own failure sentence, verbatim; shown when the run failed. */
  readonly error: string | null;
  /** How many consecutive failed runs the engine counted on the task. */
  readonly failedCount: number;
}

/**
 * The four ways a row states a task's last result.
 *
 * `none` covers "no run recorded" and every outcome the four words cannot name
 * (a cancelled run produced no result); the engine's own reason is drawn beside
 * it, so the state is never a claim that nothing was recorded.
 */
export type SchedulePageLastRunState = "success" | "failed" | "skipped" | "none";

/**
 * The current values an edit may start from.
 *
 * These are fields the engine read reports and the row does not draw; carrying
 * them lets the edit form show what the task holds now instead of asking the
 * reader to retype it. A member the record did not report is `null`, which the
 * form treats as "this host cannot tell"; `recurring` is the one member the
 * engine always reports, so it is never `null`.
 */
export interface SchedulePageEditView {
  /** The stored description, which may be empty text. */
  readonly description: string;
  /** The conversation the runs belong to, when the record reports one. */
  readonly conversationId: string | null;
  /** Whether the task repeats. */
  readonly recurring: boolean;
  /** The prompt a `prompt` task runs, when the record reports one. */
  readonly prompt: string | null;
  /** The command a `command` task runs, when the record reports one. */
  readonly payload: string | null;
  /** Whether a missed run is caught up, when the record reports it. */
  readonly catchUp: boolean | null;
  /** The run's timeout in whole minutes, when reported. */
  readonly timeoutMinutes: number | null;
  /** How long a run waits before starting, in whole minutes, when reported. */
  readonly waitMinutes: number | null;
}

/* Failures ----------------------------------------------------------------- */

/**
 * Why an action produced no value.
 *
 * The codes are the engine client's branch keys, restated so the page can pick a
 * sentence without importing a package. `engineText` is the engine's own words
 * when one arrived: it is shown verbatim and is never parsed.
 */
export type SchedulePageFailureCode =
  | "invalid-input"
  | "not-found"
  | "refused"
  | "unsupported"
  | "unavailable"
  | "timeout"
  | "malformed-reply";

/** One failed action. */
export interface SchedulePageFailure {
  /** The branch key; the page chooses a summary sentence from it. */
  readonly code: SchedulePageFailureCode;
  /** A short English sentence from the action layer; a fallback, not copy. */
  readonly message: string;
  /** The engine's own text when one arrived, verbatim and untrusted. */
  readonly engineText: string | null;
}

/** Every action answers with this union. Nothing rejects. */
export type SchedulePageResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: SchedulePageFailure };

/* Write answers ------------------------------------------------------------ */

/**
 * The read that answers a task's next run after a write.
 *
 * A write receipt cannot project it, so the page follows this pointer. Only a
 * list or a get may carry a value, which is why the page keeps the receipt's
 * `nextRun`-less task and re-reads.
 */
export type SchedulePageReadback =
  | { readonly action: "get"; readonly taskId: string }
  | { readonly action: "list"; readonly agentId: string | null };

/** The answer to a write that cannot project the next run itself. */
export interface SchedulePageWriteReceipt {
  /** The task the engine returned with the write, or `null` when it carried none. */
  readonly task: SchedulePageTask | null;
  /** The engine's advisory sentence (the soft per-agent limit), or `null`. */
  readonly warning: string | null;
  /** The read that answers when the task runs next now. */
  readonly readback: SchedulePageReadback;
}

/** The answer to a delete: `found` distinguishes "deleted" from "was not there". */
export interface SchedulePageDeleteReceipt {
  /** Whether the engine still had the task when the delete arrived. */
  readonly found: boolean;
}

/**
 * What a trigger produced.
 *
 * `started` is the hosted engine's correlated acknowledgement. The page shows
 * "started" only for it, and only then may it name the run id the host attached.
 * `unknown` is not a failure and never asks for a retry: a repeated trigger is a
 * second run, so the page points at the run records instead.
 */
export type SchedulePageTriggerOutcome =
  | { readonly state: "started"; readonly runId: string | null }
  | { readonly state: "unknown"; readonly cause: string | null };

/** The write the page currently has in flight for one task. */
export type SchedulePageOperation = "trigger" | "pause" | "resume" | "delete" | "update";

/* Run history -------------------------------------------------------------- */

/** The terminal outcome the engine records beside a legacy run outcome. */
export type SchedulePageRunOutcome = "success" | "failed" | "skipped" | "timeout" | "cancelled";

/**
 * One run-log entry, as far as the page draws it.
 *
 * `status` is the engine's finish classification, `outcome` its older enum and
 * `runOutcome` the authoritative terminal outcome; any of the three may be
 * absent on an older entry, which the page draws as "outcome unknown" rather
 * than assuming the run succeeded. `reason` and `error` are the engine's own
 * sentences and are shown verbatim.
 */
export interface SchedulePageRunEntry {
  /** Epoch milliseconds of the terminal record. */
  readonly ts: number;
  readonly status: "ok" | "error" | "skipped" | null;
  readonly outcome: "queued" | "missed" | "failed" | "skipped" | null;
  readonly runOutcome: SchedulePageRunOutcome | null;
  readonly reason: string | null;
  readonly error: string | null;
  readonly summary: string | null;
  /** The engine's correlated run id, when the record carries one. */
  readonly runId: string | null;
  readonly durationMs: number | null;
  /** Which host ran it, when the entry says. */
  readonly host: "long-lived" | "short-lived" | null;
  /**
   * The conversation this run wrote into, as the engine recorded it.
   *
   * `null` means the record names none, which an older entry may not: the page
   * then draws no "open that run" control rather than guessing a destination.
   */
  readonly conversationId: string | null;
  /**
   * The agent that owns {@link conversationId}.
   *
   * Carried beside the conversation because a hidden transcript is read per
   * agent: the id alone cannot tell two agents' records apart.
   */
  readonly agentId: string | null;
  /** The queue item the run was dispatched for, when the record carries one. */
  readonly queueItemId: string | null;
}

/**
 * One page of a task's run history.
 *
 * The paging fields are the engine's own: a page drawn without `hasMore` would
 * claim the log ended, so the page draws "older runs" from `nextOffset` only.
 */
export interface SchedulePageRunPage {
  readonly entries: readonly SchedulePageRunEntry[];
  readonly total: number;
  readonly offset: number;
  readonly limit: number;
  readonly hasMore: boolean;
  readonly nextOffset: number | null;
}

/** Which page of a run history to read. Both members are optional. */
export interface SchedulePageRunQuery {
  /** Page size, `1..200`; absent means the engine's own default. */
  readonly limit?: number;
  /** Zero-based entry offset. */
  readonly offset?: number;
}

/**
 * One request to open a recorded run's transcript.
 *
 * The conversation and its agent travel together because the engine hides some
 * records behind an agent-scoped read, and the run id travels beside them so a
 * host can name the run it is opening when it has to report a miss.
 */
export interface SchedulePageRunOpenRequest {
  /** The conversation the run wrote into. */
  readonly conversationId: string;
  /** The agent that owns it, when the record stated one. */
  readonly agentId: string | null;
  /** The engine's run id, when the record carries one. */
  readonly runId: string | null;
}

/**
 * What opening one run's transcript produced.
 *
 * A hidden record opens read-only; a normal conversation opens as a
 * conversation. Neither case invents a destination: a run whose record is gone
 * is a failure, and the host's sentence says which one it found.
 */
export type SchedulePageRunOpenOutcome = {
  readonly state: "opened";
  /** Whether the transcript is read-only (a hidden record) or a conversation. */
  readonly readOnly: boolean;
};

/* Create ------------------------------------------------------------------- */

/**
 * One refusal of a typed create line.
 *
 * The grammar in the engine client reports what was wrong, which flag and which
 * required groups are still missing, and the page draws that verbatim: the flags
 * are the engine's vocabulary, and a page that restated them would be a second
 * grammar. `code` is a branch key, `message` an English fallback.
 */
export interface SchedulePageCreateIssue {
  readonly code: string;
  readonly message: string;
  /** The offending flag spelling, when the refusal names one. */
  readonly flag: string | null;
  /** The required groups still missing; empty unless the refusal is about them. */
  readonly missing: readonly string[];
}

/**
 * What submitting one typed create line produced.
 *
 * `invalid` is not a failure: the line was never sent, so the page keeps the
 * reader's draft and draws the issues. `created` carries the write receipt so the
 * page can follow its read-back pointer rather than guessing the new task's id.
 */
export type SchedulePageCreateAnswer =
  | {
      readonly state: "created";
      readonly receipt: SchedulePageWriteReceipt;
      /** The name the engine stored, when the receipt carried the task. */
      readonly name: string | null;
    }
  | { readonly state: "invalid"; readonly issues: readonly SchedulePageCreateIssue[] }
  | { readonly state: "failed"; readonly failure: SchedulePageFailure };

/* Update ------------------------------------------------------------------- */

/**
 * One partial edit of an existing task.
 *
 * The shape is the engine's update input restated in the page's vocabulary: only
 * the fields the reader changed are named, and every absent member means "leave
 * this as the engine has it". An edit that names only `taskId` is refused by the
 * action layer, because it would be a write that changes nothing.
 *
 * `type` omits `dream`: a dream task is engine-owned, and an edit may only choose
 * one of the kinds a reader creates. `scheduledFor: null` is the explicit
 * "clear the instant" spelling for a one-off task, while an absent member means
 * the engine keeps whatever instant the task already has.
 */
export interface SchedulePageUpdateInput {
  /** The task being edited; required, because an edit changes one task. */
  readonly taskId: string;
  /** The new name, when it changed. */
  readonly name?: string;
  /** The new description, when it changed; empty text is a legal description. */
  readonly description?: string;
  /** The conversation the runs belong to, when it changed. */
  readonly conversationId?: string;
  /** The new cron or one-off expression, when it changed. */
  readonly cron?: string;
  /** The IANA zone the expression is read in, when it changed. */
  readonly timezone?: string;
  /** Whether the task repeats, when that changed. */
  readonly recurring?: boolean;
  /** The prompt a `prompt` task runs, when it changed. */
  readonly prompt?: string;
  /** The one-off instant, or `null` to clear it. */
  readonly scheduledFor?: string | null;
  /** The task kind, when it changed; `dream` is never editable here. */
  readonly type?: "prompt" | "command";
  /** The command a `command` task runs, when it changed. */
  readonly payload?: string;
  /** Where a run goes, when it changed. */
  readonly target?: SchedulePageTarget;
  /** The permission tier the run uses, when it changed. */
  readonly permission?: SchedulePagePermission;
  /** Whether a missed run is caught up, when that changed. */
  readonly catchUp?: boolean;
  /** The run's timeout in whole minutes, when it changed. */
  readonly timeoutMinutes?: number;
  /** How long a run waits before starting, in whole minutes. */
  readonly waitMinutes?: number;
}

/* Actions a host injects -------------------------------------------------- */

/** Which tasks to read; both filters are optional. */
export interface SchedulePageReadInput {
  /** Restrict the listing to one agent. */
  readonly agentId?: string;
  /** Restrict the listing to one conversation. */
  readonly conversationId?: string;
}

/**
 * The port the host injects, bound to whatever transport that shell owns.
 *
 * `list` is required because it is the page's only source of tasks. The write
 * actions are optional on purpose: a shell that has not wired one passes
 * nothing, and the page must then show a disabled control with an explanation
 * rather than a button that lies about being clickable.
 *
 * `trigger` is the one action whose answer the host adapts, because a run id is
 * a host fact: the engine receipt says the run started, the host knows which run
 * that is.
 */
export interface SchedulePageActions {
  /** Read the tasks this page lists. */
  readonly list: (
    input?: SchedulePageReadInput,
  ) => Promise<SchedulePageResult<readonly SchedulePageTask[]>>;
  /** Read one task back after a write, when the write carried no task. */
  readonly get?: (taskId: string) => Promise<SchedulePageResult<SchedulePageTask>>;
  /** Start one run now. */
  readonly trigger?: (taskId: string) => Promise<SchedulePageResult<SchedulePageTriggerOutcome>>;
  /** Pause one task. */
  readonly pause?: (taskId: string) => Promise<SchedulePageResult<SchedulePageWriteReceipt>>;
  /** Resume one task. */
  readonly resume?: (taskId: string) => Promise<SchedulePageResult<SchedulePageWriteReceipt>>;
  /** Delete one task. */
  readonly delete?: (taskId: string) => Promise<SchedulePageResult<SchedulePageDeleteReceipt>>;
  /**
   * Read one page of a task's run history.
   *
   * Absent means this shell has no run-log read; the page then draws its
   * run-records entry only when the host wired `openRunLog`, instead of a panel
   * that would show an empty log as if the task never ran.
   */
  readonly runs?: (
    taskId: string,
    query?: SchedulePageRunQuery,
  ) => Promise<SchedulePageResult<SchedulePageRunPage>>;
  /**
   * Create one task from a typed `/schedule add` line.
   *
   * The line is parsed and validated by the engine client's one flag grammar on
   * the host side, before anything is written; the page never re-states the flag
   * set. Absent means this shell has no create surface.
   */
  readonly create?: (line: string) => Promise<SchedulePageCreateAnswer>;
  /**
   * Edit one existing task.
   *
   * The host validates the input before anything is written, sends only the
   * fields the edit names, and follows the write with the read its receipt points
   * at: a write receipt cannot project the task's next run, so a caller that
   * needs it reads the task back rather than assuming a value. Absent means this
   * shell has no edit surface.
   */
  readonly update?: (
    input: SchedulePageUpdateInput,
  ) => Promise<SchedulePageResult<SchedulePageWriteReceipt>>;
  /** Show the run records for one task; settles an `unknown` trigger. */
  readonly openRunLog?: (taskId: string) => void;
  /**
   * Open the transcript of one recorded run.
   *
   * The host decides what the destination is: a normal conversation opens as a
   * conversation, a hidden record opens in the read-only reader, and a record the
   * engine no longer has answers a failure whose own sentence says so. Absent
   * means this shell has no transcript to open, and the panel then draws no
   * control rather than one that would do nothing.
   */
  readonly openRun?: (
    request: SchedulePageRunOpenRequest,
  ) => Promise<SchedulePageResult<SchedulePageRunOpenOutcome>>;
}
