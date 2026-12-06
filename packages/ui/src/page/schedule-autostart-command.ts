/**
 * The `/schedule autostart` words, and the receipt each one answers with.
 *
 * ## Why the wording lives here rather than in each shell
 *
 * The desktop renderer and the VS Code host both run this command, and both
 * drive the same host the settings page's autostart switch drives. What a
 * receipt may say is a decision about the answer, not about the shell: which of
 * the machine's states a reading is in, that a refusal is quoted in the host's
 * own words, and that a failed query is never drawn as "not registered". One
 * module states those decisions once, so the two shells cannot disagree about
 * which state a reading is in.
 *
 * ## Why the reading's own state is read instead of `enabled`
 *
 * `enabled` is the switch's answer, and it collapses three different answers
 * into `false`: `absent` (the query succeeded and found no task), `stale` (a
 * same-name task runs another launcher, so it is not this home's registration)
 * and `unknown` (the query itself failed). A receipt that printed "not
 * registered" for all three would claim a machine fact the host never proved --
 * which is exactly what a failed `schtasks` query used to look like when it was
 * read through the bool. The host publishes the plan's own verdict beside the
 * switch answer, and this module prints it; a host that reports none is answered
 * as unknown rather than guessed at.
 *
 * ## Why every refusal carries the host's sentence
 *
 * A permission failure, a policy refusal, an unreadable task and a home the plan
 * cannot turn into an identity are all sentences somebody else wrote: the core
 * plan's, or `schtasks`'s own diagnostic. The receipt prints them verbatim,
 * because a reader who has to check what Windows said must see what Windows
 * said instead of a summary of it.
 */

import type { AutostartReading } from "./settings/autostart-state.js";

/** The canonical path, in the command tree's spelling. */
export const SCHEDULE_AUTOSTART_PATH = "schedule autostart" as const;

/**
 * The usage line, answered when the words after the path name no state change
 * and no status question.
 *
 * The path is a prefix of the three words, so a bare `/schedule autostart` is
 * refused with this line rather than defaulted to one of them: a command that
 * quietly picked `on` would be a write nobody asked for.
 */
export const SCHEDULE_AUTOSTART_USAGE = "usage: /schedule autostart on|off|status";

/** The one word each form of the command runs. */
export type ScheduleAutostartWord = "on" | "off" | "status";

/** What the words after the path asked for. */
export type ScheduleAutostartPlan =
  | { readonly ok: true; readonly word: ScheduleAutostartWord }
  | { readonly ok: false; readonly reason: string };

/** Every word this command accepts. */
const WORDS: readonly ScheduleAutostartWord[] = ["on", "off", "status"];

/** The sentence a reading with no home is refused with, when the host wrote none. */
const NO_HOME_SENTENCE =
  "No engine home is open, so there is no autostart entry to read or change.";

/** The sentence an unsupported platform is refused with, when the host wrote none. */
const UNSUPPORTED_SENTENCE =
  "Autostart is not implemented on this platform, so this shell read and changed nothing.";

/**
 * Read the words a path was given.
 *
 * The tree refuses any argument that is not one of this node's declared options,
 * so an unknown word can only arrive from a caller that did not go through the
 * tree; it is refused here as well rather than trusted.
 *
 * @param raw everything the reader typed after the path
 * @returns the plan, or the usage line the line is refused with
 */
export function readScheduleAutostartPlan(raw: string): ScheduleAutostartPlan {
  const words = raw.trim() === "" ? [] : raw.trim().split(/\s+/u);

  if (words.length !== 1) return { ok: false, reason: SCHEDULE_AUTOSTART_USAGE };

  const [word] = words;

  return WORDS.includes(word as ScheduleAutostartWord)
    ? { ok: true, word: word as ScheduleAutostartWord }
    : { ok: false, reason: SCHEDULE_AUTOSTART_USAGE };
}

/** What one receipt says: the host's answer, or the refusal that keeps the line. */
export type ScheduleAutostartOutcome =
  | { readonly kind: "answered"; readonly text: string }
  | { readonly kind: "refused"; readonly reason: string };

/** @param reading one host answer @returns the host's sentence, or `""` */
function reasonOf(reading: AutostartReading): string {
  return (reading.reason ?? "").trim();
}

/**
 * The state a reading is in, in one phrase.
 *
 * The four words are the plan's own; the phrase after each is what this shell
 * knows about it. `stale` is not folded into `absent`: a task exists under this
 * home's name and runs somebody else's launcher, which a reader deciding whether
 * to enable has to know.
 *
 * A registered reading also names what the host read out of the task definition:
 * the action, the account, the period and whether the definition is enabled. The
 * host states those in its own sentence, which is quoted rather than restated
 * here -- a second description would have to pick a default for a value the task
 * payload does not carry, and the machine never reported one.
 *
 * @param reading one host answer with a home
 * @returns the phrase a receipt prints
 */
export function autostartStateText(reading: AutostartReading): string {
  const home = reading.home.trim();

  switch (reading.state) {
    case "registered":
      return `registered for "${home}": Task Scheduler holds this home's own scheduled task.`;
    case "absent":
      return `not registered for "${home}": the query found no scheduled task for this home.`;
    case "stale":
      return `not registered as this home's own task: a scheduled task with this home's name runs another launcher ("${home}").`;
    case "unknown":
      return `unknown for "${home}": the Task Scheduler query failed, so this shell cannot tell whether the task exists.`;
    default:
      return `unknown for "${home}": this host reported no machine state, so this shell cannot tell whether the task exists.`;
  }
}

/**
 * The refusal a reading that names no operable home answers with.
 *
 * @param reading one host answer
 * @returns the refusal, or `null` when the reading is about a real home
 */
function absentHomeRefusal(reading: AutostartReading): ScheduleAutostartOutcome | null {
  if (!reading.supported) {
    const reason = reasonOf(reading);

    return {
      kind: "refused",
      reason: reason.length === 0 ? UNSUPPORTED_SENTENCE : reason,
    };
  }

  if (reading.home.trim() === "") {
    const reason = reasonOf(reading);

    return { kind: "refused", reason: reason.length === 0 ? NO_HOME_SENTENCE : reason };
  }

  return null;
}

/** @param text the receipt's own sentence @param reading the host's answer @returns both */
function withHostWords(text: string, reading: AutostartReading): string {
  const reason = reasonOf(reading);

  return reason.length === 0 ? text : `${text} ${reason}`;
}

/**
 * Turn one read into the status receipt.
 *
 * A read is never refused for a machine state: "registered", "not registered"
 * and "unknown" are three answers to the question the reader asked, and the
 * third is not a failure of the command. Only the two readings that name no
 * operable home -- an unsupported platform and a missing home -- are refusals,
 * because there is nothing to report a state about.
 *
 * @param reading the host's answer
 * @returns the receipt
 */
export function autostartStatusOutcome(reading: AutostartReading): ScheduleAutostartOutcome {
  const absent = absentHomeRefusal(reading);

  if (absent !== null) return absent;

  return {
    kind: "answered",
    text: withHostWords(`Autostart is ${autostartStateText(reading)}`, reading),
  };
}

/**
 * Turn one write's read-back into the receipt.
 *
 * The answer is the state the machine holds, never what was asked for, so the
 * receipt can only claim the change when the read-back proves it: a write that
 * was refused, timed out or landed on a task this shell does not own is answered
 * with the host's own sentence and the state the machine still holds.
 *
 * @param asked the state the reader asked for
 * @param reading the state the machine holds afterwards
 * @returns the receipt
 */
export function autostartWriteOutcome(
  asked: boolean,
  reading: AutostartReading,
): ScheduleAutostartOutcome {
  const absent = absentHomeRefusal(reading);

  if (absent !== null) return absent;

  const reached = asked ? reading.state === "registered" : reading.state === "absent";

  if (reached) {
    const home = reading.home.trim();
    const text = asked
      ? `Autostart is on for "${home}": Task Scheduler holds this home's own scheduled task.`
      : `Autostart is off for "${home}": no scheduled task is registered for it.`;

    return { kind: "answered", text: withHostWords(text, reading) };
  }

  const reason = reasonOf(reading);
  const change = asked ? "on" : "off";

  return {
    kind: "refused",
    reason:
      reason.length === 0
        ? `Autostart was not turned ${change}: ${autostartStateText(reading)} The machine keeps the state it held.`
        : reason,
  };
}
