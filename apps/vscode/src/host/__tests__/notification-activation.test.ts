/**
 * The notification half as the activation composes it.
 *
 * `./notification-wiring.test.ts` pins the seam itself. This file pins what the
 * activation adds: the two commands registered with the editor, the status item's
 * summary drawn once on attach and after every record change, the two pull-only
 * feeds, the approvals read taken once on attach, and the engine subscription
 * being replaced rather than doubled when a second child starts.
 */

import { describe, expect, it } from "vitest";

import type { ScheduleTaskView } from "@haruyuki/core";
import type { ApprovalEntity } from "@haruyuki/protocol";
import type { DreamStatusView } from "@haruyuki/ui";

import type { CoreStatusSnapshot } from "../../core/ipc.js";
import {
  createNotificationActivation,
  type NotificationSummaryLine,
} from "../notification-activation.js";
import type { NotificationCommandHandler } from "../notification-wiring.js";
import type { NotificationWindowLike } from "../notifications.js";
import { COMMAND_CHECK_FOR_UPDATES } from "../update-check-command.js";
import { COMMAND_OPEN_RELEASE_PAGE } from "../notifications.js";
import type { WorkspaceFactsSnapshot } from "../workspace-status-facts.js";
import type { WorkspaceFactsSource } from "../notification-wiring.js";

/** One message the recording window was asked to show. */
interface Shown {
  readonly level: "info" | "warn";
  readonly message: string;
}

/** Let the voided feeds settle. */
function flush(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

/** One schedule task that failed its last run. */
function failedTask(): ScheduleTaskView {
  return {
    id: "task-1",
    agentId: "agent-1",
    conversationId: "conv-1",
    name: "Nightly summary",
    description: "",
    cron: "0 3 * * *",
    timezone: "UTC",
    recurring: true,
    prompt: "summarize the day",
    status: "active",
    createdAt: "2026-01-01T00:00:00.000Z",
    expiresAt: null,
    lastFiredAt: "2026-01-02T03:00:00.000Z",
    fireCount: 1,
    cancelReason: null,
    jitterOffsetMs: 0,
    lastRunAt: "2026-01-02T03:00:00.000Z",
    lastRunOutcome: "failed",
    lastRunReason: "the engine stopped",
    lastRunError: null,
    lastMissedAt: null,
    missedCount: 0,
    failedCount: 1,
    scheduledFor: null,
    firedAt: null,
    missedAt: null,
    type: "prompt",
    payload: null,
    target: null,
    permission: null,
    catchUp: null,
    timeoutMinutes: null,
    waitMinutes: null,
    pausedReason: null,
    lastOutcome: null,
    lastRunReasonV2: null,
    nextRunAt: { state: "not-in-receipt" },
  };
}

/** One dream status reading with a finished run. */
function completedDream(): DreamStatusView {
  return {
    enabled: true,
    running: null,
    nextEligibleAt: null,
    lastRun: {
      runId: "run-1",
      status: "completed",
      triggerSource: "manual",
      startedAt: 1,
      endedAt: 2,
    },
  };
}

/** One approval row. */
function approval(requestId: string): ApprovalEntity {
  return {
    requestId,
    agentId: "agent-1",
    conversationId: "conv-1",
    toolName: "Bash",
    input: {},
    toolCallId: null,
    suggestions: [],
    blockedPath: null,
    state: "pending",
    requestedAt: null,
  };
}

/** One facts snapshot with the given pending requests. */
function facts(requests: readonly ApprovalEntity[] = []): WorkspaceFactsSnapshot {
  return {
    scope: { home: "/home", agentId: "agent-1", conversationId: "conv-1" },
    generation: 1,
    connection: "connected",
    permission: { state: "known", value: { mode: "standard" } },
    context: {
      state: "known",
      value: {
        tokens: 1,
        limit: 10,
        source: "model-catalog",
        percentage: 10,
        parts: null,
        estimated: false,
      },
    },
    approvals: {
      state: "known",
      value: { count: requests.length, requests },
    },
    concurrency: { state: "known", value: { runningTurns: 0, runningSubagents: 0 } },
  };
}

/** A fake `WorkspaceStatusFacts` surface. */
function approvalsSource(initial: WorkspaceFactsSnapshot) {
  const listeners = new Set<() => void>();
  let current = initial;

  return {
    source: {
      facts: () => current,
      onFactsChanged(listener: () => void) {
        listeners.add(listener);

        return () => {
          listeners.delete(listener);
        };
      },
    } satisfies WorkspaceFactsSource,
    publish(next: WorkspaceFactsSnapshot): void {
      current = next;

      for (const listener of [...listeners]) listener();
    },
    get listeners(): number {
      return listeners.size;
    },
  };
}

/** A fake `CoreHost.onStatus` surface. */
function engineSource() {
  const listeners = new Set<(snapshot: CoreStatusSnapshot) => void>();

  return {
    source: {
      onStatus(listener: (snapshot: CoreStatusSnapshot) => void) {
        listeners.add(listener);

        return () => {
          listeners.delete(listener);
        };
      },
    },
    fire(snapshot: CoreStatusSnapshot): void {
      for (const listener of [...listeners]) listener(snapshot);
    },
    get listeners(): number {
      return listeners.size;
    },
  };
}

/** A one-line summary of a failed engine status. */
const FAILED_STATUS: CoreStatusSnapshot = {
  phase: "failed",
  failure: { kind: "crash", detail: "exit 1" } as NonNullable<CoreStatusSnapshot["failure"]>,
};

/** The editor side of one activation. */
function harness(
  options: {
    readonly readSetting?: (key: string, fallback: boolean) => boolean;
  } = {},
) {
  const shown: Shown[] = [];
  const summaries: (NotificationSummaryLine | null)[] = [];
  const commands = new Map<string, NotificationCommandHandler>();
  const opened: string[] = [];

  const window: NotificationWindowLike = {
    showInformationMessage(message: string) {
      shown.push({ level: "info", message });

      return Promise.resolve(undefined);
    },
    showWarningMessage(message: string) {
      shown.push({ level: "warn", message });

      return Promise.resolve(undefined);
    },
  };

  const activation = createNotificationActivation({
    window,
    openExternal: (url) => {
      opened.push(url);

      return Promise.resolve(true);
    },
    currentVersion: () => "1.0.0",
    register: (command, handler) => {
      commands.set(command, handler);

      return {
        dispose() {
          commands.delete(command);
        },
      };
    },
    executeCommand: () => undefined,
    publishSummary: (summary) => {
      summaries.push(summary);
    },
    ...(options.readSetting === undefined ? {} : { readSetting: options.readSetting }),
  });

  return { activation, shown, summaries, commands, opened };
}

describe("createNotificationActivation: the commands", () => {
  it("registers the two commands a notice can run, and releases them on dispose", () => {
    const { activation, commands } = harness();

    expect([...commands.keys()]).toEqual([COMMAND_CHECK_FOR_UPDATES, COMMAND_OPEN_RELEASE_PAGE]);

    activation.dispose();

    expect(commands.size).toBe(0);
  });

  it("opens the release page through the injected external opener", async () => {
    const { activation, commands, opened } = harness();

    await commands.get(COMMAND_OPEN_RELEASE_PAGE)?.();

    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatch(/^https:\/\//u);

    activation.dispose();
  });
});

describe("createNotificationActivation: the status summary", () => {
  it("draws the empty record set once on attach", () => {
    const { activation, summaries } = harness();

    expect(summaries).toEqual([null]);

    activation.dispose();
  });

  it("draws the newest record after an event and stops after dispose", async () => {
    const { activation, summaries } = harness();

    activation.observeSchedule([failedTask()]);
    await flush();

    const drawn = summaries.at(-1);

    expect(drawn).not.toBeNull();
    expect(drawn?.detail).toContain("Nightly summary");

    const drawnCount = summaries.length;

    activation.dispose();
    activation.observeSchedule([failedTask()]);
    await flush();

    expect(summaries).toHaveLength(drawnCount);
  });
});

describe("createNotificationActivation: the pull-only feeds", () => {
  it("raises a warning for a failed schedule run it is handed", async () => {
    const { activation, shown } = harness();

    activation.observeSchedule([failedTask()]);
    await flush();

    expect(shown).toEqual([{ level: "warn", message: 'Scheduled task "Nightly summary" failed.' }]);

    activation.dispose();
  });

  it("records a completed dream it is told is visible without raising a message", async () => {
    const { activation, shown } = harness();

    const scope = { agentId: "agent-1", conversationId: "conv-1" };

    activation.observeDream(completedDream(), scope, true);
    await flush();

    expect(shown).toEqual([]);

    // Remembered as seen: leaving the page afterwards does not turn the same
    // completion into a message.
    activation.observeDream(completedDream(), scope, false);
    await flush();

    expect(shown).toEqual([]);

    activation.dispose();
  });

  it("raises the completion when the page is not on screen", async () => {
    const { activation, shown } = harness();

    activation.observeDream(
      completedDream(),
      { agentId: "agent-1", conversationId: "conv-1" },
      false,
    );
    await flush();

    expect(shown).toEqual([{ level: "info", message: "A dream run completed." }]);

    activation.dispose();
  });
});

describe("createNotificationActivation: the subscriptions", () => {
  it("reads the approvals once on attach, so a waiting request is announced", async () => {
    const { activation, shown } = harness();
    const approvals = approvalsSource(facts([approval("r1")]));

    activation.followApprovals(approvals.source);
    await flush();

    expect(shown).toEqual([
      { level: "info", message: "An approval request is waiting for your answer." },
    ]);
    expect(approvals.listeners).toBe(1);

    activation.dispose();

    expect(approvals.listeners).toBe(0);
  });

  it("replaces a replaced child's status subscription instead of doubling it", async () => {
    const { activation, shown } = harness();
    const first = engineSource();
    const second = engineSource();

    activation.followEngine(first.source);
    activation.followEngine(second.source);

    expect(first.listeners).toBe(0);
    expect(second.listeners).toBe(1);

    first.fire(FAILED_STATUS);
    await flush();

    expect(shown).toEqual([]);

    second.fire(FAILED_STATUS);
    await flush();

    expect(shown).toEqual([
      { level: "warn", message: "The Haruyuki engine stopped unexpectedly." },
    ]);

    activation.dispose();

    expect(second.listeners).toBe(0);
  });

  it("honours a muted family: no message, still recorded", async () => {
    const { activation, shown } = harness({
      readSetting: (key, fallback) =>
        key === "haruyuki.notifications.scheduleRunFailed" ? true : fallback,
    });

    activation.observeSchedule([failedTask()]);
    await flush();

    expect(shown).toEqual([]);

    activation.dispose();
  });
});
