/**
 * The workspace data plane's desktop channels: one subtree read and one file read.
 *
 * ## Why the reading crosses as the client's own shape
 *
 * The engine connection lives in the main process, so it is the process that holds
 * a decoded subtree and its truncation verdict. The renderer may type-import the
 * engine client but may not value-import it, so the main process answers with the
 * value that client produced rather than a shape this shell invented: the
 * renderer's tree adapter already classifies that value into its five states, and
 * a second projection here would be a second place the truncation kinds are
 * decided.
 *
 * ## Why "no route" is its own arm
 *
 * A shell with no command client yet cannot answer anything about a workspace, and
 * that is not a failed read: nothing was read. The tree's own treatment for a
 * source a host cannot reach is its "not connected" state, so this arm exists to
 * let the renderer say that instead of inventing a permission refusal.
 *
 * ## Why the file read is a channel of its own
 *
 * A subtree read answers a list and a file read answers bytes with an encoding;
 * the two are asked at different moments and refused for different reasons. Two
 * channels keep each request narrow, which is what lets a malformed body be
 * refused before either spends an engine call.
 */

import type {
  WorkspaceFileReading,
  WorkspaceTreeFailure,
  WorkspaceTreeResult,
} from "@haruyuki/core";

/**
 * The workspace data plane's two channels.
 *
 * Request channels rather than frame channels: each is one question with one
 * answer, and nothing about a workspace is pushed at a surface that did not ask.
 */
export const WORKSPACE_TREE_CHANNELS = {
  tree: "bridge:control.workspace.tree",
  file: "bridge:control.workspace.file",
} as const;

/**
 * What one subtree read states.
 *
 * `path` is absolute, and the tree it describes is relative to it. `depth` is the
 * number of levels below that root; absent leaves the client's own default in
 * place, which is the same default a direct caller of that client gets.
 */
export interface WorkspaceTreeReadRequest {
  readonly path: string;
  readonly depth?: number;
}

/**
 * What one file read states.
 *
 * `encoding` absent means text; `base64` asks for the bytes the engine encoded,
 * which is what an image needs and what a text file must not ask for.
 */
export interface WorkspaceFileReadRequest {
  readonly path: string;
  readonly encoding?: "utf8" | "base64";
}

/**
 * What the main process answers a subtree read with.
 *
 * A successful answer carries the client's whole result: the decoded tree, the
 * truncation verdict (none/depth/entries) and whether the listing probe ran. A
 * refusal carries the client's classified failure, whose codes keep an operating
 * system refusal, an agent permission refusal and a missing path apart.
 */
export type WorkspaceTreeReadReply =
  | { readonly ok: true; readonly result: WorkspaceTreeResult }
  | { readonly ok: false; readonly kind: "failure"; readonly failure: WorkspaceTreeFailure }
  | { readonly ok: false; readonly kind: "no-route" };

/** What the main process answers a file read with. */
export type WorkspaceFileReadReply =
  | { readonly ok: true; readonly reading: WorkspaceFileReading }
  | { readonly ok: false; readonly kind: "failure"; readonly failure: WorkspaceTreeFailure }
  | { readonly ok: false; readonly kind: "no-route" };

/** The sentence a body this build cannot read is answered with. */
export const WORKSPACE_TREE_BAD_REQUEST =
  "The workspace read needs a non-empty absolute-looking path and, when present, a positive whole depth.";

/** The sentence a malformed file read is answered with. */
export const WORKSPACE_FILE_BAD_REQUEST =
  "The file read needs a non-empty path and, when present, an encoding of utf8 or base64.";

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Narrow one subtree request off the wire.
 *
 * Only the types are checked here: whether the path is absolute and how deep a
 * walk this client may ask for are the engine client's rules, stated once where
 * the request is built. A body with a wrong type would be a caller bug that the
 * client's own refusal cannot describe, so it is refused here.
 *
 * @param raw the second IPC argument, untrusted
 * @returns the request, or `null` when it is not one this channel accepts
 */
export function readWorkspaceTreeRequest(raw: unknown): WorkspaceTreeReadRequest | null {
  if (!isRecord(raw)) return null;

  const path = raw["path"];
  if (typeof path !== "string" || path.trim() === "") return null;

  const depth = raw["depth"];
  if (depth === undefined) return { path };

  if (typeof depth !== "number" || !Number.isSafeInteger(depth) || depth < 1) return null;

  return { path, depth };
}

/**
 * Narrow one file request off the wire.
 *
 * @param raw the second IPC argument, untrusted
 * @returns the request, or `null` when it is not one this channel accepts
 */
export function readWorkspaceFileRequest(raw: unknown): WorkspaceFileReadRequest | null {
  if (!isRecord(raw)) return null;

  const path = raw["path"];
  if (typeof path !== "string" || path.trim() === "") return null;

  const encoding = raw["encoding"];
  if (encoding === undefined) return { path };
  if (encoding !== "utf8" && encoding !== "base64") return null;

  return { path, encoding };
}
