/**
 * The takeover dialog's own vocabulary.
 *
 * When another Haruyuki window holds the engine directory, the desktop main
 * process asks a native question and the conflict page shows the same facts.
 * The sentences *about* the takeover -- what it does, what it refuses with --
 * are the `error.runtimeHome*` keys, because the same refusal also reaches the
 * window that lost the directory as an error. What lives here is the dialog's
 * chrome: the field labels, the shell names, the short notices only a holder
 * holder dialog draws, and the four answers the VS Code takeover command gives
 * when it cannot start the flow.
 *
 * Those four are not errors of the takeover itself: the directory is free, this
 * build cannot serve it, the reader chose another directory first, or a change
 * is still running. Naming them here keeps them beside the dialog that asks the
 * question instead of inventing a second refusal vocabulary.
 *
 * `common.takeover.` is a shell-wide prefix for the same reason the menu's keys
 * are `common.menu.*`: both shells own a surface that is not a page.
 *
 * One part of the English catalogue; `en` in `../en.js` spreads it, and that
 * catalogue is the type source for `MessageKey`.
 */

export const takeover = {
  // What the dialog is about.
  "common.takeover.title": "This engine directory is in use",
  "common.takeover.summary": "Another Haruyuki window is using this directory.",
  "common.takeover.home": "Directory",
  // The holder's recorded facts, one label each. A fact nobody recorded is said
  // to be unrecorded rather than drawn blank.
  "common.takeover.holderShell": "Shell",
  "common.takeover.holderHostPid": "Host process",
  "common.takeover.holderEnginePid": "Engine process",
  "common.takeover.holderStartedAt": "Started",
  "common.takeover.holderHeartbeatAt": "Last heartbeat",
  "common.takeover.holderStale": "The holder stopped responding; its claim can be reclaimed.",
  // The other two answers to "is the holder still there?". `stale` is the lock's
  // verdict that a heartbeat stopped; these say what the page can report without
  // that verdict, from the liveness the lock measured. A legacy record answers
  // with neither, which is why it has its own sentence below.
  "common.takeover.holderAlive": "The holder is still running and keeps this directory claimed.",
  "common.takeover.holderGone":
    "The holder process is no longer running; the claim it left behind can be reclaimed.",
  // A record written before the claim named its engine leaves nothing a takeover
  // could compare and stop, so the page's answer is the thing the reader can do:
  // close the other window by hand. Worded as the instruction, not the refusal,
  // because the page draws no button that would carry it out.
  "common.takeover.legacyNoTakeOver":
    "Close the other Haruyuki window by hand; this directory cannot be taken over safely.",
  "common.takeover.shellDesktop": "Haruyuki for desktop",
  "common.takeover.shellVscode": "Haruyuki for VS Code",
  "common.takeover.shellUnknown": "Unknown shell",
  "common.takeover.notRecorded": "Not recorded",
  // The second confirmation names the process it will stop; a confirmation that
  // says "the engine" would be a claim about a process the reader cannot see.
  "common.takeover.confirmMessage": "This stops engine process {enginePid}.",
  "common.takeover.staleDetail":
    "The previous Haruyuki stopped responding, and its leftover claim was reclaimed.",
  "common.takeover.alreadyGone":
    "The recorded engine is already gone; the directory can be used now.",
  // The four answers a takeover command gives without starting the flow.
  "common.takeover.noHolder": "No other Haruyuki is using this engine directory.",
  "common.takeover.notConfigured": "This build cannot take over another window's engine directory.",
  "common.takeover.notCurrent":
    "That directory is not the home this window would use. Choose it as the home first.",
  "common.takeover.busy": "Another home change is still running. Try again when it finishes.",
};
