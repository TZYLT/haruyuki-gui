/**
 * The panel's schedule commands: the nine words the schedule page's route backs,
 * bound to the extension host's live connection.
 *
 * Why the verbs are not re-implemented
 *   The shared schedule data plane already validates a caller's input, builds the
 *   request body and decodes the answer into a task, a write receipt, a run page
 *   or a trigger receipt. `createSchedulePlane` composes it here over the live
 *   child, exactly as the schedule page link does, so a command and the page
 *   cannot disagree about what the engine answered. The projections from that
 *   vocabulary into the page's rows already live beside the link and are reused.
 *
 * Why the listing is scoped and then checked
 *   The route answers for the agent a request names, so the listing names the
 *   panel's pair and every row is checked against the panel's agent before it is
 *   printed. A row naming another agent is refused rather than drawn as this
 *   panel's, which is the same rule the page link applies.
 *
 * Why a write ends in a read
 *   A write receipt carries no next run, and the engine projects one only while
 *   answering a list or a get. A pause, a resume and a create are therefore
 *   followed by the read their receipt points at, and the receipt prints the
 *   engine's post-write state rather than a value the write never carried.
 *
 * Why a trigger's lost answer is not a failure
 *   A run the reader asked for may have started before the answer was lost, so a
 *   timeout, a dropped link or an unreadable answer is reported as unknown and
 *   pointed at the run history. Only an answer that proves nothing was sent --
 *   an unreadable request, a missing claim, a task that is not there, an engine
 *   that declined -- is a refusal, and a refusal keeps the reader's line.
 */

import {
  createScheduleActions,
  type CommandCall,
  type CommandReply,
  type ScheduleFailure,
} from "@haruyuki/core";
import type {
  SchedulePageCreateAnswer,
  SchedulePageNextRun,
  SchedulePageRunPage,
  SchedulePageTask,
  SchedulePageTriggerOutcome,
} from "@haruyuki/ui";

import type { PanelCommandDispatch, PanelCommandScope } from "../shared/panel-command-messages.js";
import type { AgentCommandSource } from "./agent-command-owner.js";
import {
  createScheduleCommandPort,
  pageCreatedOf,
  pageDeleteReceiptOf,
  pageRunPageOf,
  pageTaskOf,
  pageTriggerOutcomeOf,
  pageWriteReceiptOf,
  parseCreateLine,
  type ScheduleReceiptValue,
} from "./schedule-page-port.js";

/** The canonical paths, in the spellings the command tree declares. */
export const SCHEDULE_COMMAND_PATHS = Object.freeze({
  hub: "schedule",
  list: "schedule list",
  show: "schedule show",
  add: "schedule add",
  run: "schedule run",
  pause: "schedule pause",
  resume: "schedule resume",
  delete: "schedule delete",
  logs: "schedule logs",
} as const);

/** The panel's owner id for these rows. */
export const SCHEDULE_COMMAND_OWNER = "schedule" as const;

/** The paths the panel's whitelist must carry for these commands to arrive. */
export const SCHEDULE_COMMAND_ACTION_PATHS: readonly string[] = Object.freeze(
  Object.values(SCHEDULE_COMMAND_PATHS),
);

/** The usage line each path repeats when its window refuses a line. */
const USAGE: Readonly<Record<string, string>> = Object.freeze({
  [SCHEDULE_COMMAND_PATHS.hub]: "usage: /schedule list|show|add|run|pause|resume|delete|logs",
  [SCHEDULE_COMMAND_PATHS.list]: "usage: /schedule list [--all]",
  [SCHEDULE_COMMAND_PATHS.show]: "usage: /schedule show <id|name>",
  [SCHEDULE_COMMAND_PATHS.add]: "usage: /schedule add [--cron <expr> --prompt <text> ...]",
  [SCHEDULE_COMMAND_PATHS.run]: "usage: /schedule run <id|name>",
  [SCHEDULE_COMMAND_PATHS.pause]: "usage: /schedule pause <id|name>",
  [SCHEDULE_COMMAND_PATHS.resume]: "usage: /schedule resume <id|name>",
  [SCHEDULE_COMMAND_PATHS.delete]: "usage: /schedule delete <id|name>",
  [SCHEDULE_COMMAND_PATHS.logs]: "usage: /schedule logs <id|name>",
});

/** @param path one canonical path @returns its usage line */
function usageOf(path: string): string {
  return USAGE[path] ?? `usage: /${path}`;
}

/** @param path a canonical path @returns whether this dispatcher carries it */
export function scheduleCommandCarries(path: string): boolean {
  return (SCHEDULE_COMMAND_ACTION_PATHS as readonly string[]).includes(path);
}

/** One wired path's plan. */
type SchedulePlan =
  | { readonly kind: "hub" }
  | { readonly kind: "list"; readonly allAgents: boolean }
  | { readonly kind: "show"; readonly ref: string }
  | { readonly kind: "add"; readonly line: string }
  | { readonly kind: "run"; readonly ref: string }
  | { readonly kind: "pause"; readonly ref: string }
  | { readonly kind: "resume"; readonly ref: string }
  | { readonly kind: "delete"; readonly ref: string }
  | { readonly kind: "logs"; readonly ref: string };

/** What one plan answers, or the sentence the line is refused with. */
type PlanReading =
  | { readonly ok: true; readonly plan: SchedulePlan }
  | { readonly ok: false; readonly reason: string };

/** @param raw a line's arguments @returns its tokens */
function tokensOf(raw: string): readonly string[] {
  const trimmed = raw.trim();

  return trimmed === "" ? [] : trimmed.split(/\s+/u);
}

/**
 * Read one task-addressed line: the whole argument is the task reference.
 *
 * A task's name may contain spaces, so the reference is the rest of the line
 * rather than its first word; an id never contains one, so both resolve.
 *
 * @param raw everything after the path @param path the path being read
 * @returns the reference, or the usage line the line is refused with
 */
function readTaskRef(
  raw: string,
  path: string,
): { readonly ok: true; readonly ref: string } | { readonly ok: false; readonly reason: string } {
  const ref = raw.trim().replace(/\s+/gu, " ");

  return ref === "" ? { ok: false, reason: usageOf(path) } : { ok: true, ref };
}

/**
 * Read one wired path's arguments.
 *
 * @param path one canonical path from {@link SCHEDULE_COMMAND_PATHS}
 * @param raw everything the reader typed after it
 * @returns the plan, or the sentence the line is refused with
 */
export function readScheduleCommandArguments(path: string, raw: string): PlanReading {
  const words = tokensOf(raw);

  switch (path) {
    case SCHEDULE_COMMAND_PATHS.hub:
      return words.length === 0
        ? { ok: true, plan: { kind: "hub" } }
        : { ok: false, reason: usageOf(path) };
    case SCHEDULE_COMMAND_PATHS.list: {
      const refused = words.some((word) => word !== "--all");

      return refused || words.length > 1
        ? { ok: false, reason: usageOf(path) }
        : { ok: true, plan: { kind: "list", allAgents: words.length === 1 } };
    }
    case SCHEDULE_COMMAND_PATHS.add: {
      const line = raw.trim();

      return line === ""
        ? {
            ok: false,
            reason: `${usageOf(path)} -- the create grammar needs its flags.`,
          }
        : { ok: true, plan: { kind: "add", line } };
    }
    case SCHEDULE_COMMAND_PATHS.show:
    case SCHEDULE_COMMAND_PATHS.run:
    case SCHEDULE_COMMAND_PATHS.pause:
    case SCHEDULE_COMMAND_PATHS.resume:
    case SCHEDULE_COMMAND_PATHS.delete:
    case SCHEDULE_COMMAND_PATHS.logs: {
      const read = readTaskRef(raw, path);

      if (!read.ok) return read;

      const kind = path.slice("schedule ".length) as
        "show" | "run" | "pause" | "resume" | "delete" | "logs";

      return { ok: true, plan: { kind, ref: read.ref } };
    }
    default:
      return { ok: false, reason: usageOf(path) };
  }
}

/** The shortest id prefix the engine's own rows print. */
const SHORT_ID_CHARS = 8;

/** @param id a task id @returns the id the engine's rows print */
export function scheduleShortId(id: string): string {
  return id.length > SHORT_ID_CHARS ? id.slice(0, SHORT_ID_CHARS) : id;
}

/** @param rows the listed tasks @param ref what the reader typed @returns the row or a refusal */
export function resolveScheduleTask<T extends { readonly id: string; readonly name: string }>(
  rows: readonly T[],
  ref: string,
): { readonly ok: true; readonly task: T } | { readonly ok: false; readonly reason: string } {
  const byId = rows.find((row) => row.id === ref);

  if (byId !== undefined) return { ok: true, task: byId };

  const byShortId = rows.filter((row) => scheduleShortId(row.id) === ref);

  if (byShortId.length === 1) return { ok: true, task: byShortId[0] as T };

  if (byShortId.length > 1) {
    return {
      ok: false,
      reason: `"${ref}" matches ${String(byShortId.length)} tasks; use the full id: ${byShortId
        .map((row) => row.id)
        .join(", ")}`,
    };
  }

  const byName = rows.filter((row) => row.name === ref);

  if (byName.length === 1) return { ok: true, task: byName[0] as T };

  if (byName.length > 1) {
    return {
      ok: false,
      reason: `"${ref}" matches ${String(
        byName.length,
      )} tasks; use an id: ${byName.map((row) => scheduleShortId(row.id)).join(", ")}`,
    };
  }

  return { ok: false, reason: `Task ${ref} not found` };
}

/* ------------------------------------------------------------------------- */
/* The receipts                                                              */
/* ------------------------------------------------------------------------- */

/** @param nextRun the engine's read-time projection @returns what the receipt prints */
function nextRunText(nextRun: SchedulePageNextRun): string {
  if (nextRun.state === "not-in-receipt") return "not in this receipt";

  return nextRun.at ?? "no wake is scheduled";
}

/** One row, in the columns the panel's list draws. */
function taskLine(task: SchedulePageTask): string {
  const paused = task.pausedReason === null ? "" : ` (${task.pausedReason})`;
  const target =
    task.target === null
      ? "destination not reported"
      : task.target.kind === "new"
        ? task.target.hidden
          ? "a new hidden conversation"
          : "a new conversation"
        : `conversation ${task.target.conversationId}`;

  return `${scheduleShortId(task.id)}  ${task.name}  ${task.status}${paused}  ${task.cron} (${
    task.timezone
  })  ${task.type ?? "type not reported"} -> ${target}; next: ${nextRunText(task.nextRun)}`;
}

/** @param tasks the rows @param scope the pair they were read for @returns the receipt */
export function scheduleListReceipt(tasks: readonly SchedulePageTask[], scope: string): string {
  if (tasks.length === 0) return `schedule list for ${scope}: no tasks are scheduled`;

  return [
    `schedule list for ${scope}: ${String(tasks.length)} task(s)`,
    ...tasks.map((task) => `- ${taskLine(task)}`),
  ].join("\n");
}

/** @param task one task @param scope the pair it was read for @returns the receipt */
export function scheduleShowReceipt(task: SchedulePageTask, scope: string): string {
  return [
    `schedule show ${scheduleShortId(task.id)} for ${scope}: ${task.name} (${task.id})`,
    `type: ${task.type ?? "not reported"}`,
    `schedule: ${task.cron} · ${task.timezone}`,
    `status: ${task.status}${task.pausedReason === null ? "" : ` (paused: ${task.pausedReason})`}`,
    `permission: ${task.permission ?? "not reported"}`,
    `next: ${nextRunText(task.nextRun)}`,
  ].join("\n");
}

/**
 * The receipt for a pause or a resume, after the task was read back.
 *
 * @param path the canonical path the reader typed
 * @param scope the pair it was written for
 * @param readback the task as the read reported it, or the sentence saying the read failed
 * @param warning the engine's advisory sentence, when it wrote one
 * @returns the receipt the input area draws
 */
export function scheduleWriteReceipt(
  path: string,
  scope: string,
  readback:
    | { readonly ok: true; readonly task: SchedulePageTask }
    | { readonly ok: false; readonly detail: string },
  warning: string | null,
): string {
  const lines = [`${path} for ${scope}: the engine answered the write`];

  lines.push(
    readback.ok
      ? `task after the write: ${taskLine(readback.task)}`
      : `the task could not be read back after the write: ${readback.detail}\nRun /schedule list to read it again.`,
  );

  if (warning !== null) lines.push(`engine warning: ${warning}`);

  return lines.join("\n");
}

/** @param outcome the trigger acknowledgement @param reference what the reader named @param scope the pair @returns the receipt */
export function scheduleRunReceipt(
  outcome: SchedulePageTriggerOutcome,
  reference: string,
  scope: string,
): string {
  if (outcome.state === "started") {
    return `schedule run ${reference} for ${scope}: started${
      outcome.runId === null ? "" : ` (run id ${outcome.runId})`
    }`;
  }

  return `schedule run ${reference} for ${scope}: the run may or may not have started (${
    outcome.cause ?? "the answer was not confirmed"
  }). Read /schedule logs ${reference} to see whether it ran; a second run would be another run.`;
}

/** @param found whether the engine still held the task @param reference what the reader named @param scope the pair @returns the receipt */
export function scheduleDeleteReceipt(found: boolean, reference: string, scope: string): string {
  return found
    ? `schedule delete ${reference} for ${scope}: the engine deleted the task`
    : `schedule delete ${reference} for ${scope}: the engine no longer held that task, so nothing was deleted`;
}

/** One run-log entry, in the columns the run history draws. */
function runEntryLine(entry: SchedulePageRunPage["entries"][number]): string {
  const outcome = entry.runOutcome ?? entry.outcome ?? entry.status ?? "outcome unknown";
  const detail = entry.error ?? entry.reason ?? entry.summary;
  const runId = entry.runId === null ? "" : ` [${entry.runId}]`;

  return `- ${new Date(entry.ts).toISOString()} ${outcome}${runId}${
    detail === null ? "" : `: ${detail}`
  }`;
}

/** @param page one run page @param task the task @param scope the pair @returns the receipt */
export function scheduleLogsReceipt(
  page: SchedulePageRunPage,
  task: SchedulePageTask,
  scope: string,
): string {
  const lines = [
    `schedule logs ${scheduleShortId(task.id)} for ${scope}: ${String(
      page.entries.length,
    )} of ${String(page.total)} run record(s)`,
  ];

  if (page.entries.length === 0) lines.push("no run has been recorded for this task");
  else lines.push(...page.entries.map(runEntryLine));

  if (page.hasMore) {
    lines.push(
      `older runs exist beyond this page (offset ${String(
        page.offset,
      )} of ${String(page.total)}); the schedule page shows the rest.`,
    );
  }

  return lines.join("\n");
}

/** @param answer the created answer @param scope the pair @returns the receipt */
export function scheduleCreatedReceipt(
  answer: SchedulePageCreateAnswer,
  scope: string,
  readback?:
    | { readonly ok: true; readonly task: SchedulePageTask }
    | { readonly ok: false; readonly detail: string },
): string {
  if (answer.state !== "created") {
    return `schedule add for ${scope}: the create answer carried no task, so nothing is stated here.`;
  }

  const receipt = answer.receipt;
  const task = receipt.task;
  const lines = [
    task === null
      ? `schedule add for ${scope}: the engine answered that a task was created, but its receipt carried no task; run /schedule list to find it.`
      : `schedule add for ${scope}: created ${task.name} (${task.id})`,
  ];

  if (task !== null) lines.push(`schedule: ${task.cron} (${task.timezone})`);
  if (receipt.warning !== null) lines.push(`engine warning: ${receipt.warning}`);

  if (readback !== undefined) {
    lines.push(
      readback.ok
        ? `task after the create: ${taskLine(readback.task)}`
        : `the created task could not be read back: ${readback.detail}\nRun /schedule list to find it.`,
    );
  }

  return lines.join("\n");
}

/* ------------------------------------------------------------------------- */
/* The dispatcher                                                            */
/* ------------------------------------------------------------------------- */

/** What the dispatcher needs from the extension host. */
export interface ScheduleCommandDispatchDeps {
  /** The live connection and one validated command for the current child. */
  readonly source: AgentCommandSource;
  /** Diagnostic sink: codes only, never a task's text. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The panel channel's half of the schedule commands. */
export interface ScheduleCommandDispatch extends PanelCommandDispatch {
  /**
   * @param path a canonical tree path
   * @returns whether this dispatcher carries it
   */
  handles(path: string): boolean;
}

/** The one owner entry the panel command chain registers. */
export interface ScheduleCommandOwner {
  /** The owner id the action table's rows name. */
  readonly owner: typeof SCHEDULE_COMMAND_OWNER;
  /** The dispatcher, read when a path is routed. */
  readonly current: () => ScheduleCommandDispatch;
}

/** One refusal that proves nothing was sent. */
function refused(detail: string): CommandReply {
  return { ok: false, code: "REJECTED", detail };
}

/** One lost answer: the request may have left, so the page keeps it unknown. */
function unanswered(detail: string): CommandReply {
  return { ok: false, code: "TIMEOUT", detail };
}

/** One receipt for the input area. */
function completed(output: string): CommandReply {
  return { ok: true, completion: "answered", data: { output } };
}

/**
 * Turn one failed schedule answer into the panel's reply.
 *
 * @param failure the data plane's failure
 * @returns the panel's reply
 */
function replyOf(failure: ScheduleFailure): CommandReply {
  const sentence = failure.engineText === null ? failure.message : failure.engineText;

  switch (failure.code) {
    case "invalid-input":
    case "not-found":
    case "refused":
    case "unsupported":
      return refused(sentence);
    default:
      return unanswered(failure.message);
  }
}

/** The sentence the hub answers with, before the usage line. */
const HUB_SENTENCE =
  "the schedule words this build runs: list, show, add, run, pause, resume, delete, logs.";

/**
 * One pause or resume answer, as the data plane settles it.
 *
 * The receipt and its failure are read from the action's own signature: core
 * does not publish the result union on its entry point, and restating it here
 * keeps the value the page's projection takes exactly the type that projection
 * declares.
 */
type ReceiptResult =
  | { readonly ok: true; readonly value: ScheduleReceiptValue }
  | { readonly ok: false; readonly error: ScheduleFailure };

/** The sentence a widened listing is refused with. */
const NO_WIDE_LISTING =
  "listing every agent's tasks is not exposed by this panel's schedule route, so nothing was listed; /schedule list reads this agent's tasks.";

/** The sentence a listing naming another agent is refused with. */
const FOREIGN_LISTING =
  "the listing named a task belonging to another agent, so nothing was drawn.";

/**
 * Build the schedule command dispatcher over the live child.
 *
 * @param deps the live connection and the diagnostic sink
 * @returns the panel channel's half of the schedule commands
 */
export function createScheduleCommandDispatch(
  deps: ScheduleCommandDispatchDeps,
): ScheduleCommandDispatch {
  const log = deps.log ?? ((): void => undefined);

  /**
   * The command route to the live child.
   *
   * The home is read when a command runs rather than when the dispatcher is
   * built: a reconnect between two commands moves the child, and a captured home
   * would send a request to the connection the reader has left.
   */
  const invoke = (call: CommandCall): Promise<CommandReply> => {
    const live = deps.source.connection();

    return deps.source.invoke(live.home, call);
  };

  const actions = createScheduleActions(createScheduleCommandPort(invoke));

  /** List the panel's tasks, refusing any row that names another agent. */
  const listTasks = async (
    scope: PanelCommandScope,
  ): Promise<
    | { readonly ok: true; readonly tasks: readonly SchedulePageTask[] }
    | { readonly ok: false; readonly reply: CommandReply }
  > => {
    const settled = await actions.list({
      agentId: scope.agentId,
      ...(scope.conversationId === "" ? {} : { conversationId: scope.conversationId }),
    });

    if (!settled.ok) return { ok: false, reply: replyOf(settled.error) };

    if (!settled.value.every((task) => task.agentId === scope.agentId)) {
      log("SCHEDULE_COMMAND_FOREIGN_LISTING", {});

      return { ok: false, reply: refused(FOREIGN_LISTING) };
    }

    return { ok: true, tasks: settled.value.map(pageTaskOf) };
  };

  /** Resolve one task reference against the panel's scoped listing. */
  const resolve = async (
    scope: PanelCommandScope,
    reference: string,
  ): Promise<
    | { readonly ok: true; readonly task: SchedulePageTask }
    | { readonly ok: false; readonly reply: CommandReply }
  > => {
    const listed = await listTasks(scope);

    if (!listed.ok) return { ok: false, reply: listed.reply };

    const found = resolveScheduleTask(listed.tasks, reference);

    return found.ok ? { ok: true, task: found.task } : { ok: false, reply: refused(found.reason) };
  };

  /** Read one task back after a write, in the page's row shape. */
  const readBack = async (
    taskId: string,
  ): Promise<
    | { readonly ok: true; readonly task: SchedulePageTask }
    | { readonly ok: false; readonly detail: string }
  > => {
    const settled = await actions.get(taskId);

    return settled.ok
      ? { ok: true, task: pageTaskOf(settled.value) }
      : { ok: false, detail: settled.error.engineText ?? settled.error.message };
  };

  const list = async (scope: PanelCommandScope, allAgents: boolean): Promise<CommandReply> => {
    if (allAgents) return refused(NO_WIDE_LISTING);

    const listed = await listTasks(scope);

    return listed.ok
      ? completed(scheduleListReceipt(listed.tasks, `${scope.agentId}/${scope.conversationId}`))
      : listed.reply;
  };

  const show = async (scope: PanelCommandScope, reference: string): Promise<CommandReply> => {
    const resolved = await resolve(scope, reference);

    if (!resolved.ok) return resolved.reply;

    const settled = await actions.get(resolved.task.id);

    return settled.ok
      ? completed(
          scheduleShowReceipt(
            pageTaskOf(settled.value),
            `${scope.agentId}/${scope.conversationId}`,
          ),
        )
      : replyOf(settled.error);
  };

  const create = async (scope: PanelCommandScope, line: string): Promise<CommandReply> => {
    const parsed = parseCreateLine(line, scope.agentId, new Date());

    if (parsed.kind === "invalid") {
      return refused(
        [
          "the create line was not sent; the engine client's grammar refused it.",
          ...parsed.issues.map((issue) => `- ${issue.message}`),
        ].join("\n"),
      );
    }

    const added = await actions.add(parsed.input);

    if (!added.ok) return replyOf(added.error);

    const receipt = pageWriteReceiptOf(added.value);
    const named = added.value.task;

    // The receipt named the task, so it is read back before the receipt states
    // the engine's stored state; the create's own answer is not that state. A
    // failed read is said beside the created receipt, never turned into a refusal
    // that would invite a second create.
    const readback = named === null ? undefined : await readBack(named.id);

    return completed(scheduleCreatedReceipt(pageCreatedOf(receipt), scopeText(scope), readback));
  };

  const write = async (
    scope: PanelCommandScope,
    path: string,
    reference: string,
    call: (taskId: string) => Promise<ReceiptResult>,
  ): Promise<CommandReply> => {
    const resolved = await resolve(scope, reference);

    if (!resolved.ok) return resolved.reply;

    const settled = await call(resolved.task.id);

    if (!settled.ok) return replyOf(settled.error);

    const receipt = pageWriteReceiptOf(settled.value);

    return completed(
      scheduleWriteReceipt(
        path,
        scopeText(scope),
        await readBack(resolved.task.id),
        receipt.warning,
      ),
    );
  };

  const trigger = async (scope: PanelCommandScope, reference: string): Promise<CommandReply> => {
    const resolved = await resolve(scope, reference);

    if (!resolved.ok) return resolved.reply;

    const settled = await actions.trigger(resolved.task.id);

    if (!settled.ok) {
      const cause = triggerUnknownCause(settled.error);

      return cause === null
        ? replyOf(settled.error)
        : completed(scheduleRunReceipt({ state: "unknown", cause }, reference, scopeText(scope)));
    }

    return completed(
      scheduleRunReceipt(pageTriggerOutcomeOf(settled.value), reference, scopeText(scope)),
    );
  };

  const remove = async (scope: PanelCommandScope, reference: string): Promise<CommandReply> => {
    const resolved = await resolve(scope, reference);

    if (!resolved.ok) return resolved.reply;

    const settled = await actions.delete(resolved.task.id);

    if (!settled.ok) return replyOf(settled.error);

    const receipt = pageDeleteReceiptOf(settled.value);

    return completed(scheduleDeleteReceipt(receipt.found, reference, scopeText(scope)));
  };

  const logs = async (scope: PanelCommandScope, reference: string): Promise<CommandReply> => {
    const resolved = await resolve(scope, reference);

    if (!resolved.ok) return resolved.reply;

    const settled = await actions.runs({ taskId: resolved.task.id });

    return settled.ok
      ? completed(
          scheduleLogsReceipt(pageRunPageOf(settled.value), resolved.task, scopeText(scope)),
        )
      : replyOf(settled.error);
  };

  const hub = (): CommandReply =>
    completed(`${HUB_SENTENCE} ${usageOf(SCHEDULE_COMMAND_PATHS.hub)}`);

  /** Run one plan this dispatcher read off the reader's line. */
  const perform = (scope: PanelCommandScope, plan: SchedulePlan): Promise<CommandReply> => {
    switch (plan.kind) {
      case "hub":
        return Promise.resolve(hub());
      case "list":
        return list(scope, plan.allAgents);
      case "show":
        return show(scope, plan.ref);
      case "add":
        return create(scope, plan.line);
      case "run":
        return trigger(scope, plan.ref);
      case "pause":
        return write(scope, SCHEDULE_COMMAND_PATHS.pause, plan.ref, (taskId) =>
          actions.pause(taskId),
        );
      case "resume":
        return write(scope, SCHEDULE_COMMAND_PATHS.resume, plan.ref, (taskId) =>
          actions.resume(taskId),
        );
      case "delete":
        return remove(scope, plan.ref);
      case "logs":
        return logs(scope, plan.ref);
    }
  };

  return {
    handles(path: string): boolean {
      return scheduleCommandCarries(path);
    },

    async run(scope: PanelCommandScope, path: string, args: string): Promise<CommandReply> {
      if (!scheduleCommandCarries(path)) {
        return refused("this dispatcher does not carry that schedule word");
      }

      const reading = readScheduleCommandArguments(path, args);

      if (!reading.ok) return refused(reading.reason);

      // A request sent on a connection this host does not serve would be refused
      // by the command layer after a hop; refusing it here names the real fact.
      const live = deps.source.connection();

      if (live.phase !== "connected" || live.home === "") {
        return refused("the engine is not connected, so the schedule request was not sent.");
      }

      return perform(scope, reading.plan);
    },
  };
}

/** @param scope a host-verified binding @returns the pair the receipts name */
function scopeText(scope: PanelCommandScope): string {
  return `${scope.agentId}/${scope.conversationId}`;
}

/**
 * Whether a failed trigger leaves the run's outcome unknown.
 *
 * A timeout, a dropped link or an unreadable answer cannot exclude a run that
 * started as the client stopped hearing answers, so the page is told unknown and
 * pointed at the history rather than invited to trigger a second run.
 *
 * @param failure the data plane's failure
 * @returns the cause to record, or `null` for a real refusal
 */
function triggerUnknownCause(failure: ScheduleFailure): string | null {
  switch (failure.code) {
    case "timeout":
    case "unavailable":
    case "malformed-reply":
      return failure.code;
    default:
      return null;
  }
}

/**
 * Build the owner entry the panel command chain registers.
 *
 * @param deps the live connection and the diagnostic sink
 * @returns the owner entry
 */
export function createScheduleCommandOwner(
  deps: ScheduleCommandDispatchDeps,
): ScheduleCommandOwner {
  const dispatch = createScheduleCommandDispatch(deps);

  return { owner: SCHEDULE_COMMAND_OWNER, current: () => dispatch };
}
