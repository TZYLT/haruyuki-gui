/**
 * The runtime's one draft-scope cell: who installs it, and when it moves.
 *
 * Why a module cell
 *   Two sides need the same answer and neither may construct it: the IPC pair,
 *   which is registered before the engine exists, and the home transaction, which
 *   is the only thing that knows a switch was committed. The cell is installed
 *   once by the runtime shell and read by both, the same shape the conversation
 *   list already uses for its session store.
 *
 * What it is told, in order
 *   - `install`: the paths and the status accessor, at construction;
 *   - `ready`: when the runtime reports ready, which is the moment the first home
 *     becomes active and the one-time legacy owner is recorded;
 *   - `commit`: after the choice was written, which is the only moment the scope
 *     the window draws may move. A trial that is rolled back never reaches it.
 *
 * Why nothing is inferred from "the current home"
 *   A page without a scope is a page that does not know which home it types into.
 *   The cell therefore never answers an unscoped request with the home in force:
 *   it only reports the scope it issued, and the adapter refuses the request.
 */

import { isAbsolute } from "node:path";

import { draftPath } from "@haruyuki/core";
import type { BrowserWindow } from "electron";

import { DRAFT_HOME_ARCHIVE_SUFFIX, type DraftHomeScope } from "../../shared/draft-home.js";
import type { RuntimeStatus } from "../../shared/runtime.js";
import {
  archiveDraftFile,
  claimDraftLegacyOwner,
  createDraftHomeLedger,
  createScopedDraftChannel,
  DRAFT_SCOPE_LOG,
  type DraftChannelLike,
  type DraftHomeLedger,
  type ScopedDraftChannel,
} from "./draft-home-scope.js";
import { pushStatus } from "./status-push.js";

/** The shell facts the cell needs; `RuntimeShellDeps` satisfies this shape. */
export interface DraftHomeRuntimePorts {
  /** `app.getPath("userData")`: the draft store and its sidecars live under it. */
  readonly userData: string;
  /** The one window status is pushed to. */
  readonly window: BrowserWindow;
  /** Reason codes only; never draft text and never a path. */
  readonly onLog?: (code: string, detail?: Record<string, unknown>) => void;
}

/** One installed runtime's state. */
interface Cell {
  readonly ledger: DraftHomeLedger;
  readonly draftsPath: string;
  readonly window: BrowserWindow;
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
  /** The status as the shell publishes it, read when a scope change is pushed. */
  readonly status: () => RuntimeStatus;
  /** Claims the owner record once per process; the record itself is durable. */
  ownerClaimed: boolean;
  /**
   * The absolute home path of the activation the ledger last published.
   *
   * The ledger's scope carries an opaque token, and its generation alone does
   * not name a directory: a screen that has to hand a filesystem path to another
   * host reads the path from here. It is replaced by every transition, together
   * with the scope it belongs to, so nothing older can be read back -- the
   * record is dropped, never carried over.
   */
  published: PublishedHome | null;
}

/**
 * One activation's recorded directory.
 *
 * `scope` is the exact object the ledger returned for this activation, not a
 * copy of its fields: comparing it by identity is what makes a record from an
 * earlier activation -- or from another home -- unusable instead of merely
 * stale-looking.
 */
interface PublishedHome {
  readonly scope: DraftHomeScope;
  readonly path: string;
}

let cell: Cell | null = null;

/**
 * Install the cell for this runtime process.
 *
 * Re-installing replaces the cell: the shell constructs one runtime per window,
 * and a test that drives two runtimes in a row must not inherit the first one's
 * ledger.
 *
 * @param ports the user data root and the window the status is pushed to
 * @param status the shell's current published status
 * @returns an idempotent uninstall
 */
export function installDraftHomeRuntime(
  ports: DraftHomeRuntimePorts,
  status: () => RuntimeStatus,
): () => void {
  const installed: Cell = {
    ledger: createDraftHomeLedger(),
    draftsPath: draftPath(ports.userData, "desktop"),
    window: ports.window,
    ...(ports.onLog === undefined ? {} : { log: ports.onLog }),
    status,
    ownerClaimed: false,
    published: null,
  };

  cell = installed;

  return () => {
    if (cell === installed) cell = null;
  };
}

/** Drop the installed cell, so the next install starts from no home at all. */
export function resetDraftHomeRuntime(): void {
  cell = null;
}

/**
 * The draft verbs the IPC pair registers.
 *
 * With no cell installed -- a unit test of the IPC pair, or a window assembled
 * without a runtime -- the raw channel is returned unchanged, which is the
 * behaviour every page had before scopes existed.
 *
 * @param channel the layout channel's unscoped verbs
 * @returns the scoped verbs, or the raw channel when no runtime installed one
 */
export function scopedDraftChannelFor(channel: DraftChannelLike): ScopedDraftChannel {
  if (cell === null) return passthrough(channel);

  return createScopedDraftChannel({
    ledger: cell.ledger,
    channel,
    draftsPath: cell.draftsPath,
    archive: (draftsPath) => archiveDraftFile(draftsPath, DRAFT_HOME_ARCHIVE_SUFFIX),
    ...(cell.log === undefined ? {} : { log: cell.log }),
  });
}

/**
 * The runtime became ready. The first one activates its home and records the
 * one-time legacy owner.
 *
 * This runs for a trial's ready too, where the shell passes the home still in
 * force: that is the home a draft belongs to until the choice is written, and
 * `ready` is a no-op once any home is active.
 *
 * @param home the home the running engine was started with
 */
export function noteDraftHomeReady(home: string): void {
  const installed = cell;

  if (installed === null) return;

  const before = installed.ledger.active();
  const scope = installed.ledger.ready(home);

  // A trial's ready runs while the previous home is still in force and answers
  // with the scope already active. Only a scope this call created describes the
  // home it was told about, so only that one may record a path.
  if (scope !== before) installed.published = recordOf(scope, home);

  claimOwner(installed, scope.home);
}

/**
 * The choice was written: the scope the window draws may move now.
 *
 * A commit of the home already active issues no new generation and pushes
 * nothing, so a rollback (`remember(previous)` on the failure path) is a no-op.
 *
 * @param home the home whose start and setting both succeeded
 */
export function noteDraftHomeCommit(home: string): void {
  const installed = cell;

  if (installed === null) return;

  const previous = installed.ledger.active();
  const scope = installed.ledger.commit(home);

  if (previous !== null && previous.home === scope.home) return;

  // The record moves with the scope it describes: the activation this commit
  // replaced is not reachable through the accessor any more.
  installed.published = recordOf(scope, home);

  claimOwner(installed, scope.home);

  const status = installed.status();

  if (status.phase === "ready") pushStatus(installed.window, { ...status, draftHome: scope });
}

/**
 * The status field the ready status carries, if a scope is active.
 *
 * @returns an object to spread into the ready status, possibly empty
 */
export function draftHomeStatusField(): { readonly draftHome?: DraftHomeScope } {
  const scope = cell?.ledger.active() ?? null;

  return scope === null ? {} : { draftHome: scope };
}

/** The scope this process last issued, for a log line or a test. */
export function publishedDraftHome(): DraftHomeScope | null {
  return cell?.ledger.active() ?? null;
}

/**
 * The absolute home path of the activation the ledger currently publishes.
 *
 * The scope a window carries names a home by token, and a token is not a
 * filesystem path: a host that has to hand a path to another boundary reads it
 * here instead of deriving one. Only the activation that is published right now
 * answers. A scope from an earlier activation of this home, from another home,
 * or a cell that was reset -- a rollback, a failed commit, a dropped runtime --
 * has no recorded path, and the caller gets `null` rather than the nearest
 * answer.
 *
 * @param scope the activation the caller believes it holds, when it has one
 * @returns the absolute path, or `null` when this process cannot name it
 */
export function publishedDraftHomePath(scope?: DraftHomeScope): string | null {
  const installed = cell;

  if (installed === null) return null;

  const published = installed.published;
  const current = installed.ledger.active();

  // The record belongs to the scope object it was written with. A transition
  // replaces both, so an earlier activation can never be served by this one.
  if (published === null || current === null || published.scope !== current) return null;

  if (
    scope !== undefined &&
    (scope.home !== current.home || scope.generation !== current.generation)
  ) {
    return null;
  }

  return published.path;
}

/**
 * The path record for one activation, or `null` when the value is no path.
 *
 * An activation is told the home the engine child was started with, which is a
 * directory. A value that is not absolute cannot be one, and recording it would
 * only move the failure to the next filesystem call; it is dropped here so the
 * accessor answers "no path known" instead of handing on a name it cannot
 * resolve.
 *
 * @param scope the activation this record describes
 * @param home the value the activation was told
 * @returns the record, or `null`
 */
function recordOf(scope: DraftHomeScope, home: string): PublishedHome | null {
  return isAbsolute(home) ? { scope, path: home } : null;
}

/** Record the legacy owner once per installed cell, or archive instead. */
function claimOwner(installed: Cell, home: string): void {
  if (installed.ownerClaimed) return;

  installed.ownerClaimed = true;

  if (claimDraftLegacyOwner(installed.draftsPath, home)) return;

  // No evidence: nothing may be adopted for any home. Preserve the raw file as
  // the recovery path and say so, rather than letting the next home claim it.
  installed.log?.(DRAFT_SCOPE_LOG.ownerUnrecorded);

  void archiveDraftFile(installed.draftsPath, DRAFT_HOME_ARCHIVE_SUFFIX).then((target) => {
    if (target === null) installed.log?.(DRAFT_SCOPE_LOG.archiveFailed);
  });
}

/**
 * A channel that ignores the scope.
 *
 * This is the no-runtime path, not a design: the IPC pair is driven by tests and
 * by windows assembled without the shell, and both used to call these verbs with
 * no scope at all.
 */
function passthrough(channel: DraftChannelLike): ScopedDraftChannel {
  return {
    async handleDraftGet(hostKey: string): Promise<{ text: string | null }> {
      return channel.handleDraftGet(hostKey);
    },
    async handleDraftSet(hostKey: string, text: string): Promise<unknown> {
      return channel.handleDraftSet(hostKey, text);
    },
    async handleDraftClear(hostKey: string): Promise<unknown> {
      return channel.handleDraftClear === undefined
        ? { ok: true }
        : channel.handleDraftClear(hostKey);
    },
  };
}
