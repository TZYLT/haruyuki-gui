/**
 * The copy keys the shared file tree draws, the English defaults, and the
 * translator a host injects.
 *
 * Why the keys live here and the text arrives through `t`
 *   The shared catalogues under `i18n/locales` are owned by the copy package, and
 *   this module may not edit them. So it declares the keys it needs, ships an
 *   English default for each, and takes a translator through the injection. A host
 *   that owns the catalogue resolves these keys to its own locale and passes the
 *   result in; a test or a shell that has not wired the catalogue yet builds one
 *   with {@link createFilesTranslator} and gets the defaults.
 *
 * Why one key per state fact rather than one per surface
 *   The narrow card and the middle-area page draw the same tree from the same
 *   store, so a sentence about a state must not be written twice. The state
 *   vocabulary is the store's, and this module maps it to words:
 *   {@link filesNoticeCopyOf} is the only place that names a key for a state, so
 *   "the reader is told why the rows are missing" is one decision rather than one
 *   per density.
 *
 * Why the values are plain strings
 *   Every sentence here is a fixed label or a fixed explanation whose data the view
 *   draws in a separate field, which keeps a translation from having to reproduce a
 *   template this module cannot format. The keys follow the catalogue's grammar (a
 *   closed namespace, then lowerCamelCase segments) so they can be copied into the
 *   catalogues without renaming.
 */

import type { FilesNodeNotice } from "./store.js";

/** Every key this module needs from the copy package, in catalogue order. */
export const FILES_COPY_KEYS = [
  "page.files.treeLabel",
  "page.files.sourceProject",
  "page.files.sourceMemory",
  "page.files.loading",
  "page.files.emptyTitle",
  "page.files.emptyBody",
  "page.files.osPermissionTitle",
  "page.files.osPermissionBody",
  "page.files.agentPermissionTitle",
  "page.files.agentPermissionBody",
  "page.files.truncatedTitle",
  "page.files.truncatedBody",
  "page.files.failedTitle",
  "page.files.failedBody",
  "page.files.unavailableTitle",
  "page.files.unavailableBody",
  "page.files.retry",
] as const;

/** One key this module draws. */
export type FilesCopyKey = (typeof FILES_COPY_KEYS)[number];

/** The translator a host injects; defaults come from {@link DEFAULT_FILES_COPY}. */
export type FilesTranslator = (key: FilesCopyKey) => string;

/** The English defaults, frozen so one caller cannot edit them for the next. */
export const DEFAULT_FILES_COPY: Readonly<Record<FilesCopyKey, string>> = Object.freeze({
  "page.files.treeLabel": "Folder tree",
  "page.files.sourceProject": "Project",
  "page.files.sourceMemory": "Memory",
  "page.files.loading": "Reading this folder…",
  "page.files.emptyTitle": "This folder is empty",
  "page.files.emptyBody": "The folder was read, and it holds no entries.",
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
});

/** How one notice is worded, with `null` where the state has no sentence. */
export interface FilesNoticeCopy {
  readonly title: FilesCopyKey;
  /** `null` when the state is stated by its title alone. */
  readonly description: FilesCopyKey | null;
  /** Whether the notice offers the retry the store can act on. */
  readonly retry: boolean;
}

/**
 * The words for one node notice, or `null` for a state that draws no notice.
 *
 * @param notice the state the store derived
 * @returns the keys the view draws, or `null` when there is nothing to say
 */
export function filesNoticeCopyOf(notice: FilesNodeNotice): FilesNoticeCopy | null {
  switch (notice.kind) {
    case "loading":
      return { title: "page.files.loading", description: null, retry: false };
    case "empty":
      return {
        title: "page.files.emptyTitle",
        description: "page.files.emptyBody",
        retry: false,
      };
    case "truncated":
      return {
        title: "page.files.truncatedTitle",
        description: "page.files.truncatedBody",
        retry: false,
      };
    case "permission-denied":
      return notice.scope === "os"
        ? {
            title: "page.files.osPermissionTitle",
            description: "page.files.osPermissionBody",
            retry: false,
          }
        : {
            title: "page.files.agentPermissionTitle",
            description: "page.files.agentPermissionBody",
            retry: false,
          };
    case "failed":
      return {
        title: "page.files.failedTitle",
        description: "page.files.failedBody",
        retry: true,
      };
    case "unavailable":
      return {
        title: "page.files.unavailableTitle",
        description: "page.files.unavailableBody",
        retry: false,
      };
    case "none":
      return null;
  }
}

/**
 * Build a translator over the defaults, with the host's overrides on top.
 *
 * The resolved map is frozen: two translators built from one override object must
 * not be able to change each other's wording.
 *
 * @param overrides the host's resolved sentences for the keys it owns
 * @returns a total translator over this module's keys
 */
export function createFilesTranslator(
  overrides?: Partial<Record<FilesCopyKey, string>>,
): FilesTranslator {
  if (overrides === undefined) return (key) => DEFAULT_FILES_COPY[key];
  const resolved = Object.freeze({ ...DEFAULT_FILES_COPY, ...overrides });
  return (key) => resolved[key];
}
