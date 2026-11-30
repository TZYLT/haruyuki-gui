/**
 * The about window and the diagnostics bundle.
 *
 * The about window's version and licence lines, its update results, and the
 * labels the diagnostics export draws.
 *
 * One part of the English catalogue; `en` in `../en.js` spreads it, and that
 * catalogue is the type source for `MessageKey`. A part is split by the key
 * prefixes it owns, so a new key is an edit to its own surface's module.
 */

export const about = {
  // The about window's own copy. The five update results are five sentences
  // rather than one sentence and a flag, because "there is no newer version",
  // "GitHub refused" and "GitHub could not be reached" are three different
  // answers and a user who reads any of them as the first is being misled.
  //
  // `rateLimitHint` is a line of its own: the first sentence says the check
  // failed, and the second says why the reader cannot fix it by retrying now.
  "common.about.title": "About Haruyuki",
  "common.about.version": "Software version",
  "common.about.engine": "Engine",
  "common.about.engineVersion": "Engine version",
  "common.about.engineSource": "Engine source",
  "common.about.sourceBundled": "Bundled with the application",
  "common.about.sourceExternal": "Chosen by you",
  "common.about.sourcePath": "Found on PATH",
  "common.about.lastResult": "Last verification",
  "common.about.lastResultOk": "Passed",
  "common.about.lastResultEntryMismatch": "Entry hash mismatch",
  "common.about.lastResultTreeMismatch": "Tree hash mismatch",
  "common.about.lastResultMissing": "Not checked",
  "common.about.lastResultUnknown": "Not checked",
  "common.about.license": "License",
  "common.about.licenseLine": "Released under the Apache License 2.0.",
  "common.about.openLicense": "Open LICENSE",
  "common.about.openNotice": "Open NOTICE",
  "common.about.openThirdParty": "Open THIRD-PARTY",
  "common.about.repo": "Repository",
  "common.about.repoUrl": "Address",
  "common.about.issue": "Report an issue",
  "common.about.environment": "Environment",
  "common.about.platform": "System",
  "common.about.arch": "Architecture",
  "common.about.electron": "Electron",
  "common.about.node": "Node",
  "common.about.checkUpdate": "Check for updates",
  "common.about.update.checking": "Checking…",
  "common.about.update.available": "Version v{latest} is available (current v{current})",
  "common.about.update.upToDate": "You are up to date (v{current})",
  "common.about.update.openPage": "Open the download page",
  "common.about.update.failedRateLimit": "Check failed: the update quota is exhausted",
  "common.about.update.rateLimitHint":
    "Unauthenticated requests are limited to 60 per hour per egress IP; try again later",
  "common.about.update.failedNetwork": "Check failed: GitHub could not be reached",
  "common.about.update.noRelease": "This software has not been released through any channel yet",
  "common.about.openFailed": "The file could not be opened: {detail}",
  "common.about.unavailable": "Not available",
  "common.about.bridgeUnavailable":
    "The application bridge is unavailable, so this window cannot show the facts it needs.",
  // The panel's own vocabulary. The two option labels carry their scope and risk
  // in the same sentence rather than in a tooltip: what a checkbox includes is
  // the one thing a user must not have to go looking for.
  "common.diagnostics.title": "Export diagnostics",
  "common.diagnostics.sessionContent":
    "Include the most recent 200 messages from this session (tool names, arguments and results; never API keys or tokens)",
  "common.diagnostics.minidump":
    "Include the crash dump (minidump); it may contain sensitive data from memory",
  "common.diagnostics.export": "Export",
  "common.diagnostics.cancel": "Cancel",
  "common.diagnostics.close": "Close",
  "common.diagnostics.noSession": "No active session",
  "common.diagnostics.emptySessionNote":
    "This build has no session source, so the bundle will contain an empty placeholder with a note saying so",
  "common.diagnostics.phaseCollect": "Collecting files",
  "common.diagnostics.phaseCompress": "Compressing the bundle",
  "common.diagnostics.phaseWrite": "Writing the archive",
  "common.diagnostics.progress": "Working: {done} of {total}",
  "common.diagnostics.exported": "Exported to {path} ({size} bytes)",
  "common.diagnostics.failed": "Export failed",
  "common.diagnostics.saveTitle": "Save diagnostic bundle",
  "common.diagnostics.zipFilter": "Zip archive",
  "common.diagnostics.capTitle": "Diagnostic bundle is larger than 50 MB",
  "common.diagnostics.capMessage": "The bundle would be {size}, over the {limit} limit.",
  "common.diagnostics.capFull": "Save everything",
  "common.diagnostics.capReduce": "Reduce to the limit",
  "common.diagnostics.successTitle": "Diagnostics exported",
  "common.diagnostics.successMessage": "Saved {size} to {path}",
  "common.diagnostics.openFolder": "Open folder",
  "common.diagnostics.retry": "Retry",
  "common.diagnostics.bridgeUnavailable":
    "The diagnostics bridge is unavailable, so the bundle cannot be exported",
};
