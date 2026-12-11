/**
 * The notification wiring: five readings in, the messages the editor shows out.
 *
 * Every case here starts from a reading this shell already produces -- a facts
 * snapshot, a schedule listing, a dream status, a core status report, an update
 * check answer -- and asserts what the reader is shown and which command the
 * button runs. The negative half is asserted as well: ordinary numeric movement
 * never becomes a message, a muted family is silent but still recorded, a
 * completion already on screen is not announced, and an idle wiring creates no
 * timer and issues no request.
 */

import { describe, expect, it, vi } from "vitest";

import type { ScheduleTaskView } from "@haruyuki/core";
import type { ApprovalEntity, ContextView } from "@haruyuki/protocol";
import type { DreamStatusView } from "@haruyuki/ui";

import type { CoreStatusSnapshot } from "../../core/ipc.js";
import {
  COMMAND_OPEN_CONVERSATION,
  COMMAND_OPEN_SCHEDULE,
  COMMAND_RECONNECT,
} from "../../shared/channels.js";
import { COMMAND_TAKE_OVER_HOME } from "../home-takeover-command.js";
import { COMMAND_OPEN_RELEASE_PAGE, type NotificationWindowLike } from "../notifications.js";
import type { DreamNotificationScope } from "../notification-sources.js";
import {
  COMMAND_CHECK_FOR_UPDATES,
  type UpdateFetch,
  type UpdateResponseLike,
} from "../update-check-command.js";
import {
  createNotificationWiring,
  notificationSummary,
  NOTIFICATIONS_ENABLED_KEY,
  type NotificationCommandHandler,
  type NotificationWiring,
} from "../notification-wiring.js";
import type { WorkspaceFactsSnapshot } from "../workspace-status-facts.js";

/** One message the recording window was asked to show. */
interface Shown {
  readonly level: "info" | "warn";
  readonly message: string;
  readonly labels: readonly string[];
}

/** One command a clicked button ran. */
interface Executed {
  readonly command: string;
  readonly args: readonly unknown[];
}

/** The editor side of one case. */
interface Harness {
  readonly wiring: NotificationWiring;
  readonly shown: Shown[];
  readonly executed: Executed[];
  readonly commands: Map<string, NotificationCommandHandler>;
  readonly opened: string[];
  advance(ms: number): void;
}

/**
 * Build the wiring over a recording editor.
 *
 * @param options the settings lookup, the labels the user clicks, the transport
 *   and the installed version
 * @returns the handle and what the editor was asked to do
 */
function harness(
  options: {
    readonly readSetting?: (key: string, fallback: boolean) => boolean;
    readonly answers?: readonly (string | undefined)[];
    readonly fetch?: UpdateFetch;
    readonly current?: string;
  } = {},
): Harness {
  const shown: Shown[] = [];
  const executed: Executed[] = [];
  const commands = new Map<string, NotificationCommandHandler>();
  const opened: string[] = [];
  const answers = [...(options.answers ?? [])];
  let clock = 1_000;

  const window: NotificationWindowLike = {
    showInformationMessage(message: string, ...items: string[]) {
      shown.push({ level: "info", message, labels: items });

      return Promise.resolve(answers.shift());
    },
    showWarningMessage(message: string, ...items: string[]) {
      shown.push({ level: "warn", message, labels: items });

      return Promise.resolve(answers.shift());
    },
  };

  const wiring = createNotificationWiring({
    window,
    openExternal: (url) => {
      opened.push(url);

      return Promise.resolve(true);
    },
    currentVersion: () => options.current ?? "1.0.0",
    register: (command, handler) => {
      commands.set(command, handler);

      return {
        dispose() {
          commands.delete(command);
        },
      };
    },
    executeCommand: (command, args) => {
      executed.push({ command, args });
    },
    now: () => clock,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.readSetting === undefined ? {} : { readSetting: options.readSetting }),
  });

  return {
    wiring,
    shown,
    executed,
    commands,
    opened,
    advance: (ms) => {
      clock += ms;
    },
  };
}

/** Let the voided feeds and the message promises settle. */
function flush(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

/** One approval row, with every field a notice does not read defaulted. */
function approval(requestId: string, overrides: Partial<ApprovalEntity> = {}): ApprovalEntity {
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
    ...overrides,
  };
}

/** One workspace fact snapshot. */
function facts(
  options: {
    readonly requests?: readonly ApprovalEntity[];
    readonly percentage?: number;
    readonly turns?: number;
  } = {},
): WorkspaceFactsSnapshot {
  const requests = options.requests ?? [];
  const context: ContextView = {
    tokens: 100,
    limit: 1_000,
    source: "model-catalog",
    percentage: options.percentage ?? 10,
    parts: null,
    estimated: false,
  };

  return {
    scope: { home: "/home", agentId: "agent-1", conversationId: "conv-1" },
    generation: 1,
    connection: "connected",
    permission: { state: "known", value: { mode: "standard" } },
    context: { state: "known", value: context },
    approvals: {
      state: "known",
      value: { count: requests.length, requests },
    },
    concurrency: {
      state: "known",
      value: { runningTurns: options.turns ?? 0, runningSubagents: 0 },
    },
  };
}

/** One schedule task, with every field a notice does not read defaulted. */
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
    prompt: "summarize the day",
    status: "active",
    createdAt: "2026-01-01T00:00:00.000Z",
    expiresAt: null,
    lastFiredAt: null,
    fireCount: 0,
    cancelReason: null,
    jitterOffsetMs: 0,
    lastRunAt: null,
    lastRunOutcome: null,
    lastRunReason: null,
    lastRunError: null,
    lastMissedAt: null,
    missedCount: 0,
    failedCount: 0,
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
    ...overrides,
  };
}

/** One dream status reading. */
function dreamStatus(overrides: Partial<DreamStatusView> = {}): DreamStatusView {
  return { enabled: true, running: null, nextEligibleAt: null, lastRun: null, ...overrides };
}

/** A conversation scope a dream completion can offer to open. */
const DREAM_SCOPE: DreamNotificationScope = { agentId: "agent-1", conversationId: "conv-1" };

/** One core status snapshot whose failed phase carries a real failure kind. */
function failed(kind: string, detail: string): CoreStatusSnapshot {
  return {
    phase: "failed",
    failure: { kind, detail } as NonNullable<CoreStatusSnapshot["failure"]>,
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
    emit(snapshot: CoreStatusSnapshot): void {
      for (const listener of [...listeners]) listener(snapshot);
    },
    size: () => listeners.size,
  };
}

/** A fake `WorkspaceStatusFacts` surface. */
function factsSource(initial: WorkspaceFactsSnapshot) {
  let current = initial;
  const listeners = new Set<() => void>();

  return {
    source: {
      facts: () => current,
      onFactsChanged(listener: () => void) {
        listeners.add(listener);

        return () => {
          listeners.delete(listener);
        };
      },
    },
    set(next: WorkspaceFactsSnapshot): void {
      current = next;

      for (const listener of [...listeners]) listener();
    },
    size: () => listeners.size,
  };
}

/** A transport that answers one canonical newer release and counts requests. */
function releaseTransport(): { readonly fetch: UpdateFetch; calls(): number } {
  let calls = 0;
  const response: UpdateResponseLike = {
    ok: true,
    status: 200,
    json: () => Promise.resolve({ tag_name: "v1.2.0" }),
  };

  return {
    fetch: async () => {
      calls += 1;

      return response;
    },
    calls: () => calls,
  };
}

describe("the five event families reach the reader", () => {
  it("raises one message per family, and every button runs a command id", async () => {
    const case_ = harness({
      answers: [
        "Open Conversation",
        "Open Schedule",
        "Open Conversation",
        "Reconnect",
        "Open Release Page",
      ],
      fetch: releaseTransport().fetch,
    });

    await case_.wiring.observeApprovals(facts({ requests: [approval("request-1")] }));
    await case_.wiring.observeSchedule([
      task({ lastOutcome: "failed", lastRunAt: "2026-01-01T03:00:00.000Z" }),
    ]);
    await case_.wiring.observeDream(
      dreamStatus({
        lastRun: {
          runId: "run-1",
          status: "completed",
          triggerSource: "manual",
          startedAt: 1,
          endedAt: 2,
        },
      }),
      DREAM_SCOPE,
    );
    await case_.wiring.observeEngine(failed("crash", "the child exited"));
    await case_.wiring.checkForUpdates();

    expect(case_.shown).toEqual([
      {
        level: "info",
        message: "An approval request is waiting for your answer.",
        labels: ["Open Conversation"],
      },
      {
        level: "warn",
        message: 'Scheduled task "Nightly summary" failed.',
        labels: ["Open Schedule"],
      },
      { level: "info", message: "A dream run completed.", labels: ["Open Conversation"] },
      {
        level: "warn",
        message: "The Haruyuki engine stopped unexpectedly.",
        labels: ["Reconnect", "View Logs"],
      },
      {
        level: "info",
        message: "Haruyuki 1.2.0 is available; this build is 1.0.0.",
        labels: ["Open Release Page"],
      },
    ]);
    expect(case_.executed).toEqual([
      {
        command: COMMAND_OPEN_CONVERSATION,
        args: [{ agentId: "agent-1", conversationId: "conv-1" }],
      },
      { command: COMMAND_OPEN_SCHEDULE, args: [] },
      {
        command: COMMAND_OPEN_CONVERSATION,
        args: [{ agentId: "agent-1", conversationId: "conv-1" }],
      },
      { command: COMMAND_RECONNECT, args: [] },
      {
        command: COMMAND_OPEN_RELEASE_PAGE,
        args: ["https://github.com/TZYLT/haruyuki-gui/releases/latest"],
      },
    ]);
  });

  it("reports a skipped run as skipped, and a lost engine as a disconnect", async () => {
    const case_ = harness({ answers: ["Open Schedule", "Reconnect"] });

    await case_.wiring.observeSchedule([
      task({ lastOutcome: "skipped", lastRunAt: "2026-01-01T03:00:00.000Z" }),
    ]);
    await case_.wiring.observeEngine(failed("engine-lost", "the engine went away"));

    expect(case_.shown.map((entry) => entry.message)).toEqual([
      'Scheduled task "Nightly summary" was skipped.',
      "The Haruyuki engine disconnected.",
    ]);
    expect(case_.executed.map((entry) => entry.command)).toEqual([
      COMMAND_OPEN_SCHEDULE,
      COMMAND_RECONNECT,
    ]);
  });

  it("offers the takeover instead of a retry when another shell took the home", async () => {
    const case_ = harness({ answers: ["Take over this directory"] });

    await case_.wiring.observeHomeTakenOver("another window holds this directory");

    expect(case_.shown).toHaveLength(1);
    expect(case_.shown[0]?.labels).toEqual(["Take over this directory", "View Logs"]);
    expect(case_.executed.map((entry) => entry.command)).toEqual([COMMAND_TAKE_OVER_HOME]);
    expect(case_.wiring.snapshot()[0]?.kind).toBe("engineUnavailable");
  });

  it("never raises a message for context percentage or concurrency movement", async () => {
    const case_ = harness();

    await case_.wiring.observeApprovals(facts({ percentage: 10, turns: 0 }));
    await case_.wiring.observeApprovals(facts({ percentage: 47, turns: 6 }));
    await case_.wiring.observeApprovals(facts({ percentage: 92, turns: 9 }));

    expect(case_.shown).toHaveLength(0);
    expect(case_.wiring.snapshot()).toHaveLength(0);
  });
});

describe("the two commands the notifier names", () => {
  it("are registered by construction, and the check runs only when invoked", async () => {
    const transport = releaseTransport();
    const case_ = harness({ fetch: transport.fetch, answers: ["Open Release Page"] });

    expect([...case_.commands.keys()]).toEqual([
      COMMAND_CHECK_FOR_UPDATES,
      COMMAND_OPEN_RELEASE_PAGE,
    ]);
    expect(transport.calls()).toBe(0);

    await case_.commands.get(COMMAND_CHECK_FOR_UPDATES)?.();

    expect(transport.calls()).toBe(1);
    expect(case_.shown).toHaveLength(1);
  });

  it("opens the page the notification carried when its button runs", async () => {
    const case_ = harness({ answers: ["Open Release Page"], fetch: releaseTransport().fetch });
    const pageUrl = "https://github.com/TZYLT/haruyuki-gui/releases/latest";

    await case_.wiring.checkForUpdates();
    await case_.commands.get(COMMAND_OPEN_RELEASE_PAGE)?.(pageUrl);

    expect(case_.opened).toEqual([pageUrl]);
  });

  it("releases both registrations when the activation disposes the wiring", async () => {
    const case_ = harness();

    case_.wiring.dispose();

    expect(case_.commands.size).toBe(0);

    // A reading that arrives after teardown has no window to reach.
    await case_.wiring.observeEngine(failed("crash", "the child exited"));

    expect(case_.shown).toHaveLength(0);
  });
});

describe("the mute switch and the summary a surface reads", () => {
  it("suppresses one family's popup while the record stays readable", async () => {
    const case_ = harness({
      readSetting: (key, fallback) =>
        key === "haruyuki.notifications.approvalPending" ? true : fallback,
    });

    await case_.wiring.observeApprovals(facts({ requests: [approval("request-1")] }));

    expect(case_.shown).toHaveLength(0);

    const records = case_.wiring.snapshot();

    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ kind: "approvalPending", muted: true });

    const summary = notificationSummary(records);

    expect(summary?.text).toBe("Haruyuki (1)");
    expect(summary?.detail).toContain("An approval request is waiting");
    expect(summary?.detail).toContain("muted");
  });

  it("treats the master switch as a mute for every family", async () => {
    const case_ = harness({
      readSetting: (key, fallback) => (key === NOTIFICATIONS_ENABLED_KEY ? false : fallback),
    });

    await case_.wiring.observeEngine(failed("crash", "the child exited"));

    expect(case_.shown).toHaveLength(0);
    expect(case_.wiring.snapshot()[0]).toMatchObject({ kind: "engineUnavailable", muted: true });
  });

  it("draws nothing before the first event", () => {
    expect(notificationSummary([])).toBeNull();
  });
});

describe("what the wiring subscribes to", () => {
  it("feeds the approvals reading on attach and on every change, and stops when released", async () => {
    const source = factsSource(facts({ requests: [approval("request-1")] }));
    const case_ = harness();

    const stop = case_.wiring.followApprovals(source.source);

    await flush();

    expect(case_.shown).toHaveLength(1);
    expect(case_.shown[0]?.level).toBe("info");

    // Past the merge window, so the second pending request is news rather than
    // a fold into the message already on screen.
    case_.advance(30_000);
    source.set(facts({ requests: [approval("request-1"), approval("request-2")] }));

    await flush();

    expect(case_.shown).toHaveLength(2);

    stop();
    source.set(facts({ requests: [approval("request-3")] }));

    await flush();

    expect(case_.shown).toHaveLength(2);
    expect(source.size()).toBe(0);
  });

  it("follows the core host's status reports until released", async () => {
    const engine = engineSource();
    const case_ = harness({ answers: ["Reconnect", "Reconnect"] });

    const stop = case_.wiring.followEngine(engine.source);

    engine.emit({ phase: "ready" });

    await flush();

    expect(case_.shown).toHaveLength(0);

    engine.emit(failed("crash", "the child exited"));

    await flush();

    expect(case_.shown).toHaveLength(1);
    expect(case_.executed[0]?.command).toBe(COMMAND_RECONNECT);

    stop();

    expect(engine.size()).toBe(0);
  });
});

describe("a completion the reader is already looking at", () => {
  it("is not announced, and is not announced later either", async () => {
    const case_ = harness();
    const completed = dreamStatus({
      lastRun: {
        runId: "run-1",
        status: "completed",
        triggerSource: "manual",
        startedAt: 1,
        endedAt: 2,
      },
    });

    await case_.wiring.observeDream(completed, DREAM_SCOPE, { visible: true });

    expect(case_.shown).toHaveLength(0);

    await case_.wiring.observeDream(completed, DREAM_SCOPE);

    expect(case_.shown).toHaveLength(0);
    expect(case_.wiring.snapshot()).toHaveLength(0);
  });
});

describe("the clock", () => {
  it("creates no timer and issues no request while idle", async () => {
    vi.useFakeTimers();

    try {
      const transport = releaseTransport();
      const case_ = harness({ fetch: transport.fetch });

      await vi.advanceTimersByTimeAsync(10 * 60_000);

      expect(transport.calls()).toBe(0);
      expect(case_.shown).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
