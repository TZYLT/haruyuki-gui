/**
 * The desktop adapter from the workspace channels onto the shared file tree's port.
 *
 * ## What this module is
 *
 * The shared tree store reads one folder at a time through an injected port, and
 * the renderer may type-import the engine client but never value-import it. This
 * module is the seam: it sends one request on the workspace channel and turns the
 * answer into the client's own settled shape, which the tree adapter beside it
 * already classifies. Neither the tree nor the store learns a channel name.
 *
 * ## Why each answer is narrowed again
 *
 * The value crossed `ipcRenderer.invoke`, so it is data rather than a typed object:
 * a main process built a version earlier may answer with a shape this renderer has
 * not seen. A malformed answer is folded into the transport failure the tree can
 * retry, never trusted field by field. The subtree answer is the one this module
 * can check exhaustively -- three truncation verdicts, an entry with a path and a
 * kind -- so it is rebuilt from the members that passed instead of being cast into
 * the client's type; the file answer is narrowed the same way one member at a time.
 */

import type {
  WorkspaceFileReading,
  WorkspaceTreeEntry,
  WorkspaceTreeFailure,
  WorkspaceTreeReading,
  WorkspaceTreeResult,
  WorkspaceTreeSettled,
  WorkspaceTreeTruncation,
} from "@haruyuki/core";

import {
  WORKSPACE_TREE_CHANNELS,
  type WorkspaceFileReadReply,
  type WorkspaceTreeReadReply,
} from "../shared/channels/workspace-tree.js";
import {
  filesTreeFailureOf,
  type FilesDirectoryProbe,
  type FilesDirectoryProbeSettled,
  type FilesWorkspaceRead,
} from "./files-tree-source.js";

/** The one member of the preload surface these adapters use. */
export interface WorkspaceTreeBridgeSurface {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** The sentence an answer this side cannot read is reported as. */
const UNREADABLE = "The shell answered a workspace read this build cannot read.";

/** The sentence a rejected invoke is reported as. */
const UNREACHABLE = "The workspace channel is not available in this window.";

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Read one classified failure out of an untrusted reply.
 *
 * The code is taken as the sentence it is rather than checked against this
 * build's own list: the engine may refuse for a reason this renderer has not been
 * taught, and the tree adapter already folds every code it does not explain into
 * the retryable generic failure. Only the two members a caller branches on are
 * read here.
 *
 * @param value the reply's `failure` member
 * @returns the failure, or `null` when it does not name a code and a message
 */
function failureOf(value: unknown): WorkspaceTreeFailure | null {
  if (!isRecord(value)) return null;

  const code = value["code"];
  const message = value["message"];

  if (typeof code !== "string" || code === "") return null;
  if (typeof message !== "string") return null;

  return { code: code as WorkspaceTreeFailure["code"], message };
}

/**
 * Narrow one subtree answer into the settled value the tree adapter consumes.
 *
 * The reply's three arms are kept apart: a value is a reading, a `failure` is the
 * client's classified refusal and is passed on as one, and `no-route` is this
 * build having no engine link -- which the tree draws as a source it does not
 * have, not as a refused folder.
 *
 * @param raw the untrusted answer
 * @returns the settled read, or a classified failure
 */
export function workspaceTreeSettledOf(raw: unknown): WorkspaceTreeSettled<WorkspaceTreeResult> {
  if (!isRecord(raw)) return unreadableTreeAnswer();

  if (raw["ok"] === true) {
    const result = treeResultOf(raw["result"]);
    return result === null ? unreadableTreeAnswer() : { ok: true, value: result };
  }

  if (raw["kind"] === "no-route") {
    return { ok: false, failure: { code: "transport-failed", message: UNREACHABLE } };
  }

  const failure = failureOf(raw["failure"]);

  return failure === null ? unreadableTreeAnswer() : { ok: false, failure };
}

/* ------------------------------------------------------------------------- */
/* The subtree answer, field by field                                        */
/* ------------------------------------------------------------------------- */

/** The failure an answer this side cannot read is folded into. */
function unreadableTreeAnswer(): WorkspaceTreeSettled<WorkspaceTreeResult> {
  return { ok: false, failure: { code: "unreadable-answer", message: UNREADABLE } };
}

/** @param value any value @returns the non-empty string, or `null` */
function textOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** @param value any value @returns the count, or `null` when it is not one */
function countOf(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** The rows one subtree answer lists, or `null` when an entry is not one. */
function treeEntriesOf(value: unknown): readonly WorkspaceTreeEntry[] | null {
  if (!Array.isArray(value)) return null;

  const entries: WorkspaceTreeEntry[] = [];
  for (const raw of value) {
    if (!isRecord(raw)) return null;

    const path = textOf(raw["path"]);
    if (path === null) return null;

    const type = raw["type"];
    if (type !== "file" && type !== "dir") return null;

    entries.push({ path, type });
  }

  return entries;
}

/** The decoded subtree, or `null` when the reply does not state one. */
function treeReadingOf(value: unknown): WorkspaceTreeReading | null {
  if (!isRecord(value)) return null;

  const root = textOf(value["root"]);
  if (root === null) return null;

  const entries = treeEntriesOf(value["entries"]);
  if (entries === null) return null;

  const moreDepth = value["moreDepth"];
  if (typeof moreDepth !== "boolean") return null;

  return { root, entries, moreDepth };
}

/** The truncation verdict, or `null` when its kind or its evidence is not one. */
function truncationOf(value: unknown): WorkspaceTreeTruncation | null {
  if (!isRecord(value)) return null;

  const kind = value["kind"];
  if (kind !== "none" && kind !== "depth" && kind !== "entries") return null;

  const returned = countOf(value["returned"]);
  if (returned === null) return null;

  const cap = countOf(value["cap"]);
  if (cap === null) return null;

  // The count is evidence the probe may not have produced, so `null` is a value
  // the reply states rather than a missing member.
  const statedTotal = value["total"];
  const total = statedTotal === null ? null : countOf(statedTotal);
  if (total === null && statedTotal !== null) return null;

  return { kind, returned, cap, total };
}

/**
 * The whole subtree result, rebuilt from the members that passed.
 *
 * Rebuilding rather than returning the reply is what makes the check worth doing:
 * a member this side did not read never reaches the tree, and a member with the
 * wrong type is a failure here rather than an undefined further down.
 *
 * @param value the reply's `result` member
 * @returns the result, or `null` when it is not one
 */
function treeResultOf(value: unknown): WorkspaceTreeResult | null {
  if (!isRecord(value)) return null;

  const tree = treeReadingOf(value["tree"]);
  if (tree === null) return null;

  const truncation = truncationOf(value["truncation"]);
  if (truncation === null) return null;

  const probed = value["probed"];
  if (typeof probed !== "boolean") return null;

  return { tree, truncation, probed };
}

/**
 * Narrow one file answer into the reading or the classified failure.
 *
 * @param raw the untrusted answer
 * @returns the reading, or the failure
 */
export function workspaceFileSettledOf(raw: unknown): WorkspaceTreeSettled<WorkspaceFileReading> {
  if (!isRecord(raw)) {
    return { ok: false, failure: { code: "transport-failed", message: UNREADABLE } };
  }

  if (raw["ok"] === true) {
    const reading = raw["reading"];

    if (!isRecord(reading)) {
      return { ok: false, failure: { code: "unreadable-answer", message: UNREADABLE } };
    }

    const path = reading["path"];
    const content = reading["content"];
    const encoding = reading["encoding"];

    if (typeof path !== "string" || typeof content !== "string") {
      return { ok: false, failure: { code: "unreadable-answer", message: UNREADABLE } };
    }

    if (encoding !== "utf8" && encoding !== "base64") {
      return { ok: false, failure: { code: "unreadable-answer", message: UNREADABLE } };
    }

    return { ok: true, value: { path, content, encoding } };
  }

  if (raw["kind"] === "no-route") {
    return { ok: false, failure: { code: "transport-failed", message: UNREACHABLE } };
  }

  const failure = failureOf(raw["failure"]);

  return failure === null
    ? { ok: false, failure: { code: "unreadable-answer", message: UNREADABLE } }
    : { ok: false, failure };
}

/**
 * Build the project read the shared tree's project source asks for.
 *
 * A rejected invoke is the channel being absent, which the tree can retry; it is
 * never allowed to reject into the store.
 *
 * @param bridge the preload surface
 * @returns the injected project read
 */
export function createWorkspaceTreeRead(bridge: WorkspaceTreeBridgeSurface): FilesWorkspaceRead {
  return async (request) => {
    let raw: unknown;

    try {
      raw = await bridge.invoke(WORKSPACE_TREE_CHANNELS.tree, request);
    } catch {
      return { ok: false, failure: { code: "transport-failed", message: UNREACHABLE } };
    }

    return workspaceTreeSettledOf(raw);
  };
}

/**
 * The reply shape the file channel answers with, re-exported for a reader that
 * needs to assert against it without importing the shared channel module.
 */
export type WorkspaceFileReply = WorkspaceFileReadReply;

/** The sentence a listing answer this side cannot read is reported as. */
const PROBE_UNREADABLE = "The shell answered a listing this build cannot read.";

/**
 * Narrow one listing probe answer into the tree's directory evidence.
 *
 * A route this build does not have leaves the folder's contents unconfirmed --
 * that is the tree's neutral answer and not a failure of the read that succeeded
 * before it. A refusal is classified by the same rule as every other workspace
 * failure, so a scope refusal reaches the tree as a permission state; an answer
 * that cannot be read is the retryable failure, because it claims nothing about
 * the folder.
 *
 * @param raw the untrusted answer
 * @returns the count, or the tree's failure
 */
export function workspaceListProbeSettledOf(raw: unknown): FilesDirectoryProbeSettled {
  if (!isRecord(raw)) {
    return { ok: false, failure: { kind: "failed", message: PROBE_UNREADABLE } };
  }

  if (raw["ok"] === true) {
    const total = raw["total"];

    if (total === null) return { ok: true, total: null };

    if (typeof total !== "number" || !Number.isSafeInteger(total) || total < 0) {
      return { ok: false, failure: { kind: "failed", message: PROBE_UNREADABLE } };
    }

    return { ok: true, total };
  }

  if (raw["kind"] === "no-route") {
    return { ok: false, failure: { kind: "unavailable", message: null } };
  }

  const failure = failureOf(raw["failure"]);

  return failure === null
    ? { ok: false, failure: { kind: "failed", message: PROBE_UNREADABLE } }
    : { ok: false, failure: filesTreeFailureOf(failure) };
}

/**
 * Build the listing probe the shared tree asks before calling a folder empty.
 *
 * A rejected invoke is the listing channel being absent from this build, which
 * leaves the folder unconfirmed rather than claiming it is empty. The probe never
 * rejects: its port is a value, and a probe that threw would hide the tree the
 * reader did ask for.
 *
 * @param bridge the preload surface
 * @returns the injected directory probe
 */
export function createWorkspaceDirectoryProbe(
  bridge: WorkspaceTreeBridgeSurface,
): FilesDirectoryProbe {
  return async (absolutePath) => {
    let raw: unknown;

    try {
      raw = await bridge.invoke(WORKSPACE_TREE_CHANNELS.list, { path: absolutePath });
    } catch {
      return { ok: false, failure: { kind: "unavailable", message: null } };
    }

    return workspaceListProbeSettledOf(raw);
  };
}
