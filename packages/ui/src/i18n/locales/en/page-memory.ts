/**
 * The memory page body.
 *
 * The sentences the shared memory page draws, under the `page.memory.` prefix.
 * The copy keeps apart the states the page refuses to flatten: a refused read is
 * not an empty folder, a truncated file is not a complete one, a write the
 * engine accepted without a commit is not a committed write, and a scope that
 * was cleared because the home, the agent or the connection changed says which
 * of the three happened.
 *
 * `page.memory.title` lives in `page-frame.ts`, which owns the page frame the
 * key arrived with, and `page.memory.notWired` is the shell-neutral "not wired"
 * sentence.
 *
 * One part of the English catalogue; `en` in `../en.js` spreads it, and that
 * catalogue is the type source for `MessageKey`.
 */

export const pageMemory = {
  "page.memory.filesTitle": "Memory files",
  "page.memory.fileTitle": "File",
  "page.memory.refresh": "Refresh files",
  "page.memory.readOnly": "Read-only",
  "page.memory.agentLabel": "Agent",
  "page.memory.noAgentTitle": "Select an agent",
  "page.memory.noAgentDescription":
    "The memory folder belongs to one agent. Select an agent to read its files.",
  "page.memory.notWired": "The memory folder is not wired in this build.",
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
  "page.memory.lifecyclePlanCommits": "Commits replaced",
  "page.memory.lifecyclePlanFiles": "Files replaced",
  "page.memory.lifecyclePlanRepo": "Git repository",
  "page.memory.lifecyclePlanRepoPresent": "Present",
  "page.memory.lifecyclePlanRepoAbsent": "Not created yet",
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
  "page.memory.lifecycleFailureUnknown": "The request failed without a stated reason.",
  "page.memory.lifecycleTargetChanged":
    "The memory store changed after the confirmation, so nothing was reset. Open the confirmation again to see the current store.",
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
  // The commit browser: the version a commit recorded for one file, and the diff
  // between two of them. The panel names its own sections, layout choice and
  // columns because "diff" alone does not say which side is which.
  "page.memory.version.historySelect": "Read this version",
  "page.memory.version.versionTitle": "Version",
  "page.memory.version.versionLoading": "Reading this version…",
  "page.memory.version.diffTitle": "Commit diff",
  "page.memory.version.diffLoading": "Reading this commit's diff…",
  "page.memory.version.diffFailed": "This commit's diff could not be read.",
  "page.memory.version.diffEmptyFile": "This commit has no diff for this file.",
  "page.memory.version.diffEmptyCommit": "This commit's diff is empty.",
  "page.memory.version.diffUnnamedFile":
    "This commit's diff does not name this file, so there is nothing to draw for it.",
  "page.memory.version.diffLayoutLabel": "Diff layout",
  "page.memory.version.diffUnified": "Unified",
  "page.memory.version.diffSplit": "Side by side",
  "page.memory.version.diffRangeLabel": "Diff range",
  "page.memory.version.diffRangeFile": "This file",
  "page.memory.version.diffRangeCommit": "Whole commit",
  "page.memory.version.diffBefore": "Before",
  "page.memory.version.diffAfter": "After",
};
