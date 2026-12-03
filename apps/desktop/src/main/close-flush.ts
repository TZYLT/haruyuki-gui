/**
 * The shutdown barrier: the on-disk stores have to drain before the process exits.
 *
 * Why this module exists
 *   Closing the window destroys the renderer, and the draft the reader typed in
 *   the last half second is still inside the page's debounce. The page submits it
 *   over the existing draft channel on the way out, but the main process reaches
 *   `will-quit` before that write is necessarily in the store: the composition
 *   root closed the layout wiring with `void`, so `app.quit()` could run while the
 *   draft store still had the write queued. The preference store was awaited but
 *   had no deadline, so the opposite failure -- a store that never answers --
 *   held the quit open forever. This module is both halves: the await the layout
 *   wiring was missing, and the bound that keeps a stuck filesystem from becoming
 *   a window that will not close.
 *
 * Why the two close in a known order
 *   The layout channel owns the draft store, so it closes before the preference
 *   store. That is the order the composition root used to express by starting both
 *   and awaiting one; sequencing them here also makes "closed" mean the same thing
 *   in a test as it does in the shell.
 *
 * Why it yields one turn first
 *   The page's `pagehide` handler submitted the last draft synchronously, but the
 *   message reaches this process as a task. Closing the stores before that task
 *   runs would drain a queue the write is not in yet, and the process would leave
 *   with it. One event-loop turn is the cheapest wait that lets an already-sent
 *   message be handled. It is not a general IPC barrier.
 *
 * What is not covered
 *   A write that never reaches this process is outside the guarantee: a renderer
 *   killed by the operating system or a forced termination can drop the sentence
 *   before any handler runs. So is a store that ignores its own `close()`: the
 *   deadline ends the wait and the process quits with whatever landed. Both are
 *   recoverable states -- the draft file and the layout file are validated on the
 *   next launch -- not silently accepted ones.
 *
 * Why the outcome is recorded here rather than by the caller
 *   The composition root has one statement of room left, and the quit path cannot
 *   act on the outcome anyway: it has already flushed the file logger and holds no
 *   reference to it, so the value would be dropped as soon as it was produced. A
 *   timeout or a rejected close would then leave no trace at all -- the draft that
 *   did not land would look exactly like one that was never typed. So the barrier
 *   records its own answer, once, before it returns: the default sink writes one
 *   JSONL line on stderr (the same fallback the logger uses when its file cannot
 *   be written), and a host or a test can inject `log` to receive the record
 *   instead. Logging is best-effort and never changes the outcome or throws.
 */

import { formatRecord } from "./log.js";

/** How long the shutdown may spend waiting for the stores, in milliseconds. */
export const CLOSE_FLUSH_TIMEOUT_MS = 2_000;

/**
 * The one event the barrier records.
 *
 * A code rather than a sentence: the log is read by tools, and the detail below
 * carries the two facts a reader needs -- whether the wait ended on the deadline
 * and which subsystem refused to close.
 */
export const CLOSE_FLUSH_LOG_EVENT = "shell.close-flush";

/** One record describing how the shutdown wait ended. */
export interface CloseFlushRecord {
  /** Stable event name; always {@link CLOSE_FLUSH_LOG_EVENT}. */
  readonly event: typeof CLOSE_FLUSH_LOG_EVENT;
  /** `info` when everything settled cleanly, `warn` for a timeout or a failure. */
  readonly level: "info" | "warn";
  /** Whether every close returned before the deadline. */
  readonly settled: boolean;
  /** Whether the deadline, rather than the work, ended the wait. */
  readonly timedOut: boolean;
  /** The closes that rejected, by subsystem. */
  readonly failed: readonly ("layout" | "prefs")[];
  /** The deadline that was in force, for reading the record. */
  readonly timeoutMs: number;
}

/**
 * Where the barrier's one record goes.
 *
 * Injected so a test can read the record, and so a future composition root that
 * still holds a logger can route it into the shell's file instead of stderr.
 */
export type CloseFlushLog = (record: CloseFlushRecord) => void;

/**
 * What each subsystem has to expose to be closed here.
 *
 * Structural rather than the wiring types, so a test can drive the timeline with
 * two fakes: the ordering and the deadline are this module's claims, not the
 * stores'.
 */
export interface CloseFlushTarget {
  close(): Promise<void>;
}

/** The subsystems whose pending writes have to land before the process exits. */
export interface CloseFlushHost {
  /** The layout wiring: it flushes the channel and the draft store it owns. */
  readonly layout: CloseFlushTarget | null;
  /** The preference store; independent state, closed after the layout. */
  readonly prefs: CloseFlushTarget | null;
}

/** Options of {@link settleCloseFlush}; every field has a production default. */
export interface CloseFlushOptions {
  /** How long the whole sequence may take, in milliseconds. */
  readonly timeoutMs?: number;
  /**
   * Where the outcome record goes; defaults to one JSONL line on stderr.
   *
   * Injected by a test that wants to read the outcome, or by a host that still
   * holds a logger after the file was flushed.
   */
  readonly log?: CloseFlushLog;
}

/** What the wait did, so a caller can log it once or a test can assert on it. */
export interface CloseFlushOutcome {
  /** Whether every close returned before the deadline. */
  readonly settled: boolean;
  /**
   * The closes that rejected, by subsystem.
   *
   * A rejection is reported rather than thrown: a failed store must not stop the
   * other one from draining, and nothing on the quit path can act on a throw.
   */
  readonly failed: readonly ("layout" | "prefs")[];
}

/** One close to run, named so a failure can be attributed. */
interface CloseStep {
  readonly name: "layout" | "prefs";
  readonly target: CloseFlushTarget;
}

/**
 * Write one record as JSONL on stderr.
 *
 * The file logger was flushed before this barrier runs and the composition root
 * no longer holds it, so stderr is the one sink still reachable from here. The
 * record is formatted with the logger's own serialiser, so a reader that parses
 * `shell-<date>.jsonl` can parse this line too if it was captured.
 *
 * @param record the outcome to write
 */
function writeCloseFlushRecord(record: CloseFlushRecord): void {
  const line = formatRecord({
    time: new Date().toISOString(),
    level: record.level,
    event: record.event,
    detail: {
      settled: record.settled,
      timedOut: record.timedOut,
      failed: record.failed,
      timeoutMs: record.timeoutMs,
    },
  });

  try {
    process.stderr.write(`${line}\n`);
  } catch {
    // Nothing on the quit path can act on a failed write, and a throw here would
    // turn a closing window into a crash report about logging.
  }
}

/**
 * Wait for the stores to close, with a deadline the quit cannot outlive.
 *
 * @param host the subsystems to close; a missing one is skipped
 * @param options the deadline, defaulting to {@link CLOSE_FLUSH_TIMEOUT_MS}
 * @returns what settled and what failed; never rejects
 */
export async function settleCloseFlush(
  host: CloseFlushHost,
  options: CloseFlushOptions = {},
): Promise<CloseFlushOutcome> {
  const timeoutMs = options.timeoutMs ?? CLOSE_FLUSH_TIMEOUT_MS;

  const steps: readonly CloseStep[] = [
    ...(host.layout === null ? [] : [{ name: "layout" as const, target: host.layout }]),
    ...(host.prefs === null ? [] : [{ name: "prefs" as const, target: host.prefs }]),
  ];

  const failed: Array<"layout" | "prefs"> = [];
  let expired = false;
  let deadlineTimer: ReturnType<typeof setTimeout> | null = null;

  const deadline = new Promise<void>((resolve) => {
    deadlineTimer = setTimeout(() => {
      expired = true;
      resolve();
    }, timeoutMs);
  });

  const work = (async (): Promise<void> => {
    // The page's last draft may already be a task waiting in this process; one
    // turn is what lets it reach the store before the store is drained.
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });

    for (const step of steps) {
      if (expired) return;

      try {
        await step.target.close();
      } catch {
        failed.push(step.name);
      }
    }
  })();

  await Promise.race([work, deadline]);

  if (deadlineTimer !== null) clearTimeout(deadlineTimer);

  // Every step catches its own rejection, so nothing is owed to `work` here even
  // when the deadline won: the loop sees `expired` and stops before the next step.
  const outcome: CloseFlushOutcome = { settled: !expired, failed };
  const record: CloseFlushRecord = {
    event: CLOSE_FLUSH_LOG_EVENT,
    level: outcome.settled && failed.length === 0 ? "info" : "warn",
    settled: outcome.settled,
    timedOut: expired,
    failed,
    timeoutMs,
  };

  try {
    (options.log ?? writeCloseFlushRecord)(record);
  } catch {
    // A sink is an observer: a throwing one must not change what the quit does.
  }

  return outcome;
}
