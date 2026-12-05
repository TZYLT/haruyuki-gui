/**
 * The schedule command: the page the window's confirmed conversation opens, and
 * the sentence a reader is shown when that page cannot be opened there.
 *
 * Why the command is a module and not a block in the activation
 *   The entry next door decides which Agent and conversation the window is on;
 *   this is the shell's half of that call, and it has two answers: the page the
 *   entry opened, or one refusal the reader has to act on. The activation is a
 *   composition root with a line budget, and a refusal is a sentence per missing
 *   fact -- the kind of table that grows, and that a reader of the activation
 *   should not have to scroll past to find the next feature.
 *
 * Why a refusal is a sentence rather than the entry's own detail
 *   The entry answers with a machine code and one English diagnostic line meant
 *   for the log. The sentence a reader can act on is editor chrome, like the
 *   other command explanations in this shell, so it is built here where the
 *   shell speaks. The table is exhaustive over the codes, so a new refusal code
 *   cannot be added without someone deciding what to tell the reader.
 *
 * Why the handler is built by a function and not registered here
 *   Registering a command needs the editor's command API, and this module is
 *   reachable from a plain `node` test. The activation hands in the notification
 *   surface and the page opener, so the two outcomes are driven without a VS Code
 *   window; `./domain-commands.js` owns the registration itself.
 */

import type { ShellLog } from "./log.js";
import {
  createScheduleEntry,
  type ScheduleEntryController,
  type ScheduleEntryFailureCode,
  type ScheduleEntryOpener,
  type ScheduleEntryUnavailableCode,
} from "./schedule-entry.js";

/** Every way the schedule entry can refuse to open the page. */
type ScheduleRefusalCode = ScheduleEntryUnavailableCode | ScheduleEntryFailureCode;

/**
 * The sentence a reader is shown for each refusal: editor chrome, like the
 * other command explanations in this shell, so one code cannot be reported two
 * ways.
 */
export const SCHEDULE_REFUSAL_NOTICES = Object.freeze({
  NO_ENGINE: "Schedule needs the Haruyuki engine. Connect it, then run the command again.",
  NO_HOME:
    "Schedule needs an engine home: none is served yet, or the conversation in front belongs to another one.",
  NO_AGENT:
    "Schedule needs an Agent. Choose one in the workspace view, then run the command again.",
  NO_CONVERSATION:
    "Schedule needs a conversation tab in front. Open one, then run the command again.",
  SCOPE_UNSETTLED:
    "The window has not settled on one Agent and conversation yet. Try again shortly.",
  SCOPE_UNREADABLE:
    "Haruyuki could not read which conversation this window is on, so nothing was opened.",
  OPEN_FAILED:
    "The schedule page could not be opened. See the Haruyuki output channel for details.",
} satisfies Record<ScheduleRefusalCode, string>);

/**
 * Build the handler behind the schedule command.
 *
 * The entry decides the scope and hands it to the page opener; this is the
 * shell's half of that call -- one sentence for the reader, one log line
 * carrying the machine code.
 *
 * @param controller the four existing scope readers the entry asks
 * @param openPage the existing open-page channel, bound to the controller's own `open`
 * @param notify show one sentence to the reader
 * @param log diagnostic sink; a refusal is a line, never a thrown error
 * @returns the command handler
 */
export function createScheduleCommand(
  controller: ScheduleEntryController,
  openPage: ScheduleEntryOpener,
  notify: (message: string) => void,
  log?: ShellLog,
): () => void {
  const entry = createScheduleEntry({
    controller,
    openPage,
    ...(log === undefined ? {} : { log }),
  });

  return () => {
    const outcome = entry.open();

    if (outcome.kind === "opened") return;

    log?.event("SCHEDULE_COMMAND_REFUSED", { code: outcome.code });
    notify(SCHEDULE_REFUSAL_NOTICES[outcome.code]);
  };
}
