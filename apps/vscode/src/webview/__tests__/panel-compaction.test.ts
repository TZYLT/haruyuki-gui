// @vitest-environment node
/**
 * The panel's compaction sender.
 *
 * What the cases guard
 *   Every field of the request is load-bearing and invisible from the page: the
 *   operation, the conversation, the owning agent a prepare cannot omit, and the
 *   handle a commit or cancel must carry back. The reply is equally load-bearing
 *   in the other direction -- it must be paired by the call id this side minted,
 *   and it must be read by the shared parsers rather than by this module. So the
 *   cases assert the posted message and the resulting phase, not a rendering.
 */

import type { CommandReply } from "@haruyuki/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createPanelCompaction,
  PANEL_COMPACTION_REPLY_BUDGET_MS,
  type PanelCompactionSender,
} from "../panel-compaction.js";
import { COMPACTION_REPLY_BUDGET_MS } from "../../host/compaction-channel.js";

/** One posted message, as the fake host records it. */
type Posted = Record<string, unknown>;

/** A log line the sender wrote. */
type LogLine = { readonly code: string; readonly detail?: Record<string, unknown> };

/** The preview table the engine reports, minimal but complete. */
const REPORT = {
  model: "deepseek/deepseek-flash",
  overview: "the story so far",
  suggestion_index: 1,
  degraded: false,
  degraded_kind: null,
  blocks: [
    {
      index: 1,
      title: "Session start",
      created_by: "summarizer",
      message_count: 2,
      tokens: 10,
      starts_at: "2026-01-01T00:00:00.000Z",
    },
  ],
};

/** A successful answer, as the command layer delivers it. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

const PREPARE_REPLY = answered({ prepare_id: "p-1", topic_report: REPORT });
const COMMIT_REPLY = answered({
  topic_report: {
    ...REPORT,
    applied: {
      executed: true,
      kept_topic: "Session start",
      folded_topics: ["Session start"],
      messages_before: 8,
      messages_after: 7,
    },
  },
});
const CANCEL_REPLY = answered({ cancelled: true });

/**
 * Build a sender over a recording fake.
 *
 * @param options extras for one case, such as a throwing post
 * @returns the sender, the posted messages and the log lines
 */
function createRig(options?: {
  readonly post?: (message: unknown) => void;
  readonly replyTimeoutMs?: number;
  readonly resolveAgentId?: () => string | null;
}): {
  readonly sender: PanelCompactionSender;
  readonly posted: Posted[];
  readonly logs: LogLine[];
} {
  const posted: Posted[] = [];
  const logs: LogLine[] = [];
  let next = 0;

  const sender = createPanelCompaction({
    post:
      options?.post ??
      ((message) => {
        posted.push(message as Posted);
      }),
    newCallId: () => {
      next += 1;

      return `c-${String(next)}`;
    },
    log: (code, detail) => {
      logs.push({ code, ...(detail === undefined ? {} : { detail }) });
    },
    ...(options?.replyTimeoutMs === undefined ? {} : { replyTimeoutMs: options.replyTimeoutMs }),
    ...(options?.resolveAgentId === undefined ? {} : { resolveAgentId: options.resolveAgentId }),
  });

  return { sender, posted, logs };
}

/** Let the sender's own promise callbacks run. */
async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

afterEach(() => {
  vi.useRealTimers();
});

describe("the compaction sender", () => {
  it("keeps its wait at or above the host channel's budget", () => {
    expect(PANEL_COMPACTION_REPLY_BUDGET_MS).toBeGreaterThanOrEqual(185_000);
  });

  it("waits longer than the host channel, which arms its timer only on receipt", () => {
    // This side arms before it posts, so an equal budget would always expire
    // here first and the host's own answer could never be delivered. Comparing
    // the two constants keeps them from drifting back into a tie.
    expect(PANEL_COMPACTION_REPLY_BUDGET_MS).toBeGreaterThan(COMPACTION_REPLY_BUDGET_MS);
  });

  it("sends a prepare with the owning agent and answers with the parsed preview", async () => {
    const { sender, posted } = createRig();

    const phase = sender.prepare({ conversationId: "conversation-1", agentId: "agent-1" });

    // The owner is required: without it the engine refuses the implicit
    // conversation in milliseconds, which reads as an engine fault.
    expect(posted).toEqual([
      {
        kind: "compaction.invoke",
        callId: "c-1",
        operation: "prepare",
        conversationId: "conversation-1",
        agentId: "agent-1",
      },
    ]);
    expect(posted[0]).not.toHaveProperty("prepareId");
    expect(posted[0]).not.toHaveProperty("blockIndex");

    sender.receive({ kind: "compaction.reply", callId: "c-1", reply: PREPARE_REPLY });

    await expect(phase).resolves.toMatchObject({
      kind: "preview",
      preview: { prepareId: "p-1", blocks: [{ index: 1, title: "Session start" }] },
    });
  });

  it("refuses to send a prepare with no owning agent", async () => {
    const { sender, posted } = createRig();

    const phase = sender.prepare({ conversationId: "conversation-1", agentId: "" });

    await expect(phase).resolves.toMatchObject({
      kind: "failed",
      failure: { commandCode: "COMMAND_BAD_PAYLOAD" },
    });
    // Nothing was posted: the host must never see the request shape it would
    // refuse, so there is no round trip to explain.
    expect(posted).toHaveLength(0);
  });

  it("resolves the owner the page could not name and sends it", async () => {
    const { sender, posted } = createRig({ resolveAgentId: () => "agent-7" });

    // The page draws a conversation but not the pair; it passes the empty string
    // on purpose. The shell's resolver is the side that holds the owner.
    const phase = sender.prepare({ conversationId: "conversation-1", agentId: "" });

    expect(posted).toEqual([
      {
        kind: "compaction.invoke",
        callId: "c-1",
        operation: "prepare",
        conversationId: "conversation-1",
        agentId: "agent-7",
      },
    ]);

    sender.receive({ kind: "compaction.reply", callId: "c-1", reply: PREPARE_REPLY });

    await expect(phase).resolves.toMatchObject({ kind: "preview" });
  });

  it("keeps the caller's owner when the page names one", async () => {
    const { sender, posted } = createRig({ resolveAgentId: () => "agent-7" });

    // A caller that does know the pair outranks the resolver: a substituted id
    // would address a conversation belonging to somebody else.
    sender.prepare({ conversationId: "conversation-1", agentId: "agent-1" });

    expect(posted[0]).toMatchObject({ agentId: "agent-1" });
  });

  it("sends a commit with the handle and the chosen row, and reads the receipt with that row", async () => {
    const { sender, posted } = createRig();

    const phase = sender.commit({
      conversationId: "conversation-1",
      prepareId: "p-1",
      blockIndex: 1,
    });

    expect(posted).toEqual([
      {
        kind: "compaction.invoke",
        callId: "c-1",
        operation: "commit",
        conversationId: "conversation-1",
        prepareId: "p-1",
        blockIndex: 1,
      },
    ]);

    sender.receive({ kind: "compaction.reply", callId: "c-1", reply: COMMIT_REPLY });

    // `requestedTitle` can only come from the row this request named, so a
    // non-null value proves the index travelled with the pending call.
    await expect(phase).resolves.toMatchObject({
      kind: "receipt",
      receipt: { executed: true, requestedTitle: "Session start" },
    });
  });

  it("omits the row when the commit asks for the engine's own rate", async () => {
    const { sender, posted } = createRig();

    const phase = sender.commit({ conversationId: "conversation-1", prepareId: "p-1" });

    expect(posted[0]).toMatchObject({ operation: "commit", prepareId: "p-1" });
    expect(posted[0]).not.toHaveProperty("blockIndex");

    sender.receive({ kind: "compaction.reply", callId: "c-1", reply: COMMIT_REPLY });

    await expect(phase).resolves.toMatchObject({
      kind: "receipt",
      receipt: { executed: true, requestedTitle: null },
    });
  });

  it("sends a cancel with the handle and reads a successful drop as idle", async () => {
    const { sender, posted } = createRig();

    const phase = sender.cancel({ conversationId: "conversation-1", prepareId: "p-1" });

    expect(posted).toEqual([
      {
        kind: "compaction.invoke",
        callId: "c-1",
        operation: "cancel",
        conversationId: "conversation-1",
        prepareId: "p-1",
      },
    ]);

    sender.receive({ kind: "compaction.reply", callId: "c-1", reply: CANCEL_REPLY });

    await expect(phase).resolves.toEqual({ kind: "idle" });
  });

  it("reads a cancelled:false answer through the shared parser", async () => {
    const { sender } = createRig();

    const phase = sender.cancel({ conversationId: "conversation-1", prepareId: "p-1" });

    sender.receive({
      kind: "compaction.reply",
      callId: "c-1",
      reply: answered({ cancelled: false }),
    });

    // The protocol allows this shape for a stale handle; it must not be reported
    // as an unknown fault, and this module must not classify it itself.
    await expect(phase).resolves.toMatchObject({
      kind: "failed",
      failure: { kind: "prepare-expired" },
    });
  });

  it("pairs two in-flight calls by their own call ids", async () => {
    const { sender, posted } = createRig();

    const preview = sender.prepare({ conversationId: "conversation-1", agentId: "agent-1" });
    const cancelled = sender.cancel({ conversationId: "conversation-1", prepareId: "p-1" });

    expect(posted.map((message) => message.callId)).toEqual(["c-1", "c-2"]);

    // Answer out of order: the second call first. A sender that paired by arrival
    // order would hand the preview's answer to the cancel.
    sender.receive({ kind: "compaction.reply", callId: "c-2", reply: CANCEL_REPLY });
    sender.receive({ kind: "compaction.reply", callId: "c-1", reply: PREPARE_REPLY });

    await expect(cancelled).resolves.toEqual({ kind: "idle" });
    await expect(preview).resolves.toMatchObject({
      kind: "preview",
      preview: { prepareId: "p-1" },
    });
  });

  it("ignores an answer whose call id is not pending", () => {
    const { sender, posted } = createRig();

    expect(sender.receive({ kind: "compaction.reply", callId: "c-404", reply: CANCEL_REPLY })).toBe(
      true,
    );
    expect(sender.pending).toBe(0);
    expect(posted).toHaveLength(0);
  });

  it("claims the family without claiming an unrelated message kind", () => {
    const { sender } = createRig();

    expect(sender.receive({ kind: "session.view" })).toBe(false);
    expect(sender.receive(null)).toBe(false);
    expect(sender.receive({ kind: "compaction.reply", callId: "c-1" })).toBe(true);
  });

  it("turns an unreadable reply into one local failure rather than throwing", async () => {
    const { sender, logs } = createRig();

    const phase = sender.prepare({ conversationId: "conversation-1", agentId: "agent-1" });

    sender.receive({ kind: "compaction.reply", callId: "c-1", reply: null });

    await expect(phase).resolves.toMatchObject({
      kind: "failed",
      failure: { commandCode: "MALFORMED_RESPONSE" },
    });
    expect(logs.map((line) => line.code)).toContain("PANEL_COMPACTION_BAD_REPLY");
  });

  it("answers the budget even when no reply ever comes", async () => {
    vi.useFakeTimers();
    const { sender } = createRig();

    let settled = 0;
    const phase = sender.prepare({ conversationId: "conversation-1", agentId: "agent-1" });
    void phase.then(() => {
      settled += 1;
    });

    expect(sender.pending).toBe(1);

    await vi.advanceTimersByTimeAsync(PANEL_COMPACTION_REPLY_BUDGET_MS);

    await expect(phase).resolves.toMatchObject({
      kind: "failed",
      failure: { commandCode: "TIMEOUT" },
    });
    expect(sender.pending).toBe(0);
    expect(settled).toBe(1);

    // A late answer has no pending entry left and must not answer twice.
    sender.receive({ kind: "compaction.reply", callId: "c-1", reply: PREPARE_REPLY });
    await flush();
    expect(settled).toBe(1);
  });

  it("honours a test budget override", async () => {
    vi.useFakeTimers();
    const { sender } = createRig({ replyTimeoutMs: 10 });

    const phase = sender.cancel({ conversationId: "conversation-1", prepareId: "p-1" });

    await vi.advanceTimersByTimeAsync(10);

    await expect(phase).resolves.toMatchObject({
      kind: "failed",
      failure: { commandCode: "TIMEOUT" },
    });
  });

  it("answers send failure as a value", async () => {
    const { sender, logs } = createRig({
      post: () => {
        throw new Error("the webview is disposed");
      },
    });

    const phase = sender.prepare({ conversationId: "conversation-1", agentId: "agent-1" });

    await expect(phase).resolves.toMatchObject({
      kind: "failed",
      failure: { commandCode: "SEND_FAILED" },
    });
    expect(sender.pending).toBe(0);
    expect(logs.map((line) => line.code)).toContain("PANEL_COMPACTION_POST_FAILED");
  });

  it("never settles or sends after dispose", async () => {
    const { sender, posted } = createRig();

    let settled = false;
    const phase = sender.prepare({ conversationId: "conversation-1", agentId: "agent-1" });
    void phase.then(() => {
      settled = true;
    });

    sender.dispose();
    expect(sender.pending).toBe(0);

    // A reply that arrives after the panel closed is dropped, not delivered to a
    // tree that no longer exists.
    sender.receive({ kind: "compaction.reply", callId: "c-1", reply: PREPARE_REPLY });
    await flush();
    expect(settled).toBe(false);

    // And a disposed sender refuses to start another round trip.
    const after = await sender.cancel({ conversationId: "conversation-1", prepareId: "p-1" });
    expect(after).toMatchObject({
      kind: "failed",
      failure: { commandCode: "COMMAND_CHANNEL_UNAVAILABLE" },
    });
    expect(posted).toHaveLength(1);
  });
});
