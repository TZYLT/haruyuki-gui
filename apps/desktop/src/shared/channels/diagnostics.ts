/**
 * The diagnostics routes: the three commands the control channel answers, and
 * the renderer's one-way line into the shell's own log.
 *
 * They are named here so the allowlist and the registrars cannot drift into two
 * spellings of one channel. Naming a constant is not a permission of its own:
 * each of these still has to appear in the allowlist.
 */

/**
 * The three diagnostics commands the control channel answers.
 *
 * They are named here so the allowlist and `main/diagnostics/ipc.ts` cannot
 * drift into two spellings of one channel. They are still ordinary entries in
 * the allowlist: naming a constant is not a permission of its own.
 */
export const DIAGNOSTICS_CHANNELS = {
  export: "bridge:control.diagnostics.export",
  relaunch: "bridge:control.diagnostics.relaunch",
  quit: "bridge:control.diagnostics.quit",
} as const;

/**
 * The renderer's one-way diagnostic route.
 *
 * The renderer had no way to say anything: its logs went to the developer
 * console, so a defect that lived entirely in that process left no trace in the
 * file a support bundle collects. Three separate fixes were aimed at the main
 * process because its half was the only half that could be observed.
 *
 * Not a general logging API: it carries a code and counters, and the handler is
 * free to drop it.
 */
export const DIAGNOSTICS_CHANNEL_NAMES = Object.freeze({
  diagEvent: "bridge:control.diag.event",
} as const);
