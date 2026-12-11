/**
 * Reading one schedule task through the panel's own pair, and reading it back.
 *
 * ## Why both reads live here
 *
 * Every item-addressed operation on this page starts by proving the task belongs
 * to the pair the panel shows, and every write ends by reading the task back. The
 * two reads differ only in what a failure means: before an operation it refuses
 * the operation, and after one it cannot unsay what the engine already applied.
 * Keeping them side by side is what makes that difference visible, and it is why
 * the item operations in the read and write modules share one answer for "whose
 * task is this".
 *
 * ## Why one attempt, never a retry
 *
 * A read is a statement about the engine at one moment. Retrying would either turn
 * a refusal into a slower refusal or hide a transport failure behind a success,
 * and a trigger is one run -- so nothing here retries. A caller receives exactly
 * what one read settled to.
 *
 * ## Why a read that names another agent is a verdict, not a failure
 *
 * The engine answered; the task exists. That it belongs to someone else is a fact
 * the page must draw differently from a failed read (a refused item, not an
 * unavailable engine), so `foreign` travels as its own verdict and each caller
 * chooses the sentence its operation deserves.
 */

import type { ScheduleTaskView } from "@haruyuki/core";
import type { SchedulePageFailure } from "@haruyuki/ui";

import type { TrustedBinding } from "./command-path.js";
import type { ScheduleTaskReadContext } from "./schedule-page-link-context.js";
import { pageFailureOf } from "./schedule-page-port.js";

/** What one read of an item-addressed task settled to. */
type TaskVerdict =
  | { readonly kind: "read"; readonly task: ScheduleTaskView }
  | { readonly kind: "absent" }
  | { readonly kind: "foreign" }
  | { readonly kind: "failed"; readonly failure: SchedulePageFailure };

/**
 * Read one task through the panel's own pair before an item-addressed action.
 *
 * One attempt, no retry: an operation follows only when the task is provably
 * the panel's agent's.
 *
 * @param context the actions and the sink a failed read is reported through
 * @param binding the pair the panel shows
 * @param taskId the task the document addressed
 * @returns the task, why it is not one, or the read's own failure
 */
export async function readOwned(
  context: ScheduleTaskReadContext,
  binding: TrustedBinding,
  taskId: string,
): Promise<TaskVerdict> {
  const settled = await context.actions.get(taskId);

  if (!settled.ok) {
    return settled.error.code === "not-found"
      ? { kind: "absent" }
      : { kind: "failed", failure: pageFailureOf(settled.error) };
  }

  return settled.value.agentId === binding.agentId
    ? { kind: "read", task: settled.value }
    : { kind: "foreign" };
}

/**
 * Read one task back after a write.
 *
 * The write already applied, so a failure here is not a write failure: the
 * caller decides whether the answer is "applied, unconfirmed" or a receipt
 * whose next run the page will ask for itself.
 *
 * @param context the actions and the sink a failed read-back is logged through
 * @param binding the pair the write ran under
 * @param taskId the task to read
 * @returns the task, or `null` when no read answered
 */
export async function readBack(
  context: ScheduleTaskReadContext,
  binding: TrustedBinding,
  taskId: string,
): Promise<ScheduleTaskView | null> {
  const settled = await context.actions.get(taskId);

  if (!settled.ok) {
    context.log("SCHEDULE_PAGE_READBACK_FAILED", { code: settled.error.code });

    return null;
  }

  return settled.value.agentId === binding.agentId ? settled.value : null;
}
