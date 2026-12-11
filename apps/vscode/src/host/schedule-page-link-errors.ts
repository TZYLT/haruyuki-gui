/**
 * The sentences and refusals the schedule page link answers with when no engine
 * sentence fits.
 *
 * ## Why the host has sentences of its own
 *
 * Most failures on this page are the engine's, and they travel as the engine's
 * words beside a code. Four situations have no engine sentence because nothing
 * reached the engine: a panel with no confirmed pair, a frame this host could not
 * read, a task the addressed pair does not own, and a build with no run-open verb.
 * Those are the host's facts about its own state, so the host states them.
 *
 * ## Why they are constants in one module
 *
 * Each sentence is a claim a reader acts on -- "you have nothing scheduled" is a
 * claim about an engine this panel cannot reach -- so it is written once and
 * referenced, never reworded at the call site. Keeping them in one file also makes
 * the page's whole non-engine vocabulary reviewable at a glance, which is how a
 * sentence that drifted from what the page draws gets caught.
 *
 * ## Why a failure carries a sentence and a code
 *
 * The page chooses its summary from the code and draws the sentence as the
 * detail, so the two are not interchangeable: a code with a rewritten sentence is
 * still drawn the same way, and a sentence with the wrong code is drawn as the
 * wrong kind of failure. Both are pinned here.
 *
 * ## Why the two item refusals are built by a function
 *
 * Five item operations can address a task the panel's pair does not have or does
 * not own, and each has to answer with the same code and the same sentence: the
 * page draws a refused row the same way whichever verb produced it, and a verb
 * that chose a different code would be telling the reader a different fact. The
 * builders are the one place that mapping is stated.
 */

import type { SchedulePageFailure } from "@haruyuki/ui";

/** A read that arrived before the panel had a confirmed conversation. */
export const NO_BINDING_READ = "The schedule has no confirmed conversation to read.";

/** A write that arrived before the panel had a confirmed conversation. */
export const NO_BINDING_WRITE = "The schedule has no confirmed conversation to write to.";

/** A frame whose request id was readable but whose action named nothing usable. */
export const UNREADABLE_REQUEST = "The schedule request could not be read.";

/** A listing whose rows included a task the panel's agent does not own. */
export const FOREIGN_LISTING =
  "The engine answered with a task this conversation's agent does not own.";

/** A task the panel's pair does not own, addressed by an item operation. */
const FOREIGN_TASK = "That scheduled task belongs to another agent.";

/** A task the engine does not have. */
const MISSING_TASK = "The engine reports no scheduled task with that id.";

/** A delete that the engine's own read still reports as present. */
export const STILL_PRESENT =
  "The engine still reports the task after the delete, so nothing was removed.";

/** The sentence for a delete whose outcome a re-read could not settle. */
export const DELETE_UNCONFIRMED =
  "The delete was sent, but the engine could not be re-read to confirm it.";

/** The sentence for an edit whose frame does not describe an update input. */
export const UNREADABLE_UPDATE = "The edit could not be read as an update of one scheduled task.";

/** An open of a recorded run that arrived in a build with no such verb. */
export const NO_RUN_OPEN = "This build cannot open a recorded run.";

/**
 * The refusal for an item operation whose task the engine does not have.
 *
 * @returns the failure the page draws for a missing task
 */
export function absentTaskFailure(): SchedulePageFailure {
  return { code: "not-found", message: MISSING_TASK, engineText: null };
}

/**
 * The refusal for an item operation addressing a task the panel's pair does not own.
 *
 * @returns the failure the page draws for a foreign task
 */
export function foreignTaskFailure(): SchedulePageFailure {
  return { code: "refused", message: FOREIGN_TASK, engineText: null };
}
