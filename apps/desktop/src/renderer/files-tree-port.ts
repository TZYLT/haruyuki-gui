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
 * retry, never trusted field by field.
 */

import type {
  WorkspaceFileReading,
  WorkspaceTreeFailure,
  WorkspaceTreeResult,
  WorkspaceTreeSettled,
} from "@haruyuki/core";

import {
  WORKSPACE_TREE_CHANNELS,
  type WorkspaceFileReadReply,
  type WorkspaceTreeReadReply,
} from "../shared/channels/workspace-tree.js";
import type { FilesWorkspaceRead } from "./files-tree-source.js";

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
  if (!isRecord(raw)) {
    return { ok: false, failure: { code: "transport-failed", message: UNREADABLE } };
  }

  if (raw["ok"] === true) {
    const result = raw["result"];

    if (!isRecord(result) || !isRecord(result["tree"]) || !isRecord(result["truncation"])) {
      return { ok: false, failure: { code: "unreadable-answer", message: UNREADABLE } };
    }

    return { ok: true, value: result as unknown as WorkspaceTreeResult };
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
