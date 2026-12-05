/**
 * The schedule actions: one transport port, every command, every answer.
 *
 * A write receipt never carries `next_run_at`; each one returns a read-back
 * contract naming the read that answers it. Trigger is the exception whose
 * transport failure is not a failure: a timeout, a lost connection or an
 * unreadable reply leaves the run's outcome unknown, so the answer points at the
 * run history and never asks for a retry.
 */

import type { EngineClientError } from "./errors.js";
import {
  NEXT_RUN_NOT_IN_RECEIPT,
  asRecord,
  decodeScheduleRunPage,
  decodeScheduleTask,
  readBoolean,
  readNullableString,
} from "./schedule-codec.js";
import type { ScheduleRunPage, ScheduleTaskView } from "./schedule-codec.js";
import { failure, failureOf, invalid, malformedReply, requiredText } from "./schedule-contract.js";
import type {
  ScheduleAction,
  ScheduleActions,
  ScheduleAddInput,
  ScheduleCommandPort,
  ScheduleDeleteReceipt,
  ScheduleListBody,
  ScheduleListInput,
  ScheduleReadback,
  ScheduleRequestBody,
  ScheduleResult,
  ScheduleRunsInput,
  ScheduleTriggerReceipt,
  ScheduleUpdateInput,
  ScheduleWriteReceipt,
} from "./schedule-contract.js";
import {
  buildScheduleAddBody,
  buildScheduleRunsBody,
  buildScheduleUpdateBody,
} from "./schedule-request.js";
import type { CommandResult } from "./types.js";

/* The actions -------------------------------------------------------------- */

/** Send one request and contain a port that throws instead of answering. */
async function sendCommand(
  port: ScheduleCommandPort,
  action: ScheduleAction,
  body: ScheduleRequestBody,
): Promise<CommandResult> {
  try {
    return await port({ action, body });
  } catch {
    return {
      ok: false,
      error: {
        code: "SEND_FAILED",
        detail: "the schedule command port threw before it could answer",
      },
    };
  }
}

/** Read the optional `task` and `warning` of a write reply. */
function writeReceipt(
  payload: Record<string, unknown>,
  readback: ScheduleReadback,
): ScheduleWriteReceipt {
  const rawTask = payload["task"];
  return {
    task: rawTask === undefined || rawTask === null ? null : decodeScheduleTask(rawTask, "receipt"),
    warning: readNullableString(payload["warning"]),
    nextRunAt: NEXT_RUN_NOT_IN_RECEIPT,
    readback,
  };
}

/** The decoded task of one get answer; `found: false` is a not-found failure. */
function decodeGetResult(result: CommandResult): ScheduleResult<ScheduleTaskView> {
  if (!result.ok) {
    return { ok: false, error: failureOf(result.error) };
  }
  const payload = asRecord(result.data);
  if (payload === null) {
    return malformedReply("task");
  }
  const found = readBoolean(payload["found"]);
  if (found === false) {
    return { ok: false, error: failure("not-found", "the engine reported no task with that id") };
  }
  if (found !== true) {
    return malformedReply("found");
  }
  const task = decodeScheduleTask(payload["task"], "get");
  return task === null ? malformedReply("task") : { ok: true, value: task };
}

/** Map a pause/resume acknowledgement, whose `found` separates a refusal. */
function decodeFoundResult(
  result: CommandResult,
  taskId: string,
): ScheduleResult<ScheduleWriteReceipt> {
  if (!result.ok) {
    return { ok: false, error: failureOf(result.error) };
  }
  const payload = asRecord(result.data);
  if (payload === null) {
    return malformedReply("task");
  }
  const found = readBoolean(payload["found"]);
  if (found === false) {
    return { ok: false, error: failure("not-found", "the engine reported no task with that id") };
  }
  if (found !== true) {
    return malformedReply("found");
  }
  return { ok: true, value: writeReceipt(payload, { action: "get", taskId }) };
}

/** One `unknown` trigger receipt: the run may have started, so no retry. */
function triggerUnknown(
  taskId: string,
  cause: EngineClientError["code"] | "malformed-reply",
): ScheduleResult<ScheduleTriggerReceipt> {
  return {
    ok: true,
    value: {
      state: "unknown",
      task: null,
      cause,
      nextRunAt: NEXT_RUN_NOT_IN_RECEIPT,
      readback: { action: "runs", taskId },
      guidance: "read-run-log",
    },
  };
}

/**
 * Map a trigger answer. Only `success` with `found: true` is `started`; every
 * transport outcome that leaves processing unknown is `unknown`, never a failure.
 */
function decodeTriggerResult(
  result: CommandResult,
  taskId: string,
): ScheduleResult<ScheduleTriggerReceipt> {
  if (!result.ok) {
    const cause = result.error.code;
    if (cause === "UNKNOWN_COMMAND" || cause === "REJECTED" || cause === "AUTH_FAILED") {
      return { ok: false, error: failureOf(result.error) };
    }
    return triggerUnknown(taskId, cause);
  }
  const payload = asRecord(result.data);
  if (payload === null) {
    return triggerUnknown(taskId, "malformed-reply");
  }
  const found = readBoolean(payload["found"]);
  if (found === false) {
    return { ok: false, error: failure("not-found", "the engine reported no task with that id") };
  }
  if (found !== true) {
    return triggerUnknown(taskId, "malformed-reply");
  }
  const rawTask = payload["task"];
  return {
    ok: true,
    value: {
      state: "started",
      task:
        rawTask === undefined || rawTask === null ? null : decodeScheduleTask(rawTask, "receipt"),
      cause: null,
      nextRunAt: NEXT_RUN_NOT_IN_RECEIPT,
      readback: { action: "get", taskId },
      guidance: null,
    },
  };
}

/**
 * Bind the actions to one transport port. Every method validates its input
 * before anything is sent, resolves a failure as a value, and never rejects.
 * A write receipt's `nextRunAt` is always `not-in-receipt`; its `readback` says
 * which read answers it.
 */
export function createScheduleActions(port: ScheduleCommandPort): ScheduleActions {
  const list = async (
    input?: ScheduleListInput,
  ): Promise<ScheduleResult<readonly ScheduleTaskView[]>> => {
    const agentId = input?.agentId === undefined ? undefined : requiredText(input.agentId);
    const conversationId =
      input?.conversationId === undefined ? undefined : requiredText(input.conversationId);
    if (agentId === null || conversationId === null) {
      return invalid("a list filter must be a non-empty id");
    }
    const body: ScheduleListBody = {
      ...(agentId !== undefined ? { agent_id: agentId } : {}),
      ...(conversationId !== undefined ? { conversation_id: conversationId } : {}),
    };
    const result = await sendCommand(port, "list", body);
    if (!result.ok) {
      return { ok: false, error: failureOf(result.error) };
    }
    const payload = asRecord(result.data);
    const rawTasks = payload?.["tasks"];
    if (!Array.isArray(rawTasks)) {
      return malformedReply("tasks");
    }
    const tasks: ScheduleTaskView[] = [];
    for (const rawTask of rawTasks) {
      const task = decodeScheduleTask(rawTask, "list");
      if (task === null) {
        return malformedReply("task");
      }
      tasks.push(task);
    }
    return { ok: true, value: tasks };
  };

  const get = async (taskId: string): Promise<ScheduleResult<ScheduleTaskView>> => {
    const id = requiredText(taskId);
    if (id === null) {
      return invalid("a read needs a task id");
    }
    return decodeGetResult(await sendCommand(port, "get", { task_id: id }));
  };

  const add = async (input: ScheduleAddInput): Promise<ScheduleResult<ScheduleWriteReceipt>> => {
    const body = buildScheduleAddBody(input);
    if (!body.ok) {
      return body;
    }
    const result = await sendCommand(port, "add", body.value);
    if (!result.ok) {
      return { ok: false, error: failureOf(result.error) };
    }
    const payload = asRecord(result.data);
    if (payload === null) {
      return malformedReply("task");
    }
    const rawTask = payload["task"];
    const task =
      rawTask === undefined || rawTask === null ? null : decodeScheduleTask(rawTask, "receipt");
    return {
      ok: true,
      value: {
        task,
        warning: readNullableString(payload["warning"]),
        nextRunAt: NEXT_RUN_NOT_IN_RECEIPT,
        readback:
          task === null
            ? { action: "list", agentId: body.value.agent_id }
            : { action: "get", taskId: task.id },
      },
    };
  };

  const update = async (
    input: ScheduleUpdateInput,
  ): Promise<ScheduleResult<ScheduleWriteReceipt>> => {
    const body = buildScheduleUpdateBody(input);
    if (!body.ok) {
      return body;
    }
    const result = await sendCommand(port, "update", body.value);
    if (!result.ok) {
      return { ok: false, error: failureOf(result.error) };
    }
    const payload = asRecord(result.data);
    if (payload === null) {
      return malformedReply("task");
    }
    return {
      ok: true,
      value: writeReceipt(payload, { action: "get", taskId: body.value.task_id }),
    };
  };

  const runs = async (input: ScheduleRunsInput): Promise<ScheduleResult<ScheduleRunPage>> => {
    const body = buildScheduleRunsBody(input);
    if (!body.ok) {
      return body;
    }
    const result = await sendCommand(port, "runs", body.value);
    if (!result.ok) {
      return { ok: false, error: failureOf(result.error) };
    }
    const payload = asRecord(result.data);
    const page = payload === null ? null : decodeScheduleRunPage(payload["page"]);
    return page === null ? malformedReply("page") : { ok: true, value: page };
  };

  const trigger = async (taskId: string): Promise<ScheduleResult<ScheduleTriggerReceipt>> => {
    const id = requiredText(taskId);
    if (id === null) {
      return invalid("a trigger needs a task id");
    }
    return decodeTriggerResult(await sendCommand(port, "trigger", { task_id: id }), id);
  };

  const pause = async (taskId: string): Promise<ScheduleResult<ScheduleWriteReceipt>> => {
    const id = requiredText(taskId);
    if (id === null) {
      return invalid("a pause needs a task id");
    }
    return decodeFoundResult(await sendCommand(port, "pause", { task_id: id }), id);
  };

  const resume = async (
    taskId: string,
    scheduledFor?: string,
  ): Promise<ScheduleResult<ScheduleWriteReceipt>> => {
    const id = requiredText(taskId);
    if (id === null) {
      return invalid("a resume needs a task id");
    }
    if (scheduledFor !== undefined && scheduledFor.trim() === "") {
      return invalid("a resume instant must not be empty");
    }
    return decodeFoundResult(
      await sendCommand(port, "resume", {
        task_id: id,
        ...(scheduledFor !== undefined ? { scheduled_for: scheduledFor } : {}),
      }),
      id,
    );
  };

  const remove = async (taskId: string): Promise<ScheduleResult<ScheduleDeleteReceipt>> => {
    const id = requiredText(taskId);
    if (id === null) {
      return invalid("a delete needs a task id");
    }
    const result = await sendCommand(port, "delete", { task_id: id });
    if (!result.ok) {
      return { ok: false, error: failureOf(result.error) };
    }
    const payload = asRecord(result.data);
    const found = payload === null ? null : readBoolean(payload["found"]);
    return found === null ? malformedReply("found") : { ok: true, value: { found } };
  };

  return { list, get, add, update, runs, trigger, pause, resume, delete: remove };
}
