/**
 * A transcript notice is not a round of work.
 *
 * The chain walked here is the shipped one: raw engine frames in, selector
 * values out. It has to be, because the defect this file pins lived in the seam
 * between two layers that each looked right on its own. The engine reports a
 * command's progress as transcript messages (`slash_command_start`,
 * `slash_command_end`) and answers it on the same connection; the merge layer
 * hands every whole message on as `message.final`, which is correct for the
 * transcript; the turn table then opened a record for the notice, which is not
 * a round of work, and nothing ever closed it. A row read "still writing" and a
 * sidebar counted running work until the process restarted.
 *
 * So each case below states what a user can reach instead of only what one
 * function returned:
 *
 * - the turn table's own snapshot (how many records, how many open);
 * - `entity.turns` (the list the sidebar counts running work from);
 * - `view.nav` (the row a conversation list draws "Responding"/`streaming` from).
 *
 * The controls matter as much as the fix. A real turn must still open and
 * close, a notice arriving *inside* a real turn must still be attributed to it,
 * an injected prompt must still be one turn, and an approval must still hold its
 * turn open and still count. Refusing notices as openers is only correct if
 * none of those moved.
 */

import type { SelectResult, TurnEntity } from "@haruyuki/protocol";
import { describe, expect, it } from "vitest";

import type { EngineEventEnvelope, EngineEventFrame } from "../engine/client/index.js";
import { createEventMerger } from "../merge/event-merger.js";

import { createSessionStore } from "./store.js";

const AGENT = "agent-a";
const CONVERSATION = "c-1";

/** The engine's monotonically increasing frame numbering, as the channel saw it. */
let seq = 0;

/** The next sequence number, exactly as the engine's own counter would move. */
function nextSeq(): number {
  seq += 1;

  return seq;
}

/** An ISO timestamp for a frame body; only echoed by the merger. */
function stamp(atMs: number): string {
  return new Date(atMs).toISOString();
}

/**
 * One `stream_delta` frame, enveloped the way the engine client envelopes one.
 *
 * @param delta the wire's `delta` block
 * @param atMs receive time on this process's clock
 */
function streamDelta(delta: Record<string, unknown>, atMs: number): EngineEventFrame {
  const eventSeq = nextSeq();

  const envelope: EngineEventEnvelope = {
    event_seq: eventSeq,
    runtime: { agent_id: AGENT, conversation_id: CONVERSATION },
    emitted_at: stamp(atMs),
    idempotency_key: `frame-${String(eventSeq)}`,
  };

  return {
    type: "stream_delta",
    raw: {
      type: "stream_delta",
      delta,
      runtime: { agent_id: AGENT, conversation_id: CONVERSATION },
      event_seq: eventSeq,
      emitted_at: stamp(atMs),
      idempotency_key: `frame-${String(eventSeq)}`,
    },
    at: atMs,
    envelope,
  };
}

/** A command's start notice, exactly as the probe recording carried it. */
function slashStart(atMs: number, commandId: string, input: string): EngineEventFrame {
  return streamDelta(
    {
      type: "message",
      id: `lifecycle-start-${String(atMs)}`,
      date: stamp(atMs),
      message_type: "slash_command_start",
      command_id: commandId,
      input,
    },
    atMs,
  );
}

/** A command's end notice, with the result the engine computed. */
function slashEnd(
  atMs: number,
  commandId: string,
  input: string,
  output: string,
  success = true,
): EngineEventFrame {
  return streamDelta(
    {
      type: "message",
      id: `lifecycle-end-${String(atMs)}`,
      date: stamp(atMs),
      message_type: "slash_command_end",
      command_id: commandId,
      input,
      output,
      success,
    },
    atMs,
  );
}

/** The user's turn opener, which is a whole message rather than a delta. */
function userMessage(atMs: number): EngineEventFrame {
  return streamDelta(
    {
      type: "message",
      id: `user-msg-${String(atMs)}`,
      date: stamp(atMs),
      message_type: "user_message",
      content: "hello",
    },
    atMs,
  );
}

/** One assistant text delta inside the open turn. */
function assistantDelta(atMs: number, seqId = 1): EngineEventFrame {
  return streamDelta(
    {
      type: "message",
      id: "ui-msg-1",
      date: stamp(atMs),
      message_type: "assistant_message",
      content: [{ type: "text", text: "pong" }],
      run_id: "local-run-1",
      seq_id: seqId,
    },
    atMs,
  );
}

/** The engine's stop reason, which is the only close signal for a turn. */
function stopReason(atMs: number, reason = "end_turn", seqId = 2): EngineEventFrame {
  return streamDelta(
    {
      message_type: "stop_reason",
      stop_reason: reason,
      run_id: "local-run-1",
      seq_id: seqId,
    },
    atMs,
  );
}

/** A transcript notice the engine emits on its own, not a message from anyone. */
function statusNote(atMs: number): EngineEventFrame {
  return streamDelta(
    {
      type: "message",
      id: `lifecycle-status-${String(atMs)}`,
      date: stamp(atMs),
      message_type: "status",
      message: "Recall has no transcript index yet.",
      level: "info",
    },
    atMs,
  );
}

/** An approval request, which belongs to the turn that is asking. */
function approvalRequest(atMs: number, requestId: string): EngineEventFrame {
  const eventSeq = nextSeq();

  return {
    type: "control_request",
    raw: { type: "control_request", request_id: requestId },
    at: atMs,
    envelope: {
      event_seq: eventSeq,
      runtime: { agent_id: AGENT, conversation_id: CONVERSATION },
      emitted_at: stamp(atMs),
      idempotency_key: `frame-${String(eventSeq)}`,
    },
  };
}

/** Each session's merger, so one case replays one continuous engine stream. */
const mergers = new WeakMap<object, ReturnType<typeof createEventMerger>>();

/** A store with one agent and one conversation, as a shell seeds it. */
function seededStore() {
  // A new session is a new engine stream, numbered from one again.
  seq = 0;

  const store = createSessionStore();

  store.ingestAgents([{ id: AGENT, name: "Agent A" }]);
  store.ingestConversations(
    [{ id: CONVERSATION, agent_id: AGENT, last_message_at: "2026-12-04T00:00:00.000Z" }],
    { hasMore: false },
  );
  mergers.set(store, createEventMerger({ agentId: AGENT }));

  return store;
}

/** Feed frames through the real merger, then the real store, in order. */
function replay(
  store: ReturnType<typeof createSessionStore>,
  frames: readonly EngineEventFrame[],
): void {
  const merger = mergers.get(store);

  if (merger === undefined) {
    throw new Error("replay needs a store built by seededStore");
  }

  for (const frame of frames) {
    for (const change of merger.ingest(frame)) {
      store.ingest(change);
    }
  }
}

/** One selector run, keeping only the value this suite reads. */
function valueOf(
  store: ReturnType<typeof createSessionStore>,
  selector: string,
  params: Readonly<Record<string, unknown>>,
): unknown {
  const result = store.select({ instanceId: "probe", selector, params }) as SelectResult;

  return result.value;
}

/** The turn records the session holds, as the sidebar's counter reads them. */
function turnsOf(store: ReturnType<typeof createSessionStore>): readonly TurnEntity[] {
  const value = valueOf(store, "entity.turns", { conversationId: CONVERSATION });

  return Array.isArray(value) ? (value as readonly TurnEntity[]) : [];
}

/** The running-work count a sidebar draws as "Concurrent work". */
function concurrentWork(store: ReturnType<typeof createSessionStore>): number {
  return turnsOf(store).filter((turn) => turn.open === true).length;
}

/** The selected conversation's navigation row, which the tree draws. */
function navRow(
  store: ReturnType<typeof createSessionStore>,
): { readonly streaming?: unknown; readonly badge?: unknown } | null {
  const value = valueOf(store, "view.nav", {
    agentId: AGENT,
    pinned: [],
    hasMore: false,
  }) as { readonly rows?: readonly Record<string, unknown>[] } | null;

  const row = value?.rows?.[0];

  return row === undefined ? null : row;
}

/** Whether the tree would draw the conversation as responding. */
function treeResponding(store: ReturnType<typeof createSessionStore>): boolean {
  return navRow(store)?.streaming === true;
}

describe("a command transcript opens no turn", () => {
  it("leaves nothing running after a mod command that only prints", () => {
    const store = seededStore();

    replay(store, [
      slashStart(1_000, "lab-out", "/lab-out alpha"),
      slashEnd(1_001, "lab-out", "/lab-out alpha", "lab-out:alpha"),
    ]);

    // No record at all: not an open one waiting for a close that never comes.
    expect(turnsOf(store)).toEqual([]);
    expect(concurrentWork(store)).toBe(0);
    expect(treeResponding(store)).toBe(false);
  });

  it("leaves nothing running after a command the engine refused", () => {
    const store = seededStore();

    replay(store, [
      slashStart(2_000, "lab-nope", "/lab-nope"),
      slashEnd(2_001, "lab-nope", "/lab-nope", "Unknown command: lab-nope", false),
    ]);

    expect(turnsOf(store)).toEqual([]);
    expect(concurrentWork(store)).toBe(0);
    expect(treeResponding(store)).toBe(false);
  });

  it("leaves nothing running after a standalone status notice", () => {
    const store = seededStore();

    replay(store, [statusNote(3_000)]);

    expect(turnsOf(store)).toEqual([]);
    expect(concurrentWork(store)).toBe(0);
  });

  it("still hands the command's own messages to the transcript layer", () => {
    const store = seededStore();

    // The fix is in the turn table, not in the merge loop: the notices are
    // still delivered as whole messages, so the transcript keeps its receipt
    // line. Only their reading as a round of work changed.
    const merger = createEventMerger({ agentId: AGENT });
    const changes = [
      ...merger.ingest(slashStart(4_000, "lab-out", "/lab-out alpha")),
      ...merger.ingest(slashEnd(4_001, "lab-out", "/lab-out alpha", "lab-out:alpha")),
    ];

    expect(changes.map((change) => change.kind)).toEqual(["message.final", "message.final"]);
    expect(
      changes.map((change) => (change.kind === "message.final" ? change.messageType : null)),
    ).toEqual(["slash_command_start", "slash_command_end"]);

    for (const change of changes) store.ingest(change);

    expect(turnsOf(store)).toEqual([]);
  });
});

describe("a real turn is unaffected", () => {
  it("opens on the user's message, shows running work while writing, and closes", () => {
    const store = seededStore();

    replay(store, [userMessage(5_000)]);

    expect(concurrentWork(store)).toBe(1);
    expect(treeResponding(store)).toBe(true);

    replay(store, [assistantDelta(5_001)]);

    expect(turnsOf(store)).toHaveLength(1);
    expect(concurrentWork(store)).toBe(1);

    replay(store, [stopReason(5_002)]);

    expect(turnsOf(store)).toHaveLength(1);
    expect(turnsOf(store)[0]?.open).toBe(false);
    expect(concurrentWork(store)).toBe(0);
    expect(treeResponding(store)).toBe(false);
  });

  it("attributes a notice that arrives inside the turn instead of dropping it", () => {
    const store = seededStore();

    replay(store, [userMessage(6_000), statusNote(6_001), stopReason(6_002)]);

    // One record, closed, and the notice did not become a turn of its own.
    expect(turnsOf(store)).toHaveLength(1);
    expect(turnsOf(store)[0]?.open).toBe(false);
  });

  it("keeps a prompt-injecting command as one turn, with no extra record from its notices", () => {
    const store = seededStore();

    replay(store, [
      slashStart(7_000, "lab-prompt", "/lab-prompt hello"),
      slashEnd(7_001, "lab-prompt", "/lab-prompt hello", "Running /lab-prompt..."),
      userMessage(7_002),
      assistantDelta(7_003),
      stopReason(7_004),
    ]);

    // Exactly one turn, and the command's own notices did not add a second.
    expect(turnsOf(store)).toHaveLength(1);
    expect(turnsOf(store)[0]?.open).toBe(false);
    expect(concurrentWork(store)).toBe(0);
    expect(treeResponding(store)).toBe(false);
  });

  it("holds the turn open and counts the approval while a person is asked", () => {
    const store = seededStore();

    replay(store, [
      userMessage(8_000),
      approvalRequest(8_001, "req-1"),
      stopReason(8_002, "requires_approval"),
    ]);

    // A pause is not a close: the continuation must not look like a second turn.
    expect(turnsOf(store)).toHaveLength(1);
    expect(turnsOf(store)[0]?.open).toBe(true);
    expect(concurrentWork(store)).toBe(1);
    expect(treeResponding(store)).toBe(true);
    expect(navRow(store)?.badge).toBe(1);
  });
});
