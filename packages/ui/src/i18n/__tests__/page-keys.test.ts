/**
 * The page bodies' copy lives in the shared catalogues.
 *
 * The five page bodies (`search`, `schedule`, `memory`, `topics`, `dream`) were
 * written against an injected translator and their own key table, because the
 * catalogue belongs to this directory and the page modules may not edit it. This
 * test is the seam: it names every key those tables draw as a literal string
 * typed `MessageKey`, so a catalogue rename is a compile error here instead of a
 * runtime fallback in one locale, and it then asserts each key once per locale in
 * the ways the catalogue has to be right:
 *
 * - declared in `en` and `zh-CN`, with the same interpolation arguments;
 * - formattable in both (a broken ICU message throws on first use);
 * - still keeping the distinctions the copy is supposed to keep — a refusal is
 *   not an error, "unknown" is not "none", a truncated read is not an empty
 *   file, a cleared scope names which scope changed, and the widened search
 *   scope is not the narrow one.
 *
 * The agent-wide topic reasons are excluded on purpose: their fifth segment
 * (`page.topic.all.reason.*`) is outside the catalogue's frozen key grammar, so
 * a host resolves them from the page's own table. The exclusion is asserted
 * rather than implied, so the day the grammar grows the test says so.
 */

import { describe, expect, it } from "vitest";

import { createTranslator } from "../core.js";
import type { MessageKey } from "../locales/en.js";
import { en } from "../locales/en.js";
import { zhCN } from "../locales/zh-CN.js";
import { MESSAGE_KEY_PATTERN } from "../types.js";

const tEn = createTranslator("en");
const tZh = createTranslator("zh-CN");

/** The search body's keys, in the order the page declares them. */
const SEARCH_KEYS = [
  "page.search.title",
  "page.search.label",
  "page.search.submit",
  "page.search.scopeAgent",
  "page.search.scopeAllAgents",
  "page.search.scopeRestricted",
  "page.search.scopeTitle",
  "page.search.scopeChoose",
  "page.search.scopeLoading",
  "page.search.scopeApply",
  "page.search.coverageAnswered",
  "page.search.coverageFailed",
  "page.search.idleTitle",
  "page.search.idleDescription",
  "page.search.searching",
  "page.search.resultsLabel",
  "page.search.agentGroup",
  "page.search.conversationGroup",
  "page.search.emptyTitle",
  "page.search.emptyDescriptionAgent",
  "page.search.emptyDescriptionAgents",
  "page.search.emptyDescriptionAllAgents",
  "page.search.hidden",
  "page.search.unattributed",
  "page.search.errorTitle",
  "page.search.refusedTitle",
] as const satisfies readonly MessageKey[];

/** The schedule body's keys. */
const SCHEDULE_KEYS = [
  "page.schedule.title",
  "page.schedule.loading",
  "page.schedule.initial",
  "page.schedule.empty.title",
  "page.schedule.empty.hint",
  "page.schedule.error.title",
  "page.schedule.list.label",
  "page.schedule.action.load",
  "page.schedule.action.refresh",
  "page.schedule.action.trigger",
  "page.schedule.action.pause",
  "page.schedule.action.resume",
  "page.schedule.action.delete",
  "page.schedule.action.runLog",
  "page.schedule.action.cancel",
  "page.schedule.action.confirmDelete",
  "page.schedule.action.named",
  "page.schedule.note.notWired",
  "page.schedule.note.busy",
  "page.schedule.row.nextRun",
  "page.schedule.row.nextRunNone",
  "page.schedule.row.nextRunPaused",
  "page.schedule.row.nextRunUnknown",
  "page.schedule.row.expression",
  "page.schedule.row.timezone",
  "page.schedule.type.prompt",
  "page.schedule.type.command",
  "page.schedule.type.dream",
  "page.schedule.type.unknown",
  "page.schedule.permission.standard",
  "page.schedule.permission.acceptEdits",
  "page.schedule.permission.unrestricted",
  "page.schedule.permission.unknown",
  "page.schedule.status.active",
  "page.schedule.status.paused",
  "page.schedule.status.pausedAuto",
  "page.schedule.status.fired",
  "page.schedule.status.missed",
  "page.schedule.status.cancelled",
  "page.schedule.target.existing",
  "page.schedule.target.new",
  "page.schedule.target.hidden",
  "page.schedule.target.unknown",
  "page.schedule.failure.invalid",
  "page.schedule.failure.notFound",
  "page.schedule.failure.refused",
  "page.schedule.failure.unsupported",
  "page.schedule.failure.unavailable",
  "page.schedule.failure.timeout",
  "page.schedule.failure.malformed",
  "page.schedule.trigger.started",
  "page.schedule.trigger.runId",
  "page.schedule.trigger.unknown",
  "page.schedule.trigger.unknownHint",
  "page.schedule.trigger.blocked",
  "page.schedule.readback.failed",
  "page.schedule.readback.missing",
  "page.schedule.delete.title",
  "page.schedule.delete.body",
  "page.schedule.delete.done",
  "page.schedule.delete.gone",
  "page.schedule.pause.done",
  "page.schedule.resume.done",
  "page.schedule.action.create",
  "page.schedule.action.close",
  "page.schedule.nextRunSource.list",
  "page.schedule.nextRunSource.get",
  "page.schedule.create.title",
  "page.schedule.create.body",
  "page.schedule.create.label",
  "page.schedule.create.hint",
  "page.schedule.create.example",
  "page.schedule.create.submit",
  "page.schedule.create.issues",
  "page.schedule.create.missing",
  "page.schedule.create.flag",
  "page.schedule.create.done",
  "page.schedule.create.unconfirmed",
  "page.schedule.runs.title",
  "page.schedule.runs.loading",
  "page.schedule.runs.empty",
  "page.schedule.runs.timeHint",
  "page.schedule.runs.total",
  "page.schedule.runs.range",
  "page.schedule.runs.newer",
  "page.schedule.runs.older",
  "page.schedule.runs.outcomeUnknown",
  "page.schedule.outcome.success",
  "page.schedule.outcome.failed",
  "page.schedule.outcome.skipped",
  "page.schedule.outcome.timeout",
  "page.schedule.outcome.cancelled",
  "page.schedule.runStatus.ok",
  "page.schedule.runStatus.error",
  "page.schedule.runStatus.skipped",
  "page.schedule.runs.duration",
  "page.schedule.runs.paused",
  "page.schedule.runs.notWired",
] as const satisfies readonly MessageKey[];

/** The memory body's keys. */
const MEMORY_KEYS = [
  "page.memory.filesTitle",
  "page.memory.fileTitle",
  "page.memory.refresh",
  "page.memory.readOnly",
  "page.memory.agentLabel",
  "page.memory.noAgentTitle",
  "page.memory.noAgentDescription",
  "page.memory.notWired",
  "page.memory.listIdle",
  "page.memory.loading",
  "page.memory.loadFailed",
  "page.memory.permissionDenied",
  "page.memory.emptyTitle",
  "page.memory.emptyDescription",
  "page.memory.memfsOffTitle",
  "page.memory.memfsOffDescription",
  "page.memory.memfsUninitializedTitle",
  "page.memory.memfsUninitializedDescription",
  "page.memory.listPartial",
  "page.memory.totalLabel",
  "page.memory.systemTag",
  "page.memory.selectPrompt",
  "page.memory.fileLoading",
  "page.memory.fileFailed",
  "page.memory.fileEmpty",
  "page.memory.fileMissing",
  "page.memory.truncatedTitle",
  "page.memory.truncatedBody",
  "page.memory.returnedLabel",
  "page.memory.binaryNote",
  "page.memory.editLabel",
  "page.memory.save",
  "page.memory.discard",
  "page.memory.delete",
  "page.memory.working",
  "page.memory.confirmWriteTitle",
  "page.memory.confirmWriteBody",
  "page.memory.confirmWriteKeep",
  "page.memory.confirmWriteAction",
  "page.memory.confirmDeleteTitle",
  "page.memory.confirmDeleteBody",
  "page.memory.confirmDeleteKeep",
  "page.memory.confirmDeleteAction",
  "page.memory.saveAccepted",
  "page.memory.saveNotCommitted",
  "page.memory.deleteAccepted",
  "page.memory.deleteNotCommitted",
  "page.memory.committedLabel",
  "page.memory.committedUnreported",
  "page.memory.actionFailed",
  "page.memory.actionFailedFallback",
  "page.memory.historyTitle",
  "page.memory.historyLoading",
  "page.memory.historyEmpty",
  "page.memory.historyFailed",
  "page.memory.commitBy",
  "page.memory.clearedHomeTitle",
  "page.memory.clearedAgentTitle",
  "page.memory.clearedConnectionTitle",
  "page.memory.clearedScopeTitle",
  "page.memory.clearedBody",
  "page.memory.disconnectedTitle",
  "page.memory.disconnectedBody",
  "page.memory.lifecycleTitle",
  "page.memory.lifecycleEnabled",
  "page.memory.lifecycleDisabled",
  "page.memory.lifecycleBlocked",
  "page.memory.lifecycleUnknown",
  "page.memory.lifecycleBlockedDisconnected",
  "page.memory.lifecycleBlockedNoAgent",
  "page.memory.lifecycleBlockedCleared",
  "page.memory.lifecycleDirectory",
  "page.memory.lifecycleDirectoryUnknownBody",
  "page.memory.lifecycleFilesKept",
  "page.memory.lifecycleHistoryKept",
  "page.memory.lifecycleCommitsKept",
  "page.memory.lifecycleNotReported",
  "page.memory.lifecycleKept",
  "page.memory.lifecycleNotKept",
  "page.memory.lifecycleUnavailableTitle",
  "page.memory.lifecycleReflection",
  "page.memory.lifecycleMemorySync",
  "page.memory.lifecycleEnableAction",
  "page.memory.lifecycleDisableAction",
  "page.memory.lifecycleSyncAction",
  "page.memory.lifecycleResetAction",
  "page.memory.lifecyclePlanning",
  "page.memory.lifecycleConfirmKeep",
  "page.memory.lifecycleConfirmAction",
  "page.memory.lifecycleConfirmDisableTitle",
  "page.memory.lifecycleConfirmDisableBody",
  "page.memory.lifecycleConfirmResetTitle",
  "page.memory.lifecycleConfirmResetBody",
  "page.memory.lifecyclePlanAgent",
  "page.memory.lifecyclePlanCommits",
  "page.memory.lifecyclePlanFiles",
  "page.memory.lifecyclePlanRepo",
  "page.memory.lifecyclePlanRepoPresent",
  "page.memory.lifecyclePlanRepoAbsent",
  "page.memory.lifecyclePlanDirty",
  "page.memory.lifecyclePlanBackupRoot",
  "page.memory.lifecycleConfirmRemoteSetTitle",
  "page.memory.lifecycleConfirmRemoteSetBody",
  "page.memory.lifecycleConfirmRemoteUnsetTitle",
  "page.memory.lifecycleConfirmRemoteUnsetBody",
  "page.memory.lifecycleConfirmRemotePushTitle",
  "page.memory.lifecycleConfirmRemotePushBody",
  "page.memory.lifecycleRemoteTitle",
  "page.memory.lifecycleRemoteUnknown",
  "page.memory.lifecycleRemoteConfigured",
  "page.memory.lifecycleRemoteNotConfigured",
  "page.memory.lifecycleRemoteRepoAbsent",
  "page.memory.lifecycleRemoteRead",
  "page.memory.lifecycleRemoteSetAction",
  "page.memory.lifecycleRemoteUnsetAction",
  "page.memory.lifecycleRemotePushAction",
  "page.memory.lifecycleRemoteUrlLabel",
  "page.memory.lifecycleRemoteUrlPlaceholder",
  "page.memory.lifecycleRemoteTarget",
  "page.memory.lifecycleRemoteNone",
  "page.memory.lifecycleRemoteBranch",
  "page.memory.lifecycleBackupPath",
  "page.memory.lifecycleEngineBackupPath",
  "page.memory.lifecycleFilesCopied",
  "page.memory.lifecycleFilesRemoved",
  "page.memory.lifecyclePushAccepted",
  "page.memory.lifecyclePushRejected",
  "page.memory.lifecycleEnabledNotice",
  "page.memory.lifecycleDisabledNotice",
  "page.memory.lifecycleSyncedNotice",
  "page.memory.lifecycleResetNotice",
  "page.memory.lifecycleRemoteNotice",
  "page.memory.lifecycleRemoteSetNotice",
  "page.memory.lifecycleRemoteUnsetNotice",
  "page.memory.lifecycleRemotePushNotice",
  "page.memory.lifecycleRefused",
  "page.memory.lifecycleInvalid",
  "page.memory.lifecyclePermission",
  "page.memory.lifecycleUnsupported",
  "page.memory.lifecycleTransport",
  "page.memory.lifecycleBackupFailed",
  "page.memory.lifecycleBackupUnreadable",
  "page.memory.lifecycleFailureUnknown",
  "page.memory.lifecycleTargetChanged",
  "page.memory.graphTitle",
  "page.memory.graphAgentTitle",
  "page.memory.graphIdle",
  "page.memory.graphLoading",
  "page.memory.graphFailed",
  "page.memory.graphUnreadableTitle",
  "page.memory.graphUnreadableBody",
  "page.memory.graphEmpty",
  "page.memory.graphNoLinks",
  "page.memory.graphFilesLabel",
  "page.memory.graphLinksLabel",
  "page.memory.graphPartial",
  "page.memory.graphRefusedBody",
  "page.memory.graphMissingBody",
] as const satisfies readonly MessageKey[];

/** The topics body's keys. */
const TOPIC_KEYS = [
  "page.topic.title",
  "page.topic.notWired",
  "page.topic.modeLabel",
  "page.topic.mode.blocks",
  "page.topic.mode.context",
  "page.topic.mode.all",
  "page.topic.modeHint.blocks",
  "page.topic.modeHint.context",
  "page.topic.modeHint.all",
  "page.topic.loading",
  "page.topic.idleTitle",
  "page.topic.idleDescription",
  "page.topic.retry",
  "page.topic.errorTitle",
  "page.topic.refusedTitle",
  "page.topic.blocks.summary",
  "page.topic.context.summary",
  "page.topic.all.summary",
  "page.topic.block.label",
  "page.topic.block.untitled",
  "page.topic.block.absorbed",
  "page.topic.block.sparse",
  "page.topic.marker.label",
  "page.topic.marker.untitled",
  "page.topic.row.messages",
  "page.topic.row.tokens",
  "page.topic.row.anchor",
  "page.topic.row.previewAction",
  "page.topic.row.previewName",
  "page.topic.conversation.label",
  "page.topic.author.agent",
  "page.topic.author.user",
  "page.topic.author.summarizer",
  "page.topic.author.unknown",
  "page.topic.blocks.emptyTitle",
  "page.topic.blocks.emptyDescription",
  "page.topic.context.emptyTitle",
  "page.topic.context.emptyDescription",
  "page.topic.all.emptyTitle",
  "page.topic.all.emptyDescription",
  "page.topic.all.baseline",
  "page.topic.all.unreadableTitle",
  "page.topic.all.unreadableRow",
  "page.topic.show.title",
  "page.topic.show.close",
  "page.topic.show.loading",
  "page.topic.show.refusedTitle",
  "page.topic.show.errorTitle",
  "page.topic.show.markerLabel",
  "page.topic.show.untitled",
  "page.topic.show.bytes",
  "page.topic.show.completeBytes",
  "page.topic.show.truncated",
  "page.topic.show.messagesShown",
  "page.topic.show.evicted",
  "page.topic.show.export",
  "page.topic.show.exportNote",
  "page.topic.mark.title",
  "page.topic.mark.description",
  "page.topic.mark.titleLabel",
  "page.topic.mark.submit",
  "page.topic.mark.titleEmpty",
  "page.topic.mark.titleTooLong",
  "page.topic.mark.charCount",
  "page.topic.mark.saving",
  "page.topic.mark.written",
  "page.topic.mark.writtenDetail",
  "page.topic.mark.writtenFirst",
  "page.topic.mark.refusedTitle",
  "page.topic.mark.failedTitle",
  "page.topic.mark.unavailable",
  "page.topic.mark.readOnly",
] as const satisfies readonly MessageKey[];

/** The topics body's key table entries the catalogue's grammar cannot hold. */
const TOPIC_AGENT_WIDE_REASONS = [
  "page.topic.all.reason.noAgentWideWire",
  "page.topic.all.reason.perConversationReads",
  "page.topic.all.reason.defaultConversationNotListed",
  "page.topic.all.reason.visibilityDecidedByHost",
  "page.topic.all.reason.enumerationTruncated",
] as const;

/** The dream body's keys, named after its own table's relative groups. */
const DREAM_KEYS = [
  "page.dream.title",
  "page.dream.unknown",
  "page.dream.retry",
  "page.dream.notWired",
  "page.dream.status.heading",
  "page.dream.status.enabled",
  "page.dream.status.on",
  "page.dream.status.off",
  "page.dream.status.running",
  "page.dream.status.runningSince",
  "page.dream.status.runningUsage",
  "page.dream.status.runningTier",
  "page.dream.status.notRunning",
  "page.dream.status.lastRun",
  "page.dream.status.lastRunEntry",
  "page.dream.status.noLastRun",
  "page.dream.status.nextEligible",
  "page.dream.status.nextEligibleAt",
  "page.dream.status.noNextEligible",
  "page.dream.status.refresh",
  "page.dream.settings.heading",
  "page.dream.settings.enabled",
  "page.dream.settings.budget",
  "page.dream.settings.budgetHint",
  "page.dream.settings.tiers",
  "page.dream.settings.save",
  "page.dream.settings.saving",
  "page.dream.settings.saved",
  "page.dream.settings.unconfirmed",
  "page.dream.settings.saveFailed",
  "page.dream.settings.unavailable",
  "page.dream.notes.heading",
  "page.dream.notes.label",
  "page.dream.notes.hint",
  "page.dream.notes.placeholder",
  "page.dream.notes.add",
  "page.dream.notes.adding",
  "page.dream.notes.remove",
  "page.dream.notes.removing",
  "page.dream.notes.counter",
  "page.dream.notes.refresh",
  "page.dream.notes.emptyTitle",
  "page.dream.notes.emptyBody",
  "page.dream.notes.added",
  "page.dream.notes.alreadyGone",
  "page.dream.notes.clear",
  "page.dream.notes.clearing",
  "page.dream.notes.cleared",
  "page.dream.notes.clearFailed",
  "page.dream.notes.addFailed",
  "page.dream.notes.removeFailed",
  "page.dream.notes.unavailable",
  "page.dream.run.heading",
  "page.dream.run.budget",
  "page.dream.run.budgetHint",
  "page.dream.run.start",
  "page.dream.run.running",
  "page.dream.run.inProgress",
  "page.dream.run.started",
  "page.dream.run.startedUnread",
  "page.dream.run.runId",
  "page.dream.run.refused",
  "page.dream.run.failed",
  "page.dream.run.outcomeNote",
  "page.dream.run.unavailable",
  "page.dream.validation.budget",
  "page.dream.validation.budgetTooLarge",
  "page.dream.validation.noteEmpty",
  "page.dream.validation.noteTooLong",
  "page.dream.validation.queueFull",
  "page.dream.failure.refused",
  "page.dream.failure.transport",
  "page.dream.failure.permission",
  "page.dream.failure.engine",
  "page.dream.failure.invalid",
  "page.dream.failure.malformed",
] as const satisfies readonly MessageKey[];

/** The command rows the capability table derives from `message.search` and `topic.mark`. */
const COMMAND_KEYS = [
  "page.command.messageSearch.label",
  "page.command.messageSearch.desc",
  "page.command.topicMark.label",
  "page.command.topicMark.desc",
] as const satisfies readonly MessageKey[];

/** Every key this surface declares, in one list. */
const ALL_PAGE_KEYS: readonly MessageKey[] = [
  ...SEARCH_KEYS,
  ...SCHEDULE_KEYS,
  ...MEMORY_KEYS,
  ...TOPIC_KEYS,
  ...DREAM_KEYS,
  ...COMMAND_KEYS,
];

/**
 * The named arguments a catalogue message declares, sorted.
 *
 * The gate compares the two catalogues' argument sets; reading them here as well
 * is what lets a single key's formatting be exercised in both locales.
 *
 * @param message raw catalogue text
 * @returns argument names, sorted
 */
function argumentsIn(message: string): string[] {
  return [...message.matchAll(/\{([A-Za-z][A-Za-z0-9]*)\}/g)].map((match) => match[1] ?? "").sort();
}

/**
 * Assert one key is declared and readable in both catalogues.
 *
 * @param key catalogue key
 */
function expectDeclared(key: MessageKey): void {
  const english = en[key];
  const chinese = zhCN[key];

  expect(english, `${key} is missing from en`).toBeTypeOf("string");
  expect(chinese, `${key} is missing from zh-CN`).toBeTypeOf("string");
  expect(english.length).toBeGreaterThan(0);
  expect(chinese.length).toBeGreaterThan(0);

  const arguments_ = argumentsIn(english);

  expect(argumentsIn(chinese), `${key} declares different arguments`).toEqual(arguments_);

  const values = Object.fromEntries(arguments_.map((name) => [name, 1]));

  // Formatting both directions is the runtime half: a malformed ICU message
  // compiles fine as a string and throws the first time a screen draws it.
  expect(tEn(key, values).length).toBeGreaterThan(0);
  expect(tZh(key, values).length).toBeGreaterThan(0);
}

describe("page copy in the shared catalogue", () => {
  it("declares every page key in both catalogues", () => {
    expect(ALL_PAGE_KEYS.length).toBeGreaterThan(200);

    for (const key of ALL_PAGE_KEYS) {
      expectDeclared(key);
    }
  });

  it("keeps every page key inside the frozen key grammar", () => {
    for (const key of ALL_PAGE_KEYS) {
      expect(key.startsWith("page."), `${key} is outside the page namespace`).toBe(true);
      expect(MESSAGE_KEY_PATTERN.test(key), `${key} does not match the key pattern`).toBe(true);
      expect(key.split(".").length).toBeLessThanOrEqual(4);
    }
  });

  it("leaves the five-segment agent-wide reasons to the page's own table", () => {
    for (const key of TOPIC_AGENT_WIDE_REASONS) {
      expect(key.split(".").length).toBe(5);
      expect(MESSAGE_KEY_PATTERN.test(key)).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(en, key)).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(zhCN, key)).toBe(false);
    }
  });
});

describe("search copy", () => {
  it("separates the narrow scope from the widened one", () => {
    expect(tEn("page.search.scopeAgent")).not.toBe(tEn("page.search.scopeAllAgents"));
    expect(tZh("page.search.scopeAgent")).not.toBe(tZh("page.search.scopeAllAgents"));
  });

  it("separates an empty result from an error and a refusal", () => {
    expect(tEn("page.search.emptyTitle")).not.toBe(tEn("page.search.errorTitle"));
    expect(tEn("page.search.errorTitle")).not.toBe(tEn("page.search.refusedTitle"));
    expect(tZh("page.search.emptyTitle")).not.toBe(tZh("page.search.errorTitle"));
    expect(tZh("page.search.errorTitle")).not.toBe(tZh("page.search.refusedTitle"));
  });

  it("reports the hidden and unattributed counts with their numbers", () => {
    expect(tEn("page.search.hidden", { count: 3 })).toContain("3");
    expect(tZh("page.search.hidden", { count: 3 })).toContain("3");
    expect(tEn("page.search.unattributed", { count: 4 })).toContain("4");
    expect(tZh("page.search.unattributed", { count: 4 })).toContain("4");
  });
});

describe("schedule copy", () => {
  it("separates an unknown next run from no next run", () => {
    expect(tEn("page.schedule.row.nextRunUnknown")).not.toBe(tEn("page.schedule.row.nextRunNone"));
    expect(tZh("page.schedule.row.nextRunUnknown")).not.toBe(tZh("page.schedule.row.nextRunNone"));
  });

  it("separates an unconfirmed trigger from a started run", () => {
    expect(tEn("page.schedule.trigger.unknown")).not.toBe(tEn("page.schedule.trigger.started"));
    expect(tZh("page.schedule.trigger.unknown")).not.toBe(tZh("page.schedule.trigger.started"));
  });

  it("keeps the four failure families apart", () => {
    const families = [
      tEn("page.schedule.failure.refused"),
      tEn("page.schedule.failure.timeout"),
      tEn("page.schedule.failure.unavailable"),
      tEn("page.schedule.failure.malformed"),
    ];

    expect(new Set(families).size).toBe(families.length);

    const chinese = [
      tZh("page.schedule.failure.refused"),
      tZh("page.schedule.failure.timeout"),
      tZh("page.schedule.failure.unavailable"),
      tZh("page.schedule.failure.malformed"),
    ];

    expect(new Set(chinese).size).toBe(chinese.length);
  });

  it("separates a read-back failure from a read-back miss", () => {
    expect(tEn("page.schedule.readback.failed")).not.toBe(tEn("page.schedule.readback.missing"));
    expect(tZh("page.schedule.readback.failed")).not.toBe(tZh("page.schedule.readback.missing"));
  });

  it("names the task it pauses, resumes and deletes", () => {
    expect(tEn("page.schedule.delete.title", { name: "nightly" })).toContain("nightly");
    expect(tZh("page.schedule.delete.title", { name: "nightly" })).toContain("nightly");
    expect(tZh("page.schedule.pause.done", { name: "nightly" })).toContain("nightly");
    expect(tZh("page.schedule.resume.done", { name: "nightly" })).toContain("nightly");
  });
});

describe("memory copy", () => {
  it("separates a refusal from an empty folder", () => {
    expect(tEn("page.memory.permissionDenied")).not.toBe(tEn("page.memory.emptyTitle"));
    expect(tZh("page.memory.permissionDenied")).not.toBe(tZh("page.memory.emptyTitle"));
  });

  it("separates a truncated read from an empty file", () => {
    expect(tEn("page.memory.truncatedTitle")).not.toBe(tEn("page.memory.fileEmpty"));
    expect(tZh("page.memory.truncatedTitle")).not.toBe(tZh("page.memory.fileEmpty"));
  });

  it("separates an accepted write from a committed one", () => {
    expect(tEn("page.memory.saveAccepted")).not.toBe(tEn("page.memory.saveNotCommitted"));
    expect(tZh("page.memory.saveAccepted")).not.toBe(tZh("page.memory.saveNotCommitted"));
  });

  it("names which scope a cleared view belonged to", () => {
    const titles = [
      tEn("page.memory.clearedHomeTitle"),
      tEn("page.memory.clearedAgentTitle"),
      tEn("page.memory.clearedConnectionTitle"),
    ];

    expect(new Set(titles).size).toBe(titles.length);

    const chinese = [
      tZh("page.memory.clearedHomeTitle"),
      tZh("page.memory.clearedAgentTitle"),
      tZh("page.memory.clearedConnectionTitle"),
    ];

    expect(new Set(chinese).size).toBe(chinese.length);
  });

  it("carries the shell-neutral not-wired sentence", () => {
    expect(tEn("page.memory.notWired")).not.toBe(tEn("page.memory.title"));
    expect(tZh("page.memory.notWired")).not.toBe(tZh("page.memory.title"));
  });
});

describe("topics copy", () => {
  it("separates the three list shapes", () => {
    const english = [
      tEn("page.topic.mode.blocks"),
      tEn("page.topic.mode.context"),
      tEn("page.topic.mode.all"),
    ];

    expect(new Set(english).size).toBe(english.length);

    const chinese = [
      tZh("page.topic.mode.blocks"),
      tZh("page.topic.mode.context"),
      tZh("page.topic.mode.all"),
    ];

    expect(new Set(chinese).size).toBe(chinese.length);
  });

  it("separates the empty states of the three list shapes", () => {
    const english = [
      tEn("page.topic.blocks.emptyTitle"),
      tEn("page.topic.context.emptyTitle"),
      tEn("page.topic.all.emptyTitle"),
    ];

    expect(new Set(english).size).toBe(english.length);
  });

  it("separates a read-only conversation from an unavailable action", () => {
    expect(tEn("page.topic.mark.readOnly")).not.toBe(tEn("page.topic.mark.unavailable"));
    expect(tZh("page.topic.mark.readOnly")).not.toBe(tZh("page.topic.mark.unavailable"));
  });

  it("separates a truncated preview from a complete one", () => {
    expect(tEn("page.topic.show.truncated")).not.toBe(
      tEn("page.topic.show.completeBytes", { bytes: 120 }),
    );
    expect(tZh("page.topic.show.truncated")).not.toBe(
      tZh("page.topic.show.completeBytes", { bytes: 120 }),
    );
  });

  it("keeps the marker's write order distinct from a block index", () => {
    expect(tEn("page.topic.marker.label", { number: 2 })).toBe("#2");
    expect(tZh("page.topic.marker.label", { number: 2 })).toBe("#2");
    expect(tEn("page.topic.block.label", { index: 2 })).toContain("2");
    expect(tZh("page.topic.block.label", { index: 2 })).toContain("2");
  });

  it("states the title limit with both numbers", () => {
    const english = tEn("page.topic.mark.titleTooLong", { count: 12, max: 10 });
    const chinese = tZh("page.topic.mark.titleTooLong", { count: 12, max: 10 });

    expect(english).toContain("12");
    expect(english).toContain("10");
    expect(chinese).toContain("12");
    expect(chinese).toContain("10");
  });
});

describe("dream copy", () => {
  it("separates a refused run from a failed run", () => {
    expect(tEn("page.dream.run.refused")).not.toBe(tEn("page.dream.run.failed"));
    expect(tZh("page.dream.run.refused")).not.toBe(tZh("page.dream.run.failed"));
  });

  it("separates a running state from the absence of a run", () => {
    expect(tEn("page.dream.status.notRunning")).not.toBe(tEn("page.dream.status.noLastRun"));
    expect(tZh("page.dream.status.notRunning")).not.toBe(tZh("page.dream.status.noLastRun"));
  });

  it("separates a saved-but-unread value from a confirmed save", () => {
    expect(tEn("page.dream.settings.saved")).not.toBe(tEn("page.dream.settings.unconfirmed"));
    expect(tZh("page.dream.settings.saved")).not.toBe(tZh("page.dream.settings.unconfirmed"));
  });

  it("separates an over-long note from a full queue", () => {
    expect(tEn("page.dream.validation.noteTooLong", { limit: 2000 })).not.toBe(
      tEn("page.dream.validation.queueFull", { limit: 50 }),
    );
    expect(tZh("page.dream.validation.noteTooLong", { limit: 2000 })).not.toBe(
      tZh("page.dream.validation.queueFull", { limit: 50 }),
    );
  });

  it("counts note characters against its limit", () => {
    const english = tEn("page.dream.notes.counter", { used: 5, limit: 2000 });
    const chinese = tZh("page.dream.notes.counter", { used: 5, limit: 2000 });

    expect(english).toContain("5");
    expect(english).toContain("2000");
    expect(chinese).toContain("5");
    expect(chinese).toContain("2000");
  });
});

describe("command rows added with the search and topic-mark capabilities", () => {
  it("labels and describes both rows in both catalogues", () => {
    for (const key of COMMAND_KEYS) {
      expectDeclared(key);
    }
  });

  it("does not reuse one row's label for the other", () => {
    expect(tEn("page.command.messageSearch.label")).not.toBe(tEn("page.command.topicMark.label"));
    expect(tZh("page.command.messageSearch.label")).not.toBe(tZh("page.command.topicMark.label"));
  });
});
