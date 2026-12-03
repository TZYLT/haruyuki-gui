/**
 * The production entry for a layout migration that could not finish at boot.
 *
 * Why this exists
 *   `createLayoutWiring` reports a migration it could not complete and offers
 *   `retry()` on the report, but it never calls it. Without a caller,
 *   "recoverable" meant "recovered never": the shell kept serving the document
 *   it loaded, the user's next launch was the only retry, and one boot log line
 *   was the whole trace -- while a save the user made in this session could be
 *   refused by a store that had been left read-only.
 *
 * When it runs
 *   Once, from the composition root after the first window is ready, after a
 *   single short backoff -- never a poll. The delay lets the renderer's first
 *   layout read, and any save queued behind it, settle, so the migration reads
 *   the document the user has now. It is not what makes the write safe: that is
 *   the channel's write queue, which the write-back joins.
 *
 * What it refuses to do
 *   It does not retry `unchanged` or `migrated`, and it does not retry a failure
 *   the report itself marks unrecoverable (a document from a newer build, a file
 *   core could not read): a second attempt would repeat the same refusal. A
 *   retry that fails again is logged once and dropped -- there is no second
 *   timer, and the report keeps its own `retry()` entry for whoever looks next.
 *
 * Why it flushes the channel first, and publishes last
 *   The retry writes the layout file, and the channel owns the renderer's only
 *   write path. Draining the channel's save window first means the migration
 *   reads the user's newest document instead of one still sitting in the
 *   debounce. The write-back then joins that same channel's serial write queue
 *   and re-reads the revision when the queue reaches it, so a save that is
 *   already queued or writing when the attempt starts lands first and the
 *   attempt is reported as `LAYOUT_MIGRATION_SUPERSEDED` instead of erasing it
 *   (see `writeMigratedDoc` in `wiring.ts`). The store's revision check on its
 *   own could not do that: it runs before the write, and a save already in
 *   flight when it read the revision is invisible to it.
 *
 *   On success the window is still holding the revision it read at boot, so the
 *   migrated document is published back through the same channel: an open window
 *   then saves against the revision that is actually on disk instead of being
 *   refused as stale once. Delivery is not durability here either -- a frame that
 *   cannot be sent is logged and the migration still counts as settled.
 */

import type { LayoutMigrationReport } from "./wiring.js";

/** The log sink shape the shell uses for migration codes. */
export type MigrationRetryLog = (code: string, detail?: Record<string, unknown>) => void;

/**
 * What the entry needs from the layout subsystem.
 *
 * Structural rather than `LayoutWiring`, so the timeline can be driven by a fake
 * report: the assembly and the timing are this module's claims, not the store.
 */
export interface LayoutMigrationRetryHost {
  /** The report the boot migration left; its `retry()` is the way back. */
  readonly migration: LayoutMigrationReport;
  /** The renderer's only write path; flushed before the retry runs. */
  readonly channel: {
    flush(): Promise<void>;
    /** Emit the authoritative document once the retry has finished it. */
    publish(): void;
  };
}

/** What the run did, so the caller can log it or a test can assert on it. */
export type LayoutMigrationRetryOutcome =
  "not-needed" | "not-recoverable" | "settled" | "incomplete" | "aborted";

/** Timer injection, the same seam the layout channel exposes for its save window. */
export interface LayoutMigrationRetryScheduler {
  setTimeout(callback: () => void, ms: number): unknown;
}

/** How the entry is configured; every field has a production default. */
export interface LayoutMigrationRetryOptions {
  readonly log?: MigrationRetryLog;
  /** How long the single backoff waits. */
  readonly delayMs?: number;
  /** Timer injection for tests; the host's by default. */
  readonly scheduler?: LayoutMigrationRetryScheduler;
}

/**
 * How long the one backoff waits.
 *
 * Long enough for the window's boot to finish painting and for the channel's
 * 800 ms save window to settle, short enough that a user who hits the failure
 * sees the result in the same session.
 */
export const LAYOUT_MIGRATION_RETRY_DELAY_MS = 2_000;

/** The host's timers, wrapped so the injection point has a concrete shape. */
const hostScheduler: LayoutMigrationRetryScheduler = {
  setTimeout(callback, ms) {
    return setTimeout(callback, ms);
  },
};

/** The error's `code` when it has one, for logs; never the message. */
function errorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;

    if (typeof code === "string") return code;
  }

  return "unknown";
}

/**
 * Run the single retry the boot migration left owed, or say why none runs.
 *
 * Never rejects: a retry that throws (the shell is closing) is reported as
 * `aborted`, because this runs from the composition root where an unhandled
 * rejection would be a failure of the boot rather than of the retry.
 *
 * @param layout the assembled layout subsystem, or null when it failed to build
 * @param options log sink, backoff and timers
 * @returns what the run did; resolves after the attempt, so a test can await it
 */
export async function retryDeferredLayoutMigration(
  layout: LayoutMigrationRetryHost | null,
  options: LayoutMigrationRetryOptions = {},
): Promise<LayoutMigrationRetryOutcome> {
  const log = options.log ?? ((): void => undefined);

  // A subsystem that could not be assembled has no report to read, and the
  // assembly failure was already logged where it happened.
  if (layout === null) return "not-needed";

  const report = layout.migration;

  if (report.state === "unchanged" || report.state === "migrated") return "not-needed";

  const failure = report.failure;

  // `deferred` normally carries recoverable work, but the store also reports an
  // unreadable file or a newer version that way: `isWritable()` is false and no
  // attempt can change that. Naming it once is the difference between "nothing
  // to do" and "silently swallowed".
  if (failure !== null && !failure.recoverable) {
    log("LAYOUT_MIGRATION_RETRY_SKIPPED", { state: report.state, code: failure.code });

    return "not-recoverable";
  }

  const scheduler = options.scheduler ?? hostScheduler;
  const delayMs = options.delayMs ?? LAYOUT_MIGRATION_RETRY_DELAY_MS;

  await new Promise<void>((resolve) => {
    scheduler.setTimeout(resolve, delayMs);
  });

  return attempt(layout, log);
}

/** One attempt: settle the window's writes, then retry, then report what happened. */
async function attempt(
  host: LayoutMigrationRetryHost,
  log: MigrationRetryLog,
): Promise<LayoutMigrationRetryOutcome> {
  try {
    // The channel may still be holding the user's newest document in its save
    // window. Landing it first is what makes the migration start from what the
    // user has now rather than from what the window painted at boot.
    await host.channel.flush();

    const report = await host.migration.retry();

    if (report.state === "migrated" || report.state === "unchanged") {
      // The open window is still holding the revision it read at boot. Pushing
      // the document that is now authoritative keeps its next save from being
      // refused as stale; delivery failing does not undo the file write.
      try {
        host.channel.publish();
      } catch (error) {
        log("LAYOUT_MIGRATION_RETRY_PUBLISH_FAILED", { reason: errorCode(error) });
      }

      log("LAYOUT_MIGRATION_RETRY_SETTLED", {
        state: report.state,
        consumedRailKeys: report.consumedRailKeys.length,
      });

      return "settled";
    }

    // One attempt, one line: work remains, the report names why, and the entry
    // does not arm itself again.
    log("LAYOUT_MIGRATION_RETRY_INCOMPLETE", {
      state: report.state,
      code: report.failure?.code ?? "none",
    });

    return "incomplete";
  } catch (error) {
    // Closing the shell while the backoff is pending is the expected way here:
    // the report refuses after `close()`, and the window is already going away.
    log("LAYOUT_MIGRATION_RETRY_ABORTED", { reason: errorCode(error) });

    return "aborted";
  }
}
