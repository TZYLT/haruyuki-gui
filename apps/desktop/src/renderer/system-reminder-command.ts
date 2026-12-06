/**
 * The desktop window's half of `/config system-reminders`.
 *
 * ## What this command is
 *
 * The engine injects its `<system-reminder>` contexts into a turn before any
 * window sees it, so whether the window draws those blocks is a display choice
 * and nothing else. The terminal's `/config system-reminders` is the same choice
 * for its transcript, and this module is the window's word for it: `status`
 * reports the stored value, `on` and `off` ask the host to store one, and a bare
 * invocation is the status reading, exactly like the terminal's handler.
 *
 * ## Why the preference module, not the channel, is imported
 *
 * The persisted value, its readback rule, the refusal sentence and the guard
 * against a late answer all live in `./system-reminder-preference.ts`. This
 * module is the command surface over that handle: it maps one typed line to one
 * call and turns the answer into the receipt the input area draws. It never
 * touches storage and never names the preferences channel, so the same state
 * machine serves the page's switch and this word without a second spelling of
 * "what was stored".
 *
 * ## Why the receipt states the readback, never the request
 *
 * A write may be accepted by the channel and still not be what the host holds --
 * a coerce, a race with another window, a failure after the store accepted the
 * shape. The controller answers `set` with the value it read back, and that
 * value is what the receipt names. A receipt built from the requested boolean
 * would report a change the reader could not see anywhere else.
 *
 * ## Why a bare invocation reads instead of toggling
 *
 * The terminal's handler reports the current state for `/config
 * system-reminders` with no argument, and a toggle would make the same typed
 * line mean "show" in one window and "hide" in another depending on a value the
 * reader may not know. Reporting is the only reading that is the same act
 * whatever the stored value is.
 */

import type { ReloadCommandResult } from "@haruyuki/ui";

import type { PaneCommandSection } from "./conversation-command-composition.js";
import {
  createPrefsSystemReminderPort,
  createSystemReminderPreference,
  type PrefsBridgeLike,
  type SystemReminderPreference,
} from "./system-reminder-preference.js";

/** The canonical path the shared command tree declares under `/config`. */
export const SYSTEM_REMINDER_COMMAND_PATH = "config system-reminders";

/**
 * The one sentence that keeps the display switch from being read as an engine
 * switch.
 *
 * It appears in every receipt because the failure it prevents is a reader
 * believing that hiding reminders stops the engine from receiving them: the
 * engine never consults this preference.
 */
export const SYSTEM_REMINDER_DISPLAY_NOTE =
  "this is a display preference only: the engine receives its reminders whether or not this window draws them.";

/** The usage line an argument the command does not take is answered with. */
export const SYSTEM_REMINDER_USAGE = `usage: /${SYSTEM_REMINDER_COMMAND_PATH} [on|off|status]`;

/** The three words, plus the bare line, that this command accepts. */
export type SystemReminderWord = "status" | "on" | "off";

/**
 * Read the word after the path.
 *
 * A bare invocation is the status reading; one word, in either case, is the
 * form the terminal accepts; anything else is `null`, which the run answers with
 * the usage line instead of guessing at a verb.
 *
 * @param args everything the reader typed after the path
 * @returns the word, or `null` when the line is not one this command takes
 */
export function systemReminderWordOf(args: string): SystemReminderWord | null {
  const words = args
    .trim()
    .split(/\s+/u)
    .filter((word) => word !== "");

  if (words.length === 0) return "status";
  if (words.length > 1) return null;

  const word = words[0]?.toLowerCase();

  return word === "status" || word === "on" || word === "off" ? word : null;
}

/**
 * The sentence that states the build's default when no stored value was read.
 *
 * Only drawn while the drawn value is the default rather than an answer: naming a
 * default beside a value the host just stated would describe a choice that is not
 * in force any more.
 */
export const SYSTEM_REMINDER_DEFAULT_NOTE =
  "No stored setting has been read yet, so this is the default (off), not a choice you made.";

/**
 * The receipt for one status reading.
 *
 * @param show the value the host read back, or the default before one arrived
 * @param known whether {@link show} is a value the host stated
 * @returns the line the input area draws
 */
export function systemReminderStatusReceipt(show: boolean, known = true): string {
  const state = show
    ? `System reminders are shown; ${SYSTEM_REMINDER_DISPLAY_NOTE}`
    : `System reminders are hidden; ${SYSTEM_REMINDER_DISPLAY_NOTE} Use /${SYSTEM_REMINDER_COMMAND_PATH} on to show them.`;

  return known ? state : `${state} ${SYSTEM_REMINDER_DEFAULT_NOTE}`;
}

/**
 * The receipt for one accepted write.
 *
 * @param show the value the host read back, not the value that was requested
 * @returns the line the input area draws
 */
export function systemReminderReadbackReceipt(show: boolean): string {
  return `System reminders are now ${show ? "shown" : "hidden"}; the host read back: ${show ? "on" : "off"}. This is a display preference only: the engine receives its reminders either way.`;
}

/**
 * The receipt for one refused write.
 *
 * The previous value is named because the failed write changed nothing, and the
 * host's own sentence follows it: only the host can say which refusal happened.
 *
 * @param show the value the window still holds
 * @param failure the host's sentence for the refusal
 * @returns the line the input area draws
 */
export function systemReminderFailureReceipt(show: boolean, failure: string): string {
  return `The reminder setting was not stored; it is still ${show ? "on" : "off"}. ${failure}`;
}

/** The slice of the committed controller this command uses. */
export type SystemReminderCommandPreference = Pick<
  SystemReminderPreference,
  "open" | "set" | "snapshot" | "known"
>;

/** What {@link buildSystemReminderCommandSection} needs. */
export interface SystemReminderCommandSectionInput {
  /** The window's preference handle, from the committed controller. */
  readonly preference: SystemReminderCommandPreference;
}

/** What {@link createSystemReminderCommand} needs from the window. */
export interface SystemReminderCommandWiring {
  /** The preload bridge the preferences channel is reachable through. */
  readonly bridge: PrefsBridgeLike;
}

/**
 * Run one typed line.
 *
 * @param preference the window's preference handle
 * @param args everything the reader typed after the path
 * @returns what the run came to
 */
async function runSystemReminderWord(
  preference: SystemReminderCommandPreference,
  args: string,
): Promise<ReloadCommandResult> {
  const word = systemReminderWordOf(args);

  if (word === null) return { kind: "completed", output: SYSTEM_REMINDER_USAGE };

  if (word === "status") {
    await preference.open();

    return {
      kind: "completed",
      output: systemReminderStatusReceipt(preference.snapshot().show, preference.known),
    };
  }

  const show = await preference.set(word === "on");
  const { failure } = preference.snapshot();

  return {
    kind: "completed",
    output:
      failure === null
        ? systemReminderReadbackReceipt(show)
        : systemReminderFailureReceipt(show, failure),
  };
}

/**
 * Build the section one pane contributes to its command slot.
 *
 * @param input the window's preference handle
 * @returns the section the pane's slot composes
 */
export function buildSystemReminderCommandSection(
  input: SystemReminderCommandSectionInput,
): PaneCommandSection {
  return {
    supports: (path: string): boolean => path === SYSTEM_REMINDER_COMMAND_PATH,
    run: (path: string, args: string): Promise<ReloadCommandResult> =>
      path === SYSTEM_REMINDER_COMMAND_PATH
        ? runSystemReminderWord(input.preference, args)
        : Promise.resolve({ kind: "refused", reason: null }),
  };
}

/**
 * Build the section over the window's bridge.
 *
 * This is the one place the production port is named: the composition root hands
 * a real bridge, and a test hands the pure {@link buildSystemReminderCommandSection}
 * a scripted controller instead, so nothing below this line is needed to exercise
 * the word's behaviour.
 *
 * @param wiring the preload bridge
 * @returns the section the pane's slot composes
 */
export function createSystemReminderCommand(
  wiring: SystemReminderCommandWiring,
): PaneCommandSection {
  const preference = createSystemReminderPreference({
    port: createPrefsSystemReminderPort(wiring.bridge),
  });

  return buildSystemReminderCommandSection({ preference });
}
