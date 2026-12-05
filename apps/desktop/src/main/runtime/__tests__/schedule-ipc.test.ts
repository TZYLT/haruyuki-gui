/**
 * The main process's renderer route over the shell's scheduled-task data plane.
 *
 * Three layers are pinned here, each at the seam it owns: an untrusted payload
 * becomes a request or a refusal; a presented claim is re-resolved to the pair
 * the pane was verified for (or refused); and a settled operation becomes a
 * reading or a receipt, one classified failure, or `stale` when the answer
 * outlived its pane. The action is a fake, so no Electron process, no engine and
 * no command layer is involved.
 *
 * Two rules get their own cases because the wire makes them the route's job: an
 * item-addressed write is preceded by an ownership read, so a guessed id can
 * never touch another agent's task; and a trigger's unknown outcome is forwarded
 * as unknown, never as a failure and never with an invented run id.
 */

import { describe, expect, it, vi } from "vitest";

import type { EngineClientError, ScheduleFailure, ScheduleTaskView } from "@haruyuki/core";

import {
  SCHEDULE_IPC_FAILURE_CODES,
  SCHEDULE_RUN_IPC_CHANNEL,
  createScheduleRoute,
  readScheduleIpcRequest,
  registerScheduleIpc,
  type ScheduleActionPorts,
  type ScheduleIpcDeps,
  type ScheduleIpcMain,
  type ScheduleIpcReply,
} from "../schedule-ipc.js";
import { SCHEDULE_OPERATIONS } from "../schedule-ipc-answers.js";

/** The pair every claim in this file was verified for. */
const PANE = { agentId: "agent-a", conversationId: "conv-1" } as const;

/** One claim a pane presents. */
const CLAIM = {
  token: "claim-1",
  agentId: PANE.agentId,
  conversationId: PANE.conversationId,
} as const;

/** One task record, as the data plane decodes it. */
const TASK = {
  id: "task-1",
  agentId: PANE.agentId,
  conversationId: PANE.conversationId,
  name: "morning check",
  cron: "0 9 * * *",
  timezone: "UTC",
  status: "active",
  nextRunAt: { state: "derived", at: "2026-01-01T09:00:00.000Z" },
} as unknown as ScheduleTaskView;

/** One write receipt, as the data plane settles it. */
type ScheduleWriteReceipt = Extract<
  Awaited<ReturnType<ScheduleActionPorts["add"]>>,
  { readonly ok: true }
>["value"];

/** One trigger receipt, as the data plane settles it. */
type ScheduleTriggerReceipt = Extract<
  Awaited<ReturnType<ScheduleActionPorts["trigger"]>>,
  { readonly ok: true }
>["value"];

const WRITE_RECEIPT: ScheduleWriteReceipt = {
  task: TASK,
  warning: null,
  nextRunAt: { state: "not-in-receipt" },
  readback: { action: "get", taskId: "task-1" },
};

/** One trigger receipt whose run may or may not have started. */
const TRIGGER_UNKNOWN: ScheduleTriggerReceipt = {
  state: "unknown",
  task: null,
  cause: "TIMEOUT",
  nextRunAt: { state: "not-in-receipt" },
  readback: { action: "runs", taskId: "task-1" },
  guidance: "read-run-log",
};

/** One page of a task's run history, as the data plane decodes it. */
const RUN_PAGE = {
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
      agentId: PANE.agentId,
      conversationId: PANE.conversationId,
      runId: "run-1",
      host: "long-lived",
      durationMs: 1200,
      runAtMs: null,
      queueItemId: null,
      scheduledFor: null,
      firedAt: null,
      missedCount: null,
    },
  ],
  total: 1,
  offset: 0,
  limit: 20,
  hasMore: false,
  nextOffset: null,
} as const;

/** A send that answers a value. */
function value<Value>(value: Value): { ok: true; value: Value } {
  return { ok: true, value };
}

/** A send that answers a classified failure. */
function failed(
  code: ScheduleFailure["code"],
  message: string,
  clientCode: EngineClientError["code"] | null = null,
): { readonly ok: false; readonly error: ScheduleFailure } {
  return { ok: false, error: { code, message, engineText: null, clientCode } };
}

/** The default action: every call answers its happy path, with overrides. */
function actionOf(
  overrides: Partial<Record<keyof ScheduleActionPorts, unknown>> = {},
): ScheduleActionPorts {
  return {
    list: vi.fn(async () => value([TASK])),
    get: vi.fn(async () => value(TASK)),
    runs: vi.fn(async () => value(RUN_PAGE)),
    add: vi.fn(async () => value(WRITE_RECEIPT)),
    update: vi.fn(async () => value(WRITE_RECEIPT)),
    trigger: vi.fn(async () => value(TRIGGER_UNKNOWN)),
    pause: vi.fn(async () => value(WRITE_RECEIPT)),
    resume: vi.fn(async () => value(WRITE_RECEIPT)),
    delete: vi.fn(async () => value({ found: true })),
    deleteAll: vi.fn(async () => value({ agentId: PANE.agentId, deleted: 2 })),
    ...overrides,
  } as unknown as ScheduleActionPorts;
}

/** A fake `ipcMain` recording the handlers it was given. */
function ipcOf(): {
  ipc: ScheduleIpcMain;
  handlers: Map<string, (event: unknown, raw?: unknown) => unknown>;
} {
  const handlers = new Map<string, (event: unknown, raw?: unknown) => unknown>();

  return {
    handlers,
    ipc: {
      handle(channel, listener) {
        handlers.set(channel, listener);
      },
      removeHandler(channel) {
        handlers.delete(channel);
      },
    },
  };
}

/** @param schedule the action under test @param resolve what the claim resolves to */
function harnessOf(
  schedule: ScheduleActionPorts = actionOf(),
  resolve: () => { readonly agentId: string; readonly conversationId: string } | null = () => PANE,
) {
  const { ipc, handlers } = ipcOf();
  const resolveClaim = vi.fn(resolve);
  const deps: ScheduleIpcDeps = {
    ipc,
    bindings: { resolve: resolveClaim },
    ledger: { keyOf: () => "sender-1", generationOf: () => 1 },
    schedule,
  };

  return { route: createScheduleRoute(deps), deps, handlers, resolveClaim };
}

/** The event a renderer's invoke delivers; only its sender is read. */
const EVENT = { sender: { id: 7 } };

/** @param reply the answer @returns whether it is a refusal with this code */
function refusedWith(reply: ScheduleIpcReply, code: string): boolean {
  return reply.ok === false && reply.code === code;
}

/** @param reply the answer @returns its reading, or a thrown assertion */
function readingOf(reply: ScheduleIpcReply): Readonly<Record<string, unknown>> {
  if (reply.ok !== true) throw new Error("the route refused instead of answering a reading");

  return reply.reading;
}

describe("the schedule route's request decoder", () => {
  it("decodes the operations the channel declares", () => {
    for (const operation of SCHEDULE_OPERATIONS) {
      const raw = {
        operation,
        claim: CLAIM,
        ...(operation === "get" ||
        operation === "trigger" ||
        operation === "pause" ||
        operation === "resume" ||
        operation === "delete" ||
        operation === "runs"
          ? { taskId: "task-1" }
          : {}),
        ...(operation === "add" || operation === "update" ? { body: {} } : {}),
        ...(operation === "create" ? { line: '--cron "0 9 * * *" --prompt hi' } : {}),
      };

      expect(readScheduleIpcRequest(raw)).toMatchObject({ operation });
    }
  });

  it("refuses an unknown operation, an unreadable claim and a missing task id", () => {
    expect(readScheduleIpcRequest({ operation: "drop", claim: CLAIM })).toBeNull();
    expect(readScheduleIpcRequest({ operation: "list" })).toBeNull();
    expect(readScheduleIpcRequest({ operation: "get", claim: CLAIM })).toBeNull();
    expect(readScheduleIpcRequest({ operation: "add", claim: CLAIM, body: "nope" })).toBeNull();
    expect(readScheduleIpcRequest(null)).toBeNull();
  });

  it("answers invalid-request for a payload that is not a request", async () => {
    const { route } = harnessOf();

    expect(refusedWith(await route(EVENT, { operation: "drop" }), "invalid-request")).toBe(true);
  });
});

describe("the schedule route's claim", () => {
  it("refuses a sender or claim this process does not know", async () => {
    const { route } = harnessOf(actionOf(), () => null);

    expect(
      refusedWith(await route(EVENT, { operation: "list", claim: CLAIM }), "not-claimed"),
    ).toBe(true);
  });

  it("refuses a claim that resolves to another pair", async () => {
    const { route } = harnessOf(actionOf(), () => ({
      agentId: "agent-b",
      conversationId: "conv-2",
    }));

    await expect(route(EVENT, { operation: "list", claim: CLAIM })).resolves.toMatchObject({
      ok: false,
      code: "claim-mismatch",
    });
  });

  it("drops an answer whose claim moved while the operation was out", async () => {
    let current: { readonly agentId: string; readonly conversationId: string } | null = PANE;
    const { route } = harnessOf(actionOf(), () => current);

    const pending = route(EVENT, { operation: "list", claim: CLAIM });

    current = null;

    await expect(pending).resolves.toMatchObject({ ok: false, code: "stale" });
  });
});

describe("the schedule route's reads", () => {
  it("lists the verified agent's tasks and forwards the reading", async () => {
    const schedule = actionOf();
    const { route } = harnessOf(schedule);

    await expect(
      route(EVENT, { operation: "list", claim: CLAIM, conversationId: "conv-1" }),
    ).resolves.toEqual({ ok: true, operation: "list", reading: { tasks: [TASK] } });
    expect(schedule.list).toHaveBeenCalledWith({
      agentId: PANE.agentId,
      conversationId: "conv-1",
    });
  });

  it("refuses a listing that names another agent's task", async () => {
    const schedule = actionOf({
      list: vi.fn(async () => value([{ ...TASK, agentId: "agent-b" }])),
    });

    const { route } = harnessOf(schedule);

    await expect(route(EVENT, { operation: "list", claim: CLAIM })).resolves.toMatchObject({
      ok: false,
      code: "claim-mismatch",
    });
  });

  it("reads one task the verified agent owns", async () => {
    const { route } = harnessOf();

    await expect(
      route(EVENT, { operation: "get", claim: CLAIM, taskId: "task-1" }),
    ).resolves.toEqual({ ok: true, operation: "get", reading: { task: TASK } });
  });

  it("refuses a task another agent owns", async () => {
    const schedule = actionOf({
      get: vi.fn(async () => value({ ...TASK, agentId: "agent-b" })),
    });

    const { route } = harnessOf(schedule);

    await expect(
      route(EVENT, { operation: "get", claim: CLAIM, taskId: "task-1" }),
    ).resolves.toMatchObject({ ok: false, code: "claim-mismatch" });
  });

  it("reads a task's run history only after proving its owner", async () => {
    const schedule = actionOf();
    const { route } = harnessOf(schedule);

    await expect(
      route(EVENT, { operation: "runs", claim: CLAIM, taskId: "task-1", limit: 20, offset: 0 }),
    ).resolves.toEqual({ ok: true, operation: "runs", reading: RUN_PAGE });
    expect(schedule.get).toHaveBeenCalledWith("task-1");
    expect(schedule.runs).toHaveBeenCalledWith({ taskId: "task-1", limit: 20, offset: 0 });
  });

  it("refuses the run history of a task another agent owns, without reading it", async () => {
    const schedule = actionOf({
      get: vi.fn(async () => value({ ...TASK, agentId: "agent-b" })),
    });

    const { route } = harnessOf(schedule);

    await expect(
      route(EVENT, { operation: "runs", claim: CLAIM, taskId: "task-1" }),
    ).resolves.toMatchObject({ ok: false, code: "claim-mismatch" });
    expect(schedule.runs).not.toHaveBeenCalled();
  });

  it("answers not-found for the run history of a task that is gone", async () => {
    const schedule = actionOf({
      get: vi.fn(async () => failed("not-found", "the engine reported no task with that id")),
    });

    const { route } = harnessOf(schedule);

    await expect(
      route(EVENT, { operation: "runs", claim: CLAIM, taskId: "task-1" }),
    ).resolves.toMatchObject({ ok: false, code: "not-found" });
    expect(schedule.runs).not.toHaveBeenCalled();
  });

  it("classifies a timeout and a dropped link apart", async () => {
    const timeout = actionOf({
      get: vi.fn(async () => failed("timeout", "the engine did not answer", "TIMEOUT")),
    });

    expect(
      refusedWith(
        await harnessOf(timeout).route(EVENT, { operation: "get", claim: CLAIM, taskId: "task-1" }),
        "timeout",
      ),
    ).toBe(true);

    const dropped = actionOf({
      get: vi.fn(async () =>
        failed("unavailable", "the schedule command could not be delivered", "NOT_CONNECTED"),
      ),
    });

    expect(
      refusedWith(
        await harnessOf(dropped).route(EVENT, { operation: "get", claim: CLAIM, taskId: "task-1" }),
        "disconnected",
      ),
    ).toBe(true);
  });
});

describe("the schedule route's writes", () => {
  it("creates under the verified agent, not the body's own agent id", async () => {
    const schedule = actionOf();
    const { route } = harnessOf(schedule);
    const body = { name: "n", description: "", cron: "0 9 * * *", recurring: true, prompt: "p" };

    await expect(route(EVENT, { operation: "add", claim: CLAIM, body })).resolves.toEqual({
      ok: true,
      operation: "add",
      reading: WRITE_RECEIPT,
    });
    expect(schedule.add).toHaveBeenCalledWith({ agentId: PANE.agentId, ...body });
  });

  it("refuses a body that names another agent or carries a wrong-typed member", async () => {
    const schedule = actionOf();
    const { route } = harnessOf(schedule);
    const body = { name: "n", description: "", cron: "0 9 * * *", recurring: true, prompt: "p" };

    expect(
      refusedWith(
        await route(EVENT, {
          operation: "add",
          claim: CLAIM,
          body: { ...body, agentId: "agent-b" },
        }),
        "claim-mismatch",
      ),
    ).toBe(true);
    expect(
      refusedWith(
        await route(EVENT, { operation: "add", claim: CLAIM, body: { ...body, recurring: "yes" } }),
        "invalid-request",
      ),
    ).toBe(true);
    expect(schedule.add).not.toHaveBeenCalled();
  });

  it("proves ownership before an update leaves", async () => {
    const schedule = actionOf({
      get: vi.fn(async () => value({ ...TASK, agentId: "agent-b" })),
    });
    const { route } = harnessOf(schedule);

    await expect(
      route(EVENT, { operation: "update", claim: CLAIM, body: { taskId: "task-1", name: "x" } }),
    ).resolves.toMatchObject({ ok: false, code: "claim-mismatch" });
    expect(schedule.update).not.toHaveBeenCalled();
  });

  it("pauses only after the ownership read and forwards the receipt", async () => {
    const schedule = actionOf();
    const { route } = harnessOf(schedule);

    await expect(
      route(EVENT, { operation: "pause", claim: CLAIM, taskId: "task-1" }),
    ).resolves.toEqual({ ok: true, operation: "pause", reading: WRITE_RECEIPT });
    expect(schedule.pause).toHaveBeenCalledWith("task-1");
  });

  it("answers not-found for a resume of a task the agent does not have", async () => {
    const schedule = actionOf({
      get: vi.fn(async () => failed("not-found", "no task")),
    });
    const { route } = harnessOf(schedule);

    await expect(
      route(EVENT, { operation: "resume", claim: CLAIM, taskId: "task-1" }),
    ).resolves.toMatchObject({ ok: false, code: "not-found" });
    expect(schedule.resume).not.toHaveBeenCalled();
  });

  it("answers a delete of an absent task with found:false and sends nothing", async () => {
    const schedule = actionOf({
      get: vi.fn(async () => failed("not-found", "no task")),
    });
    const { route } = harnessOf(schedule);

    await expect(
      route(EVENT, { operation: "delete", claim: CLAIM, taskId: "task-1" }),
    ).resolves.toEqual({
      ok: true,
      operation: "delete",
      reading: { found: false },
    });
    expect(schedule.delete).not.toHaveBeenCalled();
  });

  it("forwards a delete receipt and clears only the verified agent", async () => {
    const schedule = actionOf();
    const { route } = harnessOf(schedule);

    await expect(
      route(EVENT, { operation: "delete", claim: CLAIM, taskId: "task-1" }),
    ).resolves.toEqual({
      ok: true,
      operation: "delete",
      reading: { found: true },
    });

    await expect(route(EVENT, { operation: "deleteAll", claim: CLAIM })).resolves.toEqual({
      ok: true,
      operation: "deleteAll",
      reading: { agentId: PANE.agentId, deleted: 2 },
    });
    expect(schedule.deleteAll).toHaveBeenCalledWith(PANE.agentId);
  });
});

describe("the schedule route's trigger", () => {
  it("forwards an unknown outcome as unknown and never invents a run id", async () => {
    const { route } = harnessOf();

    const reply = await route(EVENT, { operation: "trigger", claim: CLAIM, taskId: "task-1" });

    expect(reply).toEqual({ ok: true, operation: "trigger", reading: TRIGGER_UNKNOWN });
    expect(reply.ok && "runId" in reply.reading).toBe(false);
  });

  it("keeps an engine refusal a failure with the engine's sentence", async () => {
    const schedule = actionOf({
      trigger: vi.fn(async () =>
        failed("refused", "the engine refused the schedule command", "REJECTED"),
      ),
    });
    const { route } = harnessOf(schedule);

    await expect(
      route(EVENT, { operation: "trigger", claim: CLAIM, taskId: "task-1" }),
    ).resolves.toMatchObject({ ok: false, code: "refused" });
  });
});

describe("the schedule route's create line", () => {
  /** A complete line covering every required group of the grammar. */
  const COMPLETE =
    '--cron "0 9 * * 1-5" --prompt "summarize" --target new --visible --permission standard --no-catch-up --name "weekday brief" --description "every weekday" --tz Asia/Shanghai --timeout 30 --wait 0';

  it("refuses an incomplete line before the engine sees a write", async () => {
    const schedule = actionOf();
    const { route } = harnessOf(schedule);

    const reply = await route(EVENT, {
      operation: "create",
      claim: CLAIM,
      line: '--cron "0 9 * * *" --prompt "summarize"',
    });
    const reading = readingOf(reply);

    expect(reply).toMatchObject({ ok: true, operation: "create" });
    expect(reading["state"]).toBe("invalid");
    expect(Array.isArray(reading["issues"])).toBe(true);
    // The one rule: an invalid line never becomes an add.
    expect(schedule.add).not.toHaveBeenCalled();
  });

  it("refuses an unknown time zone and an unknown enum before the engine sees a write", async () => {
    const schedule = actionOf();
    const { route } = harnessOf(schedule);

    const badZone = await route(EVENT, {
      operation: "create",
      claim: CLAIM,
      line: `${COMPLETE} --tz Mars/Olympus`,
    });
    const badPermission = await route(EVENT, {
      operation: "create",
      claim: CLAIM,
      line: COMPLETE.replace("--permission standard", "--permission root"),
    });

    expect(readingOf(badZone)["state"]).toBe("invalid");
    expect(readingOf(badPermission)["state"]).toBe("invalid");
    expect(schedule.add).not.toHaveBeenCalled();
  });

  it("creates a complete line under the verified agent and forwards the receipt", async () => {
    const schedule = actionOf();
    const { route } = harnessOf(schedule);

    const reply = await route(EVENT, { operation: "create", claim: CLAIM, line: COMPLETE });

    expect(reply).toEqual({
      ok: true,
      operation: "create",
      reading: { state: "created", receipt: WRITE_RECEIPT, name: TASK.name },
    });
    expect(schedule.add).toHaveBeenCalledWith({
      agentId: PANE.agentId,
      name: "weekday brief",
      description: "every weekday",
      cron: "0 9 * * 1-5",
      recurring: true,
      prompt: "summarize",
      type: "prompt",
      target: { kind: "new", hidden: false },
      permission: "standard",
      catchUp: false,
      timezone: "Asia/Shanghai",
      timeoutMinutes: 30,
      waitMinutes: 0,
    });
  });

  it("maps a command line to the payload, with no prompt of its own", async () => {
    const schedule = actionOf();
    const { route } = harnessOf(schedule);

    await route(EVENT, {
      operation: "create",
      claim: CLAIM,
      line: '--every 2h --command "npm run brief" --target existing:conv-1 --permission acceptEdits --catch-up --name "commands"',
    });

    expect(schedule.add).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: PANE.agentId,
        type: "command",
        prompt: "",
        payload: "npm run brief",
        target: { kind: "existing", conversationId: "conv-1" },
        catchUp: true,
        recurring: true,
        name: "commands",
      }),
    );
  });

  it("answers a receipt without the task without claiming which task was made", async () => {
    const schedule = actionOf({
      add: vi.fn(async () => value({ ...WRITE_RECEIPT, task: null })),
    });
    const { route } = harnessOf(schedule);

    const reading = readingOf(
      await route(EVENT, { operation: "create", claim: CLAIM, line: COMPLETE }),
    );

    expect(reading["state"]).toBe("created");
    expect(reading["name"]).toBeNull();
  });

  it("keeps an engine refusal a failure", async () => {
    const schedule = actionOf({
      add: vi.fn(async () => failed("refused", "the engine refused the schedule command")),
    });
    const { route } = harnessOf(schedule);

    await expect(
      route(EVENT, { operation: "create", claim: CLAIM, line: COMPLETE }),
    ).resolves.toMatchObject({ ok: false, code: "refused" });
  });
});

describe("the schedule route's registration", () => {
  it("answers on the channel it declares and removes it on dispose", () => {
    const { deps, handlers } = harnessOf();
    const dispose = registerScheduleIpc(deps);

    expect(handlers.has(SCHEDULE_RUN_IPC_CHANNEL)).toBe(true);
    expect(handlers.has("bridge:control.schedule.run")).toBe(true);

    dispose();
    dispose();

    expect(handlers.has(SCHEDULE_RUN_IPC_CHANNEL)).toBe(false);
  });

  it("answers every refusal code it declares as a known member", () => {
    expect(SCHEDULE_IPC_FAILURE_CODES).toContain("stale");
    expect(SCHEDULE_IPC_FAILURE_CODES).toContain("unreadable-answer");
    expect(new Set(SCHEDULE_IPC_FAILURE_CODES).size).toBe(SCHEDULE_IPC_FAILURE_CODES.length);
  });
});
