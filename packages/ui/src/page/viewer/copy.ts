/**
 * The copy keys the viewer draws, the English defaults it draws them from, and
 * the translator a host injects.
 *
 * This follows the memory page's contract for the same reason: the shared
 * catalogues under `i18n/locales` are owned by the copy package and this module
 * may not edit them, so the page declares the keys it needs, ships an English
 * default for each one and takes a translator through its props. A host that
 * owns the catalogue resolves these keys to its own locale; a shell that has not
 * wired the catalogue yet builds one with {@link createViewerTranslator} and gets
 * the defaults.
 *
 * The failure sentences are split into a heading and a body for each kind. "The
 * file does not exist" and "the engine refused access" are different facts, and
 * a reader who retries a permission denial has been told the wrong thing; a
 * single "could not open" heading would erase that difference.
 */

/** Every key this module needs from the copy package, in catalogue order. */
export const VIEWER_COPY_KEYS = [
  "page.viewer.title",
  "page.viewer.emptyTitle",
  "page.viewer.emptyDescription",
  "page.viewer.unavailableTitle",
  "page.viewer.unavailableDescription",
  "page.viewer.loading",
  "page.viewer.locateAction",
  "page.viewer.pathLabel",
  "page.viewer.missingTitle",
  "page.viewer.missingBody",
  "page.viewer.permissionTitle",
  "page.viewer.permissionBody",
  "page.viewer.tooLargeTitle",
  "page.viewer.tooLargeBody",
  "page.viewer.transportTitle",
  "page.viewer.transportBody",
  "page.viewer.truncatedTitle",
  "page.viewer.truncatedBody",
  "page.viewer.emptyFile",
  "page.viewer.binaryNote",
  "page.viewer.imageAlt",
] as const;

/** One key this module draws. */
export type ViewerCopyKey = (typeof VIEWER_COPY_KEYS)[number];

/** A complete copy map: every key resolved to a sentence. */
export type ViewerCopy = Readonly<Record<ViewerCopyKey, string>>;

/** A caller's overrides. Unsupplied keys keep the English default. */
export type ViewerCopyOverrides = Partial<Record<ViewerCopyKey, string>>;

/**
 * The translate function a host injects.
 *
 * Deliberately narrower than the renderer's `Translator`, for the same reason
 * the memory page's is: viewer keys are not in a catalogue yet, so a host cannot
 * pass the shared one unchanged.
 */
export type ViewerTranslator = (key: ViewerCopyKey) => string;

/** The English defaults, frozen so a caller cannot edit them for the next one. */
export const DEFAULT_VIEWER_COPY: ViewerCopy = Object.freeze({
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
});

/**
 * Merge a caller's overrides over the defaults.
 *
 * @param overrides sentences to replace, or `undefined` for the defaults
 * @returns a frozen complete copy map
 */
export function resolveViewerCopy(overrides?: ViewerCopyOverrides): ViewerCopy {
  if (overrides === undefined) {
    return DEFAULT_VIEWER_COPY;
  }

  return Object.freeze({ ...DEFAULT_VIEWER_COPY, ...overrides });
}

/**
 * Build the translator a viewer page carries.
 *
 * @param overrides sentences to replace, or `undefined` for the defaults
 * @returns the translator the page calls
 */
export function createViewerTranslator(overrides?: ViewerCopyOverrides): ViewerTranslator {
  const copy = resolveViewerCopy(overrides);

  return (key: ViewerCopyKey): string => copy[key];
}
