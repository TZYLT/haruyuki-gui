/**
 * Schedule request builders: proposal-shaped input in, wire body out.
 *
 * Each builder validates before anything is sent and returns a structured
 * refusal instead of throwing, so the action layer can answer a caller with a
 * failure value. A one-off task must name its instant, a command task must
 * target an existing conversation, and page sizes stay inside the engine's own
 * range; everything else is the engine's call.
 */

import { asRecord, readBoolean, readPermission, readString } from "./schedule-codec.js";
import type {
  ScheduleAddTaskType,
  SchedulePermissionTier,
  ScheduleTargetBody,
} from "./schedule-codec.js";
import { invalid, requiredText } from "./schedule-contract.js";
import type {
  ScheduleAddBody,
  ScheduleAddInput,
  ScheduleResult,
  ScheduleRunsBody,
  ScheduleRunsInput,
  ScheduleUpdateBody,
  ScheduleUpdateInput,
} from "./schedule-contract.js";
import { isValidScheduleTimeZone } from "./schedule-syntax-grammar.js";

/* Request builders --------------------------------------------------------- */

/** Validate one run-history page size: the engine accepts `1..200`. */
function pageLimitOf(value: unknown): number | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 200
    ? value
    : null;
}

/** Validate one page offset: a non-negative integer. */
function pageOffsetOf(value: unknown): number | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** Validate one optional non-negative minute count (`0` is meaningful). */
function minutesOf(value: unknown): number | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/**
 * Validate one optional time zone with the grammar's own IANA check.
 *
 * A zone this runtime does not know is refused before the send: the engine would
 * otherwise read the expression in some fallback zone, which silently moves
 * every future run of the task. The grammar owns the check (it also validates a
 * `--timezone` flag), so a create and an edit cannot disagree about which names
 * are legal. Surrounding whitespace is trimmed first, as every other text field
 * here does, and the trimmed spelling is what travels.
 *
 * @param value the caller's spelling
 * @returns the zone, `undefined` when absent, or `null` when refused
 */
function timeZoneOf(value: unknown): string | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = requiredText(value);
  if (trimmed === null) {
    return null;
  }
  return isValidScheduleTimeZone(trimmed) ? trimmed : null;
}

/** Validate the wire target and map it from the page's camel case. */
function targetBodyOf(value: unknown): ScheduleTargetBody | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  const target = asRecord(value);
  if (target === null) {
    return null;
  }
  if (target["kind"] === "new") {
    const hidden = readBoolean(target["hidden"]);
    return hidden === null ? null : { kind: "new", hidden };
  }
  if (target["kind"] === "existing") {
    const conversationId = requiredText(target["conversationId"]);
    return conversationId === null ? null : { kind: "existing", conversation_id: conversationId };
  }
  return null;
}

/** The conversation id a wire target addresses (`new` for a per-fire one). */
function conversationOfTarget(target: ScheduleTargetBody): string {
  return target.kind === "new" ? "new" : target.conversation_id;
}

/**
 * Build one create body. Enforces what the wire validator would otherwise
 * reject: required identity and prompt fields, a one-off naming its instant, and
 * a `command` task targeting an existing conversation.
 */
export function buildScheduleAddBody(input: ScheduleAddInput): ScheduleResult<ScheduleAddBody> {
  const agentId = requiredText(input.agentId);
  const name = requiredText(input.name);
  const cron = requiredText(input.cron);
  const prompt = readString(input.prompt);
  if (agentId === null || name === null || cron === null || prompt === null) {
    return invalid("a create needs an agent id, a name, a cron expression and a prompt");
  }
  if (typeof input.description !== "string") {
    return invalid("a create needs a description string, empty when there is nothing to say");
  }
  const scheduledFor = input.scheduledFor;
  if (!input.recurring && (typeof scheduledFor !== "string" || scheduledFor === "")) {
    return invalid("a one-off schedule needs the instant it is scheduled for");
  }
  if (input.recurring && scheduledFor !== undefined && scheduledFor !== null) {
    return invalid("a recurring schedule must not carry a single instant");
  }
  const type = input.type;
  if (type !== undefined && type !== "prompt" && type !== "command") {
    return invalid("a task type must be prompt or command");
  }
  const payload = input.payload === undefined ? undefined : requiredText(input.payload);
  if (payload === null) {
    return invalid("a task payload must not be empty");
  }
  if (type === "command" && payload === undefined) {
    return invalid("a command task needs the command it runs");
  }
  const target = targetBodyOf(input.target);
  if (target === null) {
    return invalid("a schedule target must be a new conversation or an existing one");
  }
  const permission = input.permission;
  if (permission !== undefined && readPermission(permission) === null) {
    return invalid("a permission tier must be standard, acceptEdits or unrestricted");
  }
  const timeoutMinutes = minutesOf(input.timeoutMinutes);
  const waitMinutes = minutesOf(input.waitMinutes);
  if (timeoutMinutes === null || waitMinutes === null) {
    return invalid("a timeout or wait is a non-negative whole number of minutes");
  }
  const conversationId =
    input.conversationId === undefined ? undefined : requiredText(input.conversationId);
  if (conversationId === null) {
    return invalid("a conversation id must not be empty");
  }
  const timezone = timeZoneOf(input.timezone);
  if (timezone === null) {
    return invalid("a timezone must be an IANA zone name this runtime knows");
  }
  if (
    target !== undefined &&
    conversationId !== undefined &&
    conversationId !== conversationOfTarget(target)
  ) {
    return invalid("the target and the conversation id disagree");
  }
  if (type === "command" && target?.kind === "new") {
    return invalid("a command task must target an existing conversation");
  }
  if (
    type === "command" &&
    target === undefined &&
    (conversationId === undefined || conversationId === "new")
  ) {
    return invalid("a command task must target an existing conversation");
  }
  return {
    ok: true,
    value: {
      agent_id: agentId,
      ...(conversationId !== undefined ? { conversation_id: conversationId } : {}),
      name,
      description: input.description,
      cron,
      ...(timezone !== undefined ? { timezone } : {}),
      recurring: input.recurring,
      prompt,
      ...(scheduledFor !== undefined ? { scheduled_for: scheduledFor } : {}),
      ...(type !== undefined ? { task_type: type } : {}),
      ...(payload !== undefined ? { payload } : {}),
      ...(target !== undefined ? { target } : {}),
      ...(permission !== undefined ? { permission } : {}),
      ...(input.catchUp !== undefined ? { catch_up: input.catchUp } : {}),
      ...(timeoutMinutes !== undefined ? { timeout_minutes: timeoutMinutes } : {}),
      ...(waitMinutes !== undefined ? { wait_minutes: waitMinutes } : {}),
    },
  };
}

/** Build one partial update body; absent fields are omitted so the engine keeps them. */
export function buildScheduleUpdateBody(
  input: ScheduleUpdateInput,
): ScheduleResult<ScheduleUpdateBody> {
  const taskId = requiredText(input.taskId);
  if (taskId === null) {
    return invalid("an update needs a task id");
  }
  const fields: {
    name?: string;
    description?: string;
    conversation_id?: string;
    cron?: string;
    timezone?: string;
    recurring?: boolean;
    prompt?: string;
    scheduled_for?: string | null;
    task_type?: ScheduleAddTaskType;
    payload?: string;
    target?: ScheduleTargetBody;
    permission?: SchedulePermissionTier;
    catch_up?: boolean;
    timeout_minutes?: number;
    wait_minutes?: number;
  } = {};
  if (input.name !== undefined) {
    const name = requiredText(input.name);
    if (name === null) {
      return invalid("an updated name must not be empty");
    }
    fields.name = name;
  }
  if (input.description !== undefined) {
    if (typeof input.description !== "string") {
      return invalid("an updated description must be text");
    }
    fields.description = input.description;
  }
  if (input.conversationId !== undefined) {
    const conversationId = requiredText(input.conversationId);
    if (conversationId === null) {
      return invalid("an updated conversation id must not be empty");
    }
    fields.conversation_id = conversationId;
  }
  if (input.cron !== undefined) {
    const cron = requiredText(input.cron);
    if (cron === null) {
      return invalid("an updated cron expression must not be empty");
    }
    fields.cron = cron;
  }
  if (input.timezone !== undefined) {
    const timezone = timeZoneOf(input.timezone);
    if (timezone === null || timezone === undefined) {
      return invalid("an updated timezone must be an IANA zone name this runtime knows");
    }
    fields.timezone = timezone;
  }
  if (input.recurring !== undefined) {
    fields.recurring = input.recurring;
  }
  if (input.prompt !== undefined) {
    if (typeof input.prompt !== "string") {
      return invalid("an updated prompt must be text");
    }
    fields.prompt = input.prompt;
  }
  if (input.scheduledFor !== undefined) {
    fields.scheduled_for = input.scheduledFor === null ? null : readString(input.scheduledFor);
  }
  if (input.type !== undefined) {
    if (input.type !== "prompt" && input.type !== "command") {
      return invalid("an updated task type must be prompt or command");
    }
    fields.task_type = input.type;
  }
  if (input.payload !== undefined) {
    if (typeof input.payload !== "string") {
      return invalid("an updated payload must be text");
    }
    fields.payload = input.payload;
  }
  if (input.target !== undefined) {
    const target = targetBodyOf(input.target);
    if (target === null || target === undefined) {
      return invalid("an updated target must be a new conversation or an existing one");
    }
    fields.target = target;
  }
  if (input.permission !== undefined) {
    if (readPermission(input.permission) === null) {
      return invalid("an updated permission tier must be standard, acceptEdits or unrestricted");
    }
    fields.permission = input.permission;
  }
  if (input.catchUp !== undefined) {
    fields.catch_up = input.catchUp;
  }
  if (input.timeoutMinutes !== undefined) {
    const timeout = minutesOf(input.timeoutMinutes);
    if (timeout === null || timeout === undefined) {
      return invalid("an updated timeout is a non-negative whole number of minutes");
    }
    fields.timeout_minutes = timeout;
  }
  if (input.waitMinutes !== undefined) {
    const wait = minutesOf(input.waitMinutes);
    if (wait === null || wait === undefined) {
      return invalid("an updated wait is a non-negative whole number of minutes");
    }
    fields.wait_minutes = wait;
  }
  if (Object.keys(fields).length === 0) {
    return invalid("an update needs at least one field to change");
  }
  return { ok: true, value: { task_id: taskId, ...fields } };
}

/** Build one run-history body. */
export function buildScheduleRunsBody(input: ScheduleRunsInput): ScheduleResult<ScheduleRunsBody> {
  const taskId = requiredText(input.taskId);
  if (taskId === null) {
    return invalid("a run-history read needs a task id");
  }
  const limit = pageLimitOf(input.limit);
  if (limit === null) {
    return invalid("a page size must be a whole number from 1 to 200");
  }
  const offset = pageOffsetOf(input.offset);
  if (offset === null) {
    return invalid("a page offset must be a non-negative whole number");
  }
  const runId = input.runId === undefined ? undefined : requiredText(input.runId);
  if (runId === null) {
    return invalid("a run id must not be empty");
  }
  return {
    ok: true,
    value: {
      task_id: taskId,
      ...(limit !== undefined ? { limit } : {}),
      ...(offset !== undefined ? { offset } : {}),
      ...(runId !== undefined ? { run_id: runId } : {}),
    },
  };
}
