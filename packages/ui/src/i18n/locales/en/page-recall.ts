/**
 * The recall index and hidden-record panels.
 *
 * The vector index's switch, space and build, and the hidden conversations the
 * same dialog lists. Two surfaces a page opens together, so one part.
 *
 * One part of the English catalogue; `en` in `../en.js` spreads it, and that
 * catalogue is the type source for `MessageKey`. A part is split by the key
 * prefixes it owns, so a new key is an edit to its own surface's module.
 */

export const pageRecall = {
  // The recall index body's keys. The module ships English defaults; these
  // entries are what a locale provider resolves them to.
  "page.recall.title": "Recall index",
  "page.recall.description":
    "Status, enablement and builds the engine reports for this agent's vector recall index.",
  "page.recall.agentLabel": "Agent",
  "page.recall.conversationLabel": "Conversation",
  "page.recall.refresh": "Refresh status",
  "page.recall.loading": "Reading the index status…",
  "page.recall.loadFailed": "The index status could not be read.",
  "page.recall.retry": "Try again",
  "page.recall.toggle": "Vector recall",
  "page.recall.enabled": "Vector recall is on",
  "page.recall.disabled": "Vector recall is off",
  "page.recall.ready": "Ready for queries",
  "page.recall.notReady": "Queries fall back to lexical recall",
  "page.recall.backendLabel": "Backend",
  "page.recall.working": "Working…",
  "page.recall.unknownValue": "Not reported",
  "page.recall.spaceTitle": "Index space",
  "page.recall.spaceEmpty": "The engine reports no index space for this agent yet.",
  "page.recall.spaceModel": "Model",
  "page.recall.spaceDimensions": "Dimensions",
  "page.recall.spaceChunks": "Chunks",
  "page.recall.spaceConversations": "Conversations",
  "page.recall.spaceMemoryFiles": "Memory files",
  "page.recall.spaceCoverage": "Coverage",
  "page.recall.spaceBuiltAt": "Built",
  "page.recall.emptyTitle": "No index has been built",
  "page.recall.emptyDescription": "The engine has no index space for this agent yet.",
  "page.recall.buildTitle": "Build",
  "page.recall.buildNone": "No build has run for this agent yet.",
  "page.recall.buildRunning": "Running",
  "page.recall.buildCompleted": "Completed",
  "page.recall.buildCancelled": "Cancelled",
  "page.recall.buildFailed": "Failed",
  "page.recall.buildProgress": "Processed chunks",
  "page.recall.buildEta": "Estimated time left",
  "page.recall.buildRefreshHint":
    "Progress is from the last status read. Refresh status to update it; the page does not poll.",
  "page.recall.buildReportedOnly":
    "This is the engine's report and its observable chunk counts. The engine does not expose per-conversation failures here, so completion is not a claim that every conversation was indexed.",
  "page.recall.buildEngineFailure": "Engine failure",
  "page.recall.calibrationTitle": "Calibration",
  "page.recall.calibrationNone": "The engine reports no calibration pass for this agent.",
  "page.recall.calibrationFingerprint": "Fingerprint",
  "page.recall.calibrationMeasuredAt": "Measured",
  "page.recall.calibrationLatencyP50": "Query latency p50",
  "page.recall.calibrationLatencyP90": "Query latency p90",
  "page.recall.calibrationThroughput": "Batch throughput",
  "page.recall.calibrationGpuReason": "GPU not used",
  "page.recall.deviceTitle": "Device",
  "page.recall.deviceGpu": "GPU role",
  "page.recall.deviceThreads": "Threads",
  "page.recall.deviceQuantization": "Quantization",
  "page.recall.egressTitle": "Data egress",
  "page.recall.egressLeaves":
    "The endpoint backend is on a non-loopback URL, so query text leaves this machine.",
  "page.recall.egressStays": "Query text stays on this machine.",
  "page.recall.build": "Build index",
  "page.recall.rebuild": "Rebuild index",
  "page.recall.cancel": "Cancel build",
  "page.recall.cancelConfirmTitle": "Cancel this build?",
  "page.recall.cancelConfirmBody":
    "The build stops at its next checkpoint. Committed chunks are kept and the next run resumes from them.",
  "page.recall.cancelKeep": "Keep building",
  "page.recall.cancelConfirm": "Stop the build",
  "page.recall.notice.enabled": "The engine accepted the change: vector recall is on.",
  "page.recall.notice.disabled":
    "The engine accepted the change: vector recall is off. Chunks already on disk are kept.",
  "page.recall.notice.enableStartedBuild":
    "The engine accepted the change and reported that it also started a build.",
  "page.recall.notice.buildStarted":
    "The engine accepted the build request. Progress below comes from the status read.",
  "page.recall.notice.buildNotStarted": "The engine did not start a build.",
  "page.recall.notice.cancelCancelled":
    "The status read reports the build as cancelled. Committed chunks are kept.",
  "page.recall.notice.cancelRunning":
    "The status read still reports the build as running. Try the cancel again, or wait for the next status read.",
  "page.recall.notice.cancelCompleted":
    "The status read reports the build as completed, so the cancel arrived after the build finished.",
  "page.recall.notice.cancelFailed": "The status read reports the build as failed.",
  "page.recall.notice.cancelNone":
    "The status read no longer reports a build for this agent, so there is nothing to cancel.",
  "page.recall.notice.cancelReadFailed":
    "The cancel was requested, but the status could not be re-read, so the outcome is unconfirmed.",
  "page.recall.notice.actionFailed": "The engine refused the request.",
  "page.recall.notice.actionFailedFallback": "The engine did not report a reason.",
  "page.recall.notice.dismiss": "Dismiss",
  "page.hidden.title": "Hidden conversations",
  "page.hidden.description":
    "Read-only records for one agent. Hidden conversations stay out of the normal list.",
  "page.hidden.agentLabel": "Agent",
  "page.hidden.refresh": "Refresh records",
  "page.hidden.readOnly": "Read-only",
  "page.hidden.working": "Working…",
  "page.hidden.noAgent": "Select an agent to read hidden conversations.",
  "page.hidden.loading": "Reading hidden conversations…",
  "page.hidden.loadFailed": "The hidden records could not be read.",
  "page.hidden.retry": "Try again",
  "page.hidden.emptyTitle": "No hidden conversations",
  "page.hidden.emptyDescription": "This agent has no hidden records.",
  "page.hidden.listLabel": "Hidden records",
  "page.hidden.selectPrompt": "Choose a hidden conversation to read its record.",
  "page.hidden.transcriptLoading": "Reading the record…",
  "page.hidden.transcriptEmpty": "This record has no messages.",
  "page.hidden.transcriptFailed": "The record could not be read.",
  "page.hidden.isolationRefused":
    "The engine returned data outside the requested scope, so nothing is shown.",
  "page.hidden.updatedLabel": "Updated",
  "page.hidden.messagesLabel": "Messages",
  // The hidden-record reader: the origin filter, the run status it reports, the
  // cursor that loads more, and the two targets a deep link can miss. A record
  // that the reader may not see is not a transport failure, so the missing target
  // sentences say which target is gone.
  "page.hidden.filter.label": "Show records from",
  "page.hidden.filter.all": "All",
  "page.hidden.filter.reflection": "Reflections",
  "page.hidden.filter.dream": "Dream runs",
  "page.hidden.filter.other": "Other",
  "page.hidden.filterEmpty": "No hidden record matches this filter.",
  "page.hidden.loadMore": "Load more records",
  "page.hidden.loadingMore": "Reading more records…",
  "page.hidden.loadMoreStalled":
    "The host returned no further records, so the list ends here even though it reported another page.",
  "page.hidden.loadMoreFailed": "More records could not be read.",
  "page.hidden.origin.reflection": "Reflection",
  "page.hidden.origin.dream": "Dream",
  "page.hidden.origin.background": "Background",
  "page.hidden.origin.external": "External",
  "page.hidden.origin.unknown": "Origin not recorded",
  "page.hidden.status.running": "Running",
  "page.hidden.status.succeeded": "Succeeded",
  "page.hidden.status.failed": "Failed",
  "page.hidden.status.timeout": "Timed out",
  "page.hidden.status.cancelled": "Cancelled",
  "page.hidden.status.budgetExhausted": "Out of budget",
  "page.hidden.status.unfinished": "Unfinished",
  "page.hidden.runLabel": "Run",
  "page.hidden.target.missingRecord":
    "That record is not among this agent's hidden records; it may have been deleted or unhidden.",
  "page.hidden.target.missingRun":
    "No hidden record matches that run; it may have been deleted or unhidden.",
};
