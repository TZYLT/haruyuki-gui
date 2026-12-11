/**
 * The workspace data plane's main-process routes: one subtree read, one file read
 * and one directory-listing probe.
 *
 * ## Why the main process answers
 *
 * The engine connection lives here, and the reader that turns its answers into a
 * decoded subtree, a truncation verdict and a classified failure is the core's
 * own (`createWorkspaceTreeActions`). This module contributes the route: two
 * channels, an untrusted request each, the scope that request is answered under,
 * and the reply the renderer's bridge carries.
 *
 * ## Why a read is scoped before it is answered
 *
 * Both channels used to forward whatever path the renderer sent, and the client's
 * own path reader accepts anything that looks absolute -- a directory above the
 * one this window serves, an extended-length (`\\?\`) spelling, or a UNC share the
 * window never opened. A renderer is untrusted, so this route now decides the
 * root rather than accepting one:
 *
 *   The sender is resolved through the same window ledger every scoped route
 *   uses. No key means the request is not attributable to a window and is
 *   refused (`unscoped`) before any read is considered.
 *
 *   The home this window serves is a main-process fact: the renderer carries the
 *   opaque token the runtime status published, and the token is resolved here to
 *   the directory the runtime actually started the engine with. A token this
 *   process never issued for the running activation is refused (`unknown-home`)
 *   rather than answered from the nearest home.
 *
 *   The requested path is resolved against that directory and must stay inside
 *   it. `..` that climbs out, a sibling drive, an absolute path outside the home
 *   and the extended-length/device spellings are all refused (`out-of-scope` /
 *   `unsafe-path`). A UNC path is only ever resolved when the served home is
 *   itself UNC.
 *
 * ## Why the scope check is not the engine's
 *
 * The engine's client has its own path reader, and its refusals are about what
 * the engine may read. A path outside this window's home is not an engine
 * failure: nothing was asked, and the renderer must be able to say "this window
 * may not read that" instead of relaying a permission error. The scope codes are
 * therefore this route's own, alongside the client's classified failures.
 *
 * ## Why the truncation verdict is not recomputed here
 *
 * `none`, `depth` and `entries` are drawn from the engine's flag, its entry
 * ceiling and a probe the client spends on large reads. Re-deciding that in this
 * shell would put one rule in two places; the route therefore forwards the
 * client's result unchanged.
 *
 * ## Why a missing command client is "no route"
 *
 * Nothing was read, so there is no refusal to report. The renderer's tree treats
 * that arm as its "not connected" source, which is the truthful sentence for a
 * shell whose engine link has not been created yet.
 *
 * ## Why the listing probe is a route of its own
 *
 * The subtree read cannot tell an empty folder from one the engine declined to
 * walk: both answer with no rows and no failure. The tree therefore asks one
 * follow-up -- the engine's reported child count for the same directory -- before
 * it calls a folder empty. The probe carries no depth and no page because it only
 * needs that count, and it is answered under exactly the same sender, home and
 * containment rules as the two reads beside it: evidence a surface did not
 * request from its own scope is not evidence.
 */

import path from "node:path";

import {
  WORKSPACE_TREE_CAPABILITIES,
  buildWorkspaceListProbeBody,
  classifyWorkspaceRefusal,
  createWorkspaceTreeActions,
  decodeWorkspaceList,
  type CommandReply,
} from "@haruyuki/core";

import {
  WORKSPACE_FILE_BAD_REQUEST,
  WORKSPACE_LIST_BAD_REQUEST,
  WORKSPACE_LIST_UNREADABLE,
  WORKSPACE_TREE_BAD_REQUEST,
  WORKSPACE_TREE_CHANNELS,
  readWorkspaceFileRequest,
  readWorkspaceListProbeRequest,
  readWorkspaceTreeRequest,
  workspaceScopeRefusalOf,
  type WorkspaceFileReadReply,
  type WorkspaceListProbeReply,
  type WorkspaceReadFailure,
  type WorkspaceScopeRefusalCode,
  type WorkspaceTreeReadReply,
} from "../../shared/channels/workspace-tree.js";
import { callOf, resultOf } from "../services/command-port.js";
import type { ConversationCommandInvoker } from "./conversation.js";
import { publishedDraftHome, publishedDraftHomePath } from "./draft-home-runtime.js";

/** The slice of `ipcMain` the registrar needs, so a test can pass a fake. */
export interface WorkspaceTreeIpcMain {
  handle(
    channel: string,
    listener: (event: unknown, request?: unknown) => Promise<unknown> | unknown,
  ): void;
  removeHandler(channel: string): void;
}

/**
 * The window ledger, narrowed to the one answer this route needs.
 *
 * The same `keyOf` every scoped route reads: a request that names no window is
 * not attributable, and a route that answered one would be reading on behalf of
 * a sender it cannot identify.
 */
export interface WorkspaceTreeSenderLedger {
  keyOf(sender: unknown): string | null;
}

/** The engine home one activation serves: its opaque token and its directory. */
export interface WorkspaceHomeRoot {
  /** The token the runtime status published for this activation. */
  readonly token: string;
  /** The absolute directory the engine child was started with. */
  readonly root: string;
}

/** What the registrar takes. */
export interface WorkspaceTreeIpcDeps {
  readonly ipc: WorkspaceTreeIpcMain;
  /** The one command client the shell has, or `undefined` before it exists. */
  readonly invoke: ConversationCommandInvoker | undefined;
  /**
   * The window ledger every scoped route resolves the sender through.
   *
   * Absent means no sender is attributable: every request is refused `unscoped`
   * rather than read on behalf of an unnamed caller.
   */
  readonly ledger?: WorkspaceTreeSenderLedger;
  /**
   * The home this process serves, or `null` before one is active.
   *
   * Defaults to the runtime's published draft home -- the token and the absolute
   * path of the activation the engine is actually running under.
   */
  readonly home?: () => WorkspaceHomeRoot | null;
  /**
   * The path grammar the containment rule uses.
   *
   * `process.platform` in production; a test states `win32` so the Windows rules
   * (case folding, UNC, device namespaces) are exercised on any host.
   */
  readonly platform?: NodeJS.Platform;
}

/** One resolved target, or why the route refused to resolve it. */
type TargetResolution =
  | { readonly ok: true; readonly absolute: string }
  | { readonly ok: false; readonly refusal: WorkspaceScopeRefusalCode };

/**
 * The scope refusal one resolution failed with.
 *
 * @param code why the route refused
 * @returns the failure arm a reply carries
 */
function refusalOf(code: WorkspaceScopeRefusalCode): {
  readonly ok: false;
  readonly kind: "failure";
  readonly failure: WorkspaceReadFailure;
} {
  return { ok: false, kind: "failure", failure: workspaceScopeRefusalOf(code) };
}

/** A home token as the runtime's draft keys spell it: `dh-` and sixteen hex digits. */
const HOME_TOKEN = /^dh-[0-9a-f]{16}$/;

/**
 * The listing capability, read out of the core table rather than written here.
 *
 * A capability literal under this shell is refused by the capability gate: the
 * table that owns the names is the core's, and the second entry is the listing
 * probe this route registers. Naming it through the tuple keeps the wire id out of
 * the shell while keeping the literal type the table declares.
 */
const WORKSPACE_LIST_CAPABILITY = WORKSPACE_TREE_CAPABILITIES[1];

/** The sentence a probe the command layer could not send is answered with. */
const UNREADABLE_PROBE_TRANSPORT = "The listing probe could not be sent to the engine.";

/**
 * The token a path starts with, and the rest of the path after it.
 *
 * The project tree's root is the scope's home, and `filesAbsolutePath` joins a
 * relative row onto it -- so the first segment of a tree read is the token. A
 * segment that matches the token shape but is not the served activation is
 * refused as `unknown-home` from {@link targetWithin}, never treated as a folder
 * under the current home.
 *
 * @param requested the path the renderer sent
 * @returns the token and remainder, or `null` when the path names no token
 */
function tokenPrefixOf(requested: string): { token: string; rest: string } | null {
  const first = requested.split(/[\\/]/, 1)[0] ?? "";

  if (!HOME_TOKEN.test(first)) return null;

  const rest = requested.slice(first.length).replace(/^[\\/]+/, "");

  return { token: first, rest };
}

/**
 * Whether a path is written in a form this route never resolves.
 *
 * `\\?\` and `\\.\` are Windows namespace spellings; `//?/` and `//./` are the
 * same thing written with forward slashes. `path.resolve` would happily accept
 * them and hand the engine a string that escapes every `..` rule, so they are
 * refused before any resolution happens.
 *
 * @param value the requested path
 * @returns whether the path uses a device or extended-length namespace
 */
export function isDeviceNamespace(value: string): boolean {
  return /^[\\/]{2}[?.][\\/]/.test(value);
}

/**
 * Whether a path names a UNC share (two leading separators and a server name).
 *
 * @param value the path to test
 * @returns whether the path is UNC
 */
export function isUncPath(value: string): boolean {
  return /^[\\/]{2}[^\\/?]/.test(value);
}

/**
 * Resolve one requested path inside the served root, or refuse it.
 *
 * The comparison is done on resolved spellings with Windows case folding, so a
 * drive letter written in another case is the same root and a path that only
 * differs by case is still inside it. `path.relative` is the containment test
 * rather than a string prefix: `C:\work2` is not inside `C:\work`, while
 * `C:\work\src` is, and the answer does not depend on how either spelling was
 * written.
 *
 * A relative path is resolved against the root (that is the renderer's normal
 * form); an absolute path is resolved as itself and then must still be inside
 * the root.
 *
 * @param root the absolute directory the window serves
 * @param requested the untrusted path from the renderer
 * @param platform the host whose path grammar applies; injected for tests
 * @returns the absolute target, or the scope refusal that stopped it
 */
export function workspaceTargetWithin(
  root: string,
  requested: string,
  platform: NodeJS.Platform = process.platform,
): TargetResolution {
  const windows = platform === "win32";
  const paths = windows ? path.win32 : path.posix;

  // A NUL cannot appear in a path at all; carrying it into a filesystem call is
  // the one thing every platform treats as a bug rather than a refusal.
  if (requested.includes("\u0000") || root.includes("\u0000")) {
    return { ok: false, refusal: "unsafe-path" };
  }

  if (windows && isDeviceNamespace(requested)) return { ok: false, refusal: "unsafe-path" };

  const resolvedRoot = paths.resolve(root);

  // A UNC path is only meaningful against a UNC root: resolving one against a
  // drive-letter root would silently produce a different share.
  if (windows && isUncPath(requested) && !isUncPath(resolvedRoot)) {
    return { ok: false, refusal: "unsafe-path" };
  }

  const resolvedTarget = paths.resolve(resolvedRoot, requested);
  const foldedRoot = windows ? resolvedRoot.toLowerCase() : resolvedRoot;
  const foldedTarget = windows ? resolvedTarget.toLowerCase() : resolvedTarget;
  const relative = paths.relative(foldedRoot, foldedTarget);

  const inside =
    relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${paths.sep}`) && !paths.isAbsolute(relative));

  return inside ? { ok: true, absolute: resolvedTarget } : { ok: false, refusal: "out-of-scope" };
}

/**
 * The home this process serves, from the runtime's published activation.
 *
 * The token and the directory are read together from the same record, so a token
 * from an earlier activation -- or one this process never published -- has no
 * directory to answer with.
 *
 * @returns the served home, or `null` when no activation is published
 */
function publishedHomeRoot(): WorkspaceHomeRoot | null {
  const scope = publishedDraftHome();

  if (scope === null) return null;

  const root = publishedDraftHomePath(scope);

  return root === null ? null : { token: scope.home, root };
}

/**
 * Resolve one request to the absolute path the client may read.
 *
 * @param request the narrowed request
 * @param served the home this process serves, or `null`
 * @param platform the path grammar the containment rule applies
 * @returns the absolute target, or the refusal that stopped it
 */
function targetOf(
  request: { readonly path: string; readonly home?: string },
  served: WorkspaceHomeRoot | null,
  platform: NodeJS.Platform,
): TargetResolution {
  const prefixed = tokenPrefixOf(request.path);

  if (prefixed !== null) {
    // A token in the path is the home the page believes it reads; it must be the
    // activation this process is serving, and a stale one is refused rather than
    // interpreted as a folder name under the current home.
    if (served === null || served.token !== prefixed.token) {
      return { ok: false, refusal: "unknown-home" };
    }

    return workspaceTargetWithin(served.root, prefixed.rest, platform);
  }

  if (served === null) return { ok: false, refusal: "unknown-home" };

  if (request.home !== undefined && request.home !== served.token) {
    return { ok: false, refusal: "unknown-home" };
  }

  return workspaceTargetWithin(served.root, request.path, platform);
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The window a request came from, as the ledger reads it.
 *
 * The ledger keys a sender by the `WebContents` object, and an IPC event carries
 * that sender beside the payload; a route that handed the event itself to
 * `keyOf` would key nothing and refuse every request as unscoped.
 *
 * @param event the IPC event
 * @returns the sender, or `null` when the event carries none
 */
function senderOf(event: unknown): unknown {
  return isRecord(event) ? event["sender"] : null;
}

/**
 * Register the two workspace channels.
 *
 * Registered beside the other command-backed routes because both answer from the
 * same provider: the command client the runtime already holds. A request that
 * arrives while the engine is still starting therefore comes back as a classified
 * failure the tree can draw, or as a scope refusal when no home is active yet,
 * not as a missing handler.
 *
 * @param deps the IPC registry, the command client, the window ledger and the home
 * @returns an idempotent disposer; a second call removes nothing
 */
export function registerWorkspaceTreeIpc(deps: WorkspaceTreeIpcDeps): () => void {
  const actions =
    deps.invoke === undefined
      ? null
      : createWorkspaceTreeActions({
          send: async (request) => resultOf(await deps.invoke!(callOf(request))),
        });

  const homeOf = deps.home ?? publishedHomeRoot;
  const platform = deps.platform ?? process.platform;

  /**
   * The scope one request is answered under.
   *
   * @param event the sender's IPC event
   * @returns the home, or the refusal when the sender or the home is not trusted
   */
  function scopeOf(event: unknown):
    | { readonly ok: true; readonly served: WorkspaceHomeRoot | null }
    | {
        readonly ok: false;
        readonly refusal: WorkspaceScopeRefusalCode;
      } {
    const key = deps.ledger?.keyOf(senderOf(event)) ?? null;

    if (key === null) return { ok: false, refusal: "unscoped" };

    try {
      return { ok: true, served: homeOf() };
    } catch {
      // A home accessor that throws has told this route nothing it can serve.
      return { ok: true, served: null };
    }
  }

  deps.ipc.handle(
    WORKSPACE_TREE_CHANNELS.tree,
    async (event, raw): Promise<WorkspaceTreeReadReply> => {
      const request = readWorkspaceTreeRequest(raw);

      if (request === null) {
        return {
          ok: false,
          kind: "failure",
          failure: { code: "invalid-request", message: WORKSPACE_TREE_BAD_REQUEST },
        };
      }

      const scope = scopeOf(event);

      if (!scope.ok) return refusalOf(scope.refusal);

      const target = targetOf(request, scope.served, platform);

      if (!target.ok) return refusalOf(target.refusal);

      if (actions === null) return { ok: false, kind: "no-route" };

      const settled = await actions.readTree({
        path: target.absolute,
        ...(request.depth === undefined ? {} : { depth: request.depth }),
      });

      return settled.ok
        ? { ok: true, result: settled.value }
        : { ok: false, kind: "failure", failure: settled.failure };
    },
  );

  deps.ipc.handle(
    WORKSPACE_TREE_CHANNELS.file,
    async (event, raw): Promise<WorkspaceFileReadReply> => {
      const request = readWorkspaceFileRequest(raw);

      if (request === null) {
        return {
          ok: false,
          kind: "failure",
          failure: { code: "invalid-request", message: WORKSPACE_FILE_BAD_REQUEST },
        };
      }

      const scope = scopeOf(event);

      if (!scope.ok) return refusalOf(scope.refusal);

      const target = targetOf(request, scope.served, platform);

      if (!target.ok) return refusalOf(target.refusal);

      if (actions === null) return { ok: false, kind: "no-route" };

      const settled = await actions.readFile({
        path: target.absolute,
        ...(request.encoding === undefined ? {} : { encoding: request.encoding }),
      });

      return settled.ok
        ? { ok: true, reading: settled.value }
        : { ok: false, kind: "failure", failure: settled.failure };
    },
  );

  deps.ipc.handle(
    WORKSPACE_TREE_CHANNELS.list,
    async (event, raw): Promise<WorkspaceListProbeReply> => {
      const request = readWorkspaceListProbeRequest(raw);

      if (request === null) {
        return {
          ok: false,
          kind: "failure",
          failure: { code: "invalid-request", message: WORKSPACE_LIST_BAD_REQUEST },
        };
      }

      const scope = scopeOf(event);

      if (!scope.ok) return refusalOf(scope.refusal);

      const target = targetOf(request, scope.served, platform);

      if (!target.ok) return refusalOf(target.refusal);

      if (deps.invoke === undefined) return { ok: false, kind: "no-route" };

      const body = buildWorkspaceListProbeBody(target.absolute);

      if (!body.ok) return { ok: false, kind: "failure", failure: body.failure };

      let reply: CommandReply;

      try {
        reply = await deps.invoke(
          callOf({ capability: WORKSPACE_LIST_CAPABILITY, body: body.body }),
        );
      } catch {
        return {
          ok: false,
          kind: "failure",
          failure: { code: "transport-failed", message: UNREADABLE_PROBE_TRANSPORT },
        };
      }

      const result = resultOf(reply);

      if (!result.ok) {
        return {
          ok: false,
          kind: "failure",
          failure: {
            code: result.error.code,
            message: result.error.engineText ?? result.error.detail,
          },
        };
      }

      const decoded = decodeWorkspaceList(result.data);

      if (decoded.kind === "value") return { ok: true, total: decoded.value.total };

      return {
        ok: false,
        kind: "failure",
        failure:
          decoded.kind === "refused"
            ? { code: classifyWorkspaceRefusal(decoded.message), message: decoded.message }
            : { code: "unreadable-answer", message: WORKSPACE_LIST_UNREADABLE },
      };
    },
  );

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    deps.ipc.removeHandler(WORKSPACE_TREE_CHANNELS.tree);
    deps.ipc.removeHandler(WORKSPACE_TREE_CHANNELS.file);
    deps.ipc.removeHandler(WORKSPACE_TREE_CHANNELS.list);
  };
}
