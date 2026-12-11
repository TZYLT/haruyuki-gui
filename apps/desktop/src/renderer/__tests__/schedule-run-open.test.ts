/**
 * The schedule run log's "open that run" verb.
 *
 * The cases pin the three destinations a run record can have: an ordinary
 * conversation through the history route, a hidden record through the settings
 * page's read-only reader, and a record neither route reads -- which is reported as
 * a missing target carrying the engine's own sentence. A window showing another
 * agent is refused rather than opened, because hidden records are read per agent.
 */

import { describe, expect, it, vi } from "vitest";

import { CONVERSATION_HISTORY_CHANNEL } from "../../shared/bridge.js";
import { SETTINGS_CHANNELS } from "../../shared/bridge.js";
import type { SettingsActionsBridge } from "../settings-actions.js";
import { createScheduleRunOpen, type ScheduleRunOpenPorts } from "../schedule-run-open.js";

/** One history page with no messages and the stated error. */
function historyPage(error: string | null): Record<string, unknown> {
  return { blocks: [], hasMore: false, cursor: null, error };
}

/** One hidden-record answer for one conversation. */
function hiddenRecord(agentId: string, conversationId: string): Record<string, unknown> {
  return {
    ok: true,
    conversation: {
      id: conversationId,
      agentId,
      title: "A run",
      updatedAt: null,
      messageCount: 0,
      blocks: [],
    },
  };
}

/** One fake bridge answering the two routes by channel. */
function bridgeWith(answers: {
  readonly history: Record<string, unknown>;
  readonly hidden?: Record<string, unknown>;
}): SettingsActionsBridge & { readonly calls: string[] } {
  const calls: string[] = [];

  return {
    calls,
    invoke: async (channel, payload) => {
      if (channel === CONVERSATION_HISTORY_CHANNEL) return answers.history;

      if (channel === SETTINGS_CHANNELS.invoke) {
        const action = (payload as { action?: unknown }).action;

        calls.push(typeof action === "string" ? action : "?");

        return action === "hiddenRead" ? answers.hidden : { ok: true, scope: null, generation: 1 };
      }

      return undefined;
    },
    on: () => () => undefined,
  };
}

/** @param overrides the facts and destinations the verb uses @returns the ports */
function portsOf(overrides: Partial<ScheduleRunOpenPorts>): ScheduleRunOpenPorts {
  return {
    bridge: null,
    currentAgentId: () => "agent-a",
    generation: async () => 7,
    openConversation: () => undefined,
    openHiddenRecords: () => true,
    ...overrides,
  };
}

const REQUEST = { conversationId: "conv-1", agentId: "agent-a", runId: "run-9" };

describe("createScheduleRunOpen", () => {
  it("opens an ordinary conversation through the history route", async () => {
    const openConversation = vi.fn();
    const openHiddenRecords = vi.fn();
    const bridge = bridgeWith({ history: historyPage(null) });

    const open = createScheduleRunOpen(
      portsOf({
        bridge,
        openConversation,
        openHiddenRecords,
      }),
    );

    await expect(open(REQUEST)).resolves.toEqual({
      ok: true,
      value: { state: "opened", readOnly: false },
    });

    expect(openConversation).toHaveBeenCalledWith({
      agentId: "agent-a",
      conversationId: "conv-1",
      runId: "run-9",
    });
    expect(openHiddenRecords).not.toHaveBeenCalled();
  });

  it("opens a hidden record read-only in the settings page", async () => {
    const openConversation = vi.fn();
    const openHiddenRecords = vi.fn(() => true);
    const bridge = bridgeWith({
      history: historyPage("EACCES: the record is not a live conversation"),
      hidden: hiddenRecord("agent-a", "conv-1"),
    });

    const open = createScheduleRunOpen(portsOf({ bridge, openConversation, openHiddenRecords }));

    await expect(open(REQUEST)).resolves.toEqual({
      ok: true,
      value: { state: "opened", readOnly: true },
    });

    expect(openConversation).not.toHaveBeenCalled();
    expect(openHiddenRecords).toHaveBeenCalledWith("agent-a");
    expect(bridge.calls).toContain("hiddenRead");
  });

  it("refuses a hidden record whose agent this window is not showing", async () => {
    const openHiddenRecords = vi.fn(() => true);
    const bridge = bridgeWith({
      history: historyPage("not a live conversation"),
      hidden: hiddenRecord("agent-a", "conv-1"),
    });

    const open = createScheduleRunOpen(
      portsOf({ bridge, currentAgentId: () => "agent-b", openHiddenRecords }),
    );

    const result = await open(REQUEST);

    expect(result.ok).toBe(false);
    expect(openHiddenRecords).not.toHaveBeenCalled();
  });

  it("reports a target neither route reads, with the engine's own sentence", async () => {
    const bridge = bridgeWith({
      history: historyPage("the conversation was deleted"),
      hidden: { ok: false, error: { code: "not-found", message: "no such record" } },
    });

    const result = await createScheduleRunOpen(portsOf({ bridge }))(REQUEST);

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("not-found");
    expect(result.error.engineText).toBe("the conversation was deleted");
  });

  it("refuses a record that names no agent", async () => {
    const bridge = bridgeWith({ history: historyPage(null) });
    const result = await createScheduleRunOpen(portsOf({ bridge }))({ ...REQUEST, agentId: null });

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("refused");
  });

  it("answers unavailable when the window has no bridge", async () => {
    const result = await createScheduleRunOpen(portsOf({}))(REQUEST);

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("unavailable");
  });
});
