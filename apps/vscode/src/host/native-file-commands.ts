/**
 * The editor's own surface for one file and for one comparison.
 *
 * Why the two commands share a module
 *   Both take a path from the engine and hand it to the editor: one opens the
 *   file itself, the other opens two versions side by side. They agree on what
 *   a usable path is and on what the reader is told when the path is not
 *   usable, so that judgement and those sentences live here once instead of
 *   twice.
 *
 * Why this module registers nothing
 *   Registering a command needs the editor's command API, and this module is
 *   reachable from a plain `node` test. The composition root binds the two ids,
 *   the editor's file-URI factory and the two editor calls; the factories below
 *   decide what one call does.
 *
 * Why a path is checked here instead of trusted
 *   The path is the engine's real path for a file the reader asked to see, but
 *   it still crosses a command boundary: a palette call, a page action or a
 *   later link can pass anything. A missing argument, a relative path or a path
 *   carrying a control character is refused locally with a sentence, before the
 *   editor is asked to open something that cannot be opened.
 *
 * Why a refusal names its cause
 *   "The file could not be opened" is true of a missing file, a file the reader
 *   may not read and a file the editor refuses as too large, and the three are
 *   fixed differently. Each cause has its own sentence, and the editor's own
 *   refusal is read back into the same vocabulary rather than reported as one
 *   generic failure.
 *
 * What this module deliberately does not do
 *   It does not read the file: whether the path names a file, how big it is and
 *   whether it can be read are one injected probe. It does not build a URI: the
 *   editor's file-URI factory is injected. It does not choose the two sides of
 *   a diff: the caller names the versions, so no comparison is opened that
 *   nobody asked for.
 */

import type { ShellLog } from "./log.js";

/** The URI members the two commands need; `vscode.Uri` satisfies it as it stands. */
export interface NativeUriLike {
  toString(): string;
}

/** Command that opens one file in the editor. Declared in the extension manifest. */
export const COMMAND_OPEN_FILE_IN_EDITOR = "haruyuki.openFileInEditor";

/** Command that opens two versions of one file in the editor's diff view. */
export const COMMAND_OPEN_DIFF = "haruyuki.openDiff";

/**
 * The size above which this shell refuses to hand a file to the editor.
 *
 * The editor itself answers a large file with a degraded buffer or a refusal,
 * and the reader cannot act on either. Refusing before the open keeps the cause
 * in one sentence. The limit is injected so the composition root can pass the
 * editor's own setting instead of a number that lives here.
 */
export const MAX_EDITOR_FILE_BYTES = 50 * 1024 * 1024;

/** The separator between the two readable labels in a diff title. */
export const NATIVE_DIFF_TITLE_SEPARATOR = " ↔ ";

/** What one probe of one path found. */
export type NativeFileProbe =
  | { readonly kind: "file"; readonly size: number }
  | { readonly kind: "missing" }
  | { readonly kind: "denied" }
  | { readonly kind: "directory" }
  | { readonly kind: "unknown" };

/** Why an open call did not reach the editor. */
export type NativeFileRefusalCode =
  | "INVALID_PATH"
  | "NOT_FOUND"
  | "PERMISSION"
  | "TOO_LARGE"
  | "NOT_A_FILE"
  | "PROBE_FAILED"
  | "OPEN_FAILED";

/** Which side of a comparison a refusal is about. */
export type NativeDiffSideName = "left" | "right";

/** Why a diff call did not reach the editor. */
export type NativeDiffRefusalCode = NativeFileRefusalCode | "INVALID_REQUEST";

/** One finished open call. */
export type NativeFileOutcome =
  | { readonly kind: "opened"; readonly path: string }
  | { readonly kind: "refused"; readonly code: NativeFileRefusalCode; readonly path: string };

/** One finished diff call. */
export type NativeDiffOutcome =
  | { readonly kind: "opened"; readonly title: string }
  | {
      readonly kind: "refused";
      readonly code: NativeDiffRefusalCode;
      readonly side: NativeDiffSideName | null;
      readonly path: string;
    };

/** One side of a comparison: a path and an optional readable label. */
export interface NativeDiffSide {
  /** The file to show; it must be an absolute path. */
  readonly path: string;
  /** The label the title shows; absent means the path's last segment. */
  readonly label?: string;
}

/** One comparison: the two files to show side by side. */
export interface NativeDiffRequest {
  readonly left: NativeDiffSide;
  readonly right: NativeDiffSide;
}

/** What opening one file needs from the editor and from the log. */
export interface NativeFileCommandDeps {
  /** The editor's file-URI factory, bound by the composition root. */
  readonly toUri: (path: string) => NativeUriLike;
  /** One probe of one path: a file with its size, or the reason it is not one. */
  readonly probe: (path: string) => Promise<NativeFileProbe>;
  /** The editor's own reveal, `showTextDocument`. */
  readonly showDocument: (
    uri: NativeUriLike,
    options: { readonly preview: boolean },
  ) => Promise<void>;
  /** Show one sentence to the reader. */
  readonly notify: (message: string) => void;
  /** Diagnostic sink: codes only. */
  readonly log?: ShellLog;
  /** The editor's large-file limit; defaults to {@link MAX_EDITOR_FILE_BYTES}. */
  readonly maxBytes?: number;
}

/** What opening one comparison needs from the editor and from the log. */
export interface NativeDiffCommandDeps {
  readonly toUri: (path: string) => NativeUriLike;
  readonly probe: (path: string) => Promise<NativeFileProbe>;
  /** The editor's own two-sided open, `vscode.diff`. */
  readonly diff: (left: NativeUriLike, right: NativeUriLike, title: string) => Promise<void>;
  readonly notify: (message: string) => void;
  readonly log?: ShellLog;
}

/** The handler one command id is registered with. */
export type NativeFileCommand = (argument?: unknown) => Promise<NativeFileOutcome>;

/** The handler the diff command id is registered with. */
export type NativeDiffCommand = (argument?: unknown) => Promise<NativeDiffOutcome>;

/** One path this module accepts, or the reason it does not. */
export type PathReading =
  { readonly ok: true; readonly path: string } | { readonly ok: false; readonly path: string };

/** A drive-letter path, which is absolute on every platform. */
const WINDOWS_DRIVE = /^[A-Za-z]:[\\/]/u;

/** A UNC share root. */
const WINDOWS_UNC = /^\\\\[^\\]/u;

/** A POSIX root. */
const POSIX_ROOT = /^\//u;

/** Characters that cannot appear in a path the editor may be handed. */
const CONTROL_CHARACTERS = /[\u0000-\u001F]/u;

/** The path-like spellings of the editor's own file-system error codes. */
const NOT_FOUND_CODES = new Set(["ENOENT", "ENOTDIR", "EntryNotFound", "FileNotFound"]);
const PERMISSION_CODES = new Set(["EACCES", "EPERM", "NoPermissions"]);
const DIRECTORY_CODES = new Set(["EISDIR", "FileIsDirectory"]);
const TOO_LARGE_CODES = new Set(["EFBIG", "FileTooLarge"]);

/**
 * Read one command argument as an absolute path.
 *
 * Trims the value so a path pasted with a trailing newline still opens; decides
 * absoluteness from the spelling, because a Windows drive path and a POSIX path
 * both have to be accepted on the platform that produced them.
 *
 * @param raw whatever the command was called with
 * @returns the accepted path, or the refused value for logging
 */
export function readAbsolutePath(raw: unknown): PathReading {
  if (typeof raw !== "string") return { ok: false, path: "" };

  const path = raw.trim();

  if (path === "") return { ok: false, path };
  if (CONTROL_CHARACTERS.test(path)) return { ok: false, path };
  if (WINDOWS_DRIVE.test(path)) return { ok: true, path };
  if (WINDOWS_UNC.test(path)) return { ok: true, path };
  if (POSIX_ROOT.test(path)) return { ok: true, path };

  return { ok: false, path };
}

/**
 * Read one diff request from whatever the command was called with.
 *
 * @param raw whatever the command was called with
 * @returns the request, or `undefined` when it does not name two sides
 */
export function readDiffRequest(raw: unknown): NativeDiffRequest | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;

  const request = raw as Record<string, unknown>;
  const left = readDiffSide(request["left"]);
  const right = readDiffSide(request["right"]);

  if (left === undefined || right === undefined) return undefined;

  return { left, right };
}

/**
 * Read one side of a diff request.
 *
 * @param raw the side value
 * @returns the side, or `undefined` when it names no path
 */
function readDiffSide(raw: unknown): NativeDiffSide | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;

  const side = raw as Record<string, unknown>;
  const path = side["path"];

  if (typeof path !== "string") return undefined;

  const label = side["label"];

  return typeof label === "string" && label.trim() !== ""
    ? { path, label: label.trim() }
    : { path };
}

/**
 * The readable title a comparison is opened with.
 *
 * The caller's own labels win, because only the caller knows which version a
 * side is; otherwise the file's last segment is used, which is what the editor
 * tab would say. Neither label repeats a full path: a title is read in a tab,
 * and two long paths do not fit.
 *
 * @param left the before side
 * @param right the after side
 * @returns the title
 */
export function nativeDiffTitle(left: NativeDiffSide, right: NativeDiffSide): string {
  return `${left.label ?? fileLabelOf(left.path)}${NATIVE_DIFF_TITLE_SEPARATOR}${
    right.label ?? fileLabelOf(right.path)
  }`;
}

/**
 * The last segment of a path, in either spelling.
 *
 * @param path one path
 * @returns its last non-empty segment, or the path itself when it has none
 */
function fileLabelOf(path: string): string {
  const segments = path.split(/[\\/]/u).filter((segment) => segment !== "");

  return segments[segments.length - 1] ?? path;
}

/**
 * The sentence one refusal is shown with.
 *
 * @param code the cause
 * @param path the path the call was about
 * @returns one English sentence naming the cause
 */
export function nativeFileNotice(code: NativeFileRefusalCode, path: string): string {
  switch (code) {
    case "INVALID_PATH":
      return "This command needs the file's absolute path, so nothing was opened.";
    case "NOT_FOUND":
      return `The file is not on disk: ${path}`;
    case "PERMISSION":
      return `The system denied access to this file: ${path}`;
    case "TOO_LARGE":
      return `The file is too large for the editor to open: ${path}`;
    case "NOT_A_FILE":
      return `The path names a folder, not a file: ${path}`;
    case "PROBE_FAILED":
      return "The file could not be inspected, so nothing was opened.";
    case "OPEN_FAILED":
      return `The editor could not open this file: ${path}`;
  }
}

/**
 * The sentence one diff refusal is shown with.
 *
 * @param code the cause
 * @param side which side it is about, or `null` when the request itself was wrong
 * @param path the path the side named
 * @returns one English sentence naming the cause
 */
export function nativeDiffNotice(
  code: NativeDiffRefusalCode,
  side: NativeDiffSideName | null,
  path: string,
): string {
  if (code === "INVALID_REQUEST") {
    return "This command needs a left and a right file to compare, so no diff was opened.";
  }

  const name = side ?? "left";

  switch (code) {
    case "INVALID_PATH":
      return `The ${name} side of this diff is not an absolute path, so no diff was opened.`;
    case "NOT_FOUND":
      return `The ${name} side of this diff is not on disk: ${path}`;
    case "PERMISSION":
      return `The system denied access to the ${name} side of this diff: ${path}`;
    case "TOO_LARGE":
      return `The ${name} side of this diff is too large to open: ${path}`;
    case "NOT_A_FILE":
      return `The ${name} side of this diff names a folder, not a file: ${path}`;
    case "PROBE_FAILED":
      return `The ${name} side of this diff could not be inspected, so no diff was opened.`;
    case "OPEN_FAILED":
      return "The editor could not open the diff for these two files.";
  }
}

/**
 * Read the error class and code an editor or file-system error carries.
 *
 * @param error whatever was thrown
 * @returns its `code`, when it is a string, and its `name`
 */
function identifiersOf(error: unknown): { readonly code: string; readonly name: string } {
  if (typeof error !== "object" || error === null) return { code: "", name: "" };

  const record = error as Record<string, unknown>;
  const code = typeof record["code"] === "string" ? record["code"] : "";
  const name = typeof record["name"] === "string" ? record["name"] : "";

  return { code, name };
}

/**
 * Turn a thrown file-system or editor error into this module's vocabulary.
 *
 * @param error whatever was thrown
 * @returns the refusal code, or `undefined` when the error says nothing about a cause
 */
export function refusalForError(error: unknown): NativeFileRefusalCode | undefined {
  const { code, name } = identifiersOf(error);
  const candidates = [code, name].filter((value) => value !== "");

  for (const value of candidates) {
    if (NOT_FOUND_CODES.has(value)) return "NOT_FOUND";
    if (PERMISSION_CODES.has(value)) return "PERMISSION";
    if (DIRECTORY_CODES.has(value)) return "NOT_A_FILE";
    if (TOO_LARGE_CODES.has(value)) return "TOO_LARGE";
  }

  const message =
    typeof (error as { message?: unknown } | null)?.message === "string"
      ? (error as { message: string }).message.toLowerCase()
      : "";

  if (message.includes("too large") || message.includes("exceeds the")) return "TOO_LARGE";
  if (message.includes("permission") || message.includes("denied")) return "PERMISSION";
  if (message.includes("no such file") || message.includes("cannot find")) return "NOT_FOUND";

  return undefined;
}

/**
 * Turn one probe into a refusal code, or `undefined` when the probe answered a file.
 *
 * @param probe the probe's answer
 * @returns the refusal code, or `undefined` for a readable file
 */
function probeRefusal(probe: NativeFileProbe): NativeFileRefusalCode | undefined {
  switch (probe.kind) {
    case "missing":
      return "NOT_FOUND";
    case "denied":
      return "PERMISSION";
    case "directory":
      return "NOT_A_FILE";
    case "unknown":
      return "PROBE_FAILED";
    case "file":
      return undefined;
  }
}

/**
 * Build the handler behind the open-file command.
 *
 * @param deps the editor's URI factory and reveal, the probe, the notification
 *   surface, the log and the editor's large-file limit
 * @returns the command handler
 */
export function createOpenFileInEditorCommand(deps: NativeFileCommandDeps): NativeFileCommand {
  const maxBytes = deps.maxBytes ?? MAX_EDITOR_FILE_BYTES;

  /**
   * Report one refusal: one log code, one sentence.
   *
   * @param code the cause
   * @param path the path the call was about
   * @returns the refusal the handler answers with
   */
  function refuse(code: NativeFileRefusalCode, path: string): NativeFileOutcome {
    deps.log?.event("NATIVE_FILE_REFUSED", { code });
    deps.notify(nativeFileNotice(code, path));

    return { kind: "refused", code, path };
  }

  return async (argument?: unknown): Promise<NativeFileOutcome> => {
    const accepted = readAbsolutePath(argument);

    if (!accepted.ok) return refuse("INVALID_PATH", accepted.path);

    const path = accepted.path;

    let probe: NativeFileProbe;

    try {
      probe = await deps.probe(path);
    } catch (error) {
      return refuse(refusalForError(error) ?? "PROBE_FAILED", path);
    }

    const refusal = probeRefusal(probe);

    if (refusal !== undefined) return refuse(refusal, path);
    if (probe.kind === "file" && probe.size > maxBytes) return refuse("TOO_LARGE", path);

    try {
      await deps.showDocument(deps.toUri(path), { preview: false });
    } catch (error) {
      return refuse(refusalForError(error) ?? "OPEN_FAILED", path);
    }

    return { kind: "opened", path };
  };
}

/**
 * Build the handler behind the diff command.
 *
 * @param deps the editor's URI factory and diff call, the probe, the
 *   notification surface and the log
 * @returns the command handler
 */
export function createOpenDiffCommand(deps: NativeDiffCommandDeps): NativeDiffCommand {
  /**
   * Report one refusal: one log code, one sentence.
   *
   * @param code the cause
   * @param side which side it is about, or `null` for a malformed request
   * @param path the path the side named
   * @returns the refusal the handler answers with
   */
  function refuse(
    code: NativeDiffRefusalCode,
    side: NativeDiffSideName | null,
    path: string,
  ): NativeDiffOutcome {
    deps.log?.event("NATIVE_DIFF_REFUSED", { code, side: side ?? "request" });
    deps.notify(nativeDiffNotice(code, side, path));

    return { kind: "refused", code, side, path };
  }

  return async (argument?: unknown): Promise<NativeDiffOutcome> => {
    const request = readDiffRequest(argument);

    if (request === undefined) return refuse("INVALID_REQUEST", null, "");

    const pairs: readonly (readonly [NativeDiffSideName, NativeDiffSide])[] = [
      ["left", request.left],
      ["right", request.right],
    ];

    const paths: Record<NativeDiffSideName, string> = { left: "", right: "" };

    for (const [side, spec] of pairs) {
      const accepted = readAbsolutePath(spec.path);

      if (!accepted.ok) return refuse("INVALID_PATH", side, accepted.path);
      paths[side] = accepted.path;
    }

    for (const [side] of pairs) {
      const path = paths[side];

      let probe: NativeFileProbe;

      try {
        probe = await deps.probe(path);
      } catch (error) {
        return refuse(refusalForError(error) ?? "PROBE_FAILED", side, path);
      }

      const refusal = probeRefusal(probe);

      if (refusal !== undefined) return refuse(refusal, side, path);
    }

    const title = nativeDiffTitle(request.left, request.right);

    try {
      await deps.diff(deps.toUri(paths.left), deps.toUri(paths.right), title);
    } catch (error) {
      return refuse(refusalForError(error) ?? "OPEN_FAILED", "left", paths.left);
    }

    return { kind: "opened", title };
  };
}
