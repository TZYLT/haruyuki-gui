/**
 * The child's one device control frame: what the extension host's maintenance
 * route can and cannot receive.
 *
 * The frame exists because the merger folds device updates inside the core
 * child, so this is the only way the host projection sees a device change. The
 * cases pin the boundary that keeps it narrow: the process view and its two
 * identity facts travel, every other device setting stays in the child, and a
 * payload that is not a process view produces no frame at all.
 */

import { describe, expect, it } from "vitest";

import type { MergerChange } from "@haruyuki/core";

import { deviceProcessesFrame } from "../command-service.js";

/** One engine device payload, as the merger keeps it. */
function devicePayload(overrides: Record<string, unknown> = {}): MergerChange {
  return {
    authorAgentId: "agent-ada",
    runtimeAgentId: "agent-ada",
    subagentId: null,
    conversationId: "conv-1",
    at: 1,
    kind: "state.device",
    value: {
      runtime: { agent_id: "agent-ada", conversation_id: "conv-1" },
      event_seq: 12,
      device_status: {
        permission_mode: "allow-all",
        current_working_directory: "C:/work",
        background_processes: [
          {
            process_id: "monitor-1",
            kind: "monitor",
            description: "watch the build",
            source: "command",
            started_at_ms: 1_700_000_000_000,
            status: "running",
            persistent: true,
          },
        ],
      },
      ...overrides,
    },
  } as MergerChange;
}

describe("deviceProcessesFrame", () => {
  it("carries the process view and the pair, and nothing else", () => {
    const frame = deviceProcessesFrame(devicePayload());

    expect(frame).not.toBeNull();
    expect(frame).toMatchObject({
      v: 1,
      ch: "control",
      seq: 0,
      t: "device.processes",
      body: {
        runtime: { agent_id: "agent-ada", conversation_id: "conv-1" },
        event_seq: 12,
      },
    });

    // The settings a page can already read do not travel: the frame is not a
    // second, wider device status.
    const body = frame?.body as Record<string, unknown>;
    const device = body["device_status"] as Record<string, unknown>;

    expect(device["background_processes"]).toHaveLength(1);
    expect(device["permission_mode"]).toBeUndefined();
    expect(device["current_working_directory"]).toBeUndefined();

    // The row keeps the engine's own fields, which is what lets the projection
    // report a running monitor with its source and persistence.
    expect((device["background_processes"] as readonly unknown[])[0]).toEqual({
      process_id: "monitor-1",
      kind: "monitor",
      description: "watch the build",
      source: "command",
      started_at_ms: 1_700_000_000_000,
      status: "running",
      persistent: true,
    });
  });

  it("keeps an empty process list: nothing running is still an answer", () => {
    const payload = devicePayload({
      device_status: { background_processes: [] },
    });

    expect(deviceProcessesFrame(payload)?.body).toMatchObject({
      device_status: { background_processes: [] },
    });
  });

  it("drops an event number the payload did not carry", () => {
    const payload = devicePayload();

    expect(deviceProcessesFrame(payload)?.body).toMatchObject({ event_seq: 12 });

    const withoutSeq = devicePayload({ event_seq: undefined });

    expect(deviceProcessesFrame(withoutSeq)?.body).toMatchObject({ event_seq: null });
  });

  it("sends no frame for a device payload this build cannot read", () => {
    for (const value of [
      { device_status: { background_processes: [] } },
      { runtime: { agent_id: "", conversation_id: "conv-1" }, device_status: {} },
      { runtime: {}, device_status: { background_processes: [] } },
      { runtime: { agent_id: "a", conversation_id: "c" } },
      { runtime: { agent_id: "a", conversation_id: "c" }, device_status: {} },
      {
        runtime: { agent_id: "a", conversation_id: "c" },
        device_status: { background_processes: 3 },
      },
    ]) {
      expect(deviceProcessesFrame({ ...devicePayload(), value } as MergerChange)).toBeNull();
    }
  });

  it("sends no frame for a change that is not a device update", () => {
    const loop = {
      ...devicePayload(),
      kind: "state.loop",
    } as MergerChange;

    expect(deviceProcessesFrame(loop)).toBeNull();

    const passthrough = {
      authorAgentId: null,
      runtimeAgentId: "agent-ada",
      subagentId: null,
      conversationId: "conv-1",
      at: 1,
      kind: "passthrough",
      type: "memory_updated",
      raw: {},
    } as MergerChange;

    expect(deviceProcessesFrame(passthrough)).toBeNull();
  });
});
