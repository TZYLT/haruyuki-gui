/**
 * The renderer's scheduled-task transport.
 *
 * Four facts are pinned at the one channel a page's host calls: the channel and
 * payload each operation sends (the caller's request untouched, the pane's
 * current claim added, no scope invented); the route's reading passed back
 * unchanged and proved to belong to the operation that was asked; the route's
 * classified refusals passed back with the engine's own sentence; and the two
 * failures that only exist on this side of the bridge -- a claim the host no
 * longer holds and an answer that cannot be read -- resolved as values rather
 * than exceptions. The bridge is a fake, so no Electron and no preload are
 * involved, and the operation and failure tables are compared with the page
 * mapping layer's own declarations so the two cannot drift.
 */

import { describe, expect, it, vi } from "vitest";

import {
  SCHEDULE_RUN_CHANNEL,
  SCHEDULE_RUN_FAILURE_CODES,
  SCHEDULE_RUN_OPERATIONS,
} from "../../shared/channels/schedule.js";
import {
  SCHEDULE_CLAIM_UNAVAILABLE,
  SCHEDULE_TRANSPORT_FAILURE_CODES,
  SCHEDULE_TRANSPORT_OPERATIONS,
} from "../schedule-page-state.js";
import {
  createScheduleTransport,
  type SchedulePaneClaim,
  type ScheduleTransportOptions,
} from "../schedule-transport.js";

/** The claim the pane's bind issued. */
const CLAIM: SchedulePaneClaim = {
  token: "claim-1",
  agentId: "agent-a",
  conversationId: "conv-1",
};

/** One task record, as the route forwards it. */
const TASK = {
  id: "task-1",
  agentId: "agent-a",
  conversationId: "conv-1",
  name: "morning check",
  cron: "0 9 * * *",
  timezone: "UTC",
  status: "active",
  nextRunAt: { state: "derived", at: "2026-01-01T09:00:00.000Z" },
};

/** One listing, as the route forwards it. */
const LIST_READING = { tasks: [TASK] };

/** One write receipt, as the route forwards it. */
const WRITE_READING = {
  task: TASK,
  warning: null,
  nextRunAt: { state: "not-in-receipt" },
  readback: { action: "get", taskId: "task-1" },
};

/** One trigger answer, as the route forwards it. */
const TRIGGER_READING = {
  state: "unknown",
  task: null,
  cause: "TIMEOUT",
  nextRunAt: { state: "not-in-receipt" },
  readback: { action: "runs", taskId: "task-1" },
  guidance: "read-run-log",
};

/** @param operation the operation an answer claims @param reading the reading */
function answered(operation: string, reading: unknown = LIST_READING): unknown {
  return { ok: true, operation, reading };
}

/**
 * Build a transport over a fake bridge.
 *
 * @param reply the answer the fake bridge resolves, or the error it throws
 * @param claim what the host's thunk answers; `null` is an unbound pane
 * @returns the fake bridge, the claim thunk and the transport
 */
function harnessOf(
  reply: unknown | Error = answered("list"),
  claim: SchedulePaneClaim | null = CLAIM,
) {
  const invoke = vi.fn(async (_channel: string, _payload?: unknown) => {
    if (reply instanceof Error) throw reply;

    return reply;
  });
  const claimOf = vi.fn(() => claim);
  const transport = createScheduleTransport({
    bridge: { invoke },
    claimOf,
  });

  return { invoke, claimOf, transport };
}

/**
 * The options a transport takes, with no bridge and no claim.
 *
 * @param overrides the members under test
 * @returns the options
 */
function optionsOf(overrides: Partial<ScheduleTransportOptions> = {}): ScheduleTransportOptions {
  return {
    bridge: null,
    claimOf: () => CLAIM,
    ...overrides,
  };
}

describe("the schedule transport's tables", () => {
  it("answers with the operation table the page mapping layer declares", () => {
    for (const operation of SCHEDULE_TRANSPORT_OPERATIONS) {
      expect(SCHEDULE_RUN_OPERATIONS as readonly string[]).toContain(operation);
    }
  });

  it("classifies exactly the failure codes the page mapping layer declares", () => {
    expect([...SCHEDULE_RUN_FAILURE_CODES]).toEqual([...SCHEDULE_TRANSPORT_FAILURE_CODES]);
  });

  it("names the channel the shared catalogue declares", () => {
    expect(SCHEDULE_RUN_CHANNEL).toBe("bridge:control.schedule.run");
  });
});

describe("the schedule transport's operations", () => {
  it("reads a listing under the pane's claim and forwards the reading", async () => {
    const { invoke, transport } = harnessOf();

    await expect(transport.list()).resolves.toEqual({
      ok: true,
      operation: "list",
      reading: LIST_READING,
    });
    expect(invoke).toHaveBeenCalledWith(SCHEDULE_RUN_CHANNEL, {
      operation: "list",
      claim: CLAIM,
    });
  });

  it("forwards only the conversation filter the caller asked for", async () => {
    const { invoke, transport } = harnessOf();

    await transport.list({ agentId: "agent-a", conversationId: "conv-1" });

    expect(invoke).toHaveBeenCalledWith(SCHEDULE_RUN_CHANNEL, {
      operation: "list",
      conversationId: "conv-1",
      claim: CLAIM,
    });
  });

  it("addresses one task for the four task verbs and the read", async () => {
    const cases = [
      ["get", LIST_READING],
      ["trigger", TRIGGER_READING],
      ["pause", WRITE_READING],
      ["resume", WRITE_READING],
      ["delete", { found: true }],
    ] as const;

    for (const [operation, reading] of cases) {
      const { invoke, transport } = harnessOf(answered(operation, reading));

      const answer = await transport[operation]("task-1");

      expect(answer).toEqual({ ok: true, operation, reading });
      expect(invoke).toHaveBeenCalledWith(SCHEDULE_RUN_CHANNEL, {
        operation,
        taskId: "task-1",
        claim: CLAIM,
      });
    }
  });

  it("asks for a run page under the pane's claim and forwards the page untouched", async () => {
    const page = {
      entries: [],
      total: 0,
      offset: 0,
      limit: 20,
      hasMore: false,
      nextOffset: null,
    };
    const { invoke, transport } = harnessOf(answered("runs", page));

    await expect(transport.runs("task-1", { limit: 20, offset: 40 })).resolves.toEqual({
      ok: true,
      operation: "runs",
      reading: page,
    });
    expect(invoke).toHaveBeenCalledWith(SCHEDULE_RUN_CHANNEL, {
      operation: "runs",
      taskId: "task-1",
      limit: 20,
      offset: 40,
      claim: CLAIM,
    });
  });

  it("sends a create as the typed line, untouched", async () => {
    const reading = {
      state: "invalid",
      issues: [
        {
          code: "missing-flags",
          message: "missing required flags",
          flag: null,
          missing: ["--target"],
        },
      ],
    };
    const { invoke, transport } = harnessOf(answered("create", reading));
    const line = '--cron "0 9 * * *" --prompt "hi"';

    await expect(transport.create(line)).resolves.toEqual({
      ok: true,
      operation: "create",
      reading,
    });
    expect(invoke).toHaveBeenCalledWith(SCHEDULE_RUN_CHANNEL, {
      operation: "create",
      line,
      claim: CLAIM,
    });
  });

  it("forwards a create body inline and a partial update body untouched", async () => {
    const create = { name: "morning check", cron: "0 9 * * *", recurring: true };
    const { invoke, transport } = harnessOf(answered("add", WRITE_READING));

    await transport.add(create);

    expect(invoke).toHaveBeenCalledWith(SCHEDULE_RUN_CHANNEL, {
      operation: "add",
      body: create,
      claim: CLAIM,
    });

    const update = { taskId: "task-1", name: "renamed" };
    const renamed = harnessOf(answered("update", WRITE_READING));

    await renamed.transport.update(update);

    expect(renamed.invoke).toHaveBeenCalledWith(SCHEDULE_RUN_CHANNEL, {
      operation: "update",
      body: update,
      claim: CLAIM,
    });
  });

  it("reads the claim at the moment of the send, not when the transport was built", async () => {
    let claim: SchedulePaneClaim | null = CLAIM;
    const invoke = vi.fn(async () => answered("get", LIST_READING));
    const transport = createScheduleTransport({ bridge: { invoke }, claimOf: () => claim });

    await transport.get("task-1");
    claim = { token: "claim-2", agentId: "agent-b", conversationId: "conv-2" };
    await transport.get("task-1");

    expect(invoke).toHaveBeenLastCalledWith(SCHEDULE_RUN_CHANNEL, {
      operation: "get",
      taskId: "task-1",
      claim: { token: "claim-2", agentId: "agent-b", conversationId: "conv-2" },
    });
  });
});

describe("the schedule transport's refusals", () => {
  it("relays every classified refusal with the engine's own sentence", async () => {
    for (const code of SCHEDULE_RUN_FAILURE_CODES) {
      const reply = { ok: false, code, detail: `the route refused (${code})`, engineText: "no" };
      const { transport } = harnessOf(reply);

      await expect(transport.get("task-1")).resolves.toEqual(reply);
    }
  });

  it("refuses an unbound pane without invoking the bridge", async () => {
    const { invoke, transport } = harnessOf(answered("list"), null);

    await expect(transport.list()).resolves.toEqual({
      ok: false,
      code: "not-claimed",
      detail: SCHEDULE_CLAIM_UNAVAILABLE,
      engineText: null,
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("turns a missing bridge and a rejected invoke into transport-failed", async () => {
    const unreachable = {
      ok: false,
      code: "transport-failed",
      detail: "the schedule channel is not reachable from this window",
      engineText: null,
    };

    await expect(createScheduleTransport(optionsOf()).list()).resolves.toEqual(unreachable);

    const { transport } = harnessOf(new Error("no such channel"));

    await expect(transport.list()).resolves.toEqual(unreachable);
  });

  it("turns an answer of the wrong shape or operation into unreadable-answer", async () => {
    const unreadable = {
      ok: false,
      code: "unreadable-answer",
      detail: "the schedule answer could not be read",
      engineText: null,
    };
    const fixtures = [
      { ok: true, operation: "list" },
      answered("get", LIST_READING),
      { ok: "yes", operation: "list", reading: LIST_READING },
      { ok: true, operation: "list", reading: "not a record" },
      { ok: false, code: "made-up", detail: "nope", engineText: null },
      { ok: false, code: "timeout", detail: "nope", engineText: 7 },
    ];

    for (const fixture of fixtures) {
      const { transport } = harnessOf(fixture);

      await expect(transport.list()).resolves.toEqual(unreadable);
    }
  });
});
