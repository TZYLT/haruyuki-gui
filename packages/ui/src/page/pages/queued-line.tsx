/**
 * How many turns are waiting, as one line.
 *
 * The engine can hold turns in a queue. Until this line existed nothing on screen
 * said so, which left a reader who sent while a turn was running unable to tell
 * whether their message had been accepted, dropped, or was waiting its turn. The
 * line answers exactly that question and nothing else: it states a number, it
 * carries no control, and when nothing is waiting it is not drawn at all.
 *
 * Three rules are what make it trustworthy, and each has a wrong version this
 * component refuses:
 *
 * - **Nothing is invented.** An empty queue draws nothing. "0 queued" is noise
 *   that a reader has to read to learn there is nothing to read, and a component
 *   that drew a placeholder for it would also have to decide what an unknown
 *   count looks like -- a second, silently different answer.
 * - **The number is handed over, not derived.** The count comes from the store's
 *   own queue value through the host, the same way the approval bars arrive.
 *   Counting frame text, or counting the blocks the page happens to hold, would
 *   be a second answer to "how many are waiting" that could disagree with the
 *   engine's.
 * - **No control.** Expanding, reordering and removing a queued message are not
 *   built. A chevron or a "manage" link here would invite a press that does
 *   nothing, which is the exact defect this project keeps finding: an affordance
 *   that implies behaviour nobody implemented. When those actions exist, they get
 *   their own increment and their own controls.
 *
 * The line is a `<p>` for the same reason: it is a sentence, so it joins the
 * reading order as text. It is not a `role="status"` live region, because the
 * count changes as turns start and a live region would announce every change of a
 * number the reader can already see; that announcement belongs to a decision
 * about interruption, not to a line about arithmetic.
 */

import type { ReactElement } from "react";

import { useT } from "../../i18n/index.js";

import { ensureQueuedLineStyles } from "./queued-line-styles.js";

/** Props of {@link QueuedLine}. */
export interface QueuedLineProps {
  /**
   * How many turns the engine is holding for the conversation on screen.
   *
   * A count, not a list: this increment reports the queue's length and nothing
   * else, so handing over the entries would give the component something it is
   * not allowed to draw. `0`, an absent prop and a negative value all mean the
   * same thing here -- nothing is waiting -- and a caller that has no answer yet
   * passes nothing rather than a guessed zero.
   */
  readonly count?: number;
}

/**
 * Render the queued line, or nothing when the queue is empty.
 *
 * @param props the count the host read from the store
 * @returns the line, or `null` when nothing is waiting
 */
export function QueuedLine({ count }: QueuedLineProps): ReactElement | null {
  ensureQueuedLineStyles();

  const t = useT();
  const waiting = typeof count === "number" && Number.isFinite(count) ? Math.floor(count) : 0;

  if (waiting <= 0) {
    return null;
  }

  return (
    <p className="hz-queued-line" data-testid="queued-line" data-count={waiting}>
      {t("page.conversation.queuedCount", { count: waiting })}
    </p>
  );
}
