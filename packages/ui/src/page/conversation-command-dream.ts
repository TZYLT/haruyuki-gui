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
  // The record's word reads the resolved settings and writes one knob at a
  // time; it takes free text because the knob and its value are read by the
  // action, not by the tree. There is no dream section on the settings page for
  // it to open, so it does not claim one.
  command("config", "Read the dream settings, or write one setting and read it back", {
    textArg: true,
  }),
  command("on", "Enable dream and finish first-run setup"),
  command("off", "Disable dream"),
  command("note", "Queue a note the next dream run reads first", {
    usage: "<text>",
    textArg: true,
    children: [command("remove", "Remove a queued dream note", { usage: "<id>", textArg: true })],
  }),
  command("notes", "List the queued dream notes", { usage: "[clear]", options: ["clear"] }),
];
