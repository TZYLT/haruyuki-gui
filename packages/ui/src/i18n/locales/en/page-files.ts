/**
 * The shared file tree.
 *
 * The words the tree draws under `page.files.`: the tree's accessible name, the
 * two sources it can read, and one sentence pair per state it can be in. The
 * states are the store's, not a density's -- the narrow card and the page draw the
 * same tree, so "the system refused this folder" must be one sentence rather than
 * two spellings that drift.
 *
 * The last four keys belong to the desktop shell's file surfaces rather than the
 * shared tree: the locate action, the empty selection line, and the two answers a
 * locate can produce. They share the namespace because they are about the same
 * tree, and they live here so one catalogue entry covers the whole surface.
 *
 * One part of the English catalogue; `en` in `../en.js` spreads it, and that
 * catalogue is the type source for `MessageKey`.
 */

export const pageFiles = {
  "page.files.treeLabel": "Folder tree",
  "page.files.sourceProject": "Project",
  "page.files.sourceMemory": "Memory",
  "page.files.loading": "Reading this folder…",
  "page.files.emptyTitle": "This folder is empty",
  "page.files.emptyBody": "The folder was read, and it holds no entries.",
  // A read that contradicts the folder's own entry count, and a read whose answer
  // does not let this build tell "empty" from "nothing returned". The first
  // carries the count because the count is the whole reason it is drawn.
  "page.files.unreadableTitle": "Part of this folder could not be read",
  "page.files.unreadableBody":
    "The folder reports {count} entries, but the read returned none of them, so its contents are not shown here.",
  "page.files.unknownTitle": "No entries to display",
  "page.files.unknownBody":
    "This folder was read and returned no entries. This build cannot confirm whether it is empty.",
  "page.files.osPermissionTitle": "The system refused this folder",
  "page.files.osPermissionBody":
    "The operating system denied access to the folder, so its contents cannot be read here.",
  "page.files.agentPermissionTitle": "This agent may not read this folder",
  "page.files.agentPermissionBody":
    "The agent's permission rules refused the read. Grant access in the agent's permissions to see this folder.",
  "page.files.truncatedTitle": "Only part of this folder is shown",
  "page.files.truncatedBody":
    "The read stopped at the engine's entry limit, so this folder holds entries that are not listed. Opening a folder does not reveal the rest.",
  "page.files.failedTitle": "This folder could not be read",
  "page.files.failedBody": "The read failed before the folder answered. Try again.",
  "page.files.unavailableTitle": "This source is not connected",
  "page.files.unavailableBody":
    "No data source is wired for this source, so there is nothing to read here.",
  "page.files.retry": "Try again",
  "page.files.locate": "Locate in tree",
  "page.files.selectedNone": "No file selected",
  "page.files.locateMissing": "That path is not in the tree.",
  "page.files.locateFailed": "That path could not be located.",
};
