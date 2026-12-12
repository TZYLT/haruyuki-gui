/**
 * Assembles the layout store, the startup migration, the draft store and the
 * channel for the desktop shell.
 *
 * The stores are built here rather than in the composition root so their
 * lifetime rules sit in one place:
 *
 *   - the document must finish loading before the channel exists, because both
 *     `publish` and `handleState` read the loaded document;
 *   - the channel must close before the stores do, so a save still inside its
 *     debounce window is flushed while writes are still accepted;
 *   - the only way out is the injected `host.send`, which keeps this module free
 *     of `electron` and runnable in a plain Node process.
 *
 * A default document that does not validate is a startup error, not a state:
 * the store reports `LAYOUT_NO_DEFAULT` and has no document to serve, so there
 * is nothing useful to hand the shell.
 *
 * The migration runs before the channel is built
 *   A document an older build wrote is migrated once, after the store has loaded
 *   it and before anything can read it: the channel's first snapshot and its
 *   first `handleState` answer then describe the document this build actually
 *   paints, instead of a legacy tree that would be rewritten under the window.
 *
 *   The write goes through the store's `save` -- the only writer -- so the
 *   candidate is validated, unknown tabs are merged back and a version this build
 *   does not know is refused. A failed migration never fails the boot: the store
 *   keeps serving the document it loaded, and the report says which step did not
 *   land and whether a retry can finish it. What the report is not allowed to do
 *   is be silent: every failure carries a code, and `retry()` is the way back.
 *
 * The write-back joins the channel's write queue
 *   A retry runs while the window can be saving, and `store.save` is not
 *   self-serializing: it advances the revision only after the bytes land, so two
 *   saves started by two callers both pass a revision check and the one that
 *   finishes last owns the file. The retry therefore writes through
 *   `channel.enqueueWrite`, the same serial chain the renderer's saves use, and
 *   re-reads the revision once the chain reaches it. A save that landed first
 *   turns the attempt into `deferred` / `LAYOUT_MIGRATION_SUPERSEDED` instead of
 *   an erasure of the user's document. The first attempt at boot runs before the
 *   channel exists and nothing else can write then, so it writes directly.
 */

import {
  createDraftStore,
  createLayoutChannel,
  createLayoutStore,
  createNodeLayoutFs,
  draftPath,
  layoutPath,
} from "@haruyuki/core";
import type { LayoutChannel, LayoutStore } from "@haruyuki/core";
import type { Frame, LayoutDoc, LayoutErrorCode } from "@haruyuki/protocol";

import {
  migrateWorkspaceLayout,
  type MigrateRailPreferences,
  type WorkspaceLayoutMigrationResult,
} from "./workspace-layout-migration.js";

/** This shell's fixed key; the two shells never share a layout file. */
const SHELL = "desktop" as const;

/** What the composition root supplies. */
export interface LayoutWiringOptions {
  /** Electron's `userData`; the layout directory is created beneath it. */
  readonly userData: string;
  /** The bridge host. A reload replaces the session behind it, not the host. */
  readonly host: { send(frame: Frame): void };
  /** The shell's page registry; anything else is an unknown page, not an error. */
  readonly knownPageIds: ReadonlySet<string>;
  /** The shell's default document; the store never invents one. */
  readonly defaultDoc: LayoutDoc;
  /**
   * Persist the side-rail visibility a legacy document proves, before the
   * migration clears the field that carried it.
   *
   * Optional because the preferences file is a different subsystem: a shell
   * assembled without it still migrates the layout, leaves the rail field in the
   * document and reports the work as recoverable. A refusal (`false`) or a throw
   * is treated the same way -- nothing is consumed until the values are on disk.
   */
  readonly migrateRailPreferences?: MigrateRailPreferences;
  /** Diagnostic sink: codes and phases, never document or draft text. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** Which step left work undone, so a caller can tell "retry" from "give up". */
export interface LayoutMigrationFailure {
  /** A migration code or a `LayoutErrorCode` the store refused with. */
  readonly code: string;
  /** The step that did not land. */
  readonly phase: "store" | "migration" | "save" | "preferences";
  /** Whether running `retry()` can finish the work without losing anything. */
  readonly recoverable: boolean;
}

/** What the startup migration did, and the way back if it could not finish. */
export interface LayoutMigrationReport {
  /**
   * `unchanged`  nothing to do;
   * `migrated`   the document was rewritten, and every rail value was persisted;
   * `deferred`   work is still owed: the rail values are still in the document,
   *              or a newer write superseded the attempt before it could save;
   * `failed`     the store refused the write or the migration itself threw.
   */
  readonly state: "unchanged" | "migrated" | "deferred" | "failed";
  /** The rail fields removed from the document after their values landed. */
  readonly consumedRailKeys: readonly string[];
  /** Null unless `state` is `deferred` or `failed`. */
  readonly failure: LayoutMigrationFailure | null;
  /**
   * Run the migration again against the store's current document.
   *
   * Rejects after `close()`: the subsystem that would write the result is gone,
   * and a silent no-op would look like a finished migration.
   */
  retry(): Promise<LayoutMigrationReport>;
}

/** What the composition root keeps: the channel plus the lifecycle calls. */
export interface LayoutWiring {
  /** C4's only write path; the IPC handlers must call into it. */
  readonly channel: LayoutChannel;
  /** The latest migration report; retrying replaces it with a newer one. */
  readonly migration: LayoutMigrationReport;
  /** Emit the current authoritative document once the renderer is ready. */
  publish(): void;
  /** Flush the open save window, then refuse later saves. Idempotent. */
  close(): Promise<void>;
}

/** The error's `code` when it has one, for logs; never the message. */
function errorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;

    if (typeof code === "string") return code;
  }

  return "unknown";
}

/** What a migration write-back decided, and therefore what the report says. */
export type LayoutMigrationWriteOutcome =
  | { readonly kind: "saved" }
  | { readonly kind: "superseded"; readonly revision: number }
  | { readonly kind: "refused"; readonly code: LayoutErrorCode };

/** What {@link writeMigratedDoc} needs: the queue, the store and the candidate. */
export interface LayoutMigrationWriteOptions {
  /**
   * The channel whose queue the write joins.
   *
   * `null` during the boot attempt, when the channel has not been built yet and
   * no other caller can write. A retry always passes the live channel.
   */
  readonly channel: Pick<LayoutChannel, "enqueueWrite"> | null;
  /** The only writer; also the revision the check reads when the queue reaches it. */
  readonly store: LayoutStore;
  /** The migrated document; a candidate, never authoritative until the store accepts it. */
  readonly doc: LayoutDoc;
  /** The revision the store reported before the document was transformed. */
  readonly revisionBefore: number;
}

/**
 * Write the migrated document through the channel's serial write queue.
 *
 * Why the queue and not `store.save` here
 *   The store cannot serialize itself: `save` advances the revision only after
 *   the bytes land, so two saves started by different callers both pass a
 *   revision check, and the one that finishes last owns the file. A migration
 *   that saved directly could start while a renderer save was already writing --
 *   after the store's revision check had passed -- and replace the user's
 *   document with a migrated copy of the revision they had before it. Joining
 *   the queue closes both halves: this write waits for the saves already queued
 *   (and the one writing), and later saves wait for it.
 *
 * The revision is read again inside the queued task
 *   The check that matters is the one made when the write is actually reached.
 *   If a save landed in between, the candidate describes a document the user has
 *   already replaced, so it is reported as `superseded` and nothing is written.
 *   Conversely, `revisionBefore` still matching means no write succeeded since
 *   the transform read the document, so the candidate is still about the live
 *   document.
 *
 * Rejection is the caller's
 *   A closed channel refuses (the shell is going away) and a throwing
 *   `store.save` propagates: `retryMigration` rejects, and the production entry
 *   reports the attempt as aborted. Nothing here swallows a failure that the
 *   report promises to name.
 */
export async function writeMigratedDoc(
  options: LayoutMigrationWriteOptions,
): Promise<LayoutMigrationWriteOutcome> {
  const write = async (): Promise<LayoutMigrationWriteOutcome> => {
    const current = options.store.getRevision();

    if (current !== options.revisionBefore) {
      return { kind: "superseded", revision: current };
    }

    const saved = await options.store.save(options.doc);

    return saved.ok ? { kind: "saved" } : { kind: "refused", code: saved.code };
  };

  if (options.channel === null) return write();

  return options.channel.enqueueWrite(write);
}

/** @param value any value @returns whether it is a non-array record */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Return whether `value` is an object containing only nested `extras` keys or
 * empty objects (e.g. a corrupted `extras.extras...` chain).
 */
function isEmptyExtrasChain(value: unknown): boolean {
  let current: unknown = value;
  const seen = new Set<object>();

  while (isRecord(current)) {
    if (seen.has(current)) return true;
    seen.add(current);

    const keys = Object.keys(current);
    if (keys.length === 0) return true;
    if (keys.length === 1 && keys[0] === "extras") {
      current = current["extras"];
      continue;
    }

    return false;
  }

  return false;
}

/**
 * Strip any recursive empty `extras` chain under `doc.extras["workspace.agentLayouts"]`
 * before the document is served over IPC to the renderer.
 */
function sanitizeAgentLayoutExtrasOnDoc(doc: LayoutDoc): LayoutDoc | null {
  const docExtras = doc.extras;
  if (!isRecord(docExtras)) return null;

  const bundle = docExtras["workspace.agentLayouts"];
  if (!isRecord(bundle) || !("extras" in bundle)) return null;
  if (!isEmptyExtrasChain(bundle["extras"])) return null;

  const { extras: _dropped, ...cleanBundle } = bundle;

  return {
    ...doc,
    extras: {
      ...docExtras,
      "workspace.agentLayouts": cleanBundle,
    },
  };
}

/**
 * Build the layout subsystem.
 *
 * The returned promise rejects only for a fatal assembly problem (no valid
 * default document). A damaged layout file is not fatal: the store backs it up,
 * falls back to the default and reports the outcome in `getStatus()`. A
 * migration that cannot finish is not fatal either -- it is reported.
 */
export async function createLayoutWiring(options: LayoutWiringOptions): Promise<LayoutWiring> {
  const log = options.log ?? ((): void => undefined);
  const fs = createNodeLayoutFs({ log });

  const store = createLayoutStore({
    fs,
    layoutPath: layoutPath(options.userData, SHELL),
    defaultDoc: options.defaultDoc,
    knownPageIds: options.knownPageIds,
    log,
  });

  const loaded = await store.load();

  if (!loaded.ok) {
    // The channel's first `getDoc()` would throw instead; failing here names
    // the real cause at the point the shell can still report it.
    log("LAYOUT_NO_DEFAULT", { phase: "wiring", step: "load" });
    throw new Error("cannot wire the layout subsystem without a valid default document");
  }

  if (store.isWritable()) {
    const sanitized = sanitizeAgentLayoutExtrasOnDoc(store.getDoc());
    if (sanitized !== null) {
      const saved = await store.save(sanitized);
      if (saved.ok) {
        log("LAYOUT_AGENT_EXTRAS_SANITIZED", { phase: "wiring" });
      }
    }
  }

  const migrationDeps = {
    ...(options.migrateRailPreferences === undefined
      ? {}
      : { migrateRailPreferences: options.migrateRailPreferences }),
    log,
  };

  let closed = false;
  let latest: LayoutMigrationReport | null = null;
  let inFlight: Promise<LayoutMigrationReport> | null = null;
  /**
   * The channel, once it exists.
   *
   * The boot attempt runs before it is built; every later retry writes through
   * its queue, which is what keeps the migration's write and the renderer's
   * saves from interleaving.
   */
  let channelRef: LayoutChannel | null = null;

  /** The failure a deferred rail migration reports, named by why it was deferred. */
  function deferredFailure(): LayoutMigrationFailure {
    return {
      code:
        options.migrateRailPreferences === undefined
          ? "LAYOUT_MIGRATION_PREFS_UNWIRED"
          : "LAYOUT_MIGRATION_PREFS_FAILED",
      phase: "preferences",
      recoverable: true,
    };
  }

  function reportOf(
    state: LayoutMigrationReport["state"],
    consumedRailKeys: readonly string[],
    failure: LayoutMigrationFailure | null,
  ): LayoutMigrationReport {
    const report: LayoutMigrationReport = {
      state,
      consumedRailKeys: [...consumedRailKeys],
      failure,
      retry: () => retryMigration(),
    };

    latest = report;

    return report;
  }

  /**
   * One attempt: load what the store has, migrate it, write it back.
   *
   * A store that cannot write is not retried on its own: a newer version or an
   * unreadable file is the user's file to fix, and retrying a refusal would be a
   * loop pretending to make progress.
   */
  async function runMigration(): Promise<LayoutMigrationReport> {
    const status = store.getStatus();

    if (!store.isWritable()) {
      return reportOf("deferred", [], {
        code:
          status.outcome === "unsupported-version"
            ? "LAYOUT_UNSUPPORTED_VERSION"
            : "LAYOUT_IO_ERROR",
        phase: "store",
        recoverable: false,
      });
    }

    // A retry runs while a window can be saving. The store's revision is the
    // only counter that says so: it is read before the document is transformed
    // and checked again before the result replaces what is on disk.
    const revisionBefore = store.getRevision();

    let result: WorkspaceLayoutMigrationResult;

    try {
      result = await migrateWorkspaceLayout(store.getDoc(), migrationDeps);
    } catch (error) {
      // A bug here must not take the window with it, and it must not be quiet:
      // the store keeps serving the document it loaded and the report names it.
      log("LAYOUT_MIGRATION_THREW", { reason: errorCode(error) });

      return reportOf("failed", [], {
        code: "LAYOUT_MIGRATION_THREW",
        phase: "migration",
        recoverable: false,
      });
    }

    if (!result.changed) {
      return result.recoverable
        ? reportOf("deferred", [], deferredFailure())
        : reportOf("unchanged", [], null);
    }

    // The renderer may have written while the migration was transforming the
    // document it read. The write goes through the channel's queue and
    // re-checks the revision there, so a save queued or still writing when the
    // attempt started lands first and the candidate is reported as superseded
    // instead of erasing it -- including the rail field this run was about to
    // clear. Nothing is consumed: the document on disk stays the user's, the
    // report says another attempt can finish the work, and `retry()` stays
    // available.
    const write = await writeMigratedDoc({
      channel: channelRef,
      store,
      doc: result.doc,
      revisionBefore,
    });

    if (write.kind === "superseded") {
      log("LAYOUT_MIGRATION_SUPERSEDED", { phase: "save" });

      return reportOf("deferred", [], {
        code: "LAYOUT_MIGRATION_SUPERSEDED",
        phase: "save",
        recoverable: true,
      });
    }

    if (write.kind === "refused") {
      log("LAYOUT_MIGRATION_SAVE_REFUSED", { code: write.code });

      return reportOf("failed", result.consumedRailKeys, {
        code: write.code,
        phase: "save",
        // An I/O failure is worth another attempt once the file is writable
        // again; a refusal on content would repeat verbatim, so it is reported
        // without the promise of a retry that cannot work.
        recoverable: write.code === "LAYOUT_IO_ERROR",
      });
    }

    log("LAYOUT_MIGRATION_SAVED", { consumedRailKeys: result.consumedRailKeys.length });

    return result.recoverable
      ? reportOf("deferred", result.consumedRailKeys, deferredFailure())
      : reportOf("migrated", result.consumedRailKeys, null);
  }

  /**
   * The way back, coalesced: two callers asking at once get one attempt, so a
   * retry never races the first one into a second write.
   */
  async function retryMigration(): Promise<LayoutMigrationReport> {
    if (closed) throw new Error("the layout migration cannot retry after close");

    if (inFlight !== null) return inFlight;

    const attempt = runMigration();

    inFlight = attempt;

    try {
      return await attempt;
    } finally {
      if (inFlight === attempt) inFlight = null;
    }
  }

  // The first attempt, before anything can read the document.
  await retryMigration();

  const draftStore = createDraftStore({
    fs,
    draftsPath: draftPath(options.userData, SHELL),
    log,
  });

  // The draft store's public surface has no eager `load`: it reads its file on
  // the first draft operation so a session that never types does not pay for
  // it. Settling the serial queue still leaves wiring in a known state.
  await draftStore.flush();

  const channel = createLayoutChannel({
    store,
    draftStore,
    send: (frame) => options.host.send(frame),
    log,
  });

  // From here on every retry joins this channel's write queue.
  channelRef = channel;

  return {
    channel,
    get migration(): LayoutMigrationReport {
      if (latest === null) throw new Error("the layout migration produced no report");

      return latest;
    },
    publish() {
      // A snapshot after teardown would be a frame nobody can apply; silence is
      // safer than sending one from a closed subsystem.
      if (closed) return;

      channel.publish();
    },
    async close() {
      if (closed) return;

      closed = true;

      try {
        // The channel owns the save window; closing it first flushes a pending
        // save through stores that are still open.
        await channel.close();
      } finally {
        await store.close();
        await draftStore.close();
      }
    },
  };
}
