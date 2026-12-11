/**
 * The concurrent-work page.
 *
 * Two surfaces share this part because they answer the same question -- what is
 * happening beside the turn being read: the queue of turns waiting to run, and
 * the delegated runs that are working or have ended.
 *
 * The distinctions the copy keeps are the ones the page refuses to blur. A turn
 * leaving the queue is not a turn being cancelled, and a removal the engine
 * performed is not a removal the host performed, so each answer has its own
 * sentence. A subagent run whose transcript this host cannot read says so; it does
 * not silently draw an empty one.
 *
 * One part of the English catalogue; `en` in `../en.js` spreads it, and that
 * catalogue is the type source for `MessageKey`.
 */

export const pageConcurrency = {
  "page.concurrency.queue.heading": "Queued turns",
  "page.concurrency.queue.show": "Show the queue ({count})",
  "page.concurrency.queue.hide": "Hide the queue",
  "page.concurrency.queue.loading": "Reading the queue…",
  "page.concurrency.queue.emptyTitle": "No turns are waiting",
  "page.concurrency.queue.emptyBody": "A turn sent while another one runs waits here.",
  "page.concurrency.queue.errorTitle": "The queue could not be read",
  "page.concurrency.queue.paused": "Paused by an interrupt",
  "page.concurrency.queue.remove": "Remove",
  "page.concurrency.queue.removing": "Removing…",
  "page.concurrency.queue.removeName": "Remove the queued turn: {excerpt}",
  "page.concurrency.queue.removedDequeued": "The engine dequeued that turn.",
  "page.concurrency.queue.removedCancelled": "The engine cancelled that turn.",
  "page.concurrency.queue.removedPlain": "That turn left the queue.",
  "page.concurrency.queue.alreadyGone": "That turn was no longer queued; the queue was read again.",
  "page.concurrency.queue.removeFailed": "That turn could not be removed.",
  "page.concurrency.queue.noRemovableId":
    "The engine named no removable id for this turn, so it cannot be removed here.",
  "page.concurrency.queue.unavailable": "This host cannot remove queued turns.",
  "page.concurrency.subagents.heading": "Subagent runs",
  "page.concurrency.subagents.loading": "Reading the subagent runs…",
  "page.concurrency.subagents.emptyTitle": "No subagent runs",
  "page.concurrency.subagents.emptyBody":
    "A delegated task appears here while it works and after it ends.",
  "page.concurrency.subagents.errorTitle": "The subagent runs could not be read",
  // The four states a run can be in. Each is one word so the row's status column
  // reads as a state rather than a sentence, and no state borrows another's word:
  // a completed run is not a running one, and a failed run is not merely over.
  "page.concurrency.subagents.pending": "Pending",
  "page.concurrency.subagents.running": "Running",
  "page.concurrency.subagents.completed": "Completed",
  "page.concurrency.subagents.error": "Failed",
  "page.concurrency.subagents.tokens": "{count} tokens",
  "page.concurrency.subagents.tokensUnknown": "tokens not reported",
  "page.concurrency.subagents.duration": "{seconds} s",
  "page.concurrency.subagents.durationUnknown": "duration not reported",
  "page.concurrency.subagents.nested": "Nested run",
  "page.concurrency.subagents.readTranscript": "Read transcript",
  "page.concurrency.subagents.readTranscriptName": "Read the transcript of {label}",
  "page.concurrency.subagents.transcriptUnavailable": "This host cannot read subagent transcripts.",
  "page.concurrency.subagents.readFailed": "The transcript could not be read.",
};
