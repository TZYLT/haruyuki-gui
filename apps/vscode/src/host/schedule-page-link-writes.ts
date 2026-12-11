/**
 * The schedule page's five writes: create, update, pause, resume and trigger, and
 * the delete that outlives a receipt.
 *
 * ## The order every write here keeps
 *
 * Read the addressed task through the panel's own pair, validate what the frame
 * carried, send the one command, then read the task back. The first step is what
 * stops a stale or forged frame from naming another agent's task: the schedule
 * wires resolve most operations from the task id, so an ownership read that
 * passed is the only thing standing between a guessed id and someone else's task.
 * The last step is what lets an answer carry the engine's post-write state: the
 * engine projects a next run only while answering a list or a get, so a receipt
 * cannot say when the task runs next.
 *
 * ## Why every write is read back before it is called applied
 *
 * A create whose task cannot be read back is answered `created` with `task: null`,
 * which the page draws as "created, not confirmed" -- never a row this host
 * assembled. A delete is answered `found: true` only once a get reports the task
 * gone; a task the engine still reports is a failure, not a deletion. A trigger
 * keeps the engine's own acknowledgement, and a read-back that fails is logged
 * rather than turned into a state the engine did not report. No run id is ever
 * invented.
 *
 * ## Why the grammar runs before the engine
 *
 * A typed `/schedule add` line is parsed first, so an invalid line never reaches
 * the engine and the page is told which parts of the line it could not read. The
 * parsed line becomes one add, and the task the receipt named is then read back,
 * so the page is told the engine's stored state and never a copy of the line.
 *
 * ## Why delete is the asymmetry
 *
 * Its receipt carries `found`, so an absent task is answered `found: false`
 * without a send: the wire resolves a delete's owner from the task id, so sending
 * it could remove another agent's task, and a guessed id must not be able to. A
 * delete whose re-read failed is a failure too, because the page keeps the row
 * until something confirms it left.
 *
 * ## Why nothing here retries
 *
 * A trigger is one run: a retry is a second run. Every other write either applied
 * or answered with the engine's refusal, and re-sending could apply it twice. Each
 * path answers exactly one message, because a page that asked and heard nothing
 * cannot tell "still working" from "there is no engine".
 */

import type {
  SchedulePageDeleteReceipt,
  SchedulePageTriggerOutcome,
  SchedulePageWriteReceipt,
} from "@haruyuki/ui";

import type { TrustedBinding } from "./command-path.js";
import type { SchedulePageLinkContext } from "./schedule-page-link-context.js";
import {
  DELETE_UNCONFIRMED,
  STILL_PRESENT,
  UNREADABLE_UPDATE,
  absentTaskFailure,
  foreignTaskFailure,
} from "./schedule-page-link-errors.js";
import { readBack, readOwned } from "./schedule-page-link-tasks.js";
import {
  pageCreateFailureOf,
  pageCreateInvalidOf,
  pageCreatedOf,
  pageDeleteReceiptOf,
  pageFailureOf,
  pageTaskOf,
  pageTriggerOutcomeOf,
  pageUpdateInputOf,
  pageWriteReceiptOf,
  parseCreateLine,
} from "./schedule-page-port.js";

/**
 * Create one task from a typed `/schedule add` line.
 *
 * The grammar runs first, so an invalid line never reaches the engine. A line
 * that parses becomes one add; the task the receipt named is then read back, so
 * the page is told the engine's stored state and never a copy of the line. A
 * receipt that named no task, and a read that did not confirm it, are both
 * answered `created` with no task -- which the page draws as unconfirmed and
 * follows with a re-read, so a failed create leaves no phantom row.
 *
 * @param context the actions and the answer paths
 * @param requestId the id the document minted
 * @param binding the pair the panel shows
 * @param line the typed line, as the reader wrote it
 */
export async function runCreate(
  context: SchedulePageLinkContext,
  requestId: string,
  binding: TrustedBinding,
  line: string,
): Promise<void> {
  const parsed = parseCreateLine(line, binding.agentId, new Date());

  if (parsed.kind === "invalid") {
    context.answerCreated(requestId, binding, pageCreateInvalidOf(parsed.issues));

    return;
  }

  const added = await context.actions.add(parsed.input);

  if (!added.ok) {
    context.log("SCHEDULE_PAGE_CREATE_FAILED", { code: added.error.code });
    context.answerCreated(requestId, binding, pageCreateFailureOf(added.error));

    return;
  }

  const receipt = pageWriteReceiptOf(added.value);
  const named = added.value.task;

  if (named === null) {
    // The engine stored something and did not say which task: the page says so
    // and re-reads the list rather than looking one up by a shared name.
    context.answerCreated(requestId, binding, pageCreatedOf(receipt));

    return;
  }

  const read = await readBack(context, binding, named.id);

  if (read === null) {
    context.answerCreated(requestId, binding, pageCreatedOf({ ...receipt, task: null }));

    return;
  }

  context.answerCreated(requestId, binding, pageCreatedOf({ ...receipt, task: pageTaskOf(read) }));
}

/**
 * Apply one partial edit the document built, then read the task back.
 *
 * The frame is validated into the action's input before anything is sent, and
 * the task it names is proved to be the panel's pair's before the patch leaves.
 * A read-back that fails does not unsay the write: the engine applied it, so the
 * receipt is forwarded and the page follows the `get` its read-back names.
 *
 * @param context the actions and the answer paths
 * @param requestId the id the document minted
 * @param binding the pair the panel shows
 * @param raw the frame's `input`, unvalidated
 */
export async function runUpdate(
  context: SchedulePageLinkContext,
  requestId: string,
  binding: TrustedBinding,
  raw: unknown,
): Promise<void> {
  const input = pageUpdateInputOf(raw);

  if (input === null) {
    context.answerFailure(requestId, binding, {
      code: "invalid-input",
      message: UNREADABLE_UPDATE,
      engineText: null,
    });

    return;
  }

  const verdict = await readOwned(context, binding, input.taskId);

  if (verdict.kind === "failed") {
    context.answerFailure(requestId, binding, verdict.failure);

    return;
  }

  if (verdict.kind !== "read") {
    context.answerFailure(
      requestId,
      binding,
      verdict.kind === "absent" ? absentTaskFailure() : foreignTaskFailure(),
    );

    return;
  }

  const settled = await context.actions.update(input);

  if (!settled.ok) {
    context.log("SCHEDULE_PAGE_UPDATE_FAILED", { code: settled.error.code });
    context.answerFailure(requestId, binding, pageFailureOf(settled.error));

    return;
  }

  const receipt = pageWriteReceiptOf(settled.value);
  const read = await readBack(context, binding, input.taskId);

  const value: SchedulePageWriteReceipt =
    read === null ? receipt : { ...receipt, task: pageTaskOf(read) };

  context.answer(requestId, binding, { ok: true, value });
}

/**
 * Pause or resume one task the panel's pair owns, then read it back.
 *
 * The write is answered with the engine's post-write state when the read-back
 * confirmed it. A read-back that failed is not a write failure: the engine
 * applied the write, so the receipt is still forwarded and names the `get` that
 * answers the next run, which the page performs and reports as unconfirmed when
 * it fails too.
 *
 * @param context the actions and the answer paths
 * @param requestId the id the document minted
 * @param binding the pair the panel shows
 * @param action which of the two writes this is
 * @param taskId the task to write
 */
export async function runPauseOrResume(
  context: SchedulePageLinkContext,
  requestId: string,
  binding: TrustedBinding,
  action: "pause" | "resume",
  taskId: string,
): Promise<void> {
  const verdict = await readOwned(context, binding, taskId);

  if (verdict.kind === "failed") {
    context.answerFailure(requestId, binding, verdict.failure);

    return;
  }

  if (verdict.kind !== "read") {
    context.answerFailure(
      requestId,
      binding,
      verdict.kind === "absent" ? absentTaskFailure() : foreignTaskFailure(),
    );

    return;
  }

  const settled =
    action === "pause" ? await context.actions.pause(taskId) : await context.actions.resume(taskId);

  if (!settled.ok) {
    context.log("SCHEDULE_PAGE_WRITE_FAILED", { action, code: settled.error.code });
    context.answerFailure(requestId, binding, pageFailureOf(settled.error));

    return;
  }

  const receipt = pageWriteReceiptOf(settled.value);
  const read = await readBack(context, binding, taskId);

  const value: SchedulePageWriteReceipt =
    read === null ? receipt : { ...receipt, task: pageTaskOf(read) };

  context.answer(requestId, binding, { ok: true, value });
}

/**
 * Start one run now.
 *
 * The engine's receipt is forwarded untouched: only a confirmed `started`
 * becomes "started", a refusal keeps the engine's sentence, and an ambiguous
 * transport outcome is `unknown` and never a retry. The task is read back after
 * a confirmed start so the page's row carries the engine's state; a read-back
 * that fails cannot unsay the acknowledgement, so it is logged instead.
 *
 * @param context the actions and the answer paths
 * @param requestId the id the document minted
 * @param binding the pair the panel shows
 * @param taskId the task to run
 */
export async function runTrigger(
  context: SchedulePageLinkContext,
  requestId: string,
  binding: TrustedBinding,
  taskId: string,
): Promise<void> {
  const verdict = await readOwned(context, binding, taskId);

  if (verdict.kind === "failed") {
    context.answerFailure(requestId, binding, verdict.failure);

    return;
  }

  if (verdict.kind !== "read") {
    context.answerFailure(
      requestId,
      binding,
      verdict.kind === "absent" ? absentTaskFailure() : foreignTaskFailure(),
    );

    return;
  }

  const settled = await context.actions.trigger(taskId);

  if (!settled.ok) {
    context.log("SCHEDULE_PAGE_TRIGGER_FAILED", { code: settled.error.code });
    context.answerFailure(requestId, binding, pageFailureOf(settled.error));

    return;
  }

  const outcome: SchedulePageTriggerOutcome = pageTriggerOutcomeOf(settled.value);

  if (outcome.state === "started") await readBack(context, binding, taskId);

  context.answer(requestId, binding, { ok: true, value: outcome });
}

/**
 * Delete one task, and answer `found` only once the engine no longer has it.
 *
 * An item the panel's agent does not own is answered `found: false` without a
 * send: the wire resolves a delete's owner from the task id, so sending it
 * could remove another agent's task. A task the engine still reports after the
 * delete is a failure rather than a deletion, and a delete whose re-read failed
 * is a failure too -- the page keeps the row and says why.
 *
 * @param context the actions and the answer paths
 * @param requestId the id the document minted
 * @param binding the pair the panel shows
 * @param taskId the task to delete
 */
export async function runDelete(
  context: SchedulePageLinkContext,
  requestId: string,
  binding: TrustedBinding,
  taskId: string,
): Promise<void> {
  const verdict = await readOwned(context, binding, taskId);

  if (verdict.kind === "failed") {
    context.answerFailure(requestId, binding, verdict.failure);

    return;
  }

  if (verdict.kind === "absent") {
    const gone: SchedulePageDeleteReceipt = { found: false };

    context.answer(requestId, binding, { ok: true, value: gone });

    return;
  }

  if (verdict.kind === "foreign") {
    context.answerFailure(requestId, binding, foreignTaskFailure());

    return;
  }

  const settled = await context.actions.delete(taskId);

  if (!settled.ok) {
    context.log("SCHEDULE_PAGE_DELETE_FAILED", { code: settled.error.code });
    context.answerFailure(requestId, binding, pageFailureOf(settled.error));

    return;
  }

  if (!settled.value.found) {
    const gone = pageDeleteReceiptOf(settled.value);

    context.answer(requestId, binding, { ok: true, value: gone });

    return;
  }

  const after = await context.actions.get(taskId);

  if (after.ok) {
    context.answerFailure(requestId, binding, {
      code: "refused",
      message: STILL_PRESENT,
      engineText: null,
    });

    return;
  }

  if (after.error.code !== "not-found") {
    context.log("SCHEDULE_PAGE_DELETE_UNCONFIRMED", { code: after.error.code });
    context.answerFailure(requestId, binding, {
      code: "unavailable",
      message: DELETE_UNCONFIRMED,
      engineText: null,
    });

    return;
  }

  context.answer(requestId, binding, { ok: true, value: pageDeleteReceiptOf(settled.value) });
}
