/**
 * The background poller: two readings, one interval, and the rules that keep a
 * poll from announcing history or announcing the same thing twice.
 *
 * The clock, the timer and both reads are injected, so every case here is
 * deterministic: nothing sleeps and nothing waits for a real interval. The
 * assertions are on what reached the two feeds, which is the whole contract of
 * this module.
 */

import { describe, expect, it } from "vitest";

import type { ScheduleTaskView } from "@haruyuki/core";
import type { DreamStatusView } from "@haruyuki/ui";

import {
  createNotificationPoll,
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_SCHEDULE_FLOOR_MS,
  failingRunIsRecent,
  type NotificationPollDeps,
  type PollDreamScope,
  type PollTimer,
} from "../notification-poll.js";

/** A fixed instant every case measures against. */
const NOW = Date.parse("2026-03-04T05:06:07.000Z");

/** @param ms an offset from {@link NOW} @returns that instant as an ISO string */
function stampAt(ms: number): string {
  return new Date(NOW + ms).toISOString();
}

/** One schedule task; only the fields the poller reads are meaningful. */
function task(overrides: Partial<ScheduleTaskView> = {}): ScheduleTaskView {
  return {
    id: "task-1",
    agentId: "agent-1",
    conversationId: "conv-1",
    name: "Nightly summary",
    description: "",
    cron: "0 3 * * *",
    timezone: "UTC",
    recurring: true,
    prompt: "summarize",
    status: "active",
    createdAt: stampAt(-86_400_000),
    expiresAt: null,
    lastFiredAt: null,
    fireCount: 1,
    cancelReason: null,
    jitterOffsetMs: 0,
    lastRunAt: stampAt(-60_000),
    lastRunOutcome: "failed",
    lastRunReason: null,
    lastRunError: "the run failed",
    lastMissedAt: null,
    missedCount: 0,
    failedCount: 1,
    scheduledFor: null,
    firedAt: null,
    missedAt: null,
    type: null,
    payload: null,
    target: null,
    permission: null,
    catchUp: null,
    timeoutMinutes: null,
    ...overrides,
  } as ScheduleTaskView;
}

/** One dream status reading with a completed newest run. */
function dreamStatus(overrides: Partial<DreamStatusView> = {}): DreamStatusView {
  return {
    enabled: true,
    running: null,
    nextEligibleAt: null,
    lastRun: {
      runId: "run-1",
      status: "completed",
      triggerSource: "idle",
      startedAt: NOW - 120_000,
      endedAt: NOW - 60_000,
    },
    ...overrides,
  };
}

/** The dream scope every case reports for. */
const DREAM_SCOPE: PollDreamScope = { agentId: "agent-1", conversationId: "conv-1" };

/** One observed schedule feed. */
interface ScheduleFeed {
  readonly tasks: readonly ScheduleTaskView[];
}

/** One observed dream feed. */
interface DreamFeed {
  readonly status: DreamStatusView | null;
  readonly scope: PollDreamScope;
  readonly visible: boolean;
}

/** What one case recorded. */
interface Harness {
  readonly deps: NotificationPollDeps;
  readonly scheduleFeeds: ScheduleFeed[];
  readonly dreamFeeds: DreamFeed[];
  readonly logs: string[];
  /** Advance the injected clock. */
  setNow(at: number): void;
  /** Fire every pending interval once. */
  tick(): void;
  /** Stop every interval the poller registered. */
  cancelAll(): void;
}

/**
 * Build a poller over recording feeds and a hand-cranked timer.
 *
 * @param options the readings, the floor and whether a read rejects
 * @returns the deps and what the feeds recorded
 */
function harness(
  options: {
    readonly schedule?: () => Promise<readonly ScheduleTaskView[] | null>;
    readonly dream?: () => Promise<DreamStatusView | null>;
    readonly scope?: () => PollDreamScope | null;
    readonly visible?: () => boolean;
    readonly intervalMs?: number;
    readonly floorMs?: number;
  } = {},
): Harness {
  const scheduleFeeds: ScheduleFeed[] = [];
  const dreamFeeds: DreamFeed[] = [];
  const logs: string[] = [];
  const timers: { run: () => void; cancelled: boolean }[] = [];
  let clock = NOW;

  const timer: PollTimer = {
    every(_intervalMs, run) {
      const entry = { run, cancelled: false };

      timers.push(entry);

      return () => {
        entry.cancelled = true;
      };
    },
  };

  const deps: NotificationPollDeps = {
    readSchedule: options.schedule ?? (async () => [task()]),
    readDream: options.dream ?? (async () => dreamStatus()),
    dreamScope: options.scope ?? (() => DREAM_SCOPE),
    dreamVisible: options.visible ?? (() => false),
    observeSchedule: (tasks) => {
      scheduleFeeds.push({ tasks });
    },
    observeDream: (status, scope, visible) => {
      dreamFeeds.push({ status, scope, visible });
    },
    now: () => clock,
    timer,
    log: (code) => {
      logs.push(code);
    },
    ...(options.intervalMs === undefined ? {} : { intervalMs: options.intervalMs }),
    ...(options.floorMs === undefined ? {} : { scheduleFloorMs: options.floorMs }),
  };

  return {
    deps,
    scheduleFeeds,
    dreamFeeds,
    logs,
    setNow(at: number): void {
      clock = at;
    },
    tick(): void {
      for (const entry of timers) {
        if (!entry.cancelled) entry.run();
      }
    },
    cancelAll(): void {
      for (const entry of timers) entry.cancelled = true;
    },
  };
}

/** Let the poller's own promise chain settle. */
async function settle(): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) await Promise.resolve();
}

describe("failingRunIsRecent", () => {
  it("accepts a failing run inside the floor and refuses one outside it", () => {
    const floor = DEFAULT_SCHEDULE_FLOOR_MS;

    expect(failingRunIsRecent(task({ lastRunAt: stampAt(-60_000) }), NOW, floor)).toBe(true);
    expect(failingRunIsRecent(task({ lastRunAt: stampAt(-floor - 1) }), NOW, floor)).toBe(false);
  });

  it("ignores a run that did not fail or skip", () => {
    const floor = DEFAULT_SCHEDULE_FLOOR_MS;

    expect(failingRunIsRecent(task({ lastOutcome: "success" }), NOW, floor)).toBe(false);
    expect(failingRunIsRecent(task({ lastOutcome: "skipped" }), NOW, floor)).toBe(true);
  });

  it("refuses a failure it cannot date", () => {
    // "We cannot prove this is new" is answered by staying quiet.
    const floor = DEFAULT_SCHEDULE_FLOOR_MS;

    expect(
      failingRunIsRecent(
        task({ lastRunAt: null, lastFiredAt: null, lastMissedAt: null }),
        NOW,
        floor,
      ),
    ).toBe(false);
    expect(failingRunIsRecent(task({ lastRunAt: "not a date" }), NOW, floor)).toBe(false);
  });
});

describe("the background poll", () => {
  it("does not announce a failure that predates the floor on its first reading", async () => {
    // The window opens on a listing that still carries yesterday's failure; that
    // failure is not news to this session.
    const run = harness({
      schedule: async () => [task({ lastRunAt: stampAt(-86_400_000) })],
    });
    const poll = createNotificationPoll(run.deps);

    await poll.pollOnce();

    expect(run.scheduleFeeds).toHaveLength(1);
    expect(run.scheduleFeeds[0]?.tasks).toEqual([]);
  });

  it("announces a failure that lands inside the floor", async () => {
    const run = harness({ schedule: async () => [task({ lastRunAt: stampAt(-30_000) })] });
    const poll = createNotificationPoll(run.deps);

    await poll.pollOnce();

    expect(run.scheduleFeeds[0]?.tasks.map((entry) => entry.id)).toEqual(["task-1"]);
  });

  it("feeds a reading only when it changed", async () => {
    let tasks: readonly ScheduleTaskView[] = [task({ lastRunAt: stampAt(-30_000) })];
    const run = harness({ schedule: async () => tasks });
    const poll = createNotificationPoll(run.deps);

    await poll.pollOnce();
    await poll.pollOnce();

    expect(run.scheduleFeeds).toHaveLength(1);

    // A new failing run is a change, so it is fed.
    tasks = [task({ lastRunAt: stampAt(-10_000) })];

    await poll.pollOnce();

    expect(run.scheduleFeeds).toHaveLength(2);
  });

  it("does not treat an unrelated column moving as news", async () => {
    let tasks: readonly ScheduleTaskView[] = [task({ lastRunAt: stampAt(-30_000) })];
    const run = harness({ schedule: async () => tasks });
    const poll = createNotificationPoll(run.deps);

    await poll.pollOnce();

    // A fire count moving is ordinary movement: the notice would be about the
    // same run either way.
    tasks = [task({ lastRunAt: stampAt(-30_000), fireCount: 9 })];

    await poll.pollOnce();

    expect(run.scheduleFeeds).toHaveLength(1);
  });

  it("feeds a dream completion once, and passes the visibility through", async () => {
    const run = harness({ visible: () => true });
    const poll = createNotificationPoll(run.deps);

    await poll.pollOnce();
    await poll.pollOnce();

    expect(run.dreamFeeds).toHaveLength(1);
    expect(run.dreamFeeds[0]?.status?.lastRun?.runId).toBe("run-1");
    // On screen: the wiring records it and does not raise a message.
    expect(run.dreamFeeds[0]?.visible).toBe(true);
  });

  it("reports a background dream as not visible", async () => {
    const run = harness({ visible: () => false });
    const poll = createNotificationPoll(run.deps);

    await poll.pollOnce();

    expect(run.dreamFeeds[0]?.visible).toBe(false);
  });

  it("skips the dream reading until the window has a pair", async () => {
    let scope: PollDreamScope | null = null;
    const run = harness({ scope: () => scope });
    const poll = createNotificationPoll(run.deps);

    await poll.pollOnce();

    expect(run.dreamFeeds).toHaveLength(0);

    scope = DREAM_SCOPE;

    await poll.pollOnce();

    expect(run.dreamFeeds).toHaveLength(1);
  });

  it("keeps polling after a read fails", async () => {
    let fail = true;
    const run = harness({
      schedule: async () => {
        if (fail) throw new Error("the command route refused");

        return [task({ lastRunAt: stampAt(-20_000) })];
      },
    });
    const poll = createNotificationPoll(run.deps);

    await poll.pollOnce();

    expect(run.scheduleFeeds).toHaveLength(0);
    expect(run.logs).toContain("NOTIFICATION_POLL_SCHEDULE_FAILED");

    fail = false;

    await poll.pollOnce();

    expect(run.scheduleFeeds).toHaveLength(1);
  });

  it("treats a null reading as skipped, not as an empty schedule", async () => {
    // `null` is "the read could not be performed"; feeding `[]` would claim the
    // engine said nothing is scheduled.
    const run = harness({ schedule: async () => null });
    const poll = createNotificationPoll(run.deps);

    await poll.pollOnce();

    expect(run.scheduleFeeds).toHaveLength(0);
  });

  it("reads once on start, then on each interval", async () => {
    let reads = 0;
    const run = harness({
      schedule: async () => {
        reads += 1;

        return [];
      },
      dream: async () => null,
      scope: () => null,
    });
    const poll = createNotificationPoll(run.deps);

    poll.start();
    await settle();

    expect(reads).toBe(1);

    run.tick();
    await settle();

    expect(reads).toBe(2);

    poll.stop();
  });

  it("takes no further readings after stop", async () => {
    let reads = 0;
    const run = harness({
      schedule: async () => {
        reads += 1;

        return [task()];
      },
    });
    const poll = createNotificationPoll(run.deps);

    poll.start();
    await settle();

    const before = reads;

    poll.stop();
    run.tick();
    await settle();

    expect(reads).toBe(before);
  });

  it("stops idempotently and before it was ever started", () => {
    const run = harness();
    const poll = createNotificationPoll(run.deps);

    expect(() => {
      poll.stop();
      poll.stop();
    }).not.toThrow();
  });

  it("uses the documented interval and floor by default", () => {
    expect(DEFAULT_POLL_INTERVAL_MS).toBe(60_000);
    expect(DEFAULT_SCHEDULE_FLOOR_MS).toBe(10 * 60_000);
  });
});
