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
 * Why the values are plain strings, except for one count
 *   Almost every sentence here is a fixed label or a fixed explanation whose data
 *   the view draws in a separate field, which keeps a translation from having to
 *   reproduce a template this module cannot format. The one exception is the
 *   number a partly readable folder reports: that number is the whole reason the
 *   sentence exists ("three entries could not be read" is what the reader needs),
 *   so the sentence carries the catalogue's own `{count}` placeholder and
 *   {@link fillFilesCopy} fills it. A host hands over the raw template for exactly
 *   this reason, and the filler is the same substitution the catalogue's runtime
 *   performs for a single integer, without importing a formatter this module may
 *   not reach. Every key follows the catalogue's grammar (a closed namespace, then
 *   lowerCamelCase segments) so it can be copied into the catalogues without
 *   renaming.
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
  "page.files.unreadableTitle",
  "page.files.unreadableBody",
  "page.files.unknownTitle",
  "page.files.unknownBody",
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
});

/** How one notice is worded, with `null` where the state has no sentence. */
export interface FilesNoticeCopy {
  readonly title: FilesCopyKey;
  /** `null` when the state is stated by its title alone. */
  readonly description: FilesCopyKey | null;
  /**
   * The number the description states as `{count}`, or `null` when it states none.
   *
   * The view fills it through {@link fillFilesCopy}; keeping it beside the keys
   * means the one state whose sentence carries a number is also the one place that
   * says which number, rather than the view reading the state a second time.
   */
  readonly count: number | null;
  /** Whether the notice offers the retry the store can act on. */
  readonly retry: boolean;
}

/**
 * Fill one sentence's `{name}` placeholders with the values the state carries.
 *
 * The catalogue's grammar, applied to a value this module owns: a placeholder with
 * no value is left as it stands, so a missing count reads as a template rather
 * than as a sentence with a hole in it. Numbers are written as they are, which is
 * what a count needs; this module formats no dates, currency or plurals.
 *
 * @param pattern the sentence, with or without placeholders
 * @param values the values to substitute
 * @returns the sentence with every placeholder that was supplied filled
 */
export function fillFilesCopy(
  pattern: string,
  values: Readonly<Record<string, string | number>>,
): string {
  return pattern.replace(/\{(\w+)\}/g, (placeholder, name: string) =>
    Object.prototype.hasOwnProperty.call(values, name) ? String(values[name]) : placeholder,
  );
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
      return { title: "page.files.loading", description: null, count: null, retry: false };
    case "empty":
      return {
        title: "page.files.emptyTitle",
        description: "page.files.emptyBody",
        count: null,
        retry: false,
      };
    case "unreadable":
      return {
        title: "page.files.unreadableTitle",
        description: "page.files.unreadableBody",
        count: notice.known,
        retry: false,
      };
    case "unknown":
      return {
        title: "page.files.unknownTitle",
        description: "page.files.unknownBody",
        count: null,
        retry: false,
      };
    case "truncated":
      return {
        title: "page.files.truncatedTitle",
        description: "page.files.truncatedBody",
        count: null,
        retry: false,
      };
    case "permission-denied":
      return notice.scope === "os"
        ? {
            title: "page.files.osPermissionTitle",
            description: "page.files.osPermissionBody",
            count: null,
            retry: false,
          }
        : {
            title: "page.files.agentPermissionTitle",
            description: "page.files.agentPermissionBody",
            count: null,
            retry: false,
          };
    case "failed":
      return {
        title: "page.files.failedTitle",
        description: "page.files.failedBody",
        count: null,
        retry: true,
      };
    case "unavailable":
      return {
        title: "page.files.unavailableTitle",
        description: "page.files.unavailableBody",
        count: null,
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
