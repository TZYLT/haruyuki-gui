/**
 * The words the desktop's file surfaces draw, and the translator a host injects.
 *
 * Why these keys live here rather than in the shared catalogue
 *   The catalogue under `i18n/locales` is owned by the copy package, and this
 *   shell may not edit it in the same change that adds a surface. The keys are
 *   declared with their English defaults here, in the same grammar the catalogue
 *   uses (`page.files.*`, lowerCamelCase segments), so the locale owner can copy
 *   them in without renaming anything; until then a host that injects nothing
 *   still gets complete, readable copy instead of key-shaped noise.
 *
 * Why the shared tree's copy is not repeated here
 *   The rows, the source switch and the five explanations belong to the shared
 *   tree module, which declares its own keys and its own translator. Only the
 *   sentences the desktop's card and page add on top of that tree live here, so a
 *   state fact has exactly one wording no matter which surface draws it.
 *
 * Why the resolved map is frozen
 *   Two translators built from one override object must not be able to change each
 *   other's wording: a host that resolves its locale once hands the same overrides
 *   to both surfaces, and either of them editing the map would silently rewrite the
 *   other's sentences.
 */

/** Every key these surfaces need from the catalogue, in reading order. */
export const FILES_SURFACE_COPY_KEYS = [
  "page.files.locate",
  "page.files.selectedNone",
  "page.files.locateMissing",
  "page.files.locateFailed",
] as const;

/** One key these surfaces draw. */
export type FilesSurfaceCopyKey = (typeof FILES_SURFACE_COPY_KEYS)[number];

/** The translator a host injects; defaults come from {@link DEFAULT_FILES_SURFACE_COPY}. */
export type FilesSurfaceTranslator = (key: FilesSurfaceCopyKey) => string;

/** The English defaults, frozen so one caller cannot edit them for the next. */
export const DEFAULT_FILES_SURFACE_COPY: Readonly<Record<FilesSurfaceCopyKey, string>> =
  Object.freeze({
    "page.files.locate": "Locate in tree",
    "page.files.selectedNone": "No file selected",
    "page.files.locateMissing": "That path is not in the tree.",
    "page.files.locateFailed": "That path could not be located.",
  });

/**
 * Build a translator over the defaults, with the host's overrides on top.
 *
 * @param overrides the host's resolved sentences for the keys it owns
 * @returns a total translator over this module's keys
 */
export function createFilesSurfaceTranslator(
  overrides?: Partial<Record<FilesSurfaceCopyKey, string>>,
): FilesSurfaceTranslator {
  if (overrides === undefined) return (key) => DEFAULT_FILES_SURFACE_COPY[key];

  const resolved = Object.freeze({ ...DEFAULT_FILES_SURFACE_COPY, ...overrides });

  return (key) => resolved[key];
}
