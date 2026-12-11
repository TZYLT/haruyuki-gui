/**
 * The schedule data plane: request bodies, reply decoding, and the read-back
 * contract that keeps `next_run_at` honest.
 *
 * The cases pin these rules, one group each:
 *
 * - **A read may project a next run; a receipt may not.** `schedule.list`/`schedule.get`
 *   decorate a task with `next_run_at`; an add/pause/resume/trigger receipt that
 *   happened to carry one must still decode as `not-in-receipt`, and every write
 *   names the read that answers it.
 * - **`found` is the distinction.** Delete reports it as a value (both arms are
 *   answers); get/pause/resume/trigger turn `found: false` into `not-found`.
 * - **A timeout is not a trigger failure.** The run may have started, so the
 *   answer is `unknown`, the guidance is the run log, and nothing asks for a
 *   retry.
 * - **A reference resolves id, then short id, then name.** Duplicate names and
 *   short-id collisions are refused, never guessed.
 *
 * The fixtures are synthetic: one agent, one conversation and one task shaped
 * like the engine's reply. No real schedule content is here.
 */

import { describe, expect, it } from "vitest";

import type { EngineClientError } from "./errors.js";
import {
  SCHEDULE_SHORT_ID_LENGTH,
  buildScheduleAddBody,
  buildScheduleRunsBody,
  createScheduleActions,
  decodeScheduleTask,
  resolveScheduleTaskRef,
  scheduleShortId,
} from "./schedule.js";
import type { ScheduleCommandPort, ScheduleCommandRequest, ScheduleTaskView } from "./schedule.js";
import type { CommandResult } from "./types.js";

/* ------------------------------------------------------------------------- */
/* Fixtures                                                                  */
/* ------------------------------------------------------------------------- */

const AGENT_ID = "agent-1";
const CONVERSATION_ID = "conversation-1";
const TASK_ID = "a1b2c3d4e5f60718";

/** One task as the engine reports it; every field the codec requires is here. */
function rawTask(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: TASK_ID,
    agent_id: AGENT_ID,
    conversation_id: CONVERSATION_ID,
    name: "Nightly summary",
    description: "Summarize the day",
    cron: "0 9 * * *",
    timezone: "Asia/Shanghai",
    recurring: true,
    prompt: "Summarize the day",
    status: "active",
    created_at: "2026-12-01T00:00:00.000Z",
    expires_at: null,
    last_fired_at: null,
    fire_count: 0,
    cancel_reason: null,
    jitter_offset_ms: 0,
    last_run_at: null,
    last_run_outcome: null,
    last_run_reason: null,
    last_run_error: null,
    last_missed_at: null,
    missed_count: 0,
    failed_count: 0,
    scheduled_for: null,
    fired_at: null,
    missed_at: null,
    type: "prompt",
    payload: "Summarize the day",
    target: { kind: "existing", conversation_id: CONVERSATION_ID },
    permission: "unrestricted",
    catch_up: false,
    timeout_minutes: 30,
    wait_minutes: 10,
    next_run_at: "2026-12-06T01:00:00.000Z",
    ...overrides,
  };
}

/** A decoded view for reference-resolution cases. */
function view(overrides: Record<string, unknown> = {}): ScheduleTaskView {
  const decoded = decodeScheduleTask(rawTask(overrides), "list");
  if (decoded === null) {
    throw new Error("test fixture did not decode");
  }
  return decoded;
}

type Reply = (request: ScheduleCommandRequest) => CommandResult | Promise<CommandResult>;

interface PortHarness {
  readonly port: ScheduleCommandPort;
  readonly requests: ScheduleCommandRequest[];
}

/** A port that records every request and answers from one callback. */
function harness(reply: Reply): PortHarness {
  const requests: ScheduleCommandRequest[] = [];
  const port: ScheduleCommandPort = async (request) => {
    requests.push(request);
    return reply(request);
  };
  return { port, requests };
}

/** A successful reply carrying one payload. */
function succeeded(data: unknown): CommandResult {
  return { ok: true, data, raw: data };
}

/** A failed reply carrying one transport code. */
function failed(code: EngineClientError["code"]): CommandResult {
  return { ok: false, error: { code, detail: `transport failure: ${code}` } };
}

/* ------------------------------------------------------------------------- */
/* Reads: the only source of next_run_at                                     */
/* ------------------------------------------------------------------------- */

describe("schedule reads", () => {
  it("decodes a list and keeps next_run_at as a derived read value", async () => {
    const { port, requests } = harness(() => succeeded({ tasks: [rawTask()] }));
    const actions = createScheduleActions(port);

    const result = await actions.list({ agentId: AGENT_ID, conversationId: CONVERSATION_ID });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(requests).toEqual([
      { action: "list", body: { agent_id: AGENT_ID, conversation_id: CONVERSATION_ID } },
    ]);
    expect(result.value).toHaveLength(1);
    expect(result.value[0]?.nextRunAt).toEqual({
      state: "derived",
      at: "2026-12-06T01:00:00.000Z",
      readVia: "list",
    });
  });

  it("decodes a get and tags the projection with the get read", async () => {
    const { port } = harness(() => succeeded({ found: true, task: rawTask() }));
    const result = await createScheduleActions(port).get(TASK_ID);

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.nextRunAt).toEqual({
      state: "derived",
      at: "2026-12-06T01:00:00.000Z",
      readVia: "get",
    });
  });

  it("treats an absent projection as no wake, not as a made-up instant", async () => {
    const fixture = rawTask();
    delete fixture["next_run_at"];
    const { port } = harness(() => succeeded({ found: true, task: fixture }));
    const result = await createScheduleActions(port).get(TASK_ID);

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.nextRunAt).toEqual({ state: "derived", at: null, readVia: "get" });
  });

  it("answers found:false on a get as not-found, not as an empty task", async () => {
    const { port } = harness(() => succeeded({ found: false, task: null }));
    const result = await createScheduleActions(port).get(TASK_ID);

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.error.code).toBe("not-found");
  });

  it("refuses an unreadable task payload instead of painting a partial row", async () => {
    const { port } = harness(() => succeeded({ tasks: [{ id: "only-an-id" }] }));
    const result = await createScheduleActions(port).list();

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.error.code).toBe("malformed-reply");
  });

  it("turns a transport timeout on a read into a timeout failure", async () => {
    const { port } = harness(() => failed("TIMEOUT"));
    const result = await createScheduleActions(port).list();

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.error.code).toBe("timeout");
    expect(result.error.clientCode).toBe("TIMEOUT");
  });
});

/* ------------------------------------------------------------------------- */
/* Writes: receipts never carry a next run                                   */
/* ------------------------------------------------------------------------- */

describe("schedule writes", () => {
  it("returns an add receipt that asks for a get even when the reply carries next_run_at", async () => {
    const { port } = harness(() => succeeded({ task: rawTask() }));
    const result = await createScheduleActions(port).add({
      agentId: AGENT_ID,
      name: "Nightly summary",
      description: "Summarize the day",
      cron: "0 9 * * *",
      recurring: true,
      prompt: "Summarize the day",
      target: { kind: "existing", conversationId: CONVERSATION_ID },
      permission: "standard",
      catchUp: false,
      timeoutMinutes: 0,
      waitMinutes: 5,
      timezone: "Asia/Shanghai",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.task?.id).toBe(TASK_ID);
    expect(result.value.nextRunAt).toEqual({ state: "not-in-receipt" });
    expect(result.value.readback).toEqual({ action: "get", taskId: TASK_ID });
  });

  it("falls back to a list read-back when the add receipt names no task", async () => {
    const { port } = harness(() => succeeded({}));
    const result = await createScheduleActions(port).add({
      agentId: AGENT_ID,
      name: "Nightly summary",
      description: "",
      cron: "0 9 * * *",
      recurring: true,
      prompt: "Summarize the day",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.task).toBeNull();
    expect(result.value.nextRunAt).toEqual({ state: "not-in-receipt" });
    expect(result.value.readback).toEqual({ action: "list", agentId: AGENT_ID });
  });

  it("sends the full create body the engine reads", async () => {
    const { port, requests } = harness(() => succeeded({ task: rawTask() }));
    await createScheduleActions(port).add({
      agentId: AGENT_ID,
      name: "Compact now",
      description: "Run compaction",
      cron: "0 9 * * *",
      recurring: true,
      prompt: "",
      type: "command",
      payload: "compact",
      conversationId: CONVERSATION_ID,
      target: { kind: "existing", conversationId: CONVERSATION_ID },
      permission: "acceptEdits",
      catchUp: true,
      timeoutMinutes: 0,
      waitMinutes: 5,
      timezone: "UTC",
    });

    expect(requests[0]).toEqual({
      action: "add",
      body: {
        agent_id: AGENT_ID,
        conversation_id: CONVERSATION_ID,
        name: "Compact now",
        description: "Run compaction",
        cron: "0 9 * * *",
        timezone: "UTC",
        recurring: true,
        prompt: "",
        task_type: "command",
        payload: "compact",
        target: { kind: "existing", conversation_id: CONVERSATION_ID },
        permission: "acceptEdits",
        catch_up: true,
        timeout_minutes: 0,
        wait_minutes: 5,
      },
    });
  });

  it("refuses a one-off create with no instant before anything is sent", async () => {
    const { port, requests } = harness(() => succeeded({}));
    const result = await createScheduleActions(port).add({
      agentId: AGENT_ID,
      name: "One shot",
      description: "",
      cron: "0 9 6 12 *",
      recurring: false,
      prompt: "Do it once",
    });

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.error.code).toBe("invalid-input");
    expect(requests).toHaveLength(0);
  });

  it("refuses a command task targeting a new conversation before anything is sent", async () => {
    const { port, requests } = harness(() => succeeded({}));
    const result = await createScheduleActions(port).add({
      agentId: AGENT_ID,
      name: "Compact",
      description: "",
      cron: "0 9 * * *",
      recurring: true,
      prompt: "",
      type: "command",
      payload: "compact",
      target: { kind: "new", hidden: true },
    });

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.error.code).toBe("invalid-input");
    expect(requests).toHaveLength(0);
  });

  it("maps a pause acknowledgement and asks for a re-read", async () => {
    const { port, requests } = harness(() =>
      succeeded({ found: true, task: rawTask({ status: "paused" }) }),
    );
    const result = await createScheduleActions(port).pause(TASK_ID);

    expect(requests[0]).toEqual({ action: "pause", body: { task_id: TASK_ID } });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.nextRunAt).toEqual({ state: "not-in-receipt" });
    expect(result.value.readback).toEqual({ action: "get", taskId: TASK_ID });
  });

  it("answers a pause that matched no task as not-found", async () => {
    const { port } = harness(() => succeeded({ found: false }));
    const result = await createScheduleActions(port).pause(TASK_ID);

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.error.code).toBe("not-found");
  });

  it("forwards the new instant when resuming an overdue one-off", async () => {
    const { port, requests } = harness(() => succeeded({ found: true, task: rawTask() }));
    await createScheduleActions(port).resume(TASK_ID, "2026-12-06T01:00:00.000Z");

    expect(requests[0]).toEqual({
      action: "resume",
      body: { task_id: TASK_ID, scheduled_for: "2026-12-06T01:00:00.000Z" },
    });
  });

  it("forwards only the fields an update names", async () => {
    const { port, requests } = harness(() => succeeded({ task: rawTask() }));
    const result = await createScheduleActions(port).update({
      taskId: TASK_ID,
      catchUp: true,
      scheduledFor: null,
      permission: "standard",
    });

    expect(requests[0]).toEqual({
      action: "update",
      body: { task_id: TASK_ID, scheduled_for: null, permission: "standard", catch_up: true },
    });
    expect(result.ok).toBe(true);
  });

  it("refuses an update that names no field", async () => {
    const { port, requests } = harness(() => succeeded({}));
    const result = await createScheduleActions(port).update({ taskId: TASK_ID });

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.error.code).toBe("invalid-input");
    expect(requests).toHaveLength(0);
  });

  it("refuses a time zone this runtime does not know, on a create and on an edit", async () => {
    const create = harness(() => succeeded({}));
    const createResult = await createScheduleActions(create.port).add({
      agentId: AGENT_ID,
      name: "Nightly summary",
      description: "",
      cron: "0 9 * * *",
      recurring: true,
      prompt: "Summarize the day",
      timezone: "Mars/Olympus",
    });

    expect(createResult.ok).toBe(false);
    if (createResult.ok) {
      return;
    }
    expect(createResult.error.code).toBe("invalid-input");
    expect(create.requests).toHaveLength(0);

    const edit = harness(() => succeeded({}));
    const editResult = await createScheduleActions(edit.port).update({
      taskId: TASK_ID,
      timezone: "Mars/Olympus",
    });

    expect(editResult.ok).toBe(false);
    if (editResult.ok) {
      return;
    }
    expect(editResult.error.code).toBe("invalid-input");
    expect(edit.requests).toHaveLength(0);
  });

  it("forwards a zone the runtime knows on an edit", async () => {
    const { port, requests } = harness(() => succeeded({ task: rawTask() }));

    await createScheduleActions(port).update({ taskId: TASK_ID, timezone: "Asia/Tokyo" });

    expect(requests[0]).toEqual({
      action: "update",
      body: { task_id: TASK_ID, timezone: "Asia/Tokyo" },
    });
  });

  it("answers an edit with a get read-back the caller can follow", async () => {
    const { port, requests } = harness((request) =>
      request.action === "update"
        ? succeeded({ task: rawTask({ name: "Renamed" }) })
        : succeeded({ found: true, task: rawTask({ name: "Renamed" }) }),
    );
    const actions = createScheduleActions(port);

    const updated = await actions.update({ taskId: TASK_ID, name: "Renamed" });

    expect(updated.ok).toBe(true);
    if (!updated.ok) {
      return;
    }
    expect(updated.value.nextRunAt).toEqual({ state: "not-in-receipt" });
    expect(updated.value.readback).toEqual({ action: "get", taskId: TASK_ID });

    const read = await actions.get(TASK_ID);

    expect(read.ok && read.value.name).toBe("Renamed");
    expect(requests.map((request) => request.action)).toEqual(["update", "get"]);
    expect(requests[1]).toEqual({ action: "get", body: { task_id: TASK_ID } });
  });

  it("uses found on delete to tell deleted from never-there", async () => {
    const deleted = harness(() => succeeded({ found: true }));
    const missing = harness(() => succeeded({ found: false }));

    expect(await createScheduleActions(deleted.port).delete(TASK_ID)).toEqual({
      ok: true,
      value: { found: true },
    });
    expect(await createScheduleActions(missing.port).delete(TASK_ID)).toEqual({
      ok: true,
      value: { found: false },
    });
    expect(deleted.requests[0]).toEqual({ action: "delete", body: { task_id: TASK_ID } });
  });
});

/* ------------------------------------------------------------------------- */
/* Trigger: a timeout is unknown, never failure                              */
/* ------------------------------------------------------------------------- */

describe("schedule trigger", () => {
  it("reports started only on the engine's correlated acknowledgement", async () => {
    const { port } = harness(() => succeeded({ found: true, task: rawTask() }));
    const result = await createScheduleActions(port).trigger(TASK_ID);

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.state).toBe("started");
    expect(result.value.cause).toBeNull();
    expect(result.value.guidance).toBeNull();
    expect(result.value.nextRunAt).toEqual({ state: "not-in-receipt" });
    expect(result.value.readback).toEqual({ action: "get", taskId: TASK_ID });
  });

  it("reports a timeout as unknown and points at the run log, never at a retry", async () => {
    const { port } = harness(() => failed("TIMEOUT"));
    const result = await createScheduleActions(port).trigger(TASK_ID);

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.state).toBe("unknown");
    expect(result.value.cause).toBe("TIMEOUT");
    expect(result.value.guidance).toBe("read-run-log");
    expect(result.value.readback).toEqual({ action: "runs", taskId: TASK_ID });
  });

  it("reports a lost connection as unknown, because the run may have started", async () => {
    const { port } = harness(() => failed("NOT_CONNECTED"));
    const result = await createScheduleActions(port).trigger(TASK_ID);

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.state).toBe("unknown");
    expect(result.value.cause).toBe("NOT_CONNECTED");
  });

  it("reports an unreadable reply as unknown", async () => {
    const { port } = harness(() => succeeded(null));
    const result = await createScheduleActions(port).trigger(TASK_ID);

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.state).toBe("unknown");
    expect(result.value.cause).toBe("malformed-reply");
  });

  it("keeps an engine refusal a failure, because the engine answered", async () => {
    const { port } = harness(() => failed("REJECTED"));
    const result = await createScheduleActions(port).trigger(TASK_ID);

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.error.code).toBe("refused");
  });

  it("keeps a refused authentication a failure, because nothing was delivered", async () => {
    const { port } = harness(() => failed("AUTH_FAILED"));
    const result = await createScheduleActions(port).trigger(TASK_ID);

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.error.code).toBe("unavailable");
  });

  it("answers a trigger that found no task as not-found", async () => {
    const { port } = harness(() => succeeded({ found: false }));
    const result = await createScheduleActions(port).trigger(TASK_ID);

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.error.code).toBe("not-found");
  });

  it("contains a port that throws and reports an undelivered command", async () => {
    const port: ScheduleCommandPort = async () => {
      throw new Error("socket closed");
    };
    const result = await createScheduleActions(port).trigger(TASK_ID);

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.state).toBe("unknown");
    expect(result.value.cause).toBe("SEND_FAILED");
  });
});

/* ------------------------------------------------------------------------- */
/* Run history                                                               */
/* ------------------------------------------------------------------------- */

describe("schedule run history", () => {
  it("decodes a page and forwards the paging request", async () => {
    const { port, requests } = harness(() =>
      succeeded({
        page: {
          entries: [
            {
              ts: 1_766_000_000_000,
              jobId: TASK_ID,
              action: "finished",
              status: "ok",
              outcome: "queued",
              runOutcome: "success",
              runId: "run-1",
              host: "long-lived",
              durationMs: 1200,
            },
          ],
          total: 1,
          offset: 0,
          limit: 25,
          hasMore: false,
          nextOffset: null,
        },
      }),
    );

    const result = await createScheduleActions(port).runs({
      taskId: TASK_ID,
      limit: 25,
      offset: 0,
      runId: "run-1",
    });

    expect(requests[0]).toEqual({
      action: "runs",
      body: { task_id: TASK_ID, limit: 25, offset: 0, run_id: "run-1" },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.total).toBe(1);
    expect(result.value.entries[0]).toMatchObject({
      runId: "run-1",
      runOutcome: "success",
      host: "long-lived",
      durationMs: 1200,
    });
  });

  it("refuses a page size outside the engine's 1..200 range, unsent", () => {
    expect(buildScheduleRunsBody({ taskId: TASK_ID, limit: 201 })).toEqual({
      ok: false,
      error: expect.objectContaining({ code: "invalid-input" }),
    });
    expect(buildScheduleRunsBody({ taskId: TASK_ID, limit: 0 }).ok).toBe(false);
    expect(buildScheduleRunsBody({ taskId: TASK_ID, offset: -1 }).ok).toBe(false);
    expect(buildScheduleRunsBody({ taskId: "" }).ok).toBe(false);
  });

  it("refuses an add body with an empty agent or cron", () => {
    const base = {
      agentId: AGENT_ID,
      name: "Task",
      description: "",
      cron: "0 9 * * *",
      recurring: true,
      prompt: "Do it",
    };
    expect(buildScheduleAddBody({ ...base, agentId: " " }).ok).toBe(false);
    expect(buildScheduleAddBody({ ...base, cron: "" }).ok).toBe(false);
    expect(buildScheduleAddBody({ ...base, permission: "root" as never }).ok).toBe(false);
    expect(buildScheduleAddBody({ ...base, timeoutMinutes: -1 }).ok).toBe(false);
  });
});

/* ------------------------------------------------------------------------- */
/* Reference resolution                                                      */
/* ------------------------------------------------------------------------- */

describe("schedule task references", () => {
  it("prints the first eight characters as the short id", () => {
    expect(SCHEDULE_SHORT_ID_LENGTH).toBe(8);
    expect(scheduleShortId(TASK_ID)).toBe("a1b2c3d4");
    expect(scheduleShortId("abc")).toBe("abc");
  });

  it("resolves a full id first", () => {
    const task = view();
    expect(resolveScheduleTaskRef([task], TASK_ID)).toEqual({
      kind: "resolved",
      task,
      matchedBy: "id",
    });
  });

  it("resolves the short id a row prints", () => {
    const task = view();
    expect(resolveScheduleTaskRef([task], "a1b2c3d4")).toEqual({
      kind: "resolved",
      task,
      matchedBy: "short-id",
    });
  });

  it("resolves an exact name when no id matches", () => {
    const task = view();
    const resolved = resolveScheduleTaskRef([task], "Nightly summary");
    expect(resolved.kind).toBe("resolved");
    if (resolved.kind !== "resolved") {
      return;
    }
    expect(resolved.matchedBy).toBe("name");
  });

  it("refuses a name shared by two tasks instead of guessing", () => {
    const first = view();
    const second = view({ id: "ffffffff00000001" });
    const resolved = resolveScheduleTaskRef([first, second], "Nightly summary");

    expect(resolved.kind).toBe("ambiguous");
    if (resolved.kind !== "ambiguous") {
      return;
    }
    expect(resolved.matchedBy).toBe("name");
    expect(resolved.candidates).toHaveLength(2);
  });

  it("refuses a short id shared by two tasks instead of guessing", () => {
    const first = view({ id: "a1b2c3d400000001" });
    const second = view({ id: "a1b2c3d400000002" });
    const resolved = resolveScheduleTaskRef([first, second], "a1b2c3d4");

    expect(resolved.kind).toBe("ambiguous");
    if (resolved.kind !== "ambiguous") {
      return;
    }
    expect(resolved.matchedBy).toBe("short-id");
  });

  it("reports an unknown reference as not-found", () => {
    expect(resolveScheduleTaskRef([view()], "no such task")).toEqual({
      kind: "not-found",
      ref: "no such task",
    });
    expect(resolveScheduleTaskRef([view()], "   ")).toEqual({ kind: "not-found", ref: "   " });
  });

  it("matches names case-sensitively", () => {
    expect(resolveScheduleTaskRef([view()], "nightly summary").kind).toBe("not-found");
  });
});

/* ------------------------------------------------------------------------- */
/* Decode details                                                            */
/* ------------------------------------------------------------------------- */

describe("schedule decoding", () => {
  it("decodes the optional task fields and leaves absent ones null", () => {
    const decoded = decodeScheduleTask(
      rawTask({
        type: "command",
        payload: "compact",
        permission: "acceptEdits",
        catch_up: true,
        timeout_minutes: 0,
        wait_minutes: 0,
        paused_reason: "auto_failures",
        last_outcome_v2: "timeout",
        last_run_reason_v2: "started too late",
        target: { kind: "new", hidden: true },
      }),
      "list",
    );

    expect(decoded).not.toBeNull();
    expect(decoded).toMatchObject({
      type: "command",
      payload: "compact",
      permission: "acceptEdits",
      catchUp: true,
      timeoutMinutes: 0,
      waitMinutes: 0,
      pausedReason: "auto_failures",
      lastOutcome: "timeout",
      lastRunReasonV2: "started too late",
      target: { kind: "new", hidden: true },
    });

    const bare = decodeScheduleTask(
      rawTask({ type: undefined, payload: undefined, target: undefined, permission: undefined }),
      "list",
    );
    expect(bare).not.toBeNull();
    expect(bare).toMatchObject({ type: null, payload: null, target: null, permission: null });
  });
});
