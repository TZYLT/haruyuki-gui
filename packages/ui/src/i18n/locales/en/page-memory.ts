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
};
