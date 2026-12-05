/**
 * The desktop schedule page's pure mapping layer: run history and create answers.
 *
 * The container test drives the same decoders through React, which hides which
 * branch answered. These cases pin the two decoders directly, because both guard
 * a claim the page must not make: a run page whose paging fields cannot be read is
 * not an empty log, and a create answer that says nothing is not a created task.
 */

import { describe, expect, it } from "vitest";

import { scheduleCreateAnswerOf, scheduleRunPageOf } from "../schedule-page-state.js";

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
