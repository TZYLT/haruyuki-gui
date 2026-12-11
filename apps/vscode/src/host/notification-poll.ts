/**
 * The background reading that makes the schedule and dream notices independent
 * of the pages.
 *
 * ## Why this exists
 *
 * The schedule page reads its listing on demand and the dream page reads its
 * status on demand, so before this module a run that failed or a dream that
 * finished was only ever noticed by a reader who happened to open the page. The
 * requirement is the opposite: a failed scheduled run and a background dream
 * completion are news whether or not a page is in front.
 *
 * So this module polls. Two readings, one interval, and one rule: a reading is
 * handed to the notification half only when it has changed since the previous
 * one, so a quiet engine produces no traffic beyond the read itself and no
 * notice is raised for a run that was already reported.
 *
 * ## Why a first reading cannot announce history
 *
 * A poller's first reading is a whole listing, and a task that failed three days
 * ago is still in it. Announcing that on startup would be a notice about
 * something the reader has long since dealt with. The schedule half therefore
 * carries a lower bound: a failing run whose recorded instant is older than
 * {@link DEFAULT_SCHEDULE_FLOOR_MS} is not offered at all. Ten minutes is two
 * orders of magnitude longer than the interval, so a run that happens while the
 * window is up is never filtered out, and a run from before it is never
 * announced.
 *
 * The identity a task is announced under is still the schedule source's own
 * (`task id`, run stamp, outcome); the floor only decides what reaches it. Two
 * layers because they answer different questions: the source answers "is this
 * news since I last looked", the floor answers "was this ever news to this
 * window at all".
 *
 * ## Why dream completion keeps its visibility rule
 *
 * A completion the reader is looking at is recorded and not announced, and that
 * rule lives in the wiring. This module only reports whether the page is on
 * screen; handing that flag through unchanged is what keeps a background poll
 * from popping a message over a page the reader has open.
 *
 * ## What a failed read does
 *
 * Nothing. The cycle is skipped, the previous reading is kept, and the next
 * interval tries again: an engine that is starting, restarting or briefly
 * unavailable must not turn the poller off, and must not make it announce a
 * stale reading as if it were new.
 *
 * ## What this module does not own
 *
 * The notices, the merge window, the mute switch and the source identities are
 * all `./notification-wiring.ts`'s. Nothing here reads the editor, decides what
 * a notice says or keeps a connection: the two reads and the two feeds are
 * injected, which is what lets this file be tested with a clock and two
 * functions.
 */

import type { ScheduleTaskView } from "@haruyuki/core";
import type { DreamStatusView } from "@haruyuki/ui";

/** How often the two readings are taken. */
export const DEFAULT_POLL_INTERVAL_MS = 60_000;

/**
 * How old a failing run may be and still be announced.
 *
 * Far longer than the interval, so a run that lands while the window is up is
 * never filtered; short enough that a listing read at startup does not announce
 * a failure from before the session began.
 */
export const DEFAULT_SCHEDULE_FLOOR_MS = 10 * 60_000;

/** The pair a dream reading belongs to. */
export interface PollDreamScope {
  readonly agentId: string | null;
  readonly conversationId: string | null;
}

/** What one poll needs: two readings in, two feeds out. */
export interface NotificationPollDeps {
  /** Read the schedule listing, or `null`/a rejection when it cannot be read. */
  readonly readSchedule: () => Promise<readonly ScheduleTaskView[] | null>;
  /** Read the dream status, or `null`/a rejection when it cannot be read. */
  readonly readDream: () => Promise<DreamStatusView | null>;
  /** The pair the dream reading belongs to, or `null` before the window has one. */
  readonly dreamScope: () => PollDreamScope | null;
  /** Whether the dream page for that pair is on screen right now. */
  readonly dreamVisible: () => boolean;
  /** Feed one changed schedule reading. */
  readonly observeSchedule: (tasks: readonly ScheduleTaskView[]) => void;
  /** Feed one changed dream reading, with whether the reader is looking at it. */
  readonly observeDream: (
    status: DreamStatusView | null,
    scope: PollDreamScope,
    visible: boolean,
  ) => void;
  /** The clock the floor is measured against. Defaults to `Date.now`. */
  readonly now?: () => number;
  /** Override of {@link DEFAULT_POLL_INTERVAL_MS}. */
  readonly intervalMs?: number;
  /** Override of {@link DEFAULT_SCHEDULE_FLOOR_MS}. */
  readonly scheduleFloorMs?: number;
  /** Timer seam; defaults to `setInterval` with the handle unreferenced. */
  readonly timer?: PollTimer;
  /** Diagnostic sink: codes only, never a task body or a run's text. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/**
 * The timer this module needs, injected so a test can advance it by hand.
 *
 * `every` returns the cancellation, so the module never touches a handle type
 * and a fake has nothing to imitate.
 */
export interface PollTimer {
  /** Run `run` every `intervalMs`, and return the stop. */
  every(intervalMs: number, run: () => void): () => void;
}

/** The handle the activation keeps. */
export interface NotificationPoll {
  /** Take the first reading, then keep taking it on the interval. */
  start(): void;
  /** Stop taking readings. Idempotent, and safe before `start`. */
  stop(): void;
  /**
   * Take one reading now.
   *
   * Exposed for a caller that wants to test what the next tick would do without
   * owning a timer; `start` is the production entry.
   */
  pollOnce(): Promise<void>;
}

/** The handle a real `node` process gets: an unreferenced interval. */
const NODE_TIMER: PollTimer = {
  every(intervalMs, run) {
    const handle = setInterval(run, intervalMs);

    // A background reading must never be the reason a host stays alive.
    handle.unref?.();

    return () => {
      clearInterval(handle);
    };
  },
};

/**
 * Whether a task's recording failing run is recent enough to announce.
 *
 * The stamp is the same one the schedule source identifies a run by, so the two
 * halves cannot disagree about which run a task's failure belongs to. A task
 * whose failure carries no readable instant is not announced: "we cannot prove
 * this is new" is answered by staying quiet, which is the wrong trade only for
 * a failure the engine could not date.
 *
 * @param task one task from the listing
 * @param now the clock
 * @param floorMs how old a run may be
 * @returns whether this task's failing run is inside the floor
 */
export function failingRunIsRecent(task: ScheduleTaskView, now: number, floorMs: number): boolean {
  const outcome = task.lastOutcome ?? task.lastRunOutcome;

  if (outcome !== "failed" && outcome !== "skipped") return false;

  const stamp = task.lastRunAt ?? task.lastFiredAt ?? task.lastMissedAt;

  if (stamp === null) return false;

  const at = Date.parse(stamp);

  if (!Number.isFinite(at)) return false;

  return now - at <= floorMs;
}

/**
 * The identity a reading is compared under.
 *
 * Only the facts a notice is raised for, so a listing whose unrelated columns
 * moved (a `fire_count`, a `next_run_at` projection) is not mistaken for news.
 *
 * @param tasks one reading
 * @returns a stable string that changes exactly when a notice could be raised
 */
function scheduleSignature(tasks: readonly ScheduleTaskView[]): string {
  return tasks
    .map(
      (task) =>
        `${task.id}\u0000${task.lastOutcome ?? ""}\u0000${task.lastRunOutcome ?? ""}\u0000${
          task.lastRunAt ?? task.lastFiredAt ?? task.lastMissedAt ?? ""
        }`,
    )
    .join("\u0001");
}

/** @returns a stable string that changes when a completion could be raised */
function dreamSignature(status: DreamStatusView | null): string {
  if (status === null) return "";

  const lastRun = status.lastRun;

  return `${lastRun?.runId ?? ""}\u0000${lastRun?.status ?? ""}\u0000${
    lastRun?.endedAt ?? ""
  }\u0000${status.running?.startedAt ?? ""}`;
}

/**
 * Build the poller.
 *
 * @param deps the two readings, the two feeds and the timing
 * @returns the handle whose `start` begins the readings
 */
export function createNotificationPoll(deps: NotificationPollDeps): NotificationPoll {
  const now = deps.now ?? Date.now;
  const intervalMs = deps.intervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const floorMs = deps.scheduleFloorMs ?? DEFAULT_SCHEDULE_FLOOR_MS;
  const timer = deps.timer ?? NODE_TIMER;
  const log = deps.log ?? ((): void => undefined);

  /** The last signature each reading was fed under, or `null` before one was. */
  let lastSchedule: string | null = null;
  let lastDream: string | null = null;

  /** Set while a cycle runs, so a slow read never overlaps the next tick. */
  let reading = false;
  let stopped = false;
  let cancel: (() => void) | null = null;

  /**
   * Take one reading of each half and feed whatever changed.
   *
   * A failed read is answered by skipping that half for this cycle and keeping
   * its previous signature, so the next tick compares against the last reading
   * that actually landed.
   */
  async function pollOnce(): Promise<void> {
    if (reading || stopped) return;

    reading = true;

    try {
      await pollScheduleOnce();
    } finally {
      try {
        await pollDreamOnce();
      } finally {
        reading = false;
      }
    }
  }

  /** One schedule reading, filtered by the floor and fed only when it changed. */
  async function pollScheduleOnce(): Promise<void> {
    let tasks: readonly ScheduleTaskView[] | null;

    try {
      tasks = await deps.readSchedule();
    } catch (error) {
      log("NOTIFICATION_POLL_SCHEDULE_FAILED", {
        name: error instanceof Error ? error.name : "unknown",
      });

      return;
    }

    if (tasks === null) return;

    // The floor decides what may be announced at all; the source then decides
    // what is new. Applying the floor first means the first reading of a long
    // listing announces nothing it should not have.
    const at = now();
    const recent = tasks.filter((task) => failingRunIsRecent(task, at, floorMs));
    const signature = scheduleSignature(recent);

    if (signature === lastSchedule) return;

    lastSchedule = signature;
    deps.observeSchedule(recent);
  }

  /** One dream reading, fed only when it changed, with its visibility passed on. */
  async function pollDreamOnce(): Promise<void> {
    if (stopped) return;

    const scope = deps.dreamScope();

    if (scope === null) return;

    let status: DreamStatusView | null;

    try {
      status = await deps.readDream();
    } catch (error) {
      log("NOTIFICATION_POLL_DREAM_FAILED", {
        name: error instanceof Error ? error.name : "unknown",
      });

      return;
    }

    const signature = dreamSignature(status);

    if (signature === lastDream) return;

    lastDream = signature;
    deps.observeDream(status, scope, deps.dreamVisible());
  }

  return {
    start(): void {
      if (stopped || cancel !== null) return;

      // The first reading is taken now rather than one interval later: a run
      // that lands while the window is opening is exactly the case the
      // background source exists for.
      void pollOnce();

      cancel = timer.every(intervalMs, () => {
        void pollOnce();
      });
    },

    stop(): void {
      if (stopped) return;

      stopped = true;

      const stop = cancel;
      cancel = null;

      try {
        stop?.();
      } catch (error) {
        log("NOTIFICATION_POLL_STOP_FAILED", {
          name: error instanceof Error ? error.name : "unknown",
        });
      }
    },

    pollOnce,
  };
}
