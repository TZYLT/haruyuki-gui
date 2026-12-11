/**
 * The workspace data plane's desktop channels: one subtree read, one file read
 * and one listing probe.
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
 * ## Why the file read and the listing probe are channels of their own
 *
 * A subtree read answers a list, a file read answers bytes with an encoding, and
 * the probe answers one count; the three are asked at different moments and
 * refused for different reasons. Separate channels keep each request narrow,
 * which is what lets a malformed body be refused before any of them spends an
 * engine call.
 *
 * The probe exists because the subtree read cannot tell an empty folder from one
 * the engine declined to walk: both answer with no rows and no failure. It asks
 * the folder's listing for one page -- enough to read the engine's reported total
 * -- and that count is the only evidence the tree draws "empty" from.
 *
 * ## Why the request names a home as well as a path
 *
 * The project tree is rooted at the engine home the window serves, and only the
 * main process may say which directory that is: the renderer holds an opaque
 * home token from the runtime status, never a directory it resolved itself. A
 * read therefore carries the token it believes it is reading (`home`) beside the
 * path. The main process resolves the token to the directory it is serving and
 * refuses a token it did not issue, so a stale page cannot read the next home's
 * files and a renderer cannot widen the root by spelling a different path.
 *
 * The path a read carries is relative to that root; a path that still starts
 * with the home token is accepted as the older spelling of the same thing. Both
 * are resolved in the main process, and a refusal that is about the scope rather
 * than about the engine is stated with its own code below, so the tree can tell
 * "this window may not read that" from "the engine refused the read".
 */

import type {
  WorkspaceFileReading,
  WorkspaceTreeFailure,
  WorkspaceTreeResult,
} from "@haruyuki/core";

/**
 * The workspace data plane's channels.
 *
 * Request channels rather than frame channels: each is one question with one
 * answer, and nothing about a workspace is pushed at a surface that did not ask.
 */
export const WORKSPACE_TREE_CHANNELS = {
  tree: "bridge:control.workspace.tree",
  file: "bridge:control.workspace.file",
  /**
   * One directory's child count, used only to tell an empty folder from one the
   * engine could not walk.
   *
   * The tree read cannot say which one it answered -- a refused folder and an
   * empty one both come back as no rows and no failure -- so a listing with no
   * rows asks this one question. It is a separate channel because it is a
   * separate command, and the answer is one number rather than a page.
   */
  list: "bridge:control.workspace.list",
} as const;

/**
 * What one subtree read states.
 *
 * `path` is relative to the home the request names; a path that already starts
 * with that token is accepted as the older spelling. `depth` is the number of
 * levels below the resolved directory; absent leaves the client's own default in
 * place, which is the same default a direct caller of that client gets.
 *
 * `home` is the opaque token the runtime status published, never a directory. It
 * is optional only so a request that predates the field can still be refused as
 * unscoped instead of being answered from an unrelated root.
 */
export interface WorkspaceTreeReadRequest {
  readonly path: string;
  readonly depth?: number;
  readonly home?: string;
}

/**
 * What one file read states.
 *
 * `encoding` absent means text; `base64` asks for the bytes the engine encoded,
 * which is what an image needs and what a text file must not ask for. `path` and
 * `home` follow the subtree read's rule.
 */
export interface WorkspaceFileReadRequest {
  readonly path: string;
  readonly encoding?: "utf8" | "base64";
  readonly home?: string;
}

/**
 * What one directory-listing probe states.
 *
 * `path` follows the subtree read's rule: relative to the named home, or already
 * carrying that home's token. There is no depth and no page: the probe asks for
 * one page of one entry because it reads the engine's reported total, not the
 * children themselves.
 */
export interface WorkspaceListProbeRequest {
  readonly path: string;
  readonly home?: string;
}

/** What the main process answers a directory-listing probe with. */
export type WorkspaceListProbeReply =
  | {
      readonly ok: true;
      /** The engine's count of the folder's children, or `null` when it gave none. */
      readonly total: number | null;
    }
  | { readonly ok: false; readonly kind: "failure"; readonly failure: WorkspaceReadFailure }
  | { readonly ok: false; readonly kind: "no-route" };

/** The sentence a malformed listing probe is answered with. */
export const WORKSPACE_LIST_BAD_REQUEST =
  "The listing probe needs a non-empty path and, when present, the home it belongs to.";

/** The sentence a reply that carried no readable count is answered with. */
export const WORKSPACE_LIST_UNREADABLE =
  "The engine answered a listing this build cannot read, so the folder's contents are unknown.";

/**
 * Why this shell refused a read before any engine call: a statement about the
 * window's scope, not about the directory.
 *
 * The engine's own codes stay in {@link WorkspaceTreeFailure}; these are this
 * route's additions, kept apart so a surface can tell a path it may not read
 * from a read the engine refused.
 */
export const WORKSPACE_SCOPE_REFUSAL_CODES = [
  /** The sender is not a window this process tracks. */
  "unscoped",
  /** The home token is not the one this window is serving, or no home is active. */
  "unknown-home",
  /** The resolved path is outside the served home. */
  "out-of-scope",
  /** The path is written in a form this route never resolves (device/UNC escape). */
  "unsafe-path",
] as const;

/** One scope refusal this route can state. */
export type WorkspaceScopeRefusalCode = (typeof WORKSPACE_SCOPE_REFUSAL_CODES)[number];

/** A scope refusal: the route's own code and the sentence a surface draws. */
export interface WorkspaceScopeRefusal {
  readonly code: WorkspaceScopeRefusalCode;
  readonly message: string;
}

/** The two failure vocabularies a workspace reply can carry. */
export type WorkspaceReadFailure = WorkspaceTreeFailure | WorkspaceScopeRefusal;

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
  | { readonly ok: false; readonly kind: "failure"; readonly failure: WorkspaceReadFailure }
  | { readonly ok: false; readonly kind: "no-route" };

/** What the main process answers a file read with. */
export type WorkspaceFileReadReply =
  | { readonly ok: true; readonly reading: WorkspaceFileReading }
  | { readonly ok: false; readonly kind: "failure"; readonly failure: WorkspaceReadFailure }
  | { readonly ok: false; readonly kind: "no-route" };

/** The sentence a body this build cannot read is answered with. */
export const WORKSPACE_TREE_BAD_REQUEST =
  "The workspace read needs a non-empty path and, when present, a positive whole depth.";

/** The sentence a malformed file read is answered with. */
export const WORKSPACE_FILE_BAD_REQUEST =
  "The file read needs a non-empty path and, when present, an encoding of utf8 or base64.";

/** One sentence per scope refusal, so every surface says the same thing. */
export const WORKSPACE_SCOPE_REFUSAL_TEXT: Readonly<Record<WorkspaceScopeRefusalCode, string>> = {
  unscoped: "This read did not come from a window this process tracks.",
  "unknown-home":
    "This read names an engine directory this window is not serving, so nothing was read.",
  "out-of-scope": "This read names a path outside the engine directory this window is serving.",
  "unsafe-path": "This read names a path this route refuses to resolve.",
};

/**
 * Build one scope refusal.
 *
 * @param code why the read was refused
 * @returns the refusal the reply's failure arm carries
 */
export function workspaceScopeRefusalOf(code: WorkspaceScopeRefusalCode): WorkspaceScopeRefusal {
  return { code, message: WORKSPACE_SCOPE_REFUSAL_TEXT[code] };
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Narrow one subtree request off the wire.
 *
 * Only the types are checked here: whether the path resolves inside the served
 * home is the main-process route's rule, applied where the home and the path are
 * resolved together. A body with a wrong type would be a caller bug that no
 * route-level refusal can describe, so it is refused here.
 *
 * @param raw the second IPC argument, untrusted
 * @returns the request, or `null` when it is not one this channel accepts
 */
export function readWorkspaceTreeRequest(raw: unknown): WorkspaceTreeReadRequest | null {
  if (!isRecord(raw)) return null;

  const path = raw["path"];
  if (typeof path !== "string" || path.trim() === "") return null;

  const depth = raw["depth"];
  if (depth !== undefined) {
    if (typeof depth !== "number" || !Number.isSafeInteger(depth) || depth < 1) return null;
  }

  const home = readHome(raw["home"]);

  if (home === null) return null;

  return {
    path,
    ...(depth === undefined ? {} : { depth }),
    ...(home === undefined ? {} : { home }),
  };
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
  if (encoding !== undefined && encoding !== "utf8" && encoding !== "base64") return null;

  const home = readHome(raw["home"]);

  if (home === null) return null;

  return {
    path,
    ...(encoding === undefined ? {} : { encoding }),
    ...(home === undefined ? {} : { home }),
  };
}

/**
 * Narrow one listing probe off the wire.
 *
 * @param raw the second IPC argument, untrusted
 * @returns the request, or `null` when it is not one this channel accepts
 */
export function readWorkspaceListProbeRequest(raw: unknown): WorkspaceListProbeRequest | null {
  if (!isRecord(raw)) return null;

  const path = raw["path"];
  if (typeof path !== "string" || path.trim() === "") return null;

  const home = readHome(raw["home"]);

  if (home === null) return null;

  return { path, ...(home === undefined ? {} : { home }) };
}

/**
 * Narrow the optional home token.
 *
 * `undefined` is "the request named none" and is answered from the active home;
 * a present value that is not a non-empty string is a body this build cannot
 * read, which is different from a token it can read and then refuses.
 *
 * @param value the untrusted member
 * @returns the token, `undefined` when absent, or `null` when unreadable
 */
function readHome(value: unknown): string | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim() === "") return null;

  return value;
}
