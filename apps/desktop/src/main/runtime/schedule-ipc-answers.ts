/**
 * The scheduled-task route's operations: the action port, the payload decoders,
 * the ownership pre-read, and one runner per operation.
 *
 * Kept apart from the route module so the route itself stays a thin piece of
 * wiring -- channel, claim verification, late-answer re-checking -- while the
 * work each operation does is readable in one place. The failure vocabulary and
 * its classifiers live in `schedule-ipc-failures.ts`; the request decoder and
 * the claim verification stay with the route.
 *
 * A create arrives as a typed `/schedule add` line and is parsed here by the
 * engine client's one flag grammar, then added through the same action a
 * structured add uses. That is why a refusal can name the flag and the missing
 * groups without anything reaching the engine: the grammar runs before the write.
 *
 * ## Why ownership is read before an item-addressed write
 *
 * None of the `cron_*` wires carries a runtime scope object. Only `cron_add`,
 * `cron_list` and `cron_delete_all` name an agent at all; the remaining
 * operations address a task by id and let the engine resolve its owner. The
 * runners below therefore read the task through the same verified claim before
 * a trigger, pause, resume, update, delete or run-history read leaves, and
 * refuse one the verified agent does not own. Delete is the asymmetry: its
 * receipt carries `found`, not a task, so an absent task is answered
 * `found: false` without a send, which is the only way a guessed id cannot
 * remove another agent's task.
 *
 * ## What a trigger is not
 *
 * A trigger's transport failure is not a failure: a timeout, a dropped link or
 * an unreadable reply cannot say whether the run started, so the data plane
 * answers `state: "unknown"` and the run log settles it. The receipt is
 * forwarded untouched; no run id is ever invented here, and nothing retries.
 */

import type { ScheduleAddDraft, ScheduleActions, ScheduleTaskView } from "@haruyuki/core";
import { parseScheduleAdd } from "@haruyuki/core";

import {
  CLAIM_MISMATCH_TEXT,
  FOREIGN_LISTING_TEXT,
  FOREIGN_TASK_TEXT,
  NOT_FOUND_TEXT,
  OPERATION_FAILED_TEXT,
  PREREAD_FAILED_TEXT,
  mapFailure,
  refusal,
  type ScheduleActionFailure,
  type ScheduleIpcFailureReply,
} from "./schedule-ipc-failures.js";

/** Longest agent id, conversation id, claim token or task id this route accepts. */
const MAX_ID_CHARS = 512;

/** Longest free-text value a create or update body may carry. */
const MAX_TEXT_CHARS = 8192;

/** @param value any value @returns whether it is a plain record */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A non-blank, length-bounded string, or `null`.
 *
 * The value is returned as sent: trimming an id here would change what the
 * caller asked for. Whitespace-only counts as absent.
 *
 * @param value the value to read
 * @param max the length ceiling, inclusive
 * @returns the string, or `null`
 */
function textOf(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim() !== "" && value.length <= max ? value : null;
}

export const SCHEDULE_OPERATIONS = [
  "list",
  "get",
  "runs",
  "add",
  "update",
  "create",
  "trigger",
  "pause",
  "resume",
  "delete",
  "deleteAll",
] as const;

/** One operation from {@link SCHEDULE_OPERATIONS}. */
export type ScheduleOperation = (typeof SCHEDULE_OPERATIONS)[number];
/* ------------------------------------------------------------------------- */
/* What the page states                                                      */
/* ------------------------------------------------------------------------- */

/** The claim a pane presents: the token and the pair it was issued for. */
export interface ScheduleClaim {
  /** The opaque value the pane's own bind returned. */
  readonly token: string;
  readonly agentId: string;
  readonly conversationId: string;
}

/** The members every operation carries. */
interface ScheduleRequestBase {
  readonly claim: ScheduleClaim;
}

/** One decoded request, per operation. */
export type ScheduleIpcRequest = ScheduleRequestBase &
  (
    | { readonly operation: "list"; readonly conversationId?: string }
    | {
        readonly operation: "get" | "trigger" | "pause" | "resume" | "delete";
        readonly taskId: string;
      }
    | {
        readonly operation: "runs";
        readonly taskId: string;
        readonly limit?: number;
        readonly offset?: number;
        readonly runId?: string;
      }
    | { readonly operation: "deleteAll" }
    | { readonly operation: "add" | "update"; readonly body: Readonly<Record<string, unknown>> }
    | { readonly operation: "create"; readonly line: string }
  );

/** The pair a presented claim verified to. */
export type ScheduleBinding = { readonly agentId: string; readonly conversationId: string };

/** One answer: the reading for the operation that was asked, or a refusal. */
export type ScheduleIpcReply =
  | {
      readonly ok: true;
      readonly operation: ScheduleOperation;
      readonly reading: Readonly<Record<string, unknown>>;
    }
  | ScheduleIpcFailureReply;
/* ------------------------------------------------------------------------- */
/* What the route drives                                                     */
/* ------------------------------------------------------------------------- */

/** What one action call settled to: the value, or the classified failure. */
export type ScheduleActionOutcome<Value> =
  | { readonly ok: true; readonly value: Value }
  | { readonly ok: false; readonly error: ScheduleActionFailure };

/** One cleared store: the agent whose tasks were removed, and how many. */
export interface ScheduleDeleteAllReading {
  readonly agentId: string;
  readonly deleted: number;
}

/**
 * The action port this route drives.
 *
 * The nine reads and writes are the shared schedule action's own functions,
 * taken by their signatures so a drift between the data plane and this route is
 * a type error at the composition site. `deleteAll` has no action in the shared
 * module yet; the wiring issues it against the same verified agent and returns
 * the cleared count here.
 */
export interface ScheduleActionPorts {
  readonly list: ScheduleActions["list"];
  readonly get: ScheduleActions["get"];
  readonly runs: ScheduleActions["runs"];
  readonly add: ScheduleActions["add"];
  readonly update: ScheduleActions["update"];
  readonly trigger: ScheduleActions["trigger"];
  readonly pause: ScheduleActions["pause"];
  readonly resume: ScheduleActions["resume"];
  readonly delete: ScheduleActions["delete"];
  readonly deleteAll: (agentId: string) => Promise<ScheduleActionOutcome<ScheduleDeleteAllReading>>;
}

/* ------------------------------------------------------------------------- */
/* Decoding a create or update body                                          */
/* ------------------------------------------------------------------------- */

/** The create input the shared action accepts, taken by its signature. */
type ScheduleAddActionInput = Parameters<ScheduleActions["add"]>[0];

/** The update input the shared action accepts, taken by its signature. */
type ScheduleUpdateActionInput = Parameters<ScheduleActions["update"]>[0];

/** The task kinds the engine's one-step form accepts. */
const TASK_TYPES = ["prompt", "command"] as const;

/** The permission tiers a run may inherit. */
const PERMISSIONS = ["standard", "acceptEdits", "unrestricted"] as const;

/**
 * Read one optional string member.
 *
 * @param raw the body
 * @param key the member's spelling
 * @returns the value, `undefined` when absent, or `null` when unusable
 */
function optionalText(raw: Record<string, unknown>, key: string): string | null | undefined {
  const value = raw[key];

  if (value === undefined) return undefined;

  return typeof value === "string" && value.length <= MAX_TEXT_CHARS ? value : null;
}

/**
 * Read one optional boolean member.
 *
 * @param raw the body
 * @param key the member's spelling
 * @returns the value, `undefined` when absent, or `null` when unusable
 */
function optionalBoolean(raw: Record<string, unknown>, key: string): boolean | null | undefined {
  const value = raw[key];

  if (value === undefined) return undefined;

  return typeof value === "boolean" ? value : null;
}

/**
 * Read one optional non-negative whole-number member.
 *
 * @param raw the body
 * @param key the member's spelling
 * @returns the value, `undefined` when absent, or `null` when unusable
 */
function optionalMinutes(raw: Record<string, unknown>, key: string): number | null | undefined {
  const value = raw[key];

  if (value === undefined) return undefined;

  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/**
 * Read one optional destination.
 *
 * The two shapes are forwarded in the data plane's own vocabulary: `new` keeps
 * the visibility flag, `existing` names the conversation it targets.
 *
 * @param value the body's `target` member
 * @returns the target, `undefined` when absent, or `null` when unusable
 */
function readTarget(
  value: unknown,
):
  | { readonly kind: "new"; readonly hidden: boolean }
  | { readonly kind: "existing"; readonly conversationId: string }
  | null
  | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) return null;

  if (value["kind"] === "new") {
    return typeof value["hidden"] === "boolean" ? { kind: "new", hidden: value["hidden"] } : null;
  }

  if (value["kind"] === "existing") {
    const conversationId = textOf(value["conversationId"], MAX_ID_CHARS);

    return conversationId === null ? null : { kind: "existing", conversationId };
  }

  return null;
}

/**
 * Read one optional permission tier.
 *
 * @param value the body's `permission` member
 * @returns the tier, `undefined` when absent, or `null` when not one
 */
function readPermissionValue(
  value: unknown,
): "standard" | "acceptEdits" | "unrestricted" | null | undefined {
  if (value === undefined) return undefined;

  return (PERMISSIONS as readonly unknown[]).includes(value)
    ? (value as "standard" | "acceptEdits" | "unrestricted")
    : null;
}

/**
 * Read one optional task kind.
 *
 * @param value the body's `type` member
 * @returns the kind, `undefined` when absent, or `null` when unusable
 */
function readTaskType(value: unknown): "prompt" | "command" | null | undefined {
  if (value === undefined) return undefined;

  return (TASK_TYPES as readonly unknown[]).includes(value)
    ? (value as "prompt" | "command")
    : null;
}

/**
 * Read the optional `scheduledFor` member, which may be an explicit `null`.
 *
 * `null` and "absent" are different requests: the first clears the instant an
 * overdue one-off was pinned to, the second leaves whatever the engine holds.
 *
 * @param value the body's `scheduledFor` member
 * @returns the read member, or `null` when it is neither text nor a clear
 */
function readScheduledFor(
  value: unknown,
): { readonly ok: true; readonly value: string | null | undefined } | null {
  if (value === undefined) return { ok: true, value: undefined };
  if (value === null) return { ok: true, value: null };

  return typeof value === "string" && value.length <= MAX_TEXT_CHARS ? { ok: true, value } : null;
}

/**
 * Decode one create body into the input the shared action accepts.
 *
 * The required text fields are forwarded as sent: the action owns the emptiness,
 * cron and target rules and answers a violation with a sentence the page can
 * show. What is enforced here is type: a number where a boolean belongs, or a
 * record where an id belongs, would otherwise reach the request builder as a
 * value of the wrong shape and be forwarded to the engine as such.
 *
 * @param body the decoded payload's `body`
 * @param agentId the verified claim's agent
 * @returns the create input, or `null` when a member is unusable
 */
export function readScheduleAddInput(
  body: Readonly<Record<string, unknown>>,
  agentId: string,
): ScheduleAddActionInput | null {
  const raw = body as Record<string, unknown>;

  const name = optionalText(raw, "name");
  const description = optionalText(raw, "description");
  const cron = optionalText(raw, "cron");
  const prompt = optionalText(raw, "prompt");
  const timezone = optionalText(raw, "timezone");
  const conversationId = optionalText(raw, "conversationId");
  const payload = optionalText(raw, "payload");
  const scheduledFor = readScheduledFor(raw["scheduledFor"]);
  const recurring = optionalBoolean(raw, "recurring");
  const catchUp = optionalBoolean(raw, "catchUp");
  const timeoutMinutes = optionalMinutes(raw, "timeoutMinutes");
  const waitMinutes = optionalMinutes(raw, "waitMinutes");
  const permission = readPermissionValue(raw["permission"]);
  const type = readTaskType(raw["type"]);
  const target = readTarget(raw["target"]);

  if (
    scheduledFor === null ||
    name === undefined ||
    name === null ||
    description === undefined ||
    description === null ||
    cron === undefined ||
    cron === null ||
    prompt === undefined ||
    prompt === null ||
    timezone === null ||
    conversationId === null ||
    payload === null ||
    recurring === undefined ||
    recurring === null ||
    catchUp === null ||
    timeoutMinutes === null ||
    waitMinutes === null ||
    permission === null ||
    type === null ||
    target === null
  ) {
    return null;
  }

  return {
    agentId,
    name,
    description,
    cron,
    recurring,
    prompt,
    ...(timezone === undefined ? {} : { timezone }),
    ...(conversationId === undefined ? {} : { conversationId }),
    ...(payload === undefined ? {} : { payload }),
    ...(scheduledFor.value === undefined ? {} : { scheduledFor: scheduledFor.value }),
    ...(catchUp === undefined ? {} : { catchUp }),
    ...(timeoutMinutes === undefined ? {} : { timeoutMinutes }),
    ...(waitMinutes === undefined ? {} : { waitMinutes }),
    ...(permission === undefined ? {} : { permission }),
    ...(type === undefined ? {} : { type }),
    ...(target === undefined ? {} : { target }),
  };
}

/**
 * Decode one partial update body into the input the shared action accepts.
 *
 * Every member but `taskId` is optional and forwarded only when the caller named
 * it, so an update never overwrites a field the editor did not touch. The action
 * re-validates the values it sends; this decoder only keeps the shapes apart.
 *
 * @param body the decoded payload's `body`
 * @returns the update input, or `null` when a member is unusable
 */
export function readScheduleUpdateInput(
  body: Readonly<Record<string, unknown>>,
): ScheduleUpdateActionInput | null {
  const raw = body as Record<string, unknown>;

  const taskId = textOf(raw["taskId"], MAX_ID_CHARS);
  const name = optionalText(raw, "name");
  const description = optionalText(raw, "description");
  const conversationId = optionalText(raw, "conversationId");
  const cron = optionalText(raw, "cron");
  const timezone = optionalText(raw, "timezone");
  const prompt = optionalText(raw, "prompt");
  const payload = optionalText(raw, "payload");
  const scheduledFor = readScheduledFor(raw["scheduledFor"]);
  const recurring = optionalBoolean(raw, "recurring");
  const catchUp = optionalBoolean(raw, "catchUp");
  const timeoutMinutes = optionalMinutes(raw, "timeoutMinutes");
  const waitMinutes = optionalMinutes(raw, "waitMinutes");
  const permission = readPermissionValue(raw["permission"]);
  const type = readTaskType(raw["type"]);
  const target = readTarget(raw["target"]);

  if (
    taskId === null ||
    name === null ||
    description === null ||
    conversationId === null ||
    cron === null ||
    timezone === null ||
    prompt === null ||
    payload === null ||
    scheduledFor === null ||
    recurring === null ||
    catchUp === null ||
    timeoutMinutes === null ||
    waitMinutes === null ||
    permission === null ||
    type === null ||
    target === null
  ) {
    return null;
  }

  return {
    taskId,
    ...(name === undefined ? {} : { name }),
    ...(description === undefined ? {} : { description }),
    ...(conversationId === undefined ? {} : { conversationId }),
    ...(cron === undefined ? {} : { cron }),
    ...(timezone === undefined ? {} : { timezone }),
    ...(prompt === undefined ? {} : { prompt }),
    ...(payload === undefined ? {} : { payload }),
    ...(scheduledFor.value === undefined ? {} : { scheduledFor: scheduledFor.value }),
    ...(recurring === undefined ? {} : { recurring }),
    ...(catchUp === undefined ? {} : { catchUp }),
    ...(timeoutMinutes === undefined ? {} : { timeoutMinutes }),
    ...(waitMinutes === undefined ? {} : { waitMinutes }),
    ...(permission === undefined ? {} : { permission }),
    ...(type === undefined ? {} : { type }),
    ...(target === undefined ? {} : { target }),
  };
}

/** @param value any value @returns the verified task's agent id, or `null` */
function taskAgentOf(value: unknown): string | null {
  return isRecord(value) && typeof value["agentId"] === "string" ? value["agentId"] : null;
}

/**
 * Read one listed task's owner without decoding the rest of the record.
 *
 * The action already decoded the listing; this only re-checks that no row was
 * attributed to another agent, because a page draws what it is handed.
 *
 * @param tasks the action's list value
 * @param agentId the verified agent
 * @returns `true` when every row names the verified agent
 */
function listingIsOwned(tasks: readonly unknown[], agentId: string): boolean {
  return tasks.every((task) => taskAgentOf(task) === agentId);
}

/** What the ownership pre-read settled to. */
type OwnerVerdict =
  | { readonly kind: "owned"; readonly task: ScheduleTaskView }
  | { readonly kind: "absent" }
  | { readonly kind: "foreign" }
  | { readonly kind: "failed"; readonly reply: ScheduleIpcFailureReply };

/**
 * Read one task through the verified claim before an item-addressed operation.
 *
 * The `cron_*` wire addresses its task by id and lets the engine resolve the
 * owner, so this read is the only attribution available before a write leaves.
 * One attempt, no retry: the write follows only when the task is provably the
 * verified agent's.
 *
 * @param schedule the action port
 * @param binding the verified claim
 * @param taskId the task the page addressed
 * @returns the read task, why it is not one, or the read's own failure
 */
async function readOwnedTask(
  schedule: ScheduleActionPorts,
  binding: ScheduleBinding,
  taskId: string,
): Promise<OwnerVerdict> {
  try {
    const outcome = await schedule.get(taskId);

    if (!outcome.ok) {
      return outcome.error.code === "not-found"
        ? { kind: "absent" }
        : { kind: "failed", reply: mapFailure(outcome.error) };
    }

    return outcome.value.agentId === binding.agentId
      ? { kind: "owned", task: outcome.value }
      : { kind: "foreign" };
  } catch {
    return { kind: "failed", reply: refusal("transport-failed", PREREAD_FAILED_TEXT) };
  }
}

/** One write receipt, as the route forwards it. */
function receiptReading(receipt: unknown): Readonly<Record<string, unknown>> | null {
  return isRecord(receipt) ? receipt : null;
}

/** The list route: the verified agent's tasks, optionally filtered by conversation. */
async function runList(
  schedule: ScheduleActionPorts,
  request: Extract<ScheduleIpcRequest, { readonly operation: "list" }>,
  binding: ScheduleBinding,
): Promise<ScheduleIpcReply> {
  const outcome = await schedule.list({
    agentId: binding.agentId,
    ...(request.conversationId === undefined ? {} : { conversationId: request.conversationId }),
  });

  if (!outcome.ok) return mapFailure(outcome.error);
  if (!Array.isArray(outcome.value)) {
    return refusal("unreadable-answer", "the schedule listing is not a list of tasks");
  }
  if (!listingIsOwned(outcome.value, binding.agentId)) {
    return refusal("claim-mismatch", FOREIGN_LISTING_TEXT);
  }

  return { ok: true, operation: "list", reading: { tasks: outcome.value } };
}

/** The get route: one task the verified agent owns, or the action's refusal. */
async function runGet(
  schedule: ScheduleActionPorts,
  taskId: string,
  binding: ScheduleBinding,
): Promise<ScheduleIpcReply> {
  const outcome = await schedule.get(taskId);

  if (!outcome.ok) return mapFailure(outcome.error);
  if (outcome.value.agentId !== binding.agentId) {
    return refusal("claim-mismatch", FOREIGN_TASK_TEXT);
  }

  return { ok: true, operation: "get", reading: { task: outcome.value } };
}

/**
 * The run-history route: one page of the run log of a task the verified agent
 * owns.
 *
 * The log names the agent and conversation of every entry, so the ownership
 * pre-read is what stops a guessed id from reading another agent's runs. The
 * page is forwarded as the data plane decoded it, paging fields included: a
 * surface that drew a page without `hasMore` would silently claim the log ended.
 */
async function runRuns(
  schedule: ScheduleActionPorts,
  request: Extract<ScheduleIpcRequest, { readonly operation: "runs" }>,
  binding: ScheduleBinding,
): Promise<ScheduleIpcReply> {
  const owner = await readOwnedTask(schedule, binding, request.taskId);

  if (owner.kind === "failed") return owner.reply;
  if (owner.kind === "absent") return refusal("not-found", NOT_FOUND_TEXT);
  if (owner.kind === "foreign") return refusal("claim-mismatch", FOREIGN_TASK_TEXT);

  const outcome = await schedule.runs({
    taskId: request.taskId,
    ...(request.limit === undefined ? {} : { limit: request.limit }),
    ...(request.offset === undefined ? {} : { offset: request.offset }),
    ...(request.runId === undefined ? {} : { runId: request.runId }),
  });

  if (!outcome.ok) return mapFailure(outcome.error);
  if (!isRecord(outcome.value)) {
    return refusal("unreadable-answer", "the schedule answer is not a run-history page");
  }

  return { ok: true, operation: "runs", reading: outcome.value };
}

/** The create route: the verified agent, never the body's own agent id. */
async function runAdd(
  schedule: ScheduleActionPorts,
  body: Readonly<Record<string, unknown>>,
  binding: ScheduleBinding,
): Promise<ScheduleIpcReply> {
  const namedAgent = body["agentId"];

  if (namedAgent !== undefined && namedAgent !== binding.agentId) {
    return refusal("claim-mismatch", CLAIM_MISMATCH_TEXT);
  }

  const input = readScheduleAddInput(body, binding.agentId);

  if (input === null)
    return refusal("invalid-request", "the create body has a value of the wrong type");

  const outcome = await schedule.add(input);

  if (!outcome.ok) return mapFailure(outcome.error);

  const reading = receiptReading(outcome.value);

  if (reading === null)
    return refusal("unreadable-answer", "the schedule answer is not a write receipt");
  if (outcome.value.task !== null && outcome.value.task.agentId !== binding.agentId) {
    return refusal("claim-mismatch", FOREIGN_TASK_TEXT);
  }

  return { ok: true, operation: "add", reading };
}

/** The update route: ownership is proved before the patch leaves. */
async function runUpdate(
  schedule: ScheduleActionPorts,
  body: Readonly<Record<string, unknown>>,
  binding: ScheduleBinding,
): Promise<ScheduleIpcReply> {
  const namedAgent = body["agentId"];

  if (namedAgent !== undefined && namedAgent !== binding.agentId) {
    return refusal("claim-mismatch", CLAIM_MISMATCH_TEXT);
  }

  const input = readScheduleUpdateInput(body);

  if (input === null) {
    return refusal("invalid-request", "the update body has a value of the wrong type");
  }

  const owner = await readOwnedTask(schedule, binding, input.taskId);

  if (owner.kind === "failed") return owner.reply;
  if (owner.kind === "absent") return refusal("not-found", NOT_FOUND_TEXT);
  if (owner.kind === "foreign") return refusal("claim-mismatch", FOREIGN_TASK_TEXT);

  const outcome = await schedule.update(input);

  if (!outcome.ok) return mapFailure(outcome.error);

  const reading = receiptReading(outcome.value);

  if (reading === null)
    return refusal("unreadable-answer", "the schedule answer is not a write receipt");
  if (outcome.value.task !== null && outcome.value.task.agentId !== binding.agentId) {
    return refusal("claim-mismatch", FOREIGN_TASK_TEXT);
  }

  return { ok: true, operation: "update", reading };
}

/** The pause route: ownership is proved before the pause leaves. */
async function runPause(
  schedule: ScheduleActionPorts,
  taskId: string,
  binding: ScheduleBinding,
): Promise<ScheduleIpcReply> {
  const owner = await readOwnedTask(schedule, binding, taskId);

  if (owner.kind === "failed") return owner.reply;
  if (owner.kind === "absent") return refusal("not-found", NOT_FOUND_TEXT);
  if (owner.kind === "foreign") return refusal("claim-mismatch", FOREIGN_TASK_TEXT);

  const outcome = await schedule.pause(taskId);

  if (!outcome.ok) return mapFailure(outcome.error);

  const reading = receiptReading(outcome.value);

  if (reading === null)
    return refusal("unreadable-answer", "the schedule answer is not a write receipt");
  if (outcome.value.task !== null && outcome.value.task.agentId !== binding.agentId) {
    return refusal("claim-mismatch", FOREIGN_TASK_TEXT);
  }

  return { ok: true, operation: "pause", reading };
}

/** The resume route: ownership is proved before the resume leaves. */
async function runResume(
  schedule: ScheduleActionPorts,
  taskId: string,
  binding: ScheduleBinding,
): Promise<ScheduleIpcReply> {
  const owner = await readOwnedTask(schedule, binding, taskId);

  if (owner.kind === "failed") return owner.reply;
  if (owner.kind === "absent") return refusal("not-found", NOT_FOUND_TEXT);
  if (owner.kind === "foreign") return refusal("claim-mismatch", FOREIGN_TASK_TEXT);

  const outcome = await schedule.resume(taskId);

  if (!outcome.ok) return mapFailure(outcome.error);

  const reading = receiptReading(outcome.value);

  if (reading === null)
    return refusal("unreadable-answer", "the schedule answer is not a write receipt");
  if (outcome.value.task !== null && outcome.value.task.agentId !== binding.agentId) {
    return refusal("claim-mismatch", FOREIGN_TASK_TEXT);
  }

  return { ok: true, operation: "resume", reading };
}

/**
 * Map one parsed add line onto the input the shared action accepts.
 *
 * The draft already carries every value the grammar validated; this only restates
 * it in the action's spelling. A command task has no turn prompt of its own, so
 * its `prompt` stays empty and its body travels as `payload`, which is the split
 * the wire documents. Nothing here resolves a task by name: a create's answer is
 * the engine's own receipt, never a lookup.
 *
 * @param draft the parsed, validated draft
 * @param agentId the verified claim's agent
 * @returns the create input
 */
function addInputOfDraft(draft: ScheduleAddDraft, agentId: string): ScheduleAddActionInput {
  const scheduledFor = draft.schedule.kind === "at" ? draft.schedule.scheduledFor : undefined;
  const command = draft.type === "command";

  return {
    agentId,
    name: draft.name,
    description: draft.description,
    cron: draft.schedule.cron,
    recurring: draft.recurring,
    prompt: command ? "" : draft.text,
    type: draft.type,
    ...(command ? { payload: draft.text } : {}),
    target: draft.target,
    permission: draft.permission,
    catchUp: draft.catchUp,
    ...(draft.timeoutMinutes === null ? {} : { timeoutMinutes: draft.timeoutMinutes }),
    ...(draft.waitMinutes === null ? {} : { waitMinutes: draft.waitMinutes }),
    ...(draft.timezone === null ? {} : { timezone: draft.timezone }),
    ...(scheduledFor === undefined ? {} : { scheduledFor }),
  };
}

/**
 * The create route: one typed `add` line, validated before anything is written.
 *
 * The line is parsed by the engine client's one flag grammar -- the same table the
 * command surface uses -- so a missing required group, an unknown flag, an
 * unparseable cron, a bad `--at` form or an unknown IANA zone is refused here and
 * the engine never sees a write. A refusal is an `invalid` reading, not a failure:
 * the page keeps the reader's draft and draws the issues. Only a complete draft
 * becomes an add, and the answer is the engine's receipt exactly as a direct add
 * would answer it.
 *
 * @param schedule the action port
 * @param line the typed flag line, as the reader wrote it
 * @param binding the verified claim
 * @returns the create reading, or the action's refusal
 */
async function runCreate(
  schedule: ScheduleActionPorts,
  line: string,
  binding: ScheduleBinding,
): Promise<ScheduleIpcReply> {
  const parsed = parseScheduleAdd(line, { now: new Date() });

  if (parsed.kind === "error") {
    return {
      ok: true,
      operation: "create",
      reading: { state: "invalid", issues: [parsed.error] },
    };
  }

  const outcome = await schedule.add(addInputOfDraft(parsed.draft, binding.agentId));

  if (!outcome.ok) return mapFailure(outcome.error);

  const reading = receiptReading(outcome.value);

  if (reading === null) {
    return refusal("unreadable-answer", "the schedule answer is not a write receipt");
  }
  if (outcome.value.task !== null && outcome.value.task.agentId !== binding.agentId) {
    return refusal("claim-mismatch", FOREIGN_TASK_TEXT);
  }

  return {
    ok: true,
    operation: "create",
    reading: {
      state: "created",
      receipt: reading,
      name: outcome.value.task === null ? null : outcome.value.task.name,
    },
  };
}

/**
 * The trigger route: ownership is proved before the run is asked for.
 *
 * The receipt is forwarded untouched. A `started` state means the engine
 * acknowledged a run; `unknown` means the run may or may not have started, and
 * the run log is the only read that settles it. No run id is ever invented here.
 */
async function runTrigger(
  schedule: ScheduleActionPorts,
  taskId: string,
  binding: ScheduleBinding,
): Promise<ScheduleIpcReply> {
  const owner = await readOwnedTask(schedule, binding, taskId);

  if (owner.kind === "failed") return owner.reply;
  if (owner.kind === "absent") return refusal("not-found", NOT_FOUND_TEXT);
  if (owner.kind === "foreign") return refusal("claim-mismatch", FOREIGN_TASK_TEXT);

  const outcome = await schedule.trigger(taskId);

  if (!outcome.ok) return mapFailure(outcome.error);

  const reading = receiptReading(outcome.value);

  if (reading === null) {
    return refusal("unreadable-answer", "the schedule answer is not a trigger receipt");
  }

  return { ok: true, operation: "trigger", reading };
}

/**
 * The delete route.
 *
 * A task the verified agent does not have is answered `found: false` without a
 * send: the wire's delete resolves its target's owner from the task id, so
 * sending it could remove another agent's task, and "no such task of yours" is
 * the honest answer from this pane's scope. The receipt's `found` is forwarded
 * otherwise.
 */
async function runDelete(
  schedule: ScheduleActionPorts,
  taskId: string,
  binding: ScheduleBinding,
): Promise<ScheduleIpcReply> {
  const owner = await readOwnedTask(schedule, binding, taskId);

  if (owner.kind === "failed") return owner.reply;
  if (owner.kind === "absent") return { ok: true, operation: "delete", reading: { found: false } };
  if (owner.kind === "foreign") return refusal("claim-mismatch", FOREIGN_TASK_TEXT);

  const outcome = await schedule.delete(taskId);

  if (!outcome.ok) return mapFailure(outcome.error);

  return { ok: true, operation: "delete", reading: { found: outcome.value.found } };
}

/** The clear route: only the verified agent's store is cleared. */
async function runDeleteAll(
  schedule: ScheduleActionPorts,
  binding: ScheduleBinding,
): Promise<ScheduleIpcReply> {
  const outcome = await schedule.deleteAll(binding.agentId);

  if (!outcome.ok) return mapFailure(outcome.error);
  if (outcome.value.agentId !== binding.agentId || typeof outcome.value.deleted !== "number") {
    return refusal("unreadable-answer", "the schedule answer is not a clear receipt");
  }

  return {
    ok: true,
    operation: "deleteAll",
    reading: { agentId: outcome.value.agentId, deleted: outcome.value.deleted },
  };
}

/**
 * Run one verified request, containing an action that throws.
 *
 * @param schedule the action port
 * @param request the decoded request
 * @param binding the verified claim
 * @returns the reply before the late-answer re-check
 */
export async function runOperation(
  schedule: ScheduleActionPorts,
  request: ScheduleIpcRequest,
  binding: ScheduleBinding,
): Promise<ScheduleIpcReply> {
  try {
    switch (request.operation) {
      case "list":
        return await runList(schedule, request, binding);
      case "get":
        return await runGet(schedule, request.taskId, binding);
      case "runs":
        return await runRuns(schedule, request, binding);
      case "add":
        return await runAdd(schedule, request.body, binding);
      case "create":
        return await runCreate(schedule, request.line, binding);
      case "update":
        return await runUpdate(schedule, request.body, binding);
      case "trigger":
        return await runTrigger(schedule, request.taskId, binding);
      case "pause":
        return await runPause(schedule, request.taskId, binding);
      case "resume":
        return await runResume(schedule, request.taskId, binding);
      case "delete":
        return await runDelete(schedule, request.taskId, binding);
      case "deleteAll":
        return await runDeleteAll(schedule, binding);
    }
  } catch {
    return refusal("transport-failed", OPERATION_FAILED_TEXT);
  }
}
