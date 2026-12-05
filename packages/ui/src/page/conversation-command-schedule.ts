/**
 * The words below `/schedule`, as data.
 *
 * The catalogue composes this table into the one command tree; this module owns
 * only the declaration, so a change to the schedule family does not touch the
 * families beside it. `autostart` keeps its own barrier: the page data plane this
 * build mounts has no autostart control, so the word is declared but not run.
 */

import { command, type ConversationCommandNode } from "./conversation-command-nodes.js";

/** The words below `/schedule`. */
export const SCHEDULE_CHILDREN: readonly ConversationCommandNode[] = [
  command("list", "List tasks, the current agent's only by default", {
    usage: "[--all]",
    options: ["--all"],
  }),
  command("show", "Show one task", { usage: "<id|name>", textArg: true }),
  command("add", "Create a task; complete flags create in one step, otherwise the wizard asks", {
    usage: "[options]",
    textArg: true,
  }),
  command("run", "Run once now without consuming the next scheduled trigger", {
    usage: "<id|name>",
    textArg: true,
  }),
  command("pause", "Pause one task", { usage: "<id|name>", textArg: true }),
  command("resume", "Resume one task and reset its failure streak", {
    usage: "<id|name>",
    textArg: true,
  }),
  command("delete", "Delete one task", { usage: "<id|name>", textArg: true }),
  command("logs", "Run history for one task, grouped by run", {
    usage: "<id|name>",
    textArg: true,
  }),
  command("autostart", "Operating-system autostart", {
    usage: "on|off|status",
    options: ["on", "off", "status"],
    barrier: "not-wired",
  }),
];
