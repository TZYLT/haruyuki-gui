/**
 * The copy keys this module draws, the English defaults it draws them from, and
 * the translator a host injects.
 *
 * ## Why the keys live here and the text arrives through `t`
 *
 * The body declares the catalogue keys it needs, ships an English default for
 * each one, and takes a translator through the injection. A host that owns the
 * catalogue resolves these keys to its own locale and passes the result in; a
 * test or a shell that has not wired the catalogue yet builds one with
 * {@link createMemoryTranslator} and gets the defaults.
 *
 * The version panel is the one part of the page that names its sentences rather
 * than addressing keys, because a host may replace a single sentence by name.
 * Its catalogue keys are listed in {@link MEMORY_VERSION_MESSAGE_KEYS}, so the
 * panel resolves in the shell's locale without the shell passing anything.
 *
 * The keys follow the catalogue's own grammar (a closed namespace, then two to
 * four lowerCamelCase segments) so they can be copied into `en` and `zh-CN`
 * without renaming. The values are plain strings rather than ICU templates:
 * every sentence here is a fixed label, or a sentence whose data the page draws
 * in a separate field, which keeps a translation from having to reproduce a
 * template this module cannot format.
 *
 * ## Why a translator rather than a copy object
 *
 * A page that formatted its own copy would be a second translation mechanism.
 * A translator is the same shape the rest of the renderer passes around, so a
 * host that later moves these keys into the catalogue changes where the
 * sentences come from without touching the page.
 *
 * ## Why a resolved map is frozen
 *
 * A caller may build two translators from the same override object. Returning a
 * mutable merge would let one panel's accidental assignment change the other's
 * wording; freezing makes that a failed write in strict mode instead of a
 * mystery on another screen.
 */

import { CATALOGUES, type Locale, type MessageKey } from "../../i18n/core.js";

/** Every key this module needs from the copy package, in catalogue order. */
export const MEMORY_COPY_KEYS = [
  "page.memory.filesTitle",
  "page.memory.fileTitle",
  "page.memory.refresh",
  "page.memory.readOnly",
  "page.memory.agentLabel",
  "page.memory.noAgentTitle",
  "page.memory.noAgentDescription",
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
  "page.memory.historyTruncatedTitle",
  "page.memory.historyTruncatedBody",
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
  "page.memory.lifecyclePlanFiles",
  "page.memory.lifecyclePlanRepo",
  "page.memory.lifecyclePlanRepoPresent",
  "page.memory.lifecyclePlanRepoAbsent",
  "page.memory.lifecyclePlanCommits",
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
  "page.memory.lifecycleTargetChanged",
  "page.memory.lifecycleFailureUnknown",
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
] as const;

/** One key this module draws. */
export type MemoryCopyKey = (typeof MEMORY_COPY_KEYS)[number];

/** A complete copy map: every key resolved to a sentence. */
export type MemoryCopy = Readonly<Record<MemoryCopyKey, string>>;

/** A caller's overrides. Unsupplied keys keep the English default. */
export type MemoryCopyOverrides = Partial<Record<MemoryCopyKey, string>>;

/**
 * The translate function a host injects.
 *
 * Deliberately narrower than the renderer's `Translator`: memory keys are not in
 * a catalogue yet, so a host cannot pass the shared one unchanged. A host that
 * owns these keys builds this function around its own catalogue.
 */
export type MemoryTranslator = (key: MemoryCopyKey) => string;

/** The English defaults, frozen so a caller cannot edit them for the next one. */
export const DEFAULT_MEMORY_COPY: MemoryCopy = Object.freeze({
  "page.memory.filesTitle": "Memory files",
  "page.memory.fileTitle": "File",
  "page.memory.refresh": "Refresh files",
  "page.memory.readOnly": "Read-only",
  "page.memory.agentLabel": "Agent",
  "page.memory.noAgentTitle": "Select an agent",
  "page.memory.noAgentDescription":
    "The memory folder belongs to one agent. Select an agent to read its files.",
  "page.memory.listIdle": "The memory folder has not been read yet.",
  "page.memory.loading": "Reading the memory folder…",
  "page.memory.loadFailed": "The memory folder could not be read.",
  "page.memory.permissionDenied": "The engine refused access to this memory folder.",
  "page.memory.emptyTitle": "No memory files",
  "page.memory.emptyDescription": "This agent's memory folder has no files.",
  "page.memory.memfsOffTitle": "The memory store is off",
  "page.memory.memfsOffDescription":
    "The engine reports that this agent's memory store is not enabled, so there is no folder to list.",
  "page.memory.memfsUninitializedTitle": "The memory store is empty",
  "page.memory.memfsUninitializedDescription":
    "The memory store is enabled, and the engine reports that no files have been created in it yet.",
  "page.memory.listPartial":
    "This list is incomplete: the engine has more entries than were read here.",
  "page.memory.totalLabel": "Reported total",
  "page.memory.systemTag": "System",
  "page.memory.selectPrompt": "Select a memory file to read it.",
  "page.memory.fileLoading": "Reading the file…",
  "page.memory.fileFailed": "The file could not be read.",
  "page.memory.fileEmpty": "This memory file is empty.",
  "page.memory.fileMissing": "The engine returned no content for this file.",
  "page.memory.truncatedTitle": "Only part of this file is shown",
  "page.memory.truncatedBody":
    "The read stopped before the end of the file, so the text below is incomplete. The full file is still on disk.",
  "page.memory.returnedLabel": "Characters shown",
  "page.memory.binaryNote":
    "This file is stored as binary data, so its content is not drawn as text here.",
  "page.memory.editLabel": "File content editor",
  "page.memory.save": "Save changes",
  "page.memory.discard": "Discard changes",
  "page.memory.delete": "Delete file",
  "page.memory.working": "Sending the change…",
  "page.memory.confirmWriteTitle": "Save changes to this file?",
  "page.memory.confirmWriteBody":
    "The write is committed to the memory folder's own git history, and the agent reads the new content from then on.",
  "page.memory.confirmWriteKeep": "Keep editing",
  "page.memory.confirmWriteAction": "Save and commit",
  "page.memory.confirmDeleteTitle": "Delete this memory file?",
  "page.memory.confirmDeleteBody":
    "The deletion is committed to the memory folder's own git history, and the agent stops finding this file.",
  "page.memory.confirmDeleteKeep": "Keep the file",
  "page.memory.confirmDeleteAction": "Delete and commit",
  "page.memory.saveAccepted": "The engine accepted the write.",
  "page.memory.saveNotCommitted": "The engine accepted the write but reported no commit.",
  "page.memory.deleteAccepted": "The engine accepted the deletion.",
  "page.memory.deleteNotCommitted": "The engine accepted the deletion but reported no commit.",
  "page.memory.committedLabel": "Commit",
  "page.memory.committedUnreported":
    "The engine reported a commit but did not return its identifier.",
  "page.memory.actionFailed": "The engine refused the request.",
  "page.memory.actionFailedFallback": "The engine did not report a reason.",
  "page.memory.historyTitle": "File history",
  "page.memory.historyLoading": "Reading the file history…",
  "page.memory.historyEmpty": "No commit touches this file yet.",
  "page.memory.historyFailed": "The file history could not be read.",
  "page.memory.historyTruncatedTitle": "Only part of the file history is shown",
  "page.memory.historyTruncatedBody":
    "The engine reported older commits than the ones returned, so this history is incomplete. The older commits are not shown here.",
  "page.memory.commitBy": "by",
  "page.memory.clearedHomeTitle": "The home changed",
  "page.memory.clearedAgentTitle": "The agent changed",
  "page.memory.clearedConnectionTitle": "The connection was re-established",
  "page.memory.clearedScopeTitle": "The memory view was cleared",
  "page.memory.clearedBody":
    "Files read for the previous scope were cleared. They must not be drawn under this one; wait for the new read.",
  "page.memory.disconnectedTitle": "The engine is disconnected",
  "page.memory.disconnectedBody":
    "The connection to the engine was lost, so the memory folder drawn before was cleared.",
  "page.memory.lifecycleTitle": "Store lifecycle",
  "page.memory.lifecycleEnabled": "Store on",
  "page.memory.lifecycleDisabled": "Store off",
  "page.memory.lifecycleBlocked": "Not available",
  "page.memory.lifecycleUnknown": "Store state unknown",
  "page.memory.lifecycleBlockedDisconnected":
    "The engine is disconnected, so the store cannot be read or changed.",
  "page.memory.lifecycleBlockedNoAgent": "Select an agent to read or change its memory store.",
  "page.memory.lifecycleBlockedCleared":
    "The memory view was cleared while its scope changed; wait for the new read.",
  "page.memory.lifecycleDirectory": "Directory",
  "page.memory.lifecycleDirectoryUnknownBody":
    "The engine did not report the memory directory, so the store's own path is unknown. The backup location is still stated below.",
  "page.memory.lifecycleFilesKept": "Files kept",
  "page.memory.lifecycleHistoryKept": "Git history kept",
  "page.memory.lifecycleCommitsKept": "Commits kept",
  "page.memory.lifecycleNotReported": "Not reported",
  "page.memory.lifecycleKept": "Kept",
  "page.memory.lifecycleNotKept": "Not kept",
  "page.memory.lifecycleUnavailableTitle": "Stops working while the store is off",
  "page.memory.lifecycleReflection": "Reflection",
  "page.memory.lifecycleMemorySync": "Memory sync",
  "page.memory.lifecycleEnableAction": "Enable store",
  "page.memory.lifecycleDisableAction": "Disable store",
  "page.memory.lifecycleSyncAction": "Check store",
  "page.memory.lifecycleResetAction": "Reset store",
  "page.memory.lifecyclePlanning": "Reading what the reset would replace…",
  "page.memory.lifecycleConfirmKeep": "Cancel",
  "page.memory.lifecycleConfirmAction": "Confirm",
  "page.memory.lifecycleConfirmDisableTitle": "Disable the memory store for this agent?",
  "page.memory.lifecycleConfirmDisableBody":
    "The files and the Git history stay on disk. The features that write through the memory store stop running until it is enabled again.",
  "page.memory.lifecycleConfirmResetTitle": "Replace this agent's memory store?",
  "page.memory.lifecycleConfirmResetBody":
    "A full copy of the memory directory, Git history included, is written to the backup location below and read back. Only after that copy is readable is the store replaced with an empty one.",
  "page.memory.lifecyclePlanAgent": "Agent",
  "page.memory.lifecyclePlanFiles": "Files replaced",
  "page.memory.lifecyclePlanRepo": "Git repository",
  "page.memory.lifecyclePlanRepoPresent": "Present",
  "page.memory.lifecyclePlanRepoAbsent": "Not created yet",
  "page.memory.lifecyclePlanCommits": "Commits replaced",
  "page.memory.lifecyclePlanDirty": "Uncommitted files replaced",
  "page.memory.lifecyclePlanBackupRoot": "Backup root",
  "page.memory.lifecycleConfirmRemoteSetTitle": "Store this memory remote?",
  "page.memory.lifecycleConfirmRemoteSetBody":
    "The URL is stored for this agent's memory repository, and nothing is pushed now. Use the push action when the remote should receive the commits.",
  "page.memory.lifecycleConfirmRemoteUnsetTitle": "Remove the memory remote?",
  "page.memory.lifecycleConfirmRemoteUnsetBody":
    "The stored URL is removed. The local repository and its history stay, and nothing is deleted from the remote.",
  "page.memory.lifecycleConfirmRemotePushTitle": "Push the memory repository now?",
  "page.memory.lifecycleConfirmRemotePushBody":
    "One push runs against the configured remote and its answer is shown afterwards. Nothing else changes.",
  "page.memory.lifecycleRemoteTitle": "Remote",
  "page.memory.lifecycleRemoteUnknown": "The remote has not been read yet.",
  "page.memory.lifecycleRemoteConfigured": "Remote configured",
  "page.memory.lifecycleRemoteNotConfigured": "No remote configured",
  "page.memory.lifecycleRemoteRepoAbsent": "The memory directory holds no Git repository yet.",
  "page.memory.lifecycleRemoteRead": "Read remote state",
  "page.memory.lifecycleRemoteSetAction": "Set remote",
  "page.memory.lifecycleRemoteUnsetAction": "Remove remote",
  "page.memory.lifecycleRemotePushAction": "Push now",
  "page.memory.lifecycleRemoteUrlLabel": "Memory remote URL",
  "page.memory.lifecycleRemoteUrlPlaceholder": "https://…",
  "page.memory.lifecycleRemoteTarget": "Target",
  "page.memory.lifecycleRemoteNone": "No remote",
  "page.memory.lifecycleRemoteBranch": "Branch",
  "page.memory.lifecycleBackupPath": "Backup",
  "page.memory.lifecycleEngineBackupPath": "Engine backup",
  "page.memory.lifecycleFilesCopied": "Files copied",
  "page.memory.lifecycleFilesRemoved": "Files replaced",
  "page.memory.lifecyclePushAccepted": "The push was accepted.",
  "page.memory.lifecyclePushRejected": "The push ran and the remote rejected it.",
  "page.memory.lifecycleEnabledNotice": "The memory store is on; the file list was re-read.",
  "page.memory.lifecycleDisabledNotice":
    "The memory store is off. Its files and Git history were kept.",
  "page.memory.lifecycleSyncedNotice": "The repository was checked; its position is below.",
  "page.memory.lifecycleResetNotice":
    "The store was reset after the backup was read back successfully.",
  "page.memory.lifecycleRemoteNotice": "The remote state was read from the engine.",
  "page.memory.lifecycleRemoteSetNotice": "The remote URL was stored; nothing was pushed.",
  "page.memory.lifecycleRemoteUnsetNotice": "The stored remote was cleared.",
  "page.memory.lifecycleRemotePushNotice": "The push attempt finished.",
  "page.memory.lifecycleRefused": "The engine refused the request.",
  "page.memory.lifecycleInvalid": "The request was not valid for this memory store.",
  "page.memory.lifecyclePermission": "The engine refused this memory store for this account.",
  "page.memory.lifecycleUnsupported": "This build cannot perform that operation.",
  "page.memory.lifecycleTransport": "The request could not be sent to the engine.",
  "page.memory.lifecycleBackupFailed":
    "The backup before the reset could not be created, so nothing was reset.",
  "page.memory.lifecycleBackupUnreadable":
    "The backup could not be read back, so nothing was reset and the store is unchanged.",
  "page.memory.lifecycleTargetChanged":
    "The memory store changed after the confirmation, so nothing was reset. Open the confirmation again to see the current store.",
  "page.memory.lifecycleFailureUnknown": "The request failed without a stated reason.",
  "page.memory.graphTitle": "Memory graph",
  "page.memory.graphAgentTitle": "Memory graph of this agent",
  "page.memory.graphIdle": "The memory graph has not been read yet.",
  "page.memory.graphLoading": "Reading the memory graph…",
  "page.memory.graphFailed": "The memory graph could not be read.",
  "page.memory.graphUnreadableTitle": "The links between memory files are not stated",
  "page.memory.graphUnreadableBody":
    "This read did not state any file's links, so no graph can be drawn. An empty graph would claim this agent's memory has no links, and the engine did not say that.",
  "page.memory.graphEmpty":
    "This agent's memory has no files yet, so there is nothing to link between them.",
  "page.memory.graphNoLinks": "These files link to nothing yet.",
  "page.memory.graphFilesLabel": "Files",
  "page.memory.graphLinksLabel": "Links",
  "page.memory.graphPartial":
    "This graph is not the whole store: the listing was cut short, or a stated link could not be drawn from it.",
  "page.memory.graphRefusedBody":
    "These referenced paths were refused by the same check that guards opening a file, so they are not drawn:",
  "page.memory.graphMissingBody":
    "These references name no file in this listing, so they are not drawn as files:",
});

/**
 * Merge a caller's overrides over the defaults.
 *
 * @param overrides sentences to replace, or `undefined` for the defaults
 * @returns a frozen complete copy map
 */
export function resolveMemoryCopy(overrides?: MemoryCopyOverrides): MemoryCopy {
  if (overrides === undefined) {
    return DEFAULT_MEMORY_COPY;
  }

  return Object.freeze({ ...DEFAULT_MEMORY_COPY, ...overrides });
}

/**
 * Build the translator a memory page injection carries.
 *
 * A host with a catalogue of its own passes the overrides it resolved; a test
 * passes one or two sentences to prove the page draws injected copy; a shell
 * that has wired nothing yet passes nothing and gets the English defaults.
 *
 * @param overrides sentences to replace, or `undefined` for the defaults
 * @returns the translator the page calls
 */
export function createMemoryTranslator(overrides?: MemoryCopyOverrides): MemoryTranslator {
  const copy = resolveMemoryCopy(overrides);

  return (key: MemoryCopyKey): string => copy[key];
}

/**
 * The sentences the version panel draws, as named strings rather than keys.
 *
 * The words live in the shared catalogue, one key per sentence, and
 * {@link MEMORY_VERSION_MESSAGE_KEYS} is the mapping from a name to its key.
 * The panel's interface stays name-based because a host may replace one sentence
 * (a test passes two) without owning the whole table, and because the page draws
 * the map as resolved strings rather than formatting keys itself.
 *
 * A shell that passes nothing gets the catalogue's sentences for its locale
 * ({@link memoryVersionCopyFromCatalogue}); a host that passes overrides gets
 * them merged over that catalogue. The English defaults below are the last
 * fallback for a catalogue that has not copied a sentence yet.
 *
 * The version's content reuses the file reader's own sentences (`fileEmpty`,
 * `fileMissing`, `fileFailed`): a version is the same file read at another ref,
 * and inventing a second sentence for "no content at this ref" would make two
 * states read as two different facts.
 */
export interface MemoryVersionCopy {
  /** The accessible name of a selectable history row. */
  readonly historySelect: string;
  /** The version section's heading. */
  readonly versionTitle: string;
  /** The sentence shown while a version is being read. */
  readonly versionLoading: string;
  /** The commit diff section's heading. */
  readonly diffTitle: string;
  /** The sentence shown while a commit's diff is being read. */
  readonly diffLoading: string;
  /** The heading of a diff read that failed. */
  readonly diffFailed: string;
  /** The sentence for a commit whose diff does not touch the selected file. */
  readonly diffEmptyFile: string;
  /** The sentence for a commit that has no diff at all. */
  readonly diffEmptyCommit: string;
  /** The sentence for a diff whose sections name no file this panel can place. */
  readonly diffUnnamedFile: string;
  /** The label of the unified/side-by-side choice. */
  readonly diffLayoutLabel: string;
  /** The unified drawing's control. */
  readonly diffUnified: string;
  /** The side-by-side drawing's control. */
  readonly diffSplit: string;
  /** The label of the selected-file/whole-commit choice. */
  readonly diffRangeLabel: string;
  /** The selected-file control. */
  readonly diffRangeFile: string;
  /** The whole-commit control. */
  readonly diffRangeCommit: string;
  /** The caption of the side-by-side drawing's left column. */
  readonly diffBefore: string;
  /** The caption of the side-by-side drawing's right column. */
  readonly diffAfter: string;
}

/** A caller's overrides for the version panel, keyed by sentence name. */
export type MemoryVersionCopyOverrides = Partial<MemoryVersionCopy>;

/** The English defaults, frozen so a caller cannot edit them for the next one. */
export const DEFAULT_MEMORY_VERSION_COPY: MemoryVersionCopy = Object.freeze({
  historySelect: "Read this version",
  versionTitle: "Version",
  versionLoading: "Reading this version…",
  diffTitle: "Commit diff",
  diffLoading: "Reading this commit's diff…",
  diffFailed: "This commit's diff could not be read.",
  diffEmptyFile: "This commit has no diff for this file.",
  diffEmptyCommit: "This commit's diff is empty.",
  diffUnnamedFile:
    "This commit's diff does not name this file, so there is nothing to draw for it.",
  diffLayoutLabel: "Diff layout",
  diffUnified: "Unified",
  diffSplit: "Side by side",
  diffRangeLabel: "Diff range",
  diffRangeFile: "This file",
  diffRangeCommit: "Whole commit",
  diffBefore: "Before",
  diffAfter: "After",
});

/**
 * The catalogue key that owns each version-panel sentence.
 *
 * The panel's own interface names its sentences (`versionTitle`, `diffBefore`)
 * and a host may replace any of them by name, so the words have two addresses.
 * This table is the one place that says which catalogue key corresponds to which
 * name; `satisfies` is checked in both directions, so a sentence the catalogue
 * does not carry is a compile error and a catalogue key the panel never draws is
 * an excess property.
 */
export const MEMORY_VERSION_MESSAGE_KEYS = {
  historySelect: "page.memory.version.historySelect",
  versionTitle: "page.memory.version.versionTitle",
  versionLoading: "page.memory.version.versionLoading",
  diffTitle: "page.memory.version.diffTitle",
  diffLoading: "page.memory.version.diffLoading",
  diffFailed: "page.memory.version.diffFailed",
  diffEmptyFile: "page.memory.version.diffEmptyFile",
  diffEmptyCommit: "page.memory.version.diffEmptyCommit",
  diffUnnamedFile: "page.memory.version.diffUnnamedFile",
  diffLayoutLabel: "page.memory.version.diffLayoutLabel",
  diffUnified: "page.memory.version.diffUnified",
  diffSplit: "page.memory.version.diffSplit",
  diffRangeLabel: "page.memory.version.diffRangeLabel",
  diffRangeFile: "page.memory.version.diffRangeFile",
  diffRangeCommit: "page.memory.version.diffRangeCommit",
  diffBefore: "page.memory.version.diffBefore",
  diffAfter: "page.memory.version.diffAfter",
} as const satisfies Record<keyof MemoryVersionCopy, MessageKey>;

/** One version-panel sentence name, as {@link MEMORY_VERSION_MESSAGE_KEYS} keys it. */
export type MemoryVersionMessageName = keyof typeof MEMORY_VERSION_MESSAGE_KEYS;

/**
 * Resolve the version panel's sentences from one catalogue.
 *
 * The catalogue owns the words, so a shell that passes no `versionCopy` still
 * gets its own language: the page asks this function for the active locale and
 * merges any host overrides over the result. A key the locale has not copied
 * falls back to English, and a key English has not copied either falls back to
 * the frozen defaults, so a catalogue that lags one release behind cannot blank
 * a working panel.
 *
 * @param locale the active locale
 * @returns a frozen complete sentence map
 */
export function memoryVersionCopyFromCatalogue(locale: Locale): MemoryVersionCopy {
  const messages = CATALOGUES[locale] as Readonly<Record<string, string | undefined>>;
  const english = CATALOGUES.en as Readonly<Record<string, string | undefined>>;
  const resolved = {} as Record<MemoryVersionMessageName, string>;

  for (const name of Object.keys(MEMORY_VERSION_MESSAGE_KEYS) as MemoryVersionMessageName[]) {
    const key = MEMORY_VERSION_MESSAGE_KEYS[name];

    resolved[name] = messages[key] ?? english[key] ?? DEFAULT_MEMORY_VERSION_COPY[name];
  }

  return Object.freeze(resolved) as MemoryVersionCopy;
}

/**
 * Merge a caller's version sentences over the defaults.
 *
 * @param overrides sentences to replace, or `undefined` for the defaults
 * @param locale the active locale, when the caller has one; omitted means the
 *   module's English defaults
 * @returns a frozen complete sentence map
 */
export function resolveMemoryVersionCopy(
  overrides?: MemoryVersionCopyOverrides,
  locale?: Locale,
): MemoryVersionCopy {
  const defaults =
    locale === undefined ? DEFAULT_MEMORY_VERSION_COPY : memoryVersionCopyFromCatalogue(locale);

  if (overrides === undefined) return defaults;

  return Object.freeze({ ...defaults, ...overrides });
}
