/**
 * The `/schedule` family's desktop section: eight words and their receipts over
 * the scheduled-task route the page already mounts.
 *
 * ## Why the section drives the page's own transport
 *
 * The schedule page lists tasks, reads one, starts a run, pauses, resumes,
 * deletes, reads run history and creates from a typed line through one route. Its
 * container already decodes every one of those answers. A command that asked the
 * engine another way would be a second answer to the same question, so this
 * section builds the page's transport over the pane's bridge and decodes its
 * answers with the same pure functions; it adds no channel, no claim and no
 * second listing.
 *
 * ## Why a write ends in a read
 *
 * A pause, a resume and a create answer with a receipt, and the engine projects
 * `next_run_at` only while answering a list or a get. The write's receipt is
 * therefore reported as the write's answer, and the task is read back before the
 * receipt states its status or its next wake -- a receipt that filled those in
 * from the write would be drawing a value the engine never projected.
 *
 * ## Why a trigger's lost answer is not a failure
 *
 * A run the reader asked for may have started before the answer was lost, so a
 * timeout, a dropped link, a stale pane or an unreadable answer is reported as
 * unknown and pointed at the run history. Only an answer that proves nothing was
 * sent -- an unreadable request, a missing or moved claim, a task that is not
 * there, an engine that said no -- is a refusal, and a refusal keeps the reader's
 * line.
 *
 * ## Why `--all` and extra-word refusals keep the line
 *
 * The route cannot widen a listing to every agent, so `/schedule list --all` is
 * refused with that limit named rather than answered with one agent's tasks. The
 * same is true of every line this side cannot turn into a plan: the sentence says
 * what the line needs and the reader's words stay where they typed them.
 */

import {
  createDomainActionCatalog,
  type DomainAction,
  type DomainActionCatalog,
  type DomainActionGroup,
  type ReloadCommandResult,
  type SchedulePageCreateAnswer,
  type SchedulePageFailure,
  type SchedulePageNextRun,
  type SchedulePageRunPage,
  type SchedulePageTask,
  type SchedulePageTriggerOutcome,
} from "@haruyuki/ui";

import {
  domainActionSection,
  type PaneCommandSection,
} from "./conversation-command-composition.js";
import {
  readScheduleCommandArguments,
  resolveScheduleTaskRef,
  SCHEDULE_COMMAND_PATHS,
  scheduleShortId,
  scheduleUsageOf,
  type ScheduleCommandPlan,
} from "./schedule-command-words.js";
import {
  scheduleCreateAnswerOf,
  scheduleDeleteReceiptOf,
  scheduleFailureOf,
  scheduleReadTask,
  scheduleReadTasks,
  scheduleRunPageOf,
  scheduleTriggerOutcomeOf,
  scheduleTriggerUnknownCauseOf,
  scheduleWriteReceiptOf,
  type SchedulePageTransport,
  type ScheduleTransportFailure,
} from "./schedule-page-state.js";
import { createScheduleTransport } from "./schedule-transport.js";

/** The one action id each wired path carries. */
type ScheduleCommandVerb =
  "hub" | "list" | "show" | "add" | "run" | "pause" | "resume" | "delete" | "logs";

/** The words this section advertises, in the tree's spellings. */
const SCHEDULE_ACTIONS: DomainActionGroup = {
  domain: "schedule",
  actions: [
    { action: "hub", kind: "read", path: SCHEDULE_COMMAND_PATHS.hub },
    { action: "list", kind: "read", path: SCHEDULE_COMMAND_PATHS.list },
    { action: "show", kind: "read", path: SCHEDULE_COMMAND_PATHS.show },
    { action: "add", kind: "write", path: SCHEDULE_COMMAND_PATHS.add },
    { action: "run", kind: "write", path: SCHEDULE_COMMAND_PATHS.run },
    { action: "pause", kind: "write", path: SCHEDULE_COMMAND_PATHS.pause },
    { action: "resume", kind: "write", path: SCHEDULE_COMMAND_PATHS.resume },
    { action: "delete", kind: "write", path: SCHEDULE_COMMAND_PATHS.delete },
    { action: "logs", kind: "read", path: SCHEDULE_COMMAND_PATHS.logs },
  ],
};

/** The typed table this section advertises. */
export const DESKTOP_SCHEDULE_COMMAND_CATALOG: DomainActionCatalog =
  createDomainActionCatalog(SCHEDULE_ACTIONS);

/** The paths the table above carries, as a lookup the runner checks once. */
const WIRED_PATHS: ReadonlySet<string> = new Set(Object.values(SCHEDULE_COMMAND_PATHS));

/** The one member of the preload bridge this section uses. */
export interface ScheduleCommandBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** The claim one pane's bind issued, in the transport's own shape. */
export interface ScheduleCommandClaim {
  readonly token: string;
  readonly agentId: string;
  readonly conversationId: string;
}

/** What the window supplies to build one pane's section. */
export interface ScheduleCommandSectionInput {
  /** The preload bridge, or `null` when the page has none. */
  readonly bridge: ScheduleCommandBridge | null;
  /** The pane's confirmed binding, or `null` before one is settled. */
  readonly binding: { readonly agentId: string; readonly conversationId: string } | null;
  /** The pane claim, read at press time: a re-bind replaces the token. */
  readonly claim: () => string | null;
}

/* ------------------------------------------------------------------------- */
/* Reading a task row into the receipt's own words                           */
/* ------------------------------------------------------------------------- */

/** @param target a task's destination @returns what the receipt prints */
function targetText(task: SchedulePageTask): string {
  const target = task.target;

  if (target === null) return "destination not reported";
  if (target.kind === "new") {
    return target.hidden ? "a new hidden conversation" : "a new conversation";
  }

  return `conversation ${target.conversationId}`;
}

/** @param nextRun the engine's read-time projection @returns what the receipt prints */
export function scheduleNextRunText(nextRun: SchedulePageNextRun): string {
  if (nextRun.state === "not-in-receipt") return "not in this receipt";

  return nextRun.at ?? "no wake is scheduled";
}

/** One row, in the columns the panel's list draws. */
export function scheduleTaskLine(task: SchedulePageTask): string {
  const paused = task.pausedReason === null ? "" : ` (${task.pausedReason})`;

  return `${scheduleShortId(task.id)}  ${task.name}  ${task.status}${paused}  ${task.cron} (${task.timezone})  ${task.type ?? "type not reported"} -> ${targetText(task)}; next: ${scheduleNextRunText(task.nextRun)}`;
}

/**
 * The receipt for `/schedule list`.
 *
 * @param tasks the rows the listing returned
 * @param scope the agent and conversation the read was filed under
 * @returns the receipt the input area draws
 */
export function scheduleListReceipt(tasks: readonly SchedulePageTask[], scope: string): string {
  if (tasks.length === 0) return `schedule list for ${scope}: no tasks are scheduled`;

  return [
    `schedule list for ${scope}: ${String(tasks.length)} task(s)`,
    ...tasks.map((task) => `- ${scheduleTaskLine(task)}`),
  ].join("\n");
}

/**
 * The receipt for `/schedule show`.
 *
 * @param task the task the engine returned
 * @param scope the agent and conversation the read was filed under
 * @returns the receipt the input area draws
 */
export function scheduleShowReceipt(task: SchedulePageTask, scope: string): string {
  return [
    `schedule show ${scheduleShortId(task.id)} for ${scope}: ${task.name} (${task.id})`,
    `type: ${task.type ?? "not reported"}`,
    `target: ${targetText(task)}`,
    `schedule: ${task.cron} · ${task.timezone}`,
    `status: ${task.status}${task.pausedReason === null ? "" : ` (paused: ${task.pausedReason})`}`,
    `permission: ${task.permission ?? "not reported"}`,
    `next: ${scheduleNextRunText(task.nextRun)}`,
  ].join("\n");
}

/**
 * The receipt for a pause or a resume, after the task was read back.
 *
 * @param path the canonical path the reader typed
 * @param scope the agent and conversation the write was filed under
 * @param readback the task as the read after the write reported it, or the sentence saying the read failed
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
      ? `task after the write: ${scheduleTaskLine(readback.task)}`
      : `the task could not be read back after the write: ${readback.detail}\nRun /schedule list to read it again.`,
  );

  if (warning !== null) lines.push(`engine warning: ${warning}`);

  return lines.join("\n");
}

/**
 * The receipt for `/schedule run`.
 *
 * `started` is the engine's acknowledgement, and only it is drawn as started; an
 * unknown answer names itself and the read that settles it.
 *
 * @param outcome the trigger acknowledgement
 * @param reference what the reader named
 * @param scope the agent and conversation the run was filed under
 * @returns the receipt the input area draws
 */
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

/**
 * The receipt for `/schedule delete`.
 *
 * `found: false` is an answer: the row was already gone, and saying so is the
 * honest report of a delete the engine did not need to perform.
 *
 * @param found whether the engine still held the task
 * @param reference what the reader named
 * @param scope the agent and conversation the delete was filed under
 * @returns the receipt the input area draws
 */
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

/**
 * The receipt for `/schedule logs`.
 *
 * The paging fields are the engine's own, so a page that is not the whole history
 * says how many runs exist rather than reading as the complete log.
 *
 * @param page one page of the run history
 * @param task the task the page belongs to
 * @param scope the agent and conversation the read was filed under
 * @returns the receipt the input area draws
 */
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

/**
 * The receipt for `/schedule add` when the task was created.
 *
 * The receipt's task is the engine naming what it stored; when it carried none,
 * the sentence says the creation is not confirmed instead of looking the task up
 * by a name two tasks may share.
 *
 * @param answer the created answer
 * @param scope the agent and conversation the create was filed under
 * @returns the receipt the input area draws
 */
export function scheduleCreatedReceipt(
  answer: Extract<SchedulePageCreateAnswer, { readonly state: "created" }>,
  scope: string,
): string {
  const receipt = answer.receipt;
  const task = receipt.task;
  const lines = [
    task === null
      ? `schedule add for ${scope}: the engine answered that a task was created, but its receipt carried no task; run /schedule list to find it.`
      : `schedule add for ${scope}: created ${task.name} (${task.id})`,
  ];

  if (task !== null) lines.push(`schedule: ${task.cron} (${task.timezone})`);

  if (receipt.warning !== null) lines.push(`engine warning: ${receipt.warning}`);

  return lines.join("\n");
}

/**
 * The sentence a create refused before sending is refused with.
 *
 * The grammar's own flag and missing-group vocabulary is forwarded verbatim: it is
 * the engine client's grammar, and a sentence this side invented would name
 * different flags than the ones the reader's line used.
 *
 * @param issues the grammar's refusals
 * @returns the sentence, one line per issue
 */
export function scheduleCreateRefusal(issues: readonly { readonly message: string }[]): string {
  return [
    "the create line was not sent; the engine client's grammar refused it.",
    ...issues.map((issue) => `- ${issue.message}`),
  ].join("\n");
}

/* ------------------------------------------------------------------------- */
/* The section                                                               */
/* ------------------------------------------------------------------------- */

/** The sentence a pane without a claim is refused with. */
const NO_CLAIM = "this pane has no verified claim yet, so the schedule request was not sent.";

/** The sentence the hub answers with, before the usage line. */
const HUB_SENTENCE =
  "the schedule words this build runs: list, show, add, run, pause, resume, delete, logs.";

/** The sentence a widened listing is refused with. */
const NO_WIDE_LISTING =
  "listing every agent's tasks is not exposed by this shell's schedule route, so nothing was listed; /schedule list reads this agent's tasks.";

/**
 * Turn one failed answer into the run's arm.
 *
 * The route classifies its own failures. The classifications that prove nothing
 * reached the engine keep the reader's line with the engine's sentence; the ones
 * that may have happened after the request left are unknown.
 *
 * @param failure the page's failure branch
 * @returns the run's arm
 */
function refusalOf(failure: SchedulePageFailure): ReloadCommandResult {
  switch (failure.code) {
    case "invalid-input":
    case "not-found":
    case "refused":
    case "unsupported":
      return { kind: "refused", reason: failure.engineText ?? failure.message };
    default:
      return { kind: "unknown" };
  }
}

/** @param failure the transport's classified refusal @returns the run's arm */
function transportFailureOf(failure: ScheduleTransportFailure): ReloadCommandResult {
  return refusalOf(scheduleFailureOf(failure));
}

/** What one task-addressed command needs before it can run. */
type Resolved =
  | { readonly ok: true; readonly task: SchedulePageTask }
  | { readonly ok: false; readonly result: ReloadCommandResult };

/**
 * Build the schedule section one pane contributes to its command slot.
 *
 * @param input the window's bridge, the pane's binding and its claim
 * @returns the section, or `undefined` when this pane cannot reach the route
 */
export function buildScheduleCommandSection(
  input: ScheduleCommandSectionInput,
): PaneCommandSection | undefined {
  const bridge = input.bridge;
  const binding = input.binding;

  if (bridge === null || binding === null) return undefined;

  const scopeText = `${binding.agentId}/${binding.conversationId}`;

  const transport: SchedulePageTransport = createScheduleTransport({
    bridge,
    claimOf: () => {
      const token = input.claim();

      return token === null
        ? null
        : { token, agentId: binding.agentId, conversationId: binding.conversationId };
    },
  });

  /** Whether this pane holds a claim at all; the transport answers the rest. */
  const claimHeld = (): ReloadCommandResult | null =>
    input.claim() === null ? { kind: "refused", reason: NO_CLAIM } : null;

  /** List the agent's tasks, as the resolution and the list word both need. */
  const listTasks = async (): Promise<
    | { readonly ok: true; readonly tasks: readonly SchedulePageTask[] }
    | { readonly ok: false; readonly result: ReloadCommandResult }
  > => {
    const answer = await transport.list();

    if (!answer.ok) return { ok: false, result: transportFailureOf(answer) };

    const decoded = scheduleReadTasks(answer.reading);

    return decoded.ok
      ? { ok: true, tasks: decoded.value }
      : { ok: false, result: refusalOf(decoded.error) };
  };

  /** Resolve one task reference against the listing the engine answered. */
  const resolve = async (reference: string): Promise<Resolved> => {
    const listed = await listTasks();

    if (!listed.ok) return { ok: false, result: listed.result };

    const found = resolveScheduleTaskRef(listed.tasks, reference);

    return found.ok
      ? { ok: true, task: found.task }
      : { ok: false, result: { kind: "refused", reason: found.reason } };
  };

  /** Read one task back after a write. */
  const readBack = async (
    taskId: string,
  ): Promise<
    | { readonly ok: true; readonly task: SchedulePageTask }
    | { readonly ok: false; readonly detail: string }
  > => {
    const answer = await transport.get(taskId);

    if (!answer.ok) return { ok: false, detail: answer.engineText ?? answer.detail };

    const decoded = scheduleReadTask(answer.reading);

    return decoded.ok
      ? { ok: true, task: decoded.value }
      : { ok: false, detail: decoded.error.message };
  };

  /** Report the write, then the read that answers what it changed. */
  const writeReceipt = async (
    path: string,
    answer:
      | { readonly ok: true; readonly reading: Readonly<Record<string, unknown>> }
      | ScheduleTransportFailure,
    taskId: string,
  ): Promise<ReloadCommandResult> => {
    if (!answer.ok) return transportFailureOf(answer);

    const receipt = scheduleWriteReceiptOf(answer.reading, binding.agentId);

    if (!receipt.ok) return refusalOf(receipt.error);

    return {
      kind: "completed",
      output: scheduleWriteReceipt(path, scopeText, await readBack(taskId), receipt.value.warning),
    };
  };

  const list = async (allAgents: boolean): Promise<ReloadCommandResult> => {
    if (allAgents) return { kind: "refused", reason: NO_WIDE_LISTING };

    const listed = await listTasks();

    return listed.ok
      ? { kind: "completed", output: scheduleListReceipt(listed.tasks, scopeText) }
      : listed.result;
  };

  const show = async (reference: string): Promise<ReloadCommandResult> => {
    const resolved = await resolve(reference);

    if (!resolved.ok) return resolved.result;

    const answer = await transport.get(resolved.task.id);

    if (!answer.ok) return transportFailureOf(answer);

    const decoded = scheduleReadTask(answer.reading);

    return decoded.ok
      ? { kind: "completed", output: scheduleShowReceipt(decoded.value, scopeText) }
      : refusalOf(decoded.error);
  };

  const create = async (line: string): Promise<ReloadCommandResult> => {
    const answer = await transport.create(line);

    if (!answer.ok) return transportFailureOf(answer);

    const decoded = scheduleCreateAnswerOf(answer.reading);

    if (!decoded.ok) return refusalOf(decoded.error);

    switch (decoded.value.state) {
      case "invalid":
        return { kind: "refused", reason: scheduleCreateRefusal(decoded.value.issues) };
      case "failed":
        return refusalOf(decoded.value.failure);
      case "created":
        return { kind: "completed", output: scheduleCreatedReceipt(decoded.value, scopeText) };
    }
  };

  const trigger = async (reference: string): Promise<ReloadCommandResult> => {
    const resolved = await resolve(reference);

    if (!resolved.ok) return resolved.result;

    const answer = await transport.trigger(resolved.task.id);

    if (!answer.ok) {
      const cause = scheduleTriggerUnknownCauseOf(answer);

      return cause === null
        ? transportFailureOf(answer)
        : {
            kind: "completed",
            output: scheduleRunReceipt({ state: "unknown", cause }, reference, scopeText),
          };
    }

    const decoded = scheduleTriggerOutcomeOf(answer.reading);

    return decoded.ok
      ? { kind: "completed", output: scheduleRunReceipt(decoded.value, reference, scopeText) }
      : refusalOf(decoded.error);
  };

  const write = async (
    path: string,
    reference: string,
    call: (
      taskId: string,
    ) => Promise<
      | { readonly ok: true; readonly reading: Readonly<Record<string, unknown>> }
      | ScheduleTransportFailure
    >,
  ): Promise<ReloadCommandResult> => {
    const resolved = await resolve(reference);

    if (!resolved.ok) return resolved.result;

    return writeReceipt(path, await call(resolved.task.id), resolved.task.id);
  };

  const remove = async (reference: string): Promise<ReloadCommandResult> => {
    const resolved = await resolve(reference);

    if (!resolved.ok) return resolved.result;

    const answer = await transport.delete(resolved.task.id);

    if (!answer.ok) return transportFailureOf(answer);

    const decoded = scheduleDeleteReceiptOf(answer.reading);

    return decoded.ok
      ? {
          kind: "completed",
          output: scheduleDeleteReceipt(decoded.value.found, reference, scopeText),
        }
      : refusalOf(decoded.error);
  };

  const logs = async (reference: string): Promise<ReloadCommandResult> => {
    const resolved = await resolve(reference);

    if (!resolved.ok) return resolved.result;

    const answer = await transport.runs(resolved.task.id);

    if (!answer.ok) return transportFailureOf(answer);

    const decoded = scheduleRunPageOf(answer.reading);

    return decoded.ok
      ? { kind: "completed", output: scheduleLogsReceipt(decoded.value, resolved.task, scopeText) }
      : refusalOf(decoded.error);
  };

  const hub = (): ReloadCommandResult => ({
    kind: "completed",
    output: `${HUB_SENTENCE} ${scheduleUsageOf(SCHEDULE_COMMAND_PATHS.hub)}`,
  });

  /** Run one plan this section read off the reader's line. */
  const perform = (plan: ScheduleCommandPlan): Promise<ReloadCommandResult> => {
    const blocked = claimHeld();

    if (blocked !== null) return Promise.resolve(blocked);

    switch (plan.kind) {
      case "hub":
        return Promise.resolve(hub());
      case "list":
        return list(plan.allAgents);
      case "show":
        return show(plan.ref);
      case "add":
        return create(plan.line);
      case "run":
        return trigger(plan.ref);
      case "pause":
        return write(SCHEDULE_COMMAND_PATHS.pause, plan.ref, (taskId) => transport.pause(taskId));
      case "resume":
        return write(SCHEDULE_COMMAND_PATHS.resume, plan.ref, (taskId) => transport.resume(taskId));
      case "delete":
        return remove(plan.ref);
      case "logs":
        return logs(plan.ref);
    }
  };

  /** Run one declared action for this pane. */
  const runAction = (action: DomainAction, args: string): Promise<ReloadCommandResult> => {
    if (!WIRED_PATHS.has(action.path)) {
      return Promise.resolve({ kind: "refused", reason: "this word is not wired in this build." });
    }

    const reading = readScheduleCommandArguments(action.path, args);

    if (!reading.ok) return Promise.resolve({ kind: "refused", reason: reading.reason });

    // The declared verb and the plan the line produced must name the same word;
    // a mismatch is a table mistake, so refuse rather than run another action.
    if ((action.action as ScheduleCommandVerb) !== planVerb(reading.plan)) {
      return Promise.resolve({ kind: "refused", reason: scheduleUsageOf(action.path) });
    }

    return perform(reading.plan);
  };

  return domainActionSection({ catalog: DESKTOP_SCHEDULE_COMMAND_CATALOG, run: runAction });
}

/** @param plan the plan the line produced @returns the verb that plan runs */
function planVerb(plan: ScheduleCommandPlan): ScheduleCommandVerb {
  return plan.kind;
}
