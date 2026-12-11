/**
 * The desktop schedule page's pure mapping layer: run history and create answers.
 *
 * The container test drives the same decoders through React, which hides which
 * branch answered. These cases pin the two decoders directly, because both guard
 * a claim the page must not make: a run page whose paging fields cannot be read is
 * not an empty log, and a create answer that says nothing is not a created task.
 */

import { describe, expect, it } from "vitest";

import {
  scheduleCreateAnswerOf,
  scheduleRunPageOf,
  scheduleTaskOf,
  scheduleUpdateBodyOf,
} from "../schedule-page-state.js";

describe("reading a run-history page", () => {
  it("reads every drawn field and keeps the engine's paging shape", () => {
    const result = scheduleRunPageOf({
      entries: [
        {
          ts: 1_766_000_000_000,
          jobId: "job-1",
          action: "finished",
          status: "error",
          outcome: "failed",
          runOutcome: "failed",
          reason: "runtime_unavailable",
          error: "the runtime was not available",
          summary: null,
          agentId: "agent-a",
          conversationId: "conv-1",
          runId: "run-1",
          host: "long-lived",
          durationMs: 1200,
        },
        {
          ts: 1_766_000_100_000,
          jobId: "job-2",
          action: "finished",
        },
      ],
      total: 2,
      offset: 0,
      limit: 20,
      hasMore: true,
      nextOffset: 20,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.total).toBe(2);
    expect(result.value.hasMore).toBe(true);
    expect(result.value.nextOffset).toBe(20);
    expect(result.value.entries[0]).toMatchObject({
      ts: 1_766_000_000_000,
      status: "error",
      runOutcome: "failed",
      reason: "runtime_unavailable",
      error: "the runtime was not available",
      runId: "run-1",
      durationMs: 1200,
      host: "long-lived",
      // The run's destination and owner are carried, not dropped: the entry's
      // "open that run" control needs the pair.
      conversationId: "conv-1",
      agentId: "agent-a",
      queueItemId: null,
    });
    // An older entry that reported only its timestamp stays readable, and every
    // field it did not report is null rather than a guessed value.
    expect(result.value.entries[1]).toMatchObject({
      status: null,
      outcome: null,
      runOutcome: null,
      reason: null,
      error: null,
      runId: null,
      durationMs: null,
      conversationId: null,
      agentId: null,
      queueItemId: null,
    });
  });

  it("reads the destination whether the engine spelled it camel or snake", () => {
    const result = scheduleRunPageOf({
      entries: [
        {
          ts: 1_766_000_000_000,
          conversation_id: "conv-snake",
          agent_id: "agent-snake",
          queue_item_id: "queue-snake",
        },
      ],
      total: 1,
      offset: 0,
      limit: 20,
      hasMore: false,
      nextOffset: null,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.entries[0]).toMatchObject({
      conversationId: "conv-snake",
      agentId: "agent-snake",
      queueItemId: "queue-snake",
    });
  });

  it("refuses a page whose paging shape is unreadable", () => {
    expect(scheduleRunPageOf(null).ok).toBe(false);
    expect(scheduleRunPageOf({ entries: [] }).ok).toBe(false);
    expect(
      scheduleRunPageOf({ entries: [], total: 0, offset: 0, limit: 20, hasMore: "no" }).ok,
    ).toBe(false);
  });

  it("refuses a page that holds an entry this build cannot place", () => {
    const result = scheduleRunPageOf({
      entries: [{ status: "ok" }],
      total: 1,
      offset: 0,
      limit: 20,
      hasMore: false,
      nextOffset: null,
    });

    expect(result.ok).toBe(false);
  });
});

describe("reading a create answer", () => {
  it("reads a created answer and the name the engine reported", () => {
    const result = scheduleCreateAnswerOf({
      state: "created",
      receipt: {
        task: {
          id: "task-1",
          name: "weekday brief",
          cron: "0 9 * * 1-5",
          timezone: "Asia/Shanghai",
          status: "active",
        },
        warning: "the agent is near its task limit",
        readback: { action: "get", taskId: "task-1" },
      },
      name: "weekday brief",
    });

    expect(result.ok).toBe(true);
    if (!result.ok || result.value.state !== "created") return;

    expect(result.value.name).toBe("weekday brief");
    expect(result.value.receipt.task?.id).toBe("task-1");
    expect(result.value.receipt.warning).toBe("the agent is near its task limit");
    expect(result.value.receipt.readback).toEqual({ action: "get", taskId: "task-1" });
  });

  it("keeps a receipt without a task as no name, never a guess", () => {
    const result = scheduleCreateAnswerOf({
      state: "created",
      receipt: { task: null, warning: null, readback: { action: "list", agentId: "agent-a" } },
      name: null,
    });

    expect(result.ok).toBe(true);
    if (!result.ok || result.value.state !== "created") return;

    expect(result.value.name).toBeNull();
    expect(result.value.receipt.readback).toEqual({ action: "list", agentId: "agent-a" });
  });

  it("reads the grammar's structured refusals", () => {
    const result = scheduleCreateAnswerOf({
      state: "invalid",
      issues: [
        {
          code: "missing-flags",
          message: "missing required flags: --target",
          flag: null,
          missing: ["--target", "--permission"],
        },
        { code: "invalid-timezone", message: "not a zone", flag: null, missing: [] },
      ],
    });

    expect(result.ok).toBe(true);
    if (!result.ok || result.value.state !== "invalid") return;

    expect(result.value.issues[0]).toEqual({
      code: "missing-flags",
      message: "missing required flags: --target",
      flag: null,
      missing: ["--target", "--permission"],
    });
    expect(result.value.issues[1]?.code).toBe("invalid-timezone");
  });

  it("refuses a refusal that shows nothing", () => {
    expect(scheduleCreateAnswerOf({ state: "invalid", issues: [] }).ok).toBe(false);
    expect(scheduleCreateAnswerOf({ state: "invalid" }).ok).toBe(false);
  });

  it("refuses an answer whose state it cannot read", () => {
    expect(scheduleCreateAnswerOf(null).ok).toBe(false);
    expect(scheduleCreateAnswerOf({ state: "maybe" }).ok).toBe(false);
    expect(scheduleCreateAnswerOf({ state: "created" }).ok).toBe(false);
  });
});

describe("narrowing one task's last run and editable values", () => {
  /** One record in the shape the data plane forwards. */
  function record(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      id: "task-1",
      name: "Daily report",
      cron: "0 9 * * *",
      timezone: "Asia/Shanghai",
      type: "prompt",
      target: { kind: "existing", conversationId: "conv-1" },
      permission: "standard",
      status: "active",
      pausedReason: null,
      nextRunAt: { state: "derived", at: "2026-12-06T01:00:00Z", readVia: "list" },
      description: "a daily note",
      conversationId: "conv-1",
      recurring: true,
      prompt: "summarise the day",
      payload: null,
      catchUp: true,
      timeoutMinutes: 15,
      waitMinutes: 5,
      ...overrides,
    };
  }

  it("keeps the last run the engine projected instead of dropping it", () => {
    const task = scheduleTaskOf(
      record({
        lastRunAt: "2026-12-05T01:00:00Z",
        lastOutcome: "failed",
        lastRunOutcome: "failed",
        lastRunReasonV2: "runtime_unavailable",
        lastRunError: "the runtime was not available",
        failedCount: 2,
      }),
      "list",
    );

    expect(task?.lastRun).toEqual({
      at: "2026-12-05T01:00:00Z",
      outcome: "failed",
      legacyOutcome: "failed",
      reason: "runtime_unavailable",
      error: "the runtime was not available",
      failedCount: 2,
    });
  });

  it("tolerates the engine's own wire spelling of the same projection", () => {
    const task = scheduleTaskOf(
      record({
        last_run_at: "2026-12-05T01:00:00Z",
        last_outcome_v2: "success",
        last_run_outcome: null,
        failed_count: 0,
      }),
      "get",
    );

    expect(task?.lastRun).toMatchObject({
      at: "2026-12-05T01:00:00Z",
      outcome: "success",
      legacyOutcome: null,
      failedCount: 0,
    });
  });

  it("reads a task that never ran as no last run, not as empty values", () => {
    expect(scheduleTaskOf(record(), "list")?.lastRun).toBeNull();
  });

  it("carries the current values an edit form prefills from", () => {
    expect(scheduleTaskOf(record(), "list")?.edit).toEqual({
      description: "a daily note",
      conversationId: "conv-1",
      recurring: true,
      prompt: "summarise the day",
      payload: null,
      catchUp: true,
      timeoutMinutes: 15,
      waitMinutes: 5,
    });
  });

  it("leaves the edit view out when the record does not report its values", () => {
    expect(scheduleTaskOf(record({ description: undefined }), "list")?.edit).toBeNull();
  });

  it("builds the transport body from only the members the edit named", () => {
    expect(
      scheduleUpdateBodyOf({ taskId: "task-1", timezone: "Asia/Tokyo", timeoutMinutes: 15 }),
    ).toEqual({ taskId: "task-1", timezone: "Asia/Tokyo", timeoutMinutes: 15 });
    expect(scheduleUpdateBodyOf({ taskId: "task-1" })).toEqual({ taskId: "task-1" });
  });
});
