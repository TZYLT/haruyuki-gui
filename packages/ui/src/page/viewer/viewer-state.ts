/**
 * How the viewer reads an answer: which state a read produces, how a file's
 * content should be drawn, and which sentence a failure is headed by.
 *
 * ## Why the drawing kind is derived, not stated
 *
 * `file.read` answers with bytes and an encoding, not with "render this as
 * Markdown". The page therefore decides from the two facts it has -- the path's
 * extension and the read's encoding -- and the decision is here, as one pure
 * function, so the component has one branch to read instead of a chain of
 * guesses beside its markup.
 *
 * Two rules shape it. A base64 answer is never drawn as text: the page did not
 * decode it, and printing base64 as prose is worse than saying the file is not
 * text. An image is drawn only when the answer carried base64 bytes; an SVG the
 * host read as text is drawn as its source, because re-encoding text into a data
 * URL would guess the encoding the host chose not to send.
 *
 * ## Why a failure keeps the engine's sentence
 *
 * The kind decides the heading, and the engine's own text is the detail line.
 * Only an empty message is replaced by the kind's body sentence: a blank detail
 * under a failure heading reads as a rendering bug, and a `""` from the engine
 * is not a reason.
 */

import type { ViewerTranslator } from "./copy.js";
import type {
  ViewerContentKind,
  ViewerFailure,
  ViewerFileContent,
  ViewerFileState,
  ViewerReadResult,
} from "./types.js";

/** File extensions drawn as Markdown. */
const MARKDOWN_EXTENSIONS = new Set(["md", "markdown", "mdown", "mkd", "mdx"]);

/** File extensions drawn as an image from a base64 answer. */
const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "avif",
  "bmp",
  "ico",
  "svg",
]);

/**
 * Extension to the grammar name the shared code figure registers.
 *
 * The list mirrors the grammars that renderer actually carries; an extension
 * whose language is not here is drawn as plain monospace rather than colouring
 * it with a guess.
 */
const LANGUAGE_BY_EXTENSION: Readonly<Record<string, string>> = {
  bash: "bash",
  sh: "bash",
  zsh: "bash",
  css: "css",
  diff: "diff",
  patch: "diff",
  go: "go",
  java: "java",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  json: "json",
  jsonc: "json",
  md: "markdown",
  markdown: "markdown",
  py: "python",
  rs: "rust",
  sql: "sql",
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  html: "xml",
  htm: "xml",
  xml: "xml",
  svg: "xml",
  yml: "yaml",
  yaml: "yaml",
};

/**
 * The extension of a path, lower-cased.
 *
 * Both separators are accepted: the host may report a Windows path on a Windows
 * machine, and the page must not depend on the one it runs under.
 *
 * @param path the reported path
 * @returns the extension without its dot, or `""`
 */
export function viewerExtensionOf(path: string): string {
  const name = viewerFileNameOf(path);
  const dot = name.lastIndexOf(".");

  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
}

/**
 * The file name at the end of a path.
 *
 * @param path the reported path
 * @returns the last segment, or the path itself when it has none
 */
export function viewerFileNameOf(path: string): string {
  const segments = path.split(/[\\/]/u);
  const last = segments[segments.length - 1];

  return last === undefined || last === "" ? path : last;
}

/**
 * The grammar a path's extension names, when the code figure carries one.
 *
 * @param path the reported path
 * @returns the grammar name, or `null` when the extension names none
 */
export function viewerLanguageOf(path: string): string | null {
  return LANGUAGE_BY_EXTENSION[viewerExtensionOf(path)] ?? null;
}

/**
 * How a file's content should be drawn.
 *
 * @param file the opened file
 * @returns the drawing kind
 */
export function viewerContentKindOf(file: ViewerFileContent): ViewerContentKind {
  const extension = viewerExtensionOf(file.path);
  const imageType = file.mediaType !== null && file.mediaType.startsWith("image/");

  if (file.encoding === "base64") {
    return IMAGE_EXTENSIONS.has(extension) || imageType ? "image" : "binary";
  }

  if (MARKDOWN_EXTENSIONS.has(extension)) return "markdown";
  if (viewerLanguageOf(file.path) !== null) return "code";

  return "text";
}

/**
 * The media type an image's data URL states.
 *
 * The host's own statement wins; only an absent one is derived from the
 * extension, and `svg` maps to its full type because `image/svg` is not one.
 *
 * @param file the opened file
 * @returns the media type
 */
function imageMediaTypeOf(file: ViewerFileContent): string {
  if (file.mediaType !== null && file.mediaType !== "") return file.mediaType;

  const extension = viewerExtensionOf(file.path);

  if (extension === "svg") return "image/svg+xml";
  if (extension === "ico") return "image/x-icon";
  if (extension === "jpg") return "image/jpeg";

  return `image/${extension}`;
}

/**
 * The data URL one image is drawn from.
 *
 * @param file the opened file
 * @returns the data URL, or `null` when the file is not drawn as an image
 */
export function viewerDataUrlOf(file: ViewerFileContent): string | null {
  if (viewerContentKindOf(file) !== "image") return null;

  return `data:${imageMediaTypeOf(file)};base64,${file.content}`;
}

/**
 * Turn one open answer into a drawable state.
 *
 * @param path the path that was asked for
 * @param result the reader's answer
 * @returns the state
 */
export function viewerStateOf(path: string, result: ViewerReadResult): ViewerFileState {
  return result.ok
    ? { kind: "ready", file: result.file }
    : { kind: "failed", path, failure: result.failure };
}

/**
 * The heading one failed open is drawn under.
 *
 * @param failure the failure to describe
 * @param t the injected translator
 * @returns the heading
 */
export function viewerFailureTitleOf(failure: ViewerFailure, t: ViewerTranslator): string {
  switch (failure.kind) {
    case "missing":
      return t("page.viewer.missingTitle");
    case "permission":
      return t("page.viewer.permissionTitle");
    case "too-large":
      return t("page.viewer.tooLargeTitle");
    case "transport":
      return t("page.viewer.transportTitle");
  }
}

/**
 * The detail line one failed open is drawn with.
 *
 * The engine's text is relayed unchanged; only an empty message is replaced,
 * because a blank detail under a failure heading reads as a rendering bug.
 *
 * @param failure the failure to describe
 * @param t the injected translator
 * @returns the detail line
 */
export function viewerFailureBodyOf(failure: ViewerFailure, t: ViewerTranslator): string {
  if (failure.message.trim() !== "") return failure.message;

  switch (failure.kind) {
    case "missing":
      return t("page.viewer.missingBody");
    case "permission":
      return t("page.viewer.permissionBody");
    case "too-large":
      return t("page.viewer.tooLargeBody");
    case "transport":
      return t("page.viewer.transportBody");
  }
}
