/**
 * The catalogue keys the two shells' own chrome draws.
 *
 * ## Why this list exists
 *
 * Most surfaces in this repository resolve their copy from inside a page module
 * that ships an English default table (`page/memory/copy.ts` and its siblings).
 * The desktop main process and the VS Code extension host are different: their
 * chrome is a menu item, a native message or a dialog, and the word on it is a
 * catalogue key addressed with `createTranslator`. Nothing in that path spells a
 * `t("...")` literal inside a scanned component directory until a shell wires
 * the key, so the catalogue gate would report every sentence as dead the moment
 * it landed.
 *
 * The three lists below are the keys those surfaces resolve: the notification
 * families and their button labels, the takeover dialog's labels and its four
 * pre-flight answers, and the reasons the Schedule page's "open that run" verb
 * can fail. Registering the declarations in `scripts/i18n/key-tables.mjs` makes
 * them references for the gate, so an undeclared key in one of them is reported
 * like any other typo and a key nobody draws is still dead weight.
 *
 * ## Why key names rather than default sentences
 *
 * The catalogue owns the words. A default table here would be a second copy of
 * every sentence, and the two would drift; a list of keys can only be wrong in a
 * way the type checker and the gate both see. A shell that needs a fallback
 * before its locale is known asks the catalogue for English, which is the same
 * fallback every other surface gets.
 *
 * ## What a shell does with one
 *
 * `createTranslator(locale)` from `@haruyuki/ui/i18n/core` (no React) answers any
 * of these keys, and a renderer can pass the same key to `useT()`. The lists are
 * `as const`, so a key added to a list without a catalogue entry fails the build
 * here rather than at the message site.
 */

import type { MessageKey } from "./locales/en.js";

/**
 * The notification families, their messages and their button labels.
 *
 * One key per fact the notice carries: the approval plural takes `{count}`, a
 * failed and a skipped scheduled run are different sentences, a disconnected and
 * a crashed engine are different sentences, and every button names its
 * destination rather than saying "Open".
 */
export const NOTIFICATION_MESSAGE_KEYS = [
  "common.notifications.approvalPending",
  "common.notifications.scheduleRunFailed",
  "common.notifications.scheduleRunSkipped",
  "common.notifications.dreamCompleted",
  "common.notifications.engineDisconnected",
  "common.notifications.engineCrashed",
  "common.notifications.updateAvailable",
  "common.notifications.actionOpenConversation",
  "common.notifications.actionOpenSchedule",
  "common.notifications.actionReconnect",
  "common.notifications.actionOpenLogs",
  "common.notifications.actionTakeOverHome",
  "common.notifications.actionOpenRelease",
] as const satisfies readonly MessageKey[];

/** One notification key. */
export type NotificationMessageKey = (typeof NOTIFICATION_MESSAGE_KEYS)[number];

/**
 * The takeover dialog's labels, shell names, short notices and pre-flight
 * answers.
 *
 * The sentences about the takeover itself stay in `error.runtimeHome*`; these are
 * the dialog's chrome. `{enginePid}` in `confirmMessage` is the only placeholder:
 * it names the process a second confirmation stops.
 */
export const TAKEOVER_MESSAGE_KEYS = [
  "common.takeover.title",
  "common.takeover.summary",
  "common.takeover.home",
  "common.takeover.holderShell",
  "common.takeover.holderHostPid",
  "common.takeover.holderEnginePid",
  "common.takeover.holderStartedAt",
  "common.takeover.holderHeartbeatAt",
  "common.takeover.holderStale",
  "common.takeover.shellDesktop",
  "common.takeover.shellVscode",
  "common.takeover.shellUnknown",
  "common.takeover.notRecorded",
  "common.takeover.confirmMessage",
  "common.takeover.staleDetail",
  "common.takeover.alreadyGone",
  "common.takeover.noHolder",
  "common.takeover.notConfigured",
  "common.takeover.notCurrent",
  "common.takeover.busy",
] as const satisfies readonly MessageKey[];

/** One takeover-dialog key. */
export type TakeoverMessageKey = (typeof TAKEOVER_MESSAGE_KEYS)[number];

/**
 * Why the Schedule page's "open that run" verb failed.
 *
 * The page draws the host's answer as the failure's sentence, so these are whole
 * sentences rather than codes; `foreignRecord` takes `{shown}`, the agent the
 * window currently presents.
 */
export const SCHEDULE_RUN_OPEN_MESSAGE_KEYS = [
  "page.schedule.runOpen.noAgent",
  "page.schedule.runOpen.recordsNotShown",
  "page.schedule.runOpen.conversationNotShown",
  "page.schedule.runOpen.missingRecord",
  "page.schedule.runOpen.sendFailed",
  "page.schedule.runOpen.foreignRecord",
] as const satisfies readonly MessageKey[];

/** One Schedule run-opening failure reason. */
export type ScheduleRunOpenMessageKey = (typeof SCHEDULE_RUN_OPEN_MESSAGE_KEYS)[number];
