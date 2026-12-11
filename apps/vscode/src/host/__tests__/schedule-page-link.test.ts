/**
 * The schedule page's host half as this shell composes it.
 *
 * The shared data plane already has its own suite; the cases below pin what this
 * module adds: which pair a request is attributed to and when nothing is sent,
 * that an item-addressed write proves ownership first, that every write is read
 * back before the page is told it applied, that a create whose task cannot be
 * confirmed leaves no row behind, that the run history keeps the engine's own
 * statuses and paging, and that an answer for a conversation the panel has left
 * is dropped rather than painted under the new one.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { createSchedulePageLink, type SchedulePageLink } from "../schedule-page-link.js";

/** The pair every case runs as, when the host has confirmed one. */
const PAIR = { agentId: "agent-a", conversationId: "conv-1" };

/** One successful command reply. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** One engine refusal, with the engine's own words. */
function refused(engineText: string): CommandReply {
  return { ok: false, code: "REJECTED", detail: "the engine refused", engineText };
}

/**
 * One task in the engine's wire spelling.
 *
 * @param overrides the members this case changes
 * @returns the task payload
 */
function taskWire(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "task-1",
    agent_id: PAIR.agentId,
    conversation_id: PAIR.conversationId,
    name: "Morning digest",
    description: "a morning digest",
    cron: "0 9 * * *",
    timezone: "UTC",
    recurring: true,
    prompt: "summarise the day",
    status: "active",
    created_at: "2026-01-01T00:00:00.000Z",
    fire_count: 0,
    jitter_offset_ms: 0,
    missed_count: 0,
    failed_count: 0,
    next_run_at: "2026-01-02T09:00:00.000Z",
    type: "prompt",
    target: { kind: "new", hidden: true },
    permission: "standard",
    paused_reason: null,
    ...overrides,
  };
}

/** One run-log entry in the engine's wire spelling. */
function runEntryWire(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ts: 1_767_000_000_000,
    jobId: "job-1",
    action: "fire",
    status: "ok",
    outcome: null,
    runOutcome: "success",
    reason: null,
    error: null,
    summary: "ran",
    runId: "run-1",
    durationMs: 1_200,
    host: "long-lived",
    ...overrides,
  };
}

/** One page of a run history, in the engine's wire spelling. */
function runPageWire(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    entries: [runEntryWire()],
    total: 1,
    offset: 0,
    limit: 20,
    hasMore: false,
    nextOffset: null,
    ...overrides,
  };
}

/** One request as the panel posts it. */
function request(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { kind: "schedule.page.request", requestId: "req-1", action: "list", ...overrides };
}

/** The harness one case drives. */
interface Harness {
  readonly link: SchedulePageLink;
  readonly posted: Record<string, unknown>[];
  readonly calls: CommandCall[];
  readonly log: ReturnType<typeof vi.fn>;
  /** Every successful listing the link handed to the notification half. */
  readonly observed: readonly (readonly unknown[])[];
  /** Replace the pair the link reads on the next request. */
  bind(pair: typeof PAIR | null): void;
  /** Fire the feed settlement the link subscribed to, as the feed would. */
  settleBinding(): void;
}

/** @param call one command @returns the capability's own default answer */
function defaultAnswer(call: CommandCall): CommandReply {
  switch (call.capability) {
    case "schedule.list":
      return answered({ tasks: [taskWire()] });
    case "schedule.get":
      return answered({ found: true, task: taskWire() });
    case "schedule.add":
      return answered({ task: taskWire({ id: "task-new" }) });
    case "schedule.update":
    case "schedule.pause":
    case "schedule.resume":
    case "schedule.trigger":
      return answered({ found: true, task: taskWire() });
    case "schedule.delete":
      return answered({ found: true });
    case "schedule.runs":
      return answered({ page: runPageWire() });
    default:
      return { ok: false, code: "COMMAND_UNKNOWN_CAPABILITY", detail: "no such capability" };
  }
}

/**
 * Build one link over recording ports.
 *
 * @param options the reply to answer commands with, and the pair to start as
 * @returns the link and everything it was handed
 */
function harness(
  options: {
    readonly reply?: (call: CommandCall) => CommandReply | Promise<CommandReply>;
    readonly pair?: typeof PAIR | null;
  } = {},
): Harness {
  const posted: Record<string, unknown>[] = [];
  const calls: CommandCall[] = [];
  const observed: unknown[][] = [];
  let pair: typeof PAIR | null = options.pair === undefined ? PAIR : options.pair;
  let listener: (() => void) | null = null;

  const log = vi.fn();

  const invoke = vi.fn(async (call: CommandCall): Promise<CommandReply> => {
    calls.push(call);

    return options.reply === undefined ? defaultAnswer(call) : options.reply(call);
  });

  const link = createSchedulePageLink({
    post: (message) => {
      posted.push(message as Record<string, unknown>);
    },
    invoke,
    binding: () => pair,
    onBindingChange: (next) => {
      listener = next;

      return () => {
        listener = null;
      };
    },
    observe: (tasks) => {
      observed.push([...tasks]);
    },
    log,
  });

  return {
    link,
    posted,
    calls,
    log,
    observed,
    bind(next): void {
      pair = next;
    },
    settleBinding(): void {
      listener?.();
    },
  };
}

/** @param test one harness @returns the answers it posted, excluding announcements */
function answersOf(test: Harness): Record<string, unknown>[] {
  return test.posted.filter(
    (message) =>
      message["kind"] === "schedule.page.answer" || message["kind"] === "schedule.page.created",
  );
}

/** Let every microtask and one timer turn run, so a voided flow settles. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** @param test one harness @param count how many answers to wait for @returns the answers */
async function waitForAnswers(test: Harness, count: number): Promise<Record<string, unknown>[]> {
  await vi.waitFor(() => {
    expect(answersOf(test)).toHaveLength(count);
  });

  return answersOf(test);
}

describe("the schedule page's list direction", () => {
  it("reads the tasks of the pair the host confirmed, with its conversation as the scope", async () => {
    const test = harness();

    test.link.receive(request());

    const [answer] = await waitForAnswers(test, 1);

    // The frame named an action and an id; the agent and the conversation are the
    // host's own pair, exactly as the command path trusts them.
    expect(test.calls).toEqual([
      {
        capability: "schedule.list",
        body: { agent_id: PAIR.agentId, conversation_id: PAIR.conversationId },
      },
    ]);

    expect(answer).toEqual({
      kind: "schedule.page.answer",
      requestId: "req-1",
      binding: PAIR,
      result: {
        ok: true,
        value: [
          {
            id: "task-1",
            name: "Morning digest",
            cron: "0 9 * * *",
            timezone: "UTC",
            type: "prompt",
            target: { kind: "new", hidden: true },
            permission: "standard",
            status: "active",
            pausedReason: null,
            // The read projected the next run, so the row carries that reading.
            nextRun: { state: "derived", at: "2026-01-02T09:00:00.000Z", readVia: "list" },
            // A task that never ran carries no last run, and the row states that
            // rather than a projection of empty values.
            lastRun: null,
            // The editable current values travel with the row, so the form can
            // prefill what the engine holds now.
            edit: {
              description: "a morning digest",
              conversationId: "conv-1",
              recurring: true,
              prompt: "summarise the day",
              payload: null,
              catchUp: null,
              timeoutMinutes: null,
              waitMinutes: null,
            },
          },
        ],
      },
    });
  });

  it("answers an empty listing as a successful empty read, never as a failure", async () => {
    const test = harness({ reply: () => answered({ tasks: [] }) });

    test.link.receive(request());

    const [answer] = await waitForAnswers(test, 1);

    expect(answer).toMatchObject({
      result: { ok: true, value: [] },
      binding: PAIR,
    });
  });

  it("keeps the engine's own refusal and its sentence", async () => {
    const test = harness({ reply: () => refused("this agent has no schedule permission") });

    test.link.receive(request());

    const [answer] = await waitForAnswers(test, 1);

    expect(answer).toMatchObject({
      result: {
        ok: false,
        error: {
          code: "refused",
          engineText: "this agent has no schedule permission",
        },
      },
    });
  });

  it("refuses a listing that names another agent's task", async () => {
    const test = harness({
      reply: () => answered({ tasks: [taskWire({ agent_id: "agent-elsewhere" })] }),
    });

    test.link.receive(request());

    const [answer] = await waitForAnswers(test, 1);

    expect(answer).toMatchObject({
      result: { ok: false, error: { code: "unavailable" } },
    });
  });

  it("sends nothing and tells the reader why when no conversation is confirmed", async () => {
    const test = harness({ pair: null });

    test.link.receive(request());

    const [answer] = await waitForAnswers(test, 1);

    expect(test.calls).toEqual([]);
    expect(answer).toMatchObject({
      binding: null,
      result: { ok: false, error: { code: "unavailable" } },
    });
    expect((answer?.["result"] as { error: { message: string } }).error.message).toContain(
      "no confirmed conversation",
    );
  });

  it("answers a frame whose action names no task with a sentence", async () => {
    const test = harness();

    test.link.receive(request({ action: "pause", requestId: "req-2" }));

    const [answer] = await waitForAnswers(test, 1);

    expect(test.calls).toEqual([]);
    expect(answer).toMatchObject({
      requestId: "req-2",
      result: { ok: false, error: { code: "unavailable" } },
    });
  });
});

describe("the schedule page's writes", () => {
  it("creates one task from the typed line, then reads it back before answering", async () => {
    const test = harness({
      reply: (call) =>
        call.capability === "schedule.add"
          ? answered({ task: taskWire({ id: "task-new" }) })
          : call.capability === "schedule.get"
            ? answered({ found: true, task: taskWire({ id: "task-new", name: "Stored name" }) })
            : defaultAnswer(call),
    });

    test.link.receive(
      request({
        action: "create",
        requestId: "create-1",
        line: "--cron '0 9 * * *' --prompt 'summarise' --target new --hidden --permission standard --catch-up",
      }),
    );

    const [answer] = await waitForAnswers(test, 1);

    // The grammar ran before anything was sent, and the task the receipt named was
    // read back: the page is told the engine's stored state, not a copy of the line.
    expect(test.calls.map((call) => call.capability)).toEqual(["schedule.add", "schedule.get"]);
    expect(test.calls[1]?.body).toEqual({ task_id: "task-new" });

    expect(answer).toMatchObject({
      kind: "schedule.page.created",
      requestId: "create-1",
      binding: PAIR,
      answer: {
        state: "created",
        name: "Stored name",
        receipt: {
          task: {
            id: "task-new",
            name: "Stored name",
            nextRun: { state: "derived", at: "2026-01-02T09:00:00.000Z", readVia: "get" },
          },
          readback: { action: "get", taskId: "task-new" },
        },
      },
    });
  });

  it("answers a create whose task cannot be read back as unconfirmed, so no row appears", async () => {
    const test = harness({
      reply: (call) =>
        call.capability === "schedule.get"
          ? answered({ found: false })
          : call.capability === "schedule.add"
            ? answered({ task: taskWire({ id: "task-new" }), warning: "agent is near its limit" })
            : defaultAnswer(call),
    });

    test.link.receive(
      request({
        action: "create",
        requestId: "create-2",
        line: "--cron '0 9 * * *' --prompt 'summarise' --target new --hidden --permission standard --catch-up",
      }),
    );

    const [answer] = await waitForAnswers(test, 1);

    expect(answer).toMatchObject({
      answer: {
        state: "created",
        name: null,
        receipt: { task: null, warning: "agent is near its limit" },
      },
    });
  });

  it("refuses an invalid line without sending it to the engine", async () => {
    const test = harness();

    test.link.receive(request({ action: "create", requestId: "create-3", line: "--cron" }));

    const [answer] = await waitForAnswers(test, 1);

    expect(test.calls).toEqual([]);
    expect(answer).toMatchObject({
      answer: { state: "invalid" },
    });
  });

  it("pauses one task and reads it back before answering the receipt", async () => {
    const test = harness({
      reply: (call) =>
        call.capability === "schedule.get"
          ? answered({ found: true, task: taskWire({ status: "paused", paused_reason: "manual" }) })
          : call.capability === "schedule.pause"
            ? answered({ found: true, task: taskWire() })
            : defaultAnswer(call),
    });

    test.link.receive(request({ action: "pause", requestId: "pause-1", taskId: "task-1" }));

    const [answer] = await waitForAnswers(test, 1);

    expect(test.calls.map((call) => call.capability)).toEqual([
      "schedule.get",
      "schedule.pause",
      "schedule.get",
    ]);

    expect(answer).toMatchObject({
      result: {
        ok: true,
        value: {
          task: {
            id: "task-1",
            status: "paused",
            pausedReason: "manual",
            nextRun: { state: "derived", at: "2026-01-02T09:00:00.000Z", readVia: "get" },
          },
          readback: { action: "get", taskId: "task-1" },
        },
      },
    });
  });

  it("resumes one task and reads it back before answering the receipt", async () => {
    const test = harness();

    test.link.receive(request({ action: "resume", requestId: "resume-1", taskId: "task-1" }));

    const [answer] = await waitForAnswers(test, 1);

    expect(test.calls.map((call) => call.capability)).toEqual([
      "schedule.get",
      "schedule.resume",
      "schedule.get",
    ]);
    expect(answer).toMatchObject({ result: { ok: true, value: { readback: { action: "get" } } } });
  });

  it("keeps the receipt of a write whose read-back failed, marked unconfirmed", async () => {
    let reads = 0;

    const test = harness({
      reply: (call) => {
        if (call.capability === "schedule.get") {
          reads += 1;

          // The pre-read finds the task; the read-back after the write does not
          // answer at all, which is the case this test is about.
          return reads === 1
            ? answered({ found: true, task: taskWire() })
            : { ok: false, code: "TIMEOUT", detail: "the engine did not answer" };
        }

        return defaultAnswer(call);
      },
    });

    test.link.receive(request({ action: "resume", requestId: "resume-2", taskId: "task-1" }));

    const [answer] = await waitForAnswers(test, 1);

    // The engine applied the write, so the answer is a receipt rather than a
    // failure; the task is the engine's own receipt task, whose next run is
    // explicitly not in a receipt. The page follows the pointer and reports that
    // it could not confirm the next run.
    expect(answer).toMatchObject({
      result: {
        ok: true,
        value: {
          task: { id: "task-1", nextRun: { state: "not-in-receipt" } },
          readback: { action: "get", taskId: "task-1" },
        },
      },
    });
  });

  it("answers a delete only once the engine no longer reports the task", async () => {
    let reads = 0;

    const test = harness({
      reply: (call) => {
        if (call.capability === "schedule.delete") return answered({ found: true });

        if (call.capability === "schedule.get") {
          reads += 1;

          // The pre-read finds the task; the read-back after the delete does not.
          return reads === 1
            ? answered({ found: true, task: taskWire() })
            : answered({ found: false });
        }

        return defaultAnswer(call);
      },
    });

    test.link.receive(request({ action: "delete", requestId: "delete-1", taskId: "task-1" }));

    const [answer] = await waitForAnswers(test, 1);

    expect(test.calls.map((call) => call.capability)).toEqual([
      "schedule.get",
      "schedule.delete",
      "schedule.get",
    ]);
    expect(answer).toMatchObject({ result: { ok: true, value: { found: true } } });
  });

  it("refuses to report a delete the engine still reports as present", async () => {
    const test = harness({ reply: () => answered({ found: true, task: taskWire() }) });

    test.link.receive(request({ action: "delete", requestId: "delete-2", taskId: "task-1" }));

    const [answer] = await waitForAnswers(test, 1);

    expect(answer).toMatchObject({ result: { ok: false, error: { code: "refused" } } });
    expect((answer?.["result"] as { error: { message: string } }).error.message).toContain(
      "still reports",
    );
  });

  it("answers a delete of a task this agent does not have without sending it", async () => {
    const test = harness({ reply: () => answered({ found: false }) });

    test.link.receive(request({ action: "delete", requestId: "delete-3", taskId: "task-1" }));

    const [answer] = await waitForAnswers(test, 1);

    expect(test.calls.map((call) => call.capability)).toEqual(["schedule.get"]);
    expect(answer).toMatchObject({ result: { ok: true, value: { found: false } } });
  });

  it("refuses an item-addressed write on another agent's task", async () => {
    const test = harness({
      reply: () => answered({ found: true, task: taskWire({ agent_id: "agent-elsewhere" }) }),
    });

    test.link.receive(request({ action: "pause", requestId: "pause-2", taskId: "task-1" }));

    const [answer] = await waitForAnswers(test, 1);

    expect(test.calls.map((call) => call.capability)).toEqual(["schedule.get"]);
    expect(answer).toMatchObject({ result: { ok: false, error: { code: "refused" } } });
  });

  it("answers a confirmed run with started, no invented run id, and a read-back", async () => {
    const test = harness();

    test.link.receive(request({ action: "trigger", requestId: "trigger-1", taskId: "task-1" }));

    const [answer] = await waitForAnswers(test, 1);

    expect(test.calls.map((call) => call.capability)).toEqual([
      "schedule.get",
      "schedule.trigger",
      "schedule.get",
    ]);
    expect(answer).toMatchObject({
      result: { ok: true, value: { state: "started", runId: null } },
    });
  });

  it("answers an ambiguous run as unknown rather than as a failure to retry", async () => {
    const test = harness({
      reply: (call) =>
        call.capability === "schedule.trigger"
          ? { ok: false, code: "TIMEOUT", detail: "the engine did not answer in time" }
          : defaultAnswer(call),
    });

    test.link.receive(request({ action: "trigger", requestId: "trigger-2", taskId: "task-1" }));

    const [answer] = await waitForAnswers(test, 1);

    expect(answer).toMatchObject({
      result: { ok: true, value: { state: "unknown", cause: "TIMEOUT" } },
    });
  });
});

describe("the schedule page's run history", () => {
  it("forwards the engine's page, its paging and the statuses it recorded", async () => {
    const test = harness({
      reply: (call) =>
        call.capability === "schedule.runs"
          ? answered({
              page: runPageWire({
                entries: [
                  runEntryWire(),
                  // An older entry recorded no outcome: the page must draw "unknown",
                  // so the host forwards the null instead of filling it in.
                  runEntryWire({
                    ts: 1_767_000_001_000,
                    status: null,
                    outcome: null,
                    runOutcome: null,
                  }),
                ],
                total: 2,
                hasMore: true,
                nextOffset: 20,
              }),
            })
          : defaultAnswer(call),
    });

    test.link.receive(request({ action: "runs", requestId: "runs-1", taskId: "task-1" }));

    const [answer] = await waitForAnswers(test, 1);

    expect(answer).toMatchObject({
      result: {
        ok: true,
        value: {
          total: 2,
          offset: 0,
          limit: 20,
          hasMore: true,
          nextOffset: 20,
          entries: [
            { status: "ok", runOutcome: "success", runId: "run-1" },
            { status: null, outcome: null, runOutcome: null },
          ],
        },
      },
    });
  });

  it("forwards the page window the page asked for", async () => {
    const test = harness();

    test.link.receive(
      request({
        action: "runs",
        requestId: "runs-2",
        taskId: "task-1",
        query: { limit: 5, offset: 10 },
      }),
    );

    await waitForAnswers(test, 1);

    expect(test.calls.map((call) => call.capability)).toEqual(["schedule.get", "schedule.runs"]);
    expect(test.calls[1]?.body).toEqual({ task_id: "task-1", limit: 5, offset: 10 });
  });

  it("refuses a run-history read of a task the agent does not own", async () => {
    const test = harness({
      reply: () => answered({ found: true, task: taskWire({ agent_id: "agent-elsewhere" }) }),
    });

    test.link.receive(request({ action: "runs", requestId: "runs-3", taskId: "task-1" }));

    const [answer] = await waitForAnswers(test, 1);

    expect(test.calls.map((call) => call.capability)).toEqual(["schedule.get"]);
    expect(answer).toMatchObject({ result: { ok: false, error: { code: "refused" } } });
  });
});

describe("the schedule page's binding", () => {
  it("states the pair it holds when the link is built", () => {
    const test = harness();

    test.link.publishBinding();

    expect(test.posted).toEqual([{ kind: "schedule.page.binding", binding: PAIR }]);
  });

  it("states that there is none, with a sentence, before a conversation settles", () => {
    const test = harness({ pair: null });

    test.link.publishBinding();

    expect(test.posted).toMatchObject([{ kind: "schedule.page.binding", binding: null }]);
    expect((test.posted[0]?.["reason"] as string).length).toBeGreaterThan(0);
  });

  it("drops a late answer once the panel moved and announces the new pair", async () => {
    // A gate the case opens only after the panel has moved, so the answer really
    // is late rather than merely slow.
    const gate: { open: () => void } = { open: () => undefined };
    const hold = new Promise<void>((resolve) => {
      gate.open = resolve;
    });

    const test = harness({
      reply: async (call) => {
        await hold;

        return defaultAnswer(call);
      },
    });

    test.link.receive(request());

    await vi.waitFor(() => {
      expect(test.calls).toHaveLength(1);
    });

    test.bind({ agentId: "agent-b", conversationId: "conv-2" });
    test.settleBinding();

    gate.open();
    await settle();

    // The answer belongs to the conversation the reader left, so it is dropped
    // rather than painted under the new pair; the announcement is what tells the
    // document to read again.
    expect(answersOf(test)).toEqual([]);
    expect(test.posted).toHaveLength(2);

    for (const message of test.posted) {
      expect(message).toMatchObject({
        kind: "schedule.page.binding",
        binding: { agentId: "agent-b", conversationId: "conv-2" },
      });
    }
  });

  it("stops answering once released", async () => {
    const test = harness();

    test.link.dispose();
    test.link.receive(request());

    await settle();

    expect(test.calls).toEqual([]);
    expect(test.posted).toEqual([]);
  });
});

describe("the schedule page's edit direction", () => {
  /** One edit frame as the document posts it. */
  function editRequest(input: Record<string, unknown>): Record<string, unknown> {
    return request({ action: "update", requestId: "edit-1", input });
  }

  it("proves ownership first, sends only the fields the edit names, and reads it back", async () => {
    const test = harness();

    test.link.receive(
      editRequest({ taskId: "task-1", timezone: "Asia/Tokyo", timeoutMinutes: 15 }),
    );

    const [answer] = await waitForAnswers(test, 1);

    // The ownership read, the partial patch and the read-back are the three
    // commands one edit sends; no member the edit did not name travels.
    expect(test.calls.map((call) => call.capability)).toEqual([
      "schedule.get",
      "schedule.update",
      "schedule.get",
    ]);
    expect(test.calls[1]?.body).toEqual({
      task_id: "task-1",
      timezone: "Asia/Tokyo",
      timeout_minutes: 15,
    });
    expect(answer).toMatchObject({
      kind: "schedule.page.answer",
      requestId: "edit-1",
      binding: PAIR,
      result: {
        ok: true,
        value: {
          task: { id: "task-1", timezone: "UTC" },
          readback: { action: "get", taskId: "task-1" },
        },
      },
    });
  });

  it("answers an edit shape it cannot read without sending it", async () => {
    const test = harness();

    test.link.receive(editRequest({ taskId: "", timezone: "Asia/Tokyo" }));

    const [answer] = await waitForAnswers(test, 1);

    expect(test.calls).toEqual([]);
    expect(answer).toMatchObject({
      kind: "schedule.page.answer",
      requestId: "edit-1",
      result: { ok: false, error: { code: "invalid-input" } },
    });
  });

  it("refuses an edit of a task the panel's agent does not own", async () => {
    const test = harness({
      reply: (call) =>
        call.capability === "schedule.get"
          ? answered({ found: true, task: taskWire({ agent_id: "agent-b" }) })
          : defaultAnswer(call),
    });

    test.link.receive(editRequest({ taskId: "task-1", name: "Renamed" }));

    const [answer] = await waitForAnswers(test, 1);

    expect(test.calls.map((call) => call.capability)).toEqual(["schedule.get"]);
    expect(answer).toMatchObject({
      result: { ok: false, error: { code: "refused" } },
    });
  });

  it("draws the last run and the editable values the read carried", async () => {
    const test = harness({
      reply: () =>
        answered({
          tasks: [
            taskWire({
              last_run_at: "2026-01-03T09:00:00.000Z",
              last_outcome_v2: "failed",
              last_run_error: "the runtime was not available",
              failed_count: 2,
              timeout_minutes: 15,
              wait_minutes: 5,
              catch_up: true,
              payload: "echo hi",
            }),
          ],
        }),
    });

    test.link.receive(request({ requestId: "list-1" }));

    const [answer] = await waitForAnswers(test, 1);

    if (answer === undefined) throw new Error("the listing was not answered");

    const value = (answer["result"] as { value: Record<string, unknown>[] }).value;

    expect(value[0]).toMatchObject({
      lastRun: {
        at: "2026-01-03T09:00:00.000Z",
        outcome: "failed",
        legacyOutcome: null,
        error: "the runtime was not available",
        failedCount: 2,
      },
      edit: {
        description: "a morning digest",
        conversationId: "conv-1",
        recurring: true,
        timeoutMinutes: 15,
        waitMinutes: 5,
        catchUp: true,
      },
    });
  });
});

describe("the schedule page's notification feed", () => {
  it("hands a successful listing to the notification half as the engine reported it", async () => {
    const test = harness();

    test.link.receive(request());

    await waitForAnswers(test, 1);

    expect(test.observed).toHaveLength(1);
    expect(test.observed[0]?.map((task) => (task as { id: string }).id)).toEqual(["task-1"]);
  });

  it("hands nothing over when the listing failed", async () => {
    const test = harness({
      reply: () => refused("the schedule store is unavailable"),
    });

    test.link.receive(request());

    await waitForAnswers(test, 1);

    expect(test.observed).toEqual([]);
  });
});
