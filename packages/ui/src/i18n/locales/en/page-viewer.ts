/**
 * The project file viewer body.
 *
 * The sentences the shared viewer draws, under the `page.viewer.` prefix: the
 * body's title, the states it can be in before a read settles, and the four
 * failure families it refuses to merge. "The file does not exist", "the engine
 * refused access", "the file is too large" and "the transport failed" are
 * different facts, and a reader who retries a permission denial has been told the
 * wrong thing -- so each one has its own heading and body rather than one
 * "could not open" pair.
 *
 * A truncated read is its own state as well: the text below the heading is real,
 * incomplete content, not an empty file, and the full file is still on disk.
 *
 * One part of the English catalogue; `en` in `../en.js` spreads it, and that
 * catalogue is the type source for `MessageKey`.
 */

export const pageViewer = {
  "page.viewer.title": "Project file",
  "page.viewer.emptyTitle": "No file is open",
  "page.viewer.emptyDescription": "Open a file from the tree to read it here.",
  "page.viewer.unavailableTitle": "No file reader is wired",
  "page.viewer.unavailableDescription":
    "This shell has no file reader, so a project file cannot be opened here.",
  "page.viewer.loading": "Opening the file…",
  "page.viewer.locateAction": "Locate in tree",
  "page.viewer.pathLabel": "Path",
  "page.viewer.missingTitle": "This file does not exist",
  "page.viewer.missingBody": "The path names no file in this project.",
  "page.viewer.permissionTitle": "The engine refused access to this file",
  "page.viewer.permissionBody": "This account may not read this path.",
  "page.viewer.tooLargeTitle": "This file is too large to open",
  "page.viewer.tooLargeBody": "The file is larger than the limit this view opens.",
  "page.viewer.transportTitle": "The file could not be opened",
  "page.viewer.transportBody": "The engine did not name a reason.",
  "page.viewer.truncatedTitle": "Only part of this file is shown",
  "page.viewer.truncatedBody":
    "The read stopped before the end of the file, so the text below is incomplete. The full file is still on disk.",
  "page.viewer.emptyFile": "This file is empty.",
  "page.viewer.binaryNote":
    "This file is not text, and this view does not open it as an image, so its content is not drawn.",
  "page.viewer.imageAlt": "Preview of the open file",
};
