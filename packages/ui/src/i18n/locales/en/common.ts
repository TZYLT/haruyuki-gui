/**
 * The shell's own copy that belongs to no single page.
 *
 * The common actions and states, the full-window crash surface, the status bar
 * and the application menu, plus the accessibility label a shared control uses.
 *
 * One part of the English catalogue; `en` in `../en.js` spreads it, and that
 * catalogue is the type source for `MessageKey`. A part is split by the key
 * prefixes it owns, so a new key is an edit to its own surface's module.
 */

export const common = {
  "common.action.cancel": "Cancel",
  "common.action.confirm": "Confirm",
  "common.action.delete": "Delete",
  "common.action.save": "Save",
  "common.state.loading": "Loading",
  "common.state.empty": "Nothing here yet",
  "common.state.error": "Something went wrong",
  // The full-window surface that replaces the shell after an engine or renderer
  // death. The two detail messages carry the facts the user needs to report it;
  // the generic description is what an unrecognised route shows.
  "common.crash.engineTitle": "The engine stopped unexpectedly",
  "common.crash.rendererTitle": "The interface stopped",
  "common.crash.description":
    "The application stopped because a process it depends on ended unexpectedly. Exporting a diagnostics bundle is the best way to report what happened.",
  "common.crash.engineDetails":
    "The engine exited with code {code} (signal {signal}). The diagnostics bundle contains the details.",
  "common.crash.rendererDetails":
    "The interface process stopped (reason {reason}, exit code {exitCode}). The diagnostics bundle contains the details.",
  "common.crash.export": "Export diagnostics",
  "common.crash.restart": "Restart application",
  "common.crash.quit": "Quit application",
  "common.crash.bridgeUnavailable":
    "The diagnostics bridge is unavailable, so this action cannot run.",
  "common.crash.notAvailable": "not reported",
  "common.crash.watchdogNotActive":
    "The engine watchdog was not confirmed active ({state}); see the diagnostics bundle.",
  // The Help menu is the shell's one application-specific menu. Its labels are
  // keys like any renderer string: the menu and the two dialogs it opens must
  // not disagree about a word, and the cleanup count belongs in the label a
  // user reads rather than only in the dialog.
  "common.menu.title": "Help",
  "common.menu.exportDiagnostics": "Export Diagnostics…",
  "common.menu.openLogs": "Open Logs Folder",
  "common.menu.restart": "Restart Application",
  "common.menu.cleanupStale": "Clean Up Leftover Engines…",
  "common.menu.cleanupStaleCount": "Clean Up Leftover Engines ({count})…",
  "common.menu.cleanupTitle": "Leftover engine processes",
  "common.menu.cleanupMessage":
    "{count} engine process(es) from an earlier run could not be identified with confidence. Check each one before ending it:\n\n{details}",
  "common.menu.cleanupConfirm": "End Processes",
  "common.menu.cleanupCancel": "Cancel",
  "common.menu.cleanupDone": "Ended {count} leftover engine process(es).",
  "common.menu.cleanupFailed": "Some leftover processes could not be ended.",
  "common.menu.openLogsFailed": "The logs folder could not be opened.",
  // The one way into the about window. "Check for updates" is the button inside
  // that window (`common.about.checkUpdate`), not a second menu item.
  "common.menu.about": "About Haruyuki",
  // The five states of the status-bar item. Host-side sentences go through the
  // same catalogue as the panel's, because a hardcoded English word here is
  // still an untranslated word in a Chinese editor.
  "common.engine.status.inactive": "Idle",
  "common.engine.status.starting": "Starting",
  "common.engine.status.connected": "Connected",
  "common.engine.status.disconnected": "Disconnected",
  "common.engine.status.failed": "Failed",
  "common.engine.tooltip.version": "Engine version: {version}",
  "common.engine.tooltip.source": "Engine source: {source}",
  "common.engine.tooltip.cwd": "Working directory: {cwd}",
  "common.engine.tooltip.open": "Click to open the Haruyuki panel.",
  "a11y.action.delete": "Delete",
};
