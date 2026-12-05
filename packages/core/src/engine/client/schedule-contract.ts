/**
 * The shared schedule contract: failures, request bodies, receipts, public
 * inputs and the action interface every page injects.
 *
 * These types are the vocabulary both the request builders and the action
 * implementations speak. Keeping them below those two modules means neither has
 * to import the entry point, so the module graph stays acyclic while the public
 * surface is still the one `schedule.ts` re-exports.
 */

import type { EngineClientError } from "./errors.js";
import type {
  ScheduleAddTaskType,
  ScheduleNextRun,
  SchedulePermissionTier,
  ScheduleRunPage,
  ScheduleTarget,
  ScheduleTargetBody,
  ScheduleTaskView,
} from "./schedule-codec.js";
import type { CommandResult } from "./types.js";

/* Failures ----------------------------------------------------------------- */

/**
 * Why an action produced no value.
 *
 * `not-found` is an engine answer for get/pause/resume/trigger; delete reports
 * `found` instead. `timeout` is never a trigger failure (see the header).
 */
export type ScheduleFailureCode =
  | "invalid-input"
  | "not-found"
  | "refused"
  | "unsupported"
  | "unavailable"
  | "timeout"
  | "malformed-reply";

/** One failed action: a branch key, one sentence, and the engine's words. */
export interface ScheduleFailure {
  readonly code: ScheduleFailureCode;
  /** A short English sentence for logs and fallback copy; never parsed. */
  readonly message: string;
  /** The engine's own text when one arrived, verbatim and untrusted. */
  readonly engineText: string | null;
  /** The transport classification behind this failure, when there was one. */
  readonly clientCode: EngineClientError["code"] | null;
}

/** Every action answers with this union. None of them rejects. */
export type ScheduleResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: ScheduleFailure };

export function failure(
  code: ScheduleFailureCode,
  message: string,
  clientCode: EngineClientError["code"] | null = null,
  engineText: string | null = null,
): ScheduleFailure {
  return { code, message, clientCode, engineText };
}

/** A refusal of a caller value; the value itself is never echoed. */
export function invalid<T>(message: string): ScheduleResult<T> {
  return { ok: false, error: failure("invalid-input", message) };
}

/** A reply this build could not read; no value is assumed. */
export function malformedReply<T>(part: string): ScheduleResult<T> {
  return {
    ok: false,
    error: failure("malformed-reply", `the engine reply could not be read (${part})`),
  };
}

/** Map one transport failure onto an action failure. Trigger does not use this. */
export function failureOf(error: EngineClientError): ScheduleFailure {
  switch (error.code) {
    case "REJECTED":
      return failure(
        "refused",
        "the engine refused the schedule command",
        error.code,
        error.engineText ?? null,
      );
    case "UNKNOWN_COMMAND":
      return failure(
        "unsupported",
        "the engine does not implement this schedule command; the build and the engine disagree about the protocol",
        error.code,
        error.engineText ?? null,
      );
    case "TIMEOUT":
      return failure(
        "timeout",
        "the schedule command timed out and its outcome is unknown",
        error.code,
        null,
      );
    case "NOT_CONNECTED":
    case "SEND_FAILED":
    case "AUTH_FAILED":
      return failure(
        "unavailable",
        "the schedule command could not be delivered",
        error.code,
        null,
      );
    case "MALFORMED_RESPONSE":
      return failure("malformed-reply", "the engine frame could not be read", error.code, null);
  }
}

/** Trim one required free-text value; an empty result is a refusal. */
export function requiredText(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/* Request bodies ----------------------------------------------------------- */

/** The actions this module builds requests for. Not wire ids. */
export type ScheduleAction =
  "list" | "get" | "add" | "update" | "runs" | "trigger" | "pause" | "resume" | "delete";

/** One list request; both filters are optional on the wire. */
export interface ScheduleListBody {
  readonly agent_id?: string;
  readonly conversation_id?: string;
}

/** One read-by-id request. */
export interface ScheduleGetBody {
  readonly task_id: string;
}

/** One create body, as the engine's cron-add handler reads it. */
export interface ScheduleAddBody {
  readonly agent_id: string;
  readonly conversation_id?: string;
  readonly name: string;
  readonly description: string;
  readonly cron: string;
  readonly timezone?: string;
  readonly recurring: boolean;
  readonly prompt: string;
  readonly scheduled_for?: string | null;
  readonly task_type?: ScheduleAddTaskType;
  readonly payload?: string;
  readonly target?: ScheduleTargetBody;
  readonly permission?: SchedulePermissionTier;
  readonly catch_up?: boolean;
  readonly timeout_minutes?: number;
  readonly wait_minutes?: number;
}

/** One partial update body; every field except the id is optional by design. */
export interface ScheduleUpdateBody {
  readonly task_id: string;
  readonly name?: string;
  readonly description?: string;
  readonly conversation_id?: string;
  readonly cron?: string;
  readonly timezone?: string;
  readonly recurring?: boolean;
  readonly prompt?: string;
  readonly scheduled_for?: string | null;
  readonly task_type?: ScheduleAddTaskType;
  readonly payload?: string;
  readonly target?: ScheduleTargetBody;
  readonly permission?: SchedulePermissionTier;
  readonly catch_up?: boolean;
  readonly timeout_minutes?: number;
  readonly wait_minutes?: number;
}

/** One run-history request. */
export interface ScheduleRunsBody {
  readonly task_id: string;
  readonly limit?: number;
  readonly offset?: number;
  readonly run_id?: string;
}

/** One body naming a task only. */
export interface ScheduleTaskIdBody {
  readonly task_id: string;
}

/** One resume body; an overdue one-off needs the new instant. */
export interface ScheduleResumeBody {
  readonly task_id: string;
  readonly scheduled_for?: string;
}

/** The body of one built request. */
export type ScheduleRequestBody =
  | ScheduleListBody
  | ScheduleGetBody
  | ScheduleAddBody
  | ScheduleUpdateBody
  | ScheduleRunsBody
  | ScheduleTaskIdBody
  | ScheduleResumeBody;

/** One command as this module hands it to a transport adapter. */
export interface ScheduleCommandRequest {
  readonly action: ScheduleAction;
  readonly body: ScheduleRequestBody;
  /** Optional per-request budget, forwarded when the action sets one. */
  readonly timeoutMs?: number;
}

/**
 * What this module needs from the transport layer: send one action, resolve its
 * answer. The adapter is where an action becomes a capability name or a wire
 * command; this module names neither. A port that throws is contained below and
 * reported as an undelivered command.
 */
export type ScheduleCommandPort = (request: ScheduleCommandRequest) => Promise<CommandResult>;

/* Readback and receipts ---------------------------------------------------- */

/**
 * The read that answers a task's next run after a write. `get` is preferred and
 * names the task; `list` is the fallback when a receipt did not carry the task.
 */
export type ScheduleReadback =
  | { readonly action: "get"; readonly taskId: string }
  | { readonly action: "list"; readonly agentId: string | null };

/** The answer to any write that cannot project the task's next run. */
export interface ScheduleWriteReceipt {
  /** The task the engine returned, or `null` when the receipt carried none. */
  readonly task: ScheduleTaskView | null;
  /** The engine's advisory sentence (the soft per-agent limit), or `null`. */
  readonly warning: string | null;
  /** Always `not-in-receipt`; the field exists so a caller cannot forget why. */
  readonly nextRunAt: ScheduleNextRun;
  /** The read that answers when the task runs next. */
  readonly readback: ScheduleReadback;
}

/** The answer to a delete: `found` is the distinction, and both are answers. */
export interface ScheduleDeleteReceipt {
  readonly found: boolean;
}

/**
 * What a trigger produced. `started` requires the engine's correlated
 * acknowledgement (`success` with the task found); every ambiguous transport
 * outcome is `unknown`, because the run may have started after the client
 * stopped hearing an answer. `unknown` never asks for a retry; the run history
 * settles it.
 */
export interface ScheduleTriggerReceipt {
  readonly state: "started" | "unknown";
  readonly task: ScheduleTaskView | null;
  /** Why the state is unknown; `null` for `started`. */
  readonly cause: EngineClientError["code"] | "malformed-reply" | null;
  readonly nextRunAt: ScheduleNextRun;
  /** `get` when started; `runs` when unknown, because only the log settles it. */
  readonly readback: ScheduleReadback | { readonly action: "runs"; readonly taskId: string };
  readonly guidance: "read-run-log" | null;
}

/* Inputs a page passes ----------------------------------------------------- */

/** Which tasks to list; both filters are optional. */
export interface ScheduleListInput {
  readonly agentId?: string;
  readonly conversationId?: string;
}

/** Everything a create needs; the syntax module fills this from flags. */
export interface ScheduleAddInput {
  readonly agentId: string;
  readonly name: string;
  readonly description: string;
  readonly cron: string;
  readonly recurring: boolean;
  readonly prompt: string;
  readonly type?: ScheduleAddTaskType;
  readonly payload?: string;
  readonly conversationId?: string;
  readonly target?: ScheduleTarget;
  readonly permission?: SchedulePermissionTier;
  readonly catchUp?: boolean;
  readonly timeoutMinutes?: number;
  readonly waitMinutes?: number;
  readonly timezone?: string;
  readonly scheduledFor?: string | null;
}

/** A partial update; only the named fields are sent. */
export interface ScheduleUpdateInput {
  readonly taskId: string;
  readonly name?: string;
  readonly description?: string;
  readonly conversationId?: string;
  readonly cron?: string;
  readonly timezone?: string;
  readonly recurring?: boolean;
  readonly prompt?: string;
  readonly scheduledFor?: string | null;
  readonly type?: ScheduleAddTaskType;
  readonly payload?: string;
  readonly target?: ScheduleTarget;
  readonly permission?: SchedulePermissionTier;
  readonly catchUp?: boolean;
  readonly timeoutMinutes?: number;
  readonly waitMinutes?: number;
}

/** One run-history read. */
export interface ScheduleRunsInput {
  readonly taskId: string;
  /** Page size; the engine accepts `1..200` and defaults to 50. */
  readonly limit?: number;
  /** Zero-based entry offset. */
  readonly offset?: number;
  /** Keep only entries of one run id. */
  readonly runId?: string;
}

/** The actions a page injects once, bound to one transport port. */
export interface ScheduleActions {
  readonly list: (
    input?: ScheduleListInput,
  ) => Promise<ScheduleResult<readonly ScheduleTaskView[]>>;
  readonly get: (taskId: string) => Promise<ScheduleResult<ScheduleTaskView>>;
  readonly add: (input: ScheduleAddInput) => Promise<ScheduleResult<ScheduleWriteReceipt>>;
  readonly update: (input: ScheduleUpdateInput) => Promise<ScheduleResult<ScheduleWriteReceipt>>;
  readonly runs: (input: ScheduleRunsInput) => Promise<ScheduleResult<ScheduleRunPage>>;
  readonly trigger: (taskId: string) => Promise<ScheduleResult<ScheduleTriggerReceipt>>;
  readonly pause: (taskId: string) => Promise<ScheduleResult<ScheduleWriteReceipt>>;
  readonly resume: (
    taskId: string,
    scheduledFor?: string,
  ) => Promise<ScheduleResult<ScheduleWriteReceipt>>;
  readonly delete: (taskId: string) => Promise<ScheduleResult<ScheduleDeleteReceipt>>;
}
