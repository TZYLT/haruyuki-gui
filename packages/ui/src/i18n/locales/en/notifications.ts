/**
 * The editor shell's notifications.
 *
 * The VS Code extension raises one native message per event family: a pending
 * approval, a scheduled run that failed or was skipped, a dream run that
 * completed, an engine that disconnected or stopped, and a release that is
 * newer than this build. Each family answers a different question and carries
 * its own facts -- a count, a task name, a version pair -- so each has its own
 * sentence rather than one sentence with a type in it.
 *
 * The button labels live here too. A notice whose action is unnamed is not an
 * action, and the label is what the native message returns when it is clicked;
 * keeping it beside the sentence means the two are translated together.
 *
 * `common.notifications.` is a shell-wide prefix, not a page's: the message
 * appears in the editor's own chrome, wherever the panel happens to be.
 *
 * One part of the English catalogue; `en` in `../en.js` spreads it, and that
 * catalogue is the type source for `MessageKey`.
 */

export const notifications = {
  // The plural branch is the count's, not the sentence's: a single waiting
  // request and several read differently, and the count is the fact the notice
  // was raised for.
  "common.notifications.approvalPending":
    "{count, plural, one {An approval request is waiting for your answer.} other {# approval requests are waiting for your answer.}}",
  "common.notifications.scheduleRunFailed": "Scheduled task {name} failed.",
  "common.notifications.scheduleRunSkipped": "Scheduled task {name} was skipped.",
  "common.notifications.dreamCompleted": "A dream run completed.",
  "common.notifications.engineDisconnected": "The Haruyuki engine disconnected.",
  "common.notifications.engineCrashed": "The Haruyuki engine stopped unexpectedly.",
  "common.notifications.updateAvailable":
    "Haruyuki {latest} is available; this build is {current}.",
  "common.notifications.actionOpenConversation": "Open Conversation",
  "common.notifications.actionOpenSchedule": "Open Schedule",
  "common.notifications.actionReconnect": "Reconnect",
  "common.notifications.actionOpenLogs": "View Logs",
  "common.notifications.actionTakeOverHome": "Take over this directory",
  "common.notifications.actionOpenRelease": "Open Release Page",
};
