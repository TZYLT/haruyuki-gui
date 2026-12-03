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
  if (cell === null) return;

  claimOwner(cell, cell.ledger.ready(home).home);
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
  if (cell === null) return;

  const previous = cell.ledger.active();
  const scope = cell.ledger.commit(home);

  if (previous !== null && previous.home === scope.home) return;

  claimOwner(cell, scope.home);

  const status = cell.status();

  if (status.phase === "ready") pushStatus(cell.window, { ...status, draftHome: scope });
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
