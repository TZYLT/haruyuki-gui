/**
 * The shared scheduled-task channel: one name, one payload, one answer.
 *
 * The route's own test drives the handler over fakes; this file pins the half
 * the page and the preload see. Four drifts are possible and each is checked
 * here: the catalogue's name against the registrar's literal, the payload
 * spelling the renderer sends against the main process's decoder, the failure
 * codes the renderer branches on against the ones the route answers, and the
 * catalogue's declaration against the preload allowlist. No Electron is
 * involved: every module below is pure.
 */

import { describe, expect, it } from "vitest";

import { parseScheduleAdd } from "@haruyuki/core";

import {
  CHANNEL_ALLOWLIST,
  SCHEDULE_RUN_CHANNEL,
  SCHEDULE_RUN_FAILURE_CODES,
  SCHEDULE_RUN_OPERATIONS,
  guardChannel,
  validateChannelName,
  type ScheduleListRunPayload,
  type ScheduleTaskRunPayload,
} from "../bridge.js";
import {
  SCHEDULE_CREATE_EXAMPLE,
  type ScheduleCreateRunPayload,
  type ScheduleRunsRunPayload,
} from "../channels/schedule.js";
import {
  SCHEDULE_IPC_FAILURE_CODES,
  SCHEDULE_RUN_IPC_CHANNEL,
  readScheduleIpcRequest,
} from "../../main/runtime/schedule-ipc.js";
import {
  SCHEDULE_TRANSPORT_FAILURE_CODES,
  SCHEDULE_TRANSPORT_OPERATIONS,
} from "../../renderer/schedule-page-state.js";

/** The pane claim every payload in this file presents. */
const CLAIM = {
  token: "claim-1",
  agentId: "agent-a",
  conversationId: "conv-1",
} as const;

describe("the schedule channel", () => {
  it("is the same literal the registrar answers on", () => {
    expect(SCHEDULE_RUN_CHANNEL).toBe(SCHEDULE_RUN_IPC_CHANNEL);
  });

  it("passes the name grammar and the preload allowlist", () => {
    expect(validateChannelName(SCHEDULE_RUN_CHANNEL).ok).toBe(true);
    expect(guardChannel(SCHEDULE_RUN_CHANNEL).ok).toBe(true);
    expect(CHANNEL_ALLOWLIST).toContain(SCHEDULE_RUN_CHANNEL);
  });

  it("answers with the same failure codes the renderer branches on", () => {
    expect([...SCHEDULE_RUN_FAILURE_CODES]).toEqual([...SCHEDULE_IPC_FAILURE_CODES]);
    expect([...SCHEDULE_RUN_FAILURE_CODES]).toEqual([...SCHEDULE_TRANSPORT_FAILURE_CODES]);
  });

  it("declares every operation the page's transport can send", () => {
    for (const operation of SCHEDULE_TRANSPORT_OPERATIONS) {
      expect(SCHEDULE_RUN_OPERATIONS as readonly string[]).toContain(operation);
    }
  });
});

describe("the shared payload", () => {
  it("is the spelling the main process decodes", () => {
    const list: ScheduleListRunPayload = {
      operation: "list",
      conversationId: "conv-1",
      claim: { ...CLAIM },
    };

    expect(readScheduleIpcRequest(list)).toEqual({
      operation: "list",
      conversationId: "conv-1",
      claim: CLAIM,
    });

    const get: ScheduleTaskRunPayload = {
      operation: "get",
      taskId: "task-1",
      claim: { ...CLAIM },
    };

    expect(readScheduleIpcRequest(get)).toEqual({
      operation: "get",
      taskId: "task-1",
      claim: CLAIM,
    });
  });

  it("refuses a payload that names no claim or an unknown operation", () => {
    expect(readScheduleIpcRequest({ operation: "list" })).toBeNull();
    expect(readScheduleIpcRequest({ operation: "clear", claim: CLAIM })).toBeNull();
  });

  it("decodes a run-history request and keeps its paging members", () => {
    const request: ScheduleRunsRunPayload = {
      operation: "runs",
      taskId: "task-1",
      limit: 20,
      offset: 40,
      claim: { ...CLAIM },
    };

    expect(readScheduleIpcRequest(request)).toEqual({
      operation: "runs",
      taskId: "task-1",
      limit: 20,
      offset: 40,
      claim: CLAIM,
    });

    // A page size outside the engine's range is refused here, not clamped later.
    expect(readScheduleIpcRequest({ ...request, limit: 0 })).toBeNull();
    expect(readScheduleIpcRequest({ ...request, offset: -1 })).toBeNull();
  });

  it("decodes a create request as the typed line, never as a body", () => {
    const request: ScheduleCreateRunPayload = {
      operation: "create",
      line: '--cron "0 9 * * *" --prompt "hi" --target new --visible',
      claim: { ...CLAIM },
    };

    expect(readScheduleIpcRequest(request)).toEqual({
      operation: "create",
      line: '--cron "0 9 * * *" --prompt "hi" --target new --visible',
      claim: CLAIM,
    });

    expect(readScheduleIpcRequest({ ...request, line: "   " })).toBeNull();
  });
});

describe("the create example", () => {
  it("is a line the engine client's own grammar parses", () => {
    const parsed = parseScheduleAdd(SCHEDULE_CREATE_EXAMPLE, {
      now: new Date("2026-01-01T00:00:00.000Z"),
    });

    // A sample the form recommends and the parser refuses would be a trap; this
    // assertion is what keeps the two in one place.
    expect(parsed.kind).toBe("parsed");
  });
});
