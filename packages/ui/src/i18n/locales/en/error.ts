/**
 * Every failure sentence.
 *
 * Transport errors, shell faults, the engine-selection screens and the
 * workspace guards. One part because a sentence is read where the failure is
 * reported, not where it was raised.
 *
 * One part of the English catalogue; `en` in `../en.js` spreads it, and that
 * catalogue is the type source for `MessageKey`. A part is split by the key
 * prefixes it owns, so a new key is an edit to its own surface's module.
 */

export const error = {
  "error.network.unreachable": "The service is unreachable",
  "error.unexpected": "An unexpected error occurred",
  "error.withCode": "An error occurred ({code})",
  "error.shell.resourceDenied": "The application could not load a file it is not allowed to read",
  "error.shell.resourceMissing": "The application could not find a file it needs",
  "error.shell.bridgeDenied": "The application asked for a capability it does not have",
  "error.shell.settingsCorrupt": "Your settings could not be read, so defaults are in use",
  "error.shell.engineUnavailable": "The engine did not start",
  "error.shell.engineCrashed": "The engine stopped unexpectedly",
  "error.shell.diagnosticExportFailed": "The diagnostic bundle could not be exported",
  "error.shell.staleEngineFound": "An engine process from an earlier run is still running",
  "error.shell.staleEngineCleanFailed": "The leftover engine process could not be ended",
  "error.shell.unsupportedType": "This kind of file cannot be previewed",
  "error.runtimeMissing": "The bundled engine is missing",
  "error.runtimeMismatch": "The engine failed its integrity check",
  "error.runtimeSpawn": "The engine did not start",
  "error.runtimeExternal": "The external engine is unavailable",
  "error.runtimeExternalFallback": "The external engine is unavailable; using the bundled engine",
  "error.runtimeChoose": "Choose engine folder",
  "error.runtimeUseBundled": "Use bundled engine",
  "error.runtimeOpenLog": "Open logs",
  "error.runtimePath": "Engine path",
  "error.runtimeExpected": "Expected sha256",
  "error.runtimeActual": "Actual sha256",
  "error.runtimeLogPath": "Log directory",
  // The refusal of a home another live process owns. One name for the one
  // situation both shells report, and its two answers: a directory of the user's
  // own, or leaving.
  "error.runtimeHomeInUse": "This directory is already in use by another Haruyuki.",
  "error.runtimeHomeChoose": "Choose another directory",
  "error.runtimeHomeQuit": "Quit",
  // Taking the directory over, and the two ends of that event. A takeover is
  // asked for twice -- the action, then the confirmation that names what it
  // stops -- and the window that loses the directory reads the other end. Every
  // sentence a reflection of one of those moments is here rather than beside the
  // screen that draws it, because the native dialog and the page say the same
  // thing and two copies would drift.
  "error.runtimeHomeTakenOver": "Another Haruyuki took over this directory.",
  "error.runtimeHomeTakenOverDetail":
    "This window disconnected from that directory when another Haruyuki took it over. Reconnect, or choose another directory.",
  "error.runtimeHomeTakeOver": "Take over this engine directory",
  "error.runtimeHomeTakeOverTitle": "Take over this directory?",
  "error.runtimeHomeTakeOverImpact":
    "Taking over disconnects the other Haruyuki from the engine, can lose unsaved input in that window, and interrupts any answer or tool run in progress.",
  "error.runtimeHomeTakeOverConfirm": "Stop the engine and take over",
  "error.runtimeHomeTakeOverCancel": "Cancel",
  // The refusals, one sentence per reason a takeover can decline. They are named
  // by the reason, not by the answer, so a new code cannot borrow a neighbour's
  // wording.
  "error.runtimeHomeTakeOverRefused": "The engine directory could not be taken over.",
  "error.runtimeHomeTakeOverNoEngine":
    "The claim records no engine process, so there is no safe process to stop.",
  "error.runtimeHomeTakeOverEngineIsHost":
    "The claim names its host process as the engine, so a takeover could stop another application.",
  "error.runtimeHomeTakeOverIdentity":
    "The evidence does not identify that process, so its engine was not stopped.",
  "error.runtimeHomeTakeOverKillFailed": "The engine process could not be stopped.",
  "error.runtimeHomeTakeOverStartFailed":
    "The directory was taken over, but the engine did not start again.",
  "error.runtimeHomeStaleRecovered": "A stale claim on the engine directory was reclaimed.",
  "error.runtimeHomeChooseOther": "Choose another directory",
  "error.runtimeHomeReconnect": "Reconnect",
  // What the editor shell says when it cannot bring the interface up. Each
  // sentence names the thing that is wrong and what the reader can do about it;
  // none of them promises that a retry will work, because whether it does
  // depends on something outside this window.
  "error.runtimeMissingTitle": "Haruyuki engine not found",
  "error.runtimeSearchedPaths": "Looked in: {paths}",
  "error.runtimeInvalidTitle": "This folder is not a usable engine",
  "error.runtimeInvalidMissing": "Missing: {entries}",
  "error.runtimeUntestedTitle": "This engine version has not been tested",
  "error.runtimeUntestedVersions": "Expected {expected}, found {actual}",
  "error.runtimeConnectAnyway": "Connect anyway",
  "error.workspaceMissingTitle": "No folder is open",
  "error.workspaceMissingRisk": "Starting in {homeDir} lets the engine write its files there.",
  "error.workspaceUseHomeDir": "I understand the risk; use the home directory",
  // The two ends are named separately. A stopped engine leaves the
  // window and its content in place; a stopped core takes the shell's own child
  // with it, which is a different sentence and a different repair.
  "error.runtimeEngineLost": "The engine is no longer running",
  "error.runtimeCoreStopped": "The Haruyuki core has stopped",
};
