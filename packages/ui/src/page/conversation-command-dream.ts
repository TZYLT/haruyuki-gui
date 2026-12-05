/**
 * The words below `/dream`, as data.
 *
 * The catalogue composes this table into the one command tree; this module owns
 * only the declaration, so a change to the dream family does not touch the
 * families beside it. `note` reserves one child and still takes text: the child
 * word is the only fixed spelling under it, and everything after it is the note.
 */

import { command, type ConversationCommandNode } from "./conversation-command-nodes.js";

/** The words below `/dream`. */
export const DREAM_CHILDREN: readonly ConversationCommandNode[] = [
  command("status", "Show dream settings, recent runs and ledger spend"),
  command("run", "Start one dream run now, within the configured budget", {
    usage: "[--budget <tokens>]",
    options: ["--budget"],
    textArg: true,
  }),
  command("config", "Open the dream section of the settings page", { barrier: "not-wired" }),
  command("on", "Enable dream and finish first-run setup"),
  command("off", "Disable dream"),
  command("note", "Queue a note the next dream run reads first", {
    usage: "<text>",
    textArg: true,
    children: [command("remove", "Remove a queued dream note", { usage: "<id>", textArg: true })],
  }),
  command("notes", "List the queued dream notes", { usage: "[clear]", options: ["clear"] }),
];
