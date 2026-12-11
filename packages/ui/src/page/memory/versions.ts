/**
 * The memory page's version vocabulary: one commit read back as a file, and the
 * same commit read as a diff.
 *
 * ## Why the page asks for these reads instead of receiving them
 *
 * The folder listing, the selected file and its history are readings a host
 * produces on its own schedule, so they arrive stamped with the scope they
 * belong to. A version is different: it exists only because a reader picked one
 * row of the history, and only for as long as that row is the selection. Keeping
 * every commit's content and diff in host state would make the host hold a
 * selection it does not own. The page therefore calls the two capability readers
 * it is handed -- `memory.fileAtRef` and `memory.commitDiff` -- for the one
 * selection on screen.
 *
 * The readers are a port, not a transport: the page never sees a socket, a
 * command id or an engine client. A host that cannot reach the engine hands the
 * page no reader, and no history row becomes selectable, which is exactly the
 * "a control exists only when its verb does" rule the rest of the page follows.
 *
 * ## Why the diff is stored as text and as files
 *
 * The unified drawing is the answer's own text, coloured by the existing diff
 * grammar; the side-by-side drawing needs the parsed sections to align them.
 * Both come from one answer, so one state carries both and the two drawings can
 * never disagree about what the commit changed.
 */

import type { MemoryDiffFile } from "./diff.js";
import { parseMemoryDiff } from "./diff.js";
import type { MemoryFailure, MemoryScope } from "./contract.js";

/** The two drawings a commit diff is offered in. */
export type MemoryDiffLayout = "unified" | "split";

/** Which part of a commit's diff is drawn: the selected file, or the whole commit. */
export type MemoryDiffRange = "file" | "commit";

/** The layouts, in the order the page's controls offer them. */
export const MEMORY_DIFF_LAYOUTS: readonly MemoryDiffLayout[] = ["unified", "split"];

/** The ranges, in the order the page's controls offer them. */
export const MEMORY_DIFF_RANGES: readonly MemoryDiffRange[] = ["file", "commit"];

/**
 * One `memory.fileAtRef` read, as the page asks it.
 *
 * `ref` is the commit sha the reader selected. The engine accepts any ref, and
 * the history is the only place this page has a sha, so a sha is what it sends.
 */
export interface MemoryVersionRead {
  /** The path as the listing spelled it. */
  readonly path: string;
  /** The git ref to read, which is the selected commit's sha. */
  readonly ref: string;
}

/** One `memory.commitDiff` read, as the page asks it. */
export interface MemoryDiffRead {
  /** The commit sha whose diff is asked for. */
  readonly sha: string;
}

/**
 * The answer to one `fileAtRef` read.
 *
 * `content: null` is the capability's way of saying the path has no content at
 * that ref -- a file the commit did not have yet, or had already removed. That
 * is a fact about the version, not a failed read, so it stays on the success
 * side.
 */
export type MemoryVersionResult =
  | {
      readonly ok: true;
      readonly path: string;
      readonly ref: string;
      readonly content: string | null;
    }
  | { readonly ok: false; readonly failure: MemoryFailure };

/** The answer to one `commitDiff` read. */
export type MemoryDiffResult =
  | { readonly ok: true; readonly sha: string; readonly diff: string }
  | { readonly ok: false; readonly failure: MemoryFailure };

/**
 * The readers a host injects, one method per capability.
 *
 * Neither method rejects in a correct host; the page still treats a rejection as
 * a transport failure so a host that breaks that promise draws a failure rather
 * than leaving the section loading forever.
 */
export interface MemoryVersionReader {
  /** Read one file as it stood at one ref. */
  readonly fileAtRef: (read: MemoryVersionRead) => Promise<MemoryVersionResult>;
  /** Read one commit's diff. */
  readonly commitDiff: (read: MemoryDiffRead) => Promise<MemoryDiffResult>;
}

/**
 * One file read at a selected version.
 *
 * There is no encoding field: `memory.fileAtRef` has none on the wire, so a
 * version is always drawn as text. A base64 note here would promise an encoding
 * the answer never stated.
 */
export interface MemoryVersionContent {
  /** The path the read answered for. */
  readonly path: string;
  /** The ref the read answered for. */
  readonly ref: string;
  /** The content at that ref. */
  readonly content: string;
}

/**
 * One selected version as the page draws it.
 *
 * `missing` is the engine answering with no content at that ref, which is a
 * different sentence from a failed read and from an empty file.
 */
export type MemoryVersionState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading"; readonly ref: string }
  | { readonly kind: "missing"; readonly ref: string }
  | { readonly kind: "failed"; readonly failure: MemoryFailure }
  | { readonly kind: "ready"; readonly version: MemoryVersionContent };

/**
 * One selected commit's diff as the page draws it.
 *
 * `empty` is an answered commit whose diff is blank: nothing changed, or the
 * answer carries no change for the range the page drew. It is not a failure and
 * not a read still in flight.
 */
export type MemoryDiffState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading"; readonly sha: string }
  | { readonly kind: "empty"; readonly sha: string }
  | { readonly kind: "failed"; readonly failure: MemoryFailure }
  | {
      readonly kind: "ready";
      readonly sha: string;
      /** The answer's own text, for the unified drawing. */
      readonly text: string;
      /** The same text read as sections, for the side-by-side drawing. */
      readonly files: readonly MemoryDiffFile[];
    };

/**
 * Turn a `fileAtRef` answer into a drawable state.
 *
 * @param result the reader's answer
 * @returns the version state
 */
export function memoryVersionStateOf(result: MemoryVersionResult): MemoryVersionState {
  if (!result.ok) return { kind: "failed", failure: result.failure };

  return result.content === null
    ? { kind: "missing", ref: result.ref }
    : {
        kind: "ready",
        version: { path: result.path, ref: result.ref, content: result.content },
      };
}

/**
 * Turn a `commitDiff` answer into a drawable state.
 *
 * @param result the reader's answer
 * @returns the diff state
 */
export function memoryDiffStateOf(result: MemoryDiffResult): MemoryDiffState {
  if (!result.ok) return { kind: "failed", failure: result.failure };

  return result.diff.trim() === ""
    ? { kind: "empty", sha: result.sha }
    : { kind: "ready", sha: result.sha, text: result.diff, files: parseMemoryDiff(result.diff) };
}

/**
 * Fold the scope and path a selection was made in into one key.
 *
 * The key is compared on every render: a host switch or a file switch makes the
 * previous selection belong to something the page no longer draws, so the panel
 * returns to idle instead of showing one file's version under another path.
 *
 * @param scope the scope the page draws
 * @param path the selected file, or `null`
 * @returns a stable key, distinct for every scope and path
 */
export function memoryVersionKeyOf(scope: MemoryScope, path: string | null): string {
  return [scope.homeId, scope.agentId, String(scope.generation), path ?? ""].join("\u0000");
}
