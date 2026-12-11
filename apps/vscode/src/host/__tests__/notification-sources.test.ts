/**
 * The five notification sources, against readings this shell already produces.
 *
 * Each case feeds one reading and asserts what became news: a new pending
 * request, a new failing run, a finished dream, a crash transition, an available
 * release. The negative half is as important as the positive one -- a repeated
 * reading of the same fact must stay silent, and ordinary numeric movement (a
 * context percentage, a concurrency count) must never reach a notification.
 */

import { describe, expect, it } from "vitest";

import type { ScheduleTaskView } from "@haruyuki/core";
import type { ApprovalEntity, ContextView } from "@haruyuki/protocol";
import type { DreamStatusView } from "@haruyuki/ui";

import type { CoreStatusSnapshot } from "../../core/ipc.js";
import {
  createApprovalNotificationSource,
  createDreamNotificationSource,
  createEngineNotificationSource,
  createScheduleNotificationSource,
  createUpdateNotificationSource,
  type DreamNotificationScope,
} from "../notification-sources.js";
import type { WorkspaceFactsSnapshot } from "../workspace-status-facts.js";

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

/** One workspace fact snapshot; context and concurrency are overridable to move them. */
function facts(
  options: {
    readonly approvals?: WorkspaceFactsSnapshot["approvals"];
    readonly percentage?: number;
    readonly turns?: number;
  } = {},
): WorkspaceFactsSnapshot {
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
    approvals: options.approvals ?? { state: "known", value: { count: 0, requests: [] } },
    concurrency: {
      state: "known",
      value: { runningTurns: options.turns ?? 0, runningSubagents: 0 },
    },
  };
}

/** One pending set, as the facts module would report it. */
function pending(requests: readonly ApprovalEntity[]): WorkspaceFactsSnapshot["approvals"] {
  return { state: "known", value: { count: requests.length, requests } };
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

/** One finished dream run. */
function finishedDream(runId: string, status = "completed"): DreamStatusView["lastRun"] {
  return { runId, status, triggerSource: "manual", startedAt: 1, endedAt: 2 };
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

describe("the approvals source", () => {
  it("announces a conversation once with the total waiting, then only when it grows", () => {
    const source = createApprovalNotificationSource();
    const two = pending([approval("request-1"), approval("request-2")]);

    expect(source.observe(facts({ approvals: two }))).toEqual([
      { kind: "approvalPending", agentId: "agent-1", conversationId: "conv-1", count: 2 },
    ]);
    // The same two rows read again are the same two requests, not two more.
    expect(source.observe(facts({ approvals: two }))).toEqual([]);
    expect(
      source.observe(
        facts({
          approvals: pending([approval("request-1"), approval("request-2"), approval("request-3")]),
          percentage: 40,
        }),
      ),
    ).toEqual([
      { kind: "approvalPending", agentId: "agent-1", conversationId: "conv-1", count: 3 },
    ]);
  });

  it("stays silent while the fact is unknown, and forgets a decided row", () => {
    const source = createApprovalNotificationSource();

    expect(
      source.observe(facts({ approvals: { state: "unknown", reason: "not-connected" } })),
    ).toEqual([]);
    expect(
      source.observe(facts({ approvals: pending([approval("request-1", { state: "decided" })]) })),
    ).toEqual([]);
  });

  it("ignores context percentage and concurrency movement", () => {
    const source = createApprovalNotificationSource();
    const one = pending([approval("request-1")]);

    source.observe(facts({ approvals: one, percentage: 12, turns: 1 }));

    expect(source.observe(facts({ approvals: one, percentage: 47, turns: 6 }))).toEqual([]);
    // The rows are unchanged, so the reading carries no news at all.
    expect(source.observe(facts({ percentage: 47 }))).toEqual([]);
  });
});

describe("the schedule source", () => {
  it("announces a failed run once, and a later run of the same task again", () => {
    const source = createScheduleNotificationSource();
    const failedRun = task({
      lastOutcome: "failed",
      lastRunAt: "2026-01-01T03:00:00.000Z",
      lastRunError: "the engine exited",
    });

    expect(source.observe([failedRun])).toEqual([
      {
        kind: "scheduleRunFailed",
        taskId: "task-1",
        taskName: "Nightly summary",
        outcome: "failed",
        reason: "the engine exited",
      },
    ]);
    expect(source.observe([failedRun])).toEqual([]);
    expect(
      source.observe([{ ...failedRun, lastRunAt: "2026-01-02T03:00:00.000Z", lastRunError: null }]),
    ).toEqual([
      {
        kind: "scheduleRunFailed",
        taskId: "task-1",
        taskName: "Nightly summary",
        outcome: "failed",
        reason: null,
      },
    ]);
  });

  it("announces a skipped run and says nothing about a successful one", () => {
    const source = createScheduleNotificationSource();

    expect(
      source.observe([task({ lastOutcome: "skipped", lastRunAt: "2026-01-01T03:00:00.000Z" })]),
    ).toEqual([
      {
        kind: "scheduleRunFailed",
        taskId: "task-1",
        taskName: "Nightly summary",
        outcome: "skipped",
        reason: null,
      },
    ]);
    expect(
      source.observe([task({ lastOutcome: "success", lastRunAt: "2026-01-02T03:00:00.000Z" })]),
    ).toEqual([]);
  });

  it("reads the legacy outcome field when the new one is absent", () => {
    const source = createScheduleNotificationSource();

    expect(
      source.observe([task({ lastRunOutcome: "failed", lastFiredAt: "2026-01-01T03:00:00.000Z" })]),
    ).toEqual([
      {
        kind: "scheduleRunFailed",
        taskId: "task-1",
        taskName: "Nightly summary",
        outcome: "failed",
        reason: null,
      },
    ]);
  });
});

describe("the dream source", () => {
  it("announces one completed run once, and never a failed one", () => {
    const source = createDreamNotificationSource();
    const completed = dreamStatus({ lastRun: finishedDream("run-1") });

    expect(source.observe(completed, DREAM_SCOPE)).toEqual([
      { kind: "dreamCompleted", agentId: "agent-1", conversationId: "conv-1", runId: "run-1" },
    ]);
    expect(source.observe(completed, DREAM_SCOPE)).toEqual([]);
    expect(
      source.observe(dreamStatus({ lastRun: finishedDream("run-2", "failed") }), DREAM_SCOPE),
    ).toEqual([]);
    expect(source.observe(null, DREAM_SCOPE)).toEqual([]);
  });

  it("waits for a scope it can open before announcing", () => {
    const source = createDreamNotificationSource();
    const completed = dreamStatus({ lastRun: finishedDream("run-1") });
    const noScope: DreamNotificationScope = { agentId: null, conversationId: null };

    expect(source.observe(completed, noScope)).toEqual([]);
    expect(source.observe(completed, DREAM_SCOPE)).toHaveLength(1);
  });
});

describe("the engine source", () => {
  it("announces a transition into a crash once, and a later crash again", () => {
    const source = createEngineNotificationSource();

    expect(source.observe({ phase: "ready" })).toEqual([]);
    expect(source.observe(failed("crash", "the child exited"))).toEqual([
      { kind: "engineUnavailable", failure: "crash", detail: "the child exited" },
    ]);
    expect(source.observe(failed("crash", "the child exited"))).toEqual([]);
    expect(source.observe({ phase: "ready" })).toEqual([]);
    expect(source.observe(failed("crash", "the child exited again"))).toHaveLength(1);
  });

  it("reports a lost engine as a disconnect and a refused start as no event", () => {
    const lost = createEngineNotificationSource();
    lost.observe({ phase: "ready" });

    expect(lost.observe(failed("engine-lost", "the engine went away"))).toEqual([
      { kind: "engineUnavailable", failure: "disconnected", detail: "the engine went away" },
    ]);

    const refused = createEngineNotificationSource();
    refused.observe({ phase: "starting" });

    expect(refused.observe(failed("missing-engine", "no engine found"))).toEqual([]);
    expect(refused.observe(undefined)).toEqual([]);
  });
});

describe("the update source", () => {
  const available = {
    state: "available" as const,
    current: "1.0.0",
    latest: "1.2.0",
    pageUrl: "https://example.test/releases/latest",
  };

  it("announces one available release once", () => {
    const source = createUpdateNotificationSource();

    expect(source.observe(available)).toEqual([
      {
        kind: "updateAvailable",
        current: "1.0.0",
        latest: "1.2.0",
        pageUrl: "https://example.test/releases/latest",
      },
    ]);
    expect(source.observe(available)).toEqual([]);
  });

  it("announces nothing for a check that did not conclude", () => {
    const source = createUpdateNotificationSource();

    expect(source.observe({ state: "checking" })).toEqual([]);
    expect(source.observe({ state: "up-to-date", current: "1.0.0" })).toEqual([]);
    expect(source.observe({ state: "failed", reason: "network" })).toEqual([]);
  });

  it("announces a newer release after an earlier one was announced", () => {
    const source = createUpdateNotificationSource();

    source.observe(available);

    expect(source.observe({ ...available, latest: "1.3.0" })).toHaveLength(1);
  });
});
