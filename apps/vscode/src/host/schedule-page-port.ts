/**
 * The schedule page's engine half: the shared actions over this host's command
 * route, and the one projection from an engine reading to the page's vocabulary.
 *
 * ## Why the actions are composed here
 *
 * `createScheduleActions` is the data plane: it validates a caller's input, builds
 * the request body, sends it through an injected port and decodes the answer into
 * a task, a write receipt, a run-history page or a trigger receipt. Composing it
 * here means the panel and the desktop shell cannot disagree about what one read
 * or write is. The port below is the only thing this module adds, and it is the
 * place an action becomes a capability name.
 *
 * ## Why the capability name is looked up rather than written
 *
 * The action names an operation, not a wire command, and a capability literal in
 * a shell file is the wiring smell the capability gate refuses. The name is
 * therefore assembled from the schedule family and the action, then checked
 * against the installed table: a build that registers the family without this
 * operation answers `null`, so the port refuses as `UNKNOWN_COMMAND` instead of
 * sending a command nobody declared. Adding a capability consequently needs no
 * edit here.
 *
 * ## Why a failure is translated and never summarised
 *
 * The command layer and the engine client each have a failure vocabulary, and the
 * action's port accepts only the engine client's. The five command-layer codes are
 * mapped to the client code that names the same fact, the layer's own sentence is
 * kept as the failure's detail, and the engine's words travel beside it untouched.
 * The action's own failure union then reaches the page unchanged: its codes are
 * already the page's codes, so a refusal shown in this panel is the engine's
 * refusal rather than a paraphrase.
 *
 * ## Why the projection is narrow
 *
 * The engine's task record carries far more than a row draws: fire counts, last
 * outcome columns, a jitter offset. The page's row is the list's columns, and the
 * one name that differs is the read-time next run (`nextRunAt` in the engine's
 * spelling, `nextRun` in the page's). Every other field is the same fact under the
 * same name, so this module renames one member and drops the rest instead of
 * re-deriving a row the engine already answered.
 *
 * ## What this module does not do
 *
 * It holds no binding, reads no clock of its own beyond the create line's `now`
 * input, answers no request and posts nothing. The link above it owns the flow;
 * this module owns the vocabulary.
 */

import {
  createScheduleActions,
  isCapabilityName,
  parseScheduleAdd,
  type CommandCall,
  type CommandReply,
  type CommandResult,
  type EngineClientError,
  type ScheduleAction,
  type ScheduleActions,
  type ScheduleAddDraft,
  type ScheduleCommandPort,
  type ScheduleFailure,
  type ScheduleTaskView,
  type ScheduleTriggerReceipt,
} from "@haruyuki/core";
import type {
  SchedulePageCreateAnswer,
  SchedulePageCreateIssue,
  SchedulePageDeleteReceipt,
  SchedulePageFailure,
  SchedulePageReadback,
  SchedulePageRunEntry,
  SchedulePageRunOutcome,
  SchedulePageRunPage,
  SchedulePageTask,
  SchedulePageTriggerOutcome,
  SchedulePageWriteReceipt,
} from "@haruyuki/ui";

/* ------------------------------------------------------------------------- */
/* The action's own value shapes                                             */
/* ------------------------------------------------------------------------- */

/**
 * The value one action settles to, taken from its signature.
 *
 * The receipt, page and delete shapes are not on the core entry's export list, so
 * they are read from the actions themselves. Taking them by signature is stronger
 * than a deep type import: a change to what an action answers is a compile error
 * here instead of a drift between two spellings of the same record.
 */
type ActionValue<Name extends keyof ScheduleActions> = Extract<
  Awaited<ReturnType<ScheduleActions[Name]>>,
  { readonly ok: true }
>["value"];

/** One pause or resume answer. */
export type ScheduleReceiptValue = ActionValue<"pause">;

/** One run-history answer. */
export type ScheduleRunPageValue = ActionValue<"runs">;

/** One delete answer. */
export type ScheduleDeleteValue = ActionValue<"delete">;

/** One partial update's input, taken from the action's own signature. */
export type ScheduleUpdateInputValue = Parameters<ScheduleActions["update"]>[0];

/** The terminal outcomes the engine's projection may name. */
const RUN_OUTCOMES = ["success", "failed", "skipped", "timeout", "cancelled"] as const;

/* ------------------------------------------------------------------------- */
/* The command port                                                          */
/* ------------------------------------------------------------------------- */

/** The capability family the schedule actions are registered under. */
const SCHEDULE_FAMILY = "schedule";

/** The refusal for an operation this build does not register. */
const UNKNOWN_OPERATION_TEXT = "this build registers no command for that schedule operation";

/**
 * Resolve one schedule operation to the capability the protocol declares.
 *
 * @param operation the action the data plane asked for
 * @returns the capability name, or `null` when this build does not register it
 */
function capabilityOf(operation: string): string | null {
  const candidate = `${SCHEDULE_FAMILY}.${operation}`;

  return isCapabilityName(candidate) ? candidate : null;
}

/**
 * Read the engine's own message out of a failed command reply.
 *
 * @param reply the failed command reply
 * @returns an engine-client failure carrying the real classification
 */
function engineFailureOf(reply: Extract<CommandReply, { readonly ok: false }>): EngineClientError {
  const engineText = reply.engineText;

  const withText = (code: EngineClientError["code"], detail: string): EngineClientError => ({
    code,
    detail,
    ...(engineText === undefined ? {} : { engineText }),
  });

  switch (reply.code) {
    case "COMMAND_CHANNEL_UNAVAILABLE":
      return withText("NOT_CONNECTED", reply.detail ?? "the command channel has no engine");
    case "COMMAND_UNKNOWN_CAPABILITY":
      return withText(
        "UNKNOWN_COMMAND",
        reply.detail ?? "the command layer does not know the schedule command",
      );
    case "COMMAND_CAPABILITY_UNAVAILABLE":
    case "COMMAND_SCOPE_REQUIRED":
    case "COMMAND_BAD_PAYLOAD":
      return withText("REJECTED", reply.detail ?? "the command layer refused the schedule command");
    default:
      // Every remaining code is an engine client code: the command layer carries
      // those unchanged, so the action's classification sees the real one.
      return withText(reply.code, reply.detail ?? "the command layer refused the schedule command");
  }
}

/**
 * Send one command through the panel's command route.
 *
 * The schedule capabilities are request/response: an `accepted` completion
 * carries no correlated answer, so it is a contract violation rather than a
 * result. One attempt, no retry -- a retried trigger is a second run.
 *
 * @param invoke the command route to the child
 * @param call the capability and body to send
 * @returns the decoded answer, or the classified failure
 */
async function dispatched(
  invoke: (call: CommandCall) => Promise<CommandReply>,
  call: CommandCall,
): Promise<CommandResult> {
  let reply: CommandReply;

  try {
    reply = await invoke(call);
  } catch {
    return {
      ok: false,
      error: {
        code: "SEND_FAILED",
        detail: "the command path threw instead of answering; whether the request left is unknown.",
      },
    };
  }

  if (reply.ok) {
    return reply.completion === "answered"
      ? { ok: true, data: reply.data, raw: reply.data }
      : {
          ok: false,
          error: {
            code: "MALFORMED_RESPONSE",
            detail: "the schedule command reported acceptance where an answer was owed",
          },
        };
  }

  return { ok: false, error: engineFailureOf(reply) };
}

/**
 * Build the transport port the shared schedule action sends through.
 *
 * @param invoke the command route to the child
 * @returns the port the data plane calls once per request
 */
export function createScheduleCommandPort(
  invoke: (call: CommandCall) => Promise<CommandReply>,
): ScheduleCommandPort {
  return async (request) => {
    const capability = capabilityOf(request.action satisfies ScheduleAction);

    if (capability === null) {
      return { ok: false, error: { code: "UNKNOWN_COMMAND", detail: UNKNOWN_OPERATION_TEXT } };
    }

    return dispatched(invoke, {
      capability,
      body: request.body as unknown as Record<string, unknown>,
    });
  };
}

/**
 * Compose the shared schedule data plane over one command route.
 *
 * @param invoke the command route to the child
 * @returns the nine reads and writes the page's port is built from
 */
export function createSchedulePlane(
  invoke: (call: CommandCall) => Promise<CommandReply>,
): ScheduleActions {
  return createScheduleActions(createScheduleCommandPort(invoke));
}

/* ------------------------------------------------------------------------- */
/* Engine readings in the page's vocabulary                                  */
/* ------------------------------------------------------------------------- */

/**
 * Map one action failure onto the page's failure arm.
 *
 * The action's codes and the page's codes are the same seven branch keys, so the
 * page chooses the same sentence the data plane chose. `clientCode` stays behind:
 * it is a transport fact for a log, not a sentence a reader can act on.
 *
 * @param failure the data plane's failure
 * @returns the failure the page draws
 */
export function pageFailureOf(failure: ScheduleFailure): SchedulePageFailure {
  return { code: failure.code, message: failure.message, engineText: failure.engineText };
}

/**
 * Narrow the last-run projection an engine read carried.
 *
 * The engine always reports these members on a decoded record, so the page gets
 * them on every read. A record with no timestamp, no outcome of either spelling
 * and no error is a task that never ran: that is `null`, which the row draws as
 * "no last run recorded", rather than a projection of empty strings.
 *
 * @param task the decoded engine record
 * @returns the page's last-run projection, or `null` when the task never ran
 */
function pageLastRunOf(task: ScheduleTaskView): NonNullable<SchedulePageTask["lastRun"]> | null {
  if (
    task.lastRunAt === null &&
    task.lastOutcome === null &&
    task.lastRunOutcome === null &&
    task.lastRunError === null
  ) {
    return null;
  }

  return {
    at: task.lastRunAt,
    outcome: RUN_OUTCOMES.find((outcome) => outcome === task.lastOutcome) ?? null,
    legacyOutcome: task.lastRunOutcome,
    reason: task.lastRunReasonV2 ?? task.lastRunReason,
    error: task.lastRunError,
    failedCount: task.failedCount,
  };
}

/**
 * Narrow the current values an edit form starts from.
 *
 * The engine's record always carries these, so the page's form can prefill what
 * the task holds now. An empty conversation id is "no conversation", not a
 * conversation named "".
 *
 * @param task the decoded engine record
 * @returns the page's edit view
 */
function pageEditViewOf(task: ScheduleTaskView): NonNullable<SchedulePageTask["edit"]> {
  return {
    description: task.description,
    conversationId: task.conversationId === "" ? null : task.conversationId,
    recurring: task.recurring,
    prompt: task.prompt,
    payload: task.payload,
    catchUp: task.catchUp,
    timeoutMinutes: task.timeoutMinutes,
    waitMinutes: task.waitMinutes,
  };
}

/**
 * Narrow one engine task into the row the page draws.
 *
 * @param task the decoded engine record
 * @returns the page's task
 */
export function pageTaskOf(task: ScheduleTaskView): SchedulePageTask {
  return {
    id: task.id,
    name: task.name,
    cron: task.cron,
    timezone: task.timezone,
    type: task.type,
    target: task.target,
    permission: task.permission,
    status: task.status,
    pausedReason: task.pausedReason,
    // `next_run_at` is a read-time projection, and the engine answers one only
    // for a list or a get. It travels under the page's own member name and is
    // never recomputed here.
    nextRun: task.nextRunAt,
    lastRun: pageLastRunOf(task),
    edit: pageEditViewOf(task),
  };
}

/**
 * Narrow one run-log entry into the row the page draws.
 *
 * Every classification is forwarded as the engine answered it, including the
 * `null`s an older entry carries. The page draws those as "outcome unknown"; a
 * host that filled one in would be claiming a terminal state the log did not
 * record.
 *
 * @param entry the decoded engine entry
 * @returns the page's entry
 */
function pageRunEntryOf(entry: ScheduleRunPageValue["entries"][number]): SchedulePageRunEntry {
  return {
    ts: entry.ts,
    status: entry.status,
    outcome: entry.outcome,
    runOutcome: entry.runOutcome,
    reason: entry.reason,
    error: entry.error,
    summary: entry.summary,
    runId: entry.runId,
    durationMs: entry.durationMs,
    host: entry.host,
    // The destination the engine recorded and the agent that owns it: dropping
    // them here would make "open that run" impossible on this shell.
    conversationId: entry.conversationId,
    agentId: entry.agentId,
    queueItemId: entry.queueItemId,
  };
}

/**
 * Narrow one run-history page into the page's page.
 *
 * The paging fields are the engine's own: a page drawn without `hasMore` would
 * claim the log ended, so they are forwarded rather than recomputed.
 *
 * @param page the decoded engine page
 * @returns the page's run-history page
 */
export function pageRunPageOf(page: ScheduleRunPageValue): SchedulePageRunPage {
  return {
    entries: page.entries.map(pageRunEntryOf),
    total: page.total,
    offset: page.offset,
    limit: page.limit,
    hasMore: page.hasMore,
    nextOffset: page.nextOffset,
  };
}

/**
 * Narrow one write receipt into the page's receipt.
 *
 * The receipt's `nextRunAt` is `not-in-receipt` by contract and the page states
 * that itself, so the member is not forwarded as if it were a reading; the
 * read-back pointer is, because it names the read that does answer it.
 *
 * @param receipt the decoded receipt
 * @returns the page's receipt
 */
export function pageWriteReceiptOf(receipt: ScheduleReceiptValue): SchedulePageWriteReceipt {
  return {
    task: receipt.task === null ? null : pageTaskOf(receipt.task),
    warning: receipt.warning,
    readback: pageReadbackOf(receipt.readback),
  };
}

/**
 * Narrow one read-back pointer.
 *
 * @param readback the receipt's pointer
 * @returns the page's pointer
 */
function pageReadbackOf(readback: ScheduleReceiptValue["readback"]): SchedulePageReadback {
  return readback.action === "get"
    ? { action: "get", taskId: readback.taskId }
    : { action: "list", agentId: readback.agentId };
}

/**
 * Narrow one delete receipt.
 *
 * @param receipt the decoded receipt
 * @returns the page's receipt
 */
export function pageDeleteReceiptOf(receipt: ScheduleDeleteValue): SchedulePageDeleteReceipt {
  return { found: receipt.found };
}

/**
 * Narrow one trigger receipt into the page's outcome.
 *
 * `started` is only ever the engine's own correlated acknowledgement, and the
 * engine's receipt carries no run id, so the page is told `null` rather than a
 * value this host made up. Every ambiguous transport outcome was already turned
 * into `unknown` by the data plane, and it travels with its cause so the page can
 * name what went wrong without inviting a retry.
 *
 * @param receipt the decoded trigger receipt
 * @returns the page's outcome
 */
export function pageTriggerOutcomeOf(receipt: ScheduleTriggerReceipt): SchedulePageTriggerOutcome {
  return receipt.state === "started"
    ? { state: "started", runId: null }
    : { state: "unknown", cause: receipt.cause };
}

/* ------------------------------------------------------------------------- */
/* One typed create line                                                     */
/* ------------------------------------------------------------------------- */

/** The create input the shared action accepts, taken by its signature. */
type CreateInput = Parameters<ScheduleActions["add"]>[0];

/** What one typed `/schedule add` line produced. */
export type ScheduleCreateLine =
  | { readonly kind: "invalid"; readonly issues: readonly SchedulePageCreateIssue[] }
  | { readonly kind: "input"; readonly input: CreateInput };

/**
 * Map one parsed draft onto the input the shared action accepts.
 *
 * The draft already carries every value the grammar validated; this only restates
 * it in the action's spelling. A command task has no turn prompt of its own, so
 * its `prompt` stays empty and its body travels as `payload`, which is the split
 * the wire documents. Nothing here resolves a task by name: a create's answer is
 * the engine's own receipt, never a lookup.
 *
 * @param draft the parsed, validated draft
 * @param agentId the binding's agent, never the document's
 * @returns the create input
 */
function createInputOf(draft: ScheduleAddDraft, agentId: string): CreateInput {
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
 * Validate one typed create line with the engine client's one flag grammar.
 *
 * The grammar runs before anything is sent, so a missing required group, an
 * unknown flag, an unparseable cron, a bad `--at` form or an unknown IANA zone is
 * refused here and the engine never sees a write. A refusal is the page's
 * `invalid` arm -- the line was never sent, so the draft stays on screen -- and
 * the refusal's own flag and missing groups are forwarded verbatim.
 *
 * @param line the typed flag line, as the reader wrote it
 * @param agentId the binding's agent
 * @param now the instant a relative `--at` form is measured from
 * @returns the create input, or the issues the page draws
 */
export function parseCreateLine(line: string, agentId: string, now: Date): ScheduleCreateLine {
  const parsed = parseScheduleAdd(line, { now });

  if (parsed.kind === "error") {
    return { kind: "invalid", issues: [parsed.error] };
  }

  return { kind: "input", input: createInputOf(parsed.draft, agentId) };
}

/**
 * Answer a create that produced a write receipt.
 *
 * A receipt that carried the task is the engine naming what it stored, and the
 * caller decides whether a read confirmed it. Absent is `null`, which the page
 * draws as "created, not confirmed" instead of looking the task up by a name two
 * tasks may share.
 *
 * @param receipt the engine's receipt
 * @returns the page's created answer
 */
export function pageCreatedOf(receipt: SchedulePageWriteReceipt): SchedulePageCreateAnswer {
  return {
    state: "created",
    receipt,
    name: receipt.task === null ? null : receipt.task.name,
  };
}

/**
 * Answer a create with the engine's refusal as a failed answer.
 *
 * @param failure the data plane's failure
 * @returns the page's failed answer
 */
export function pageCreateFailureOf(failure: ScheduleFailure): SchedulePageCreateAnswer {
  return { state: "failed", failure: pageFailureOf(failure) };
}

/**
 * Answer a create whose line the grammar refused.
 *
 * @param issues the grammar's refusals
 * @returns the page's invalid answer
 */
export function pageCreateInvalidOf(
  issues: readonly SchedulePageCreateIssue[],
): SchedulePageCreateAnswer {
  return { state: "invalid", issues };
}

/**
 * Build one failure the host itself decided.
 *
 * @param detail the English sentence the page draws
 * @returns the page's failure
 */
export function hostFailure(detail: string): SchedulePageFailure {
  return { code: "unavailable", message: detail, engineText: null };
}

/* ------------------------------------------------------------------------- */
/* One partial update                                                        */
/* ------------------------------------------------------------------------- */

/** The text members an edit may name, as the page spells them. */
const UPDATE_TEXT_MEMBERS = [
  "name",
  "description",
  "conversationId",
  "cron",
  "timezone",
  "prompt",
  "payload",
] as const;

/** The toggle members an edit may name. */
const UPDATE_BOOLEAN_MEMBERS = ["recurring", "catchUp"] as const;

/** The whole-minute members an edit may name. */
const UPDATE_MINUTES_MEMBERS = ["timeoutMinutes", "waitMinutes"] as const;

/** @param value any value @returns whether it is a plain record */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Read one destination of a run from a document's edit.
 *
 * @param value the frame's `input.target`
 * @returns the engine client's target, or `null` when it is not one
 */
function readUpdateTarget(
  value: unknown,
):
  | { readonly kind: "new"; readonly hidden: boolean }
  | { readonly kind: "existing"; readonly conversationId: string }
  | null {
  if (!isPlainRecord(value)) return null;

  if (value["kind"] === "new") {
    return typeof value["hidden"] === "boolean" ? { kind: "new", hidden: value["hidden"] } : null;
  }

  if (value["kind"] === "existing" && typeof value["conversationId"] === "string") {
    return { kind: "existing", conversationId: value["conversationId"] };
  }

  return null;
}

/**
 * Validate one edit the document posted into the update input the action accepts.
 *
 * The page builds the patch, but the frame is not trusted: every member is
 * checked against the type the action's body builder expects, an unknown member is
 * dropped rather than forwarded, and a member of the wrong type makes the whole
 * request unreadable. The action re-validates what it sends (the cron dialect, the
 * IANA zone, the minutes), so this only keeps shapes apart.
 *
 * @param raw the frame's `input`
 * @returns the update input, or `null` when any member is unusable
 */
export function pageUpdateInputOf(raw: unknown): ScheduleUpdateInputValue | null {
  if (!isPlainRecord(raw)) return null;

  const taskId = raw["taskId"];

  if (typeof taskId !== "string" || taskId === "") return null;

  const input: Record<string, unknown> = { taskId };

  for (const member of UPDATE_TEXT_MEMBERS) {
    const value = raw[member];

    if (value === undefined) continue;
    if (typeof value !== "string") return null;

    input[member] = value;
  }

  for (const member of UPDATE_BOOLEAN_MEMBERS) {
    const value = raw[member];

    if (value === undefined) continue;
    if (typeof value !== "boolean") return null;

    input[member] = value;
  }

  for (const member of UPDATE_MINUTES_MEMBERS) {
    const value = raw[member];

    if (value === undefined) continue;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return null;

    input[member] = value;
  }

  const scheduledFor = raw["scheduledFor"];

  if (scheduledFor !== undefined) {
    if (scheduledFor !== null && typeof scheduledFor !== "string") return null;

    input["scheduledFor"] = scheduledFor;
  }

  const permission = raw["permission"];

  if (permission !== undefined) {
    if (
      permission !== "standard" &&
      permission !== "acceptEdits" &&
      permission !== "unrestricted"
    ) {
      return null;
    }

    input["permission"] = permission;
  }

  const type = raw["type"];

  if (type !== undefined) {
    if (type !== "prompt" && type !== "command") return null;

    input["type"] = type;
  }

  const target = raw["target"];

  if (target !== undefined) {
    const parsed = readUpdateTarget(target);

    if (parsed === null) return null;

    input["target"] = parsed;
  }

  return input as unknown as ScheduleUpdateInputValue;
}
