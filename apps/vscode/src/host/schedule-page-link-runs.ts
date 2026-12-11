/**
 * The schedule page's three reads: one listing, one task, one run history page.
 *
 * ## What this module owns
 *
 * The page draws a list, one task and a task's recorded runs, and each is a read
 * over the panel's command route. This module runs those three reads and projects
 * them into the page's vocabulary: an engine row becomes a page row, an engine run
 * page keeps its paging fields, and a failure is translated once at the seam.
 *
 * ## Why the listing is filtered by the pair rather than by the engine
 *
 * The pair's conversation is the filter when the host has one: this page is the
 * schedule of the conversation in front, which is the same scope the desktop pane
 * reads under. A row that names another agent is refused rather than drawn,
 * because a page draws what it is handed and a foreign row would be attributed to
 * the wrong pair. An empty listing is the engine's answer that nothing is
 * scheduled for this pair, so it travels as a successful value: the page draws its
 * empty state, and no row is invented to fill it.
 *
 * ## Why the listing is handed over before the page is answered
 *
 * The page reads on demand and nothing polls it, so a run that failed or was
 * skipped is only ever noticed by a reader who opens the page. The rows are
 * offered to the notification half as the engine reported them -- before the
 * answer goes out, so a comparison never races the paint -- and a build without
 * that half simply does not receive them.
 *
 * ## Why an item read proves ownership first
 *
 * A document holds task ids it was shown, but nothing stops a stale or forged
 * frame from naming another agent's task. Reading the task through the same
 * verified pair first is what makes "get" answer the panel's own task or say why
 * it will not, instead of relaying whatever the engine holds for that id.
 */

import type { SchedulePageRunQuery } from "@haruyuki/ui";

import type { TrustedBinding } from "./command-path.js";
import type { SchedulePageLinkContext } from "./schedule-page-link-context.js";
import {
  FOREIGN_LISTING,
  absentTaskFailure,
  foreignTaskFailure,
} from "./schedule-page-link-errors.js";
import { readOwned } from "./schedule-page-link-tasks.js";
import { hostFailure, pageFailureOf, pageRunPageOf, pageTaskOf } from "./schedule-page-port.js";

/**
 * Run one listing for the panel's pair.
 *
 * The pair's conversation is the filter when the host has one: this page is the
 * schedule of the conversation in front, which is the same scope the desktop pane
 * reads under. A row that names another agent is refused rather than drawn,
 * because a page draws what it is handed.
 *
 * @param context the actions, the answer paths and the notification half
 * @param requestId the id the document minted
 * @param binding the pair the panel shows
 */
export async function runList(
  context: SchedulePageLinkContext,
  requestId: string,
  binding: TrustedBinding,
): Promise<void> {
  const settled = await context.actions.list({
    agentId: binding.agentId,
    ...(binding.conversationId === "" ? {} : { conversationId: binding.conversationId }),
  });

  if (!settled.ok) {
    context.log("SCHEDULE_PAGE_LIST_FAILED", { code: settled.error.code });
    context.answerFailure(requestId, binding, pageFailureOf(settled.error));

    return;
  }

  if (!settled.value.every((task) => task.agentId === binding.agentId)) {
    context.answerFailure(requestId, binding, hostFailure(FOREIGN_LISTING));

    return;
  }

  // The rows the engine reported, offered to the notification half before the
  // page is answered: a run whose retries are exhausted is news whether or not
  // the reader has the schedule open, and this reading is the only one that
  // carries it.
  context.observe?.(settled.value);

  // An empty listing is the engine's answer that nothing is scheduled for this
  // pair. It travels as a successful value: the page draws its empty state, and
  // no row is invented to fill it.
  context.answer(requestId, binding, { ok: true, value: settled.value.map(pageTaskOf) });
}

/**
 * Run one read of a task the panel's pair owns.
 *
 * @param context the actions and the answer paths
 * @param requestId the id the document minted
 * @param binding the pair the panel shows
 * @param taskId the task the document addressed
 */
export async function runGet(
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
    context.answerFailure(requestId, binding, absentTaskFailure());

    return;
  }

  if (verdict.kind === "foreign") {
    context.answerFailure(requestId, binding, foreignTaskFailure());

    return;
  }

  context.answer(requestId, binding, { ok: true, value: pageTaskOf(verdict.task) });
}

/**
 * Run one page of a task's run history.
 *
 * The engine's page is forwarded with its paging fields: a page drawn without
 * `hasMore` would claim the log ended, and the entries keep the statuses the
 * engine recorded -- including the absent ones, which the page draws as unknown.
 *
 * @param context the actions and the answer paths
 * @param requestId the id the document minted
 * @param binding the pair the panel shows
 * @param taskId the task whose log is read
 * @param query the page window, when the page asked for one
 */
export async function runRuns(
  context: SchedulePageLinkContext,
  requestId: string,
  binding: TrustedBinding,
  taskId: string,
  query: SchedulePageRunQuery,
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

  const settled = await context.actions.runs({
    taskId,
    ...(query.limit === undefined ? {} : { limit: query.limit }),
    ...(query.offset === undefined ? {} : { offset: query.offset }),
  });

  if (!settled.ok) {
    context.log("SCHEDULE_PAGE_RUNS_FAILED", { code: settled.error.code });
    context.answerFailure(requestId, binding, pageFailureOf(settled.error));

    return;
  }

  context.answer(requestId, binding, { ok: true, value: pageRunPageOf(settled.value) });
}
