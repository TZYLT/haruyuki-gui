/**
 * The panel's `/config system-reminders` command: the editor shell's half.
 *
 * ## What the command is
 *
 * The engine injects its `<system-reminder>` contexts into a turn before this
 * shell sees it, so drawing them is a display choice and nothing more. This
 * module maps the typed line to the editor's stored switch, writes it on `on`
 * and `off`, reads it on `status` and on a bare invocation, and answers the
 * receipt the panel draws.
 *
 * ## Why the switch is the committed host preference
 *
 * `./system-reminder-preference.ts` already owns where the value lives, what a
 * read returns and how a refused write is answered. This module does not reach
 * `globalState` itself and does not keep a second copy of the value: it asks that
 * host for the read and the write, so the panel's switch and this word cannot
 * disagree about what is stored.
 *
 * ## Why a write reports the readback
 *
 * `update` resolving means the editor accepted the value, not that a later read
 * returns it. The preference host writes, reads again and answers that value; the
 * receipt names it, never the boolean the reader asked for. A receipt built from
 * the request would claim a change nothing else in the panel can see.
 *
 * ## Why this is an owner of its own
 *
 * The value is host-local: it needs no engine connection, no agent and no claim,
 * which is exactly why it does not belong to the agent, session or maintenance
 * dispatchers. The panel's action table names the owner, the chain routes the
 * path here, and this module registers the single word it carries.
 */

import type { CommandReply } from "@haruyuki/core";

import {
  type PanelCommandDispatch,
  type PanelCommandScope,
} from "../shared/panel-command-messages.js";
import {
  createSystemReminderPreferenceHost,
  type MementoLike,
  type SystemReminderPreferenceHost,
} from "./system-reminder-preference.js";
import { bindSystemReminderPreference } from "./conversation-reminders.js";

/** The canonical path the shared command tree declares under `/config`. */
export const SYSTEM_REMINDER_COMMAND_PATH = "config system-reminders";

/** Every canonical path this dispatcher carries. */
export const SYSTEM_REMINDER_COMMAND_PATHS = Object.freeze({
  reminders: SYSTEM_REMINDER_COMMAND_PATH,
} as const);

/**
 * The paths the panel's action table must carry for this command to arrive.
 *
 * Exported so the table reads this module instead of spelling the path a second
 * time: the advertised list and the accepted list cannot drift.
 */
export const SYSTEM_REMINDER_COMMAND_ACTION_PATHS: readonly string[] = Object.freeze([
  SYSTEM_REMINDER_COMMAND_PATH,
]);

/**
 * The sentence that keeps the display switch from being read as an engine
 * switch; the engine never consults this preference.
 */
export const SYSTEM_REMINDER_DISPLAY_NOTE =
  "this is a display preference only: the engine receives its reminders whether or not this panel draws them.";

/** The usage line an argument this command does not take is answered with. */
export const SYSTEM_REMINDER_USAGE = `usage: /${SYSTEM_REMINDER_COMMAND_PATH} [on|off|status]`;

/** The three words, plus the bare line, that this command accepts. */
export type SystemReminderWord = "status" | "on" | "off";

/**
 * Read the word after the path.
 *
 * A bare invocation is the status reading; one word, in either case, is the form
 * the terminal accepts; anything else is `null`, which the run answers with the
 * usage line instead of guessing at a verb.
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
 * Worded identically to the desktop window's, so a reader who uses both shells
 * reads one sentence rather than two versions of the same fact.
 */
export const SYSTEM_REMINDER_DEFAULT_NOTE =
  "No stored setting has been read yet, so this is the default (off), not a choice you made.";

/**
 * The receipt for one status reading.
 *
 * @param show the value the host read, or the default before one was read
 * @param known whether {@link show} is a value the host stated
 * @returns the line the panel draws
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
 * @returns the line the panel draws
 */
export function systemReminderReadbackReceipt(show: boolean): string {
  return `System reminders are now ${show ? "shown" : "hidden"}; the host read back: ${show ? "on" : "off"}. This is a display preference only: the engine receives its reminders either way.`;
}

/**
 * The receipt for one refused write.
 *
 * The previous value is named because a refused write changed nothing, and the
 * editor's own sentence follows it: only the editor can say why it refused.
 *
 * @param show the value the panel still holds
 * @param failure the editor's sentence for the refusal
 * @returns the line the panel draws
 */
export function systemReminderFailureReceipt(show: boolean, failure: string): string {
  return `The reminder setting was not stored; it is still ${show ? "on" : "off"}. ${failure}`;
}

/** The panel channel's half of the reminder command. */
export interface SystemReminderCommandDispatch extends PanelCommandDispatch {
  /**
   * @param path a canonical tree path
   * @returns whether this dispatcher carries it
   */
  handles(path: string): boolean;
}

/** What the dispatcher needs from the extension host. */
export interface SystemReminderCommandDispatchDeps {
  /** `context.globalState`, or a fake with the same two calls. */
  readonly state: MementoLike;
  /** Diagnostic sink; codes only, never a stored value. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The one owner entry the chain registers. */
export interface SystemReminderCommandOwner {
  /** The owner id the action table's row names. */
  readonly owner: "config";
  /** The dispatcher, read when a path is routed. */
  readonly current: () => SystemReminderCommandDispatch;
}

/**
 * @param output the receipt text
 * @returns the answered reply the panel's reload classifier reads
 */
function answered(output: string): CommandReply {
  return { ok: true, completion: "answered", data: { output } };
}

/**
 * Build the panel's reminder command over the editor's stored switch.
 *
 * @param deps the state store and an optional log handle
 * @returns the dispatcher the panel command chain routes the path to
 */
export function createSystemReminderCommandDispatch(
  deps: SystemReminderCommandDispatchDeps,
): SystemReminderCommandDispatch {
  const host: SystemReminderPreferenceHost = createSystemReminderPreferenceHost(deps.state);

  // The panel's conversation link reads the same stored switch through this
  // binding: a reminder block is drawn in a document only when the reader turned
  // it on, and the link never asks for the text while the switch is off. The
  // binding happens here because this module is the one that owns the switch.
  bindSystemReminderPreference(host);

  /** @param code the diagnostic code @param detail optional structured fields */
  function report(code: string, detail?: Record<string, unknown>): void {
    try {
      deps.log?.(code, detail);
    } catch {
      // A diagnostic sink is not allowed to fail a command.
    }
  }

  /**
   * Run one typed line.
   *
   * @param args everything the reader typed after the path
   * @returns the receipt, never a throw
   */
  async function runWord(args: string): Promise<CommandReply> {
    const word = systemReminderWordOf(args);

    if (word === null) return answered(SYSTEM_REMINDER_USAGE);

    if (word === "status") {
      const show = host.read();

      return answered(systemReminderStatusReceipt(show, host.known ?? true));
    }

    const written = await host.write(word === "on");

    if (!written.ok) {
      // The refusal changed nothing: the stored value is whatever the panel read
      // last, and it is what the receipt names beside the editor's sentence.
      report("SYSTEM_REMINDER_COMMAND_REFUSED");

      return answered(systemReminderFailureReceipt(host.read(), written.message));
    }

    return answered(systemReminderReadbackReceipt(written.show));
  }

  return {
    handles(path: string): boolean {
      return path === SYSTEM_REMINDER_COMMAND_PATH;
    },

    run(_scope: PanelCommandScope, path: string, args: string): Promise<CommandReply> {
      // The chain asks only the owner its row names and checks `handles` first;
      // a path that still arrives here is refused like any path nobody claimed.
      if (path !== SYSTEM_REMINDER_COMMAND_PATH) {
        return Promise.resolve({
          ok: false,
          code: "COMMAND_UNKNOWN_CAPABILITY",
          detail: "this action is not carried by the reminder command",
        });
      }

      return runWord(args);
    },
  };
}

/**
 * Build the owner entry the panel command chain registers.
 *
 * @param deps the state store and an optional log handle
 * @returns the entry the activation adds to the chain's owners
 */
export function createSystemReminderCommandOwner(
  deps: SystemReminderCommandDispatchDeps,
): SystemReminderCommandOwner {
  const dispatch = createSystemReminderCommandDispatch(deps);

  return { owner: "config", current: () => dispatch };
}
