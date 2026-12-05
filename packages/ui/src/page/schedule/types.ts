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
export type SchedulePageOperation = "trigger" | "pause" | "resume" | "delete";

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
  /** Show the run records for one task; settles an `unknown` trigger. */
  readonly openRunLog?: (taskId: string) => void;
}
