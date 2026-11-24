/**
 * The approval-answer channel: one press, one command, one request id.
 *
 * The transport's own suite already pins the payload bytes, and the shared
 * sender's suite pins the two decisions. What only a channel test can show is the
 * hop this file exists for: that the answer and the pair survive the IPC
 * boundary, that a malformed request is refused instead of being coerced into a
 * decision, and that a runtime assembled without a command path still answers.
 */

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { readApprovalAnswerRequest, registerApprovalAnswerIpc } from "../approval-answer.js";
import { BRIDGE_CHANNEL_NAMES } from "../../../shared/bridge.js";

/** The request id one engine run issues, in the shape the engine sends it. */
const REQUEST_ID = "perm-call_00_MAYWjIibGRokKxQKTUEm1940";

/** The two offer ids the engine attached to that request. */
const SAVE_DEFAULT = "save-default";
const SAVE_ALWAYS = "save-always-for-command";

/** The pair the bar's approval entity named. */
const AGENT_ID = "agent-1";
const CONVERSATION_ID = "default";

/** One IPC registry that records handlers and can remove them. */
interface FakeIpc {
  readonly handlers: Map<string, (event: unknown, raw: unknown) => Promise<unknown> | unknown>;
  readonly removed: string[];
  handle(
    channel: string,
    listener: (event: unknown, raw: unknown) => Promise<unknown> | unknown,
  ): void;
  removeHandler(channel: string): void;
}

/** @returns a registry that keeps what it was handed */
function createFakeIpc(): FakeIpc {
  const handlers = new Map<string, (event: unknown, raw: unknown) => Promise<unknown> | unknown>();
  const removed: string[] = [];

  return {
    handlers,
    removed,
    handle(channel, listener) {
      handlers.set(channel, listener);
    },
    removeHandler(channel) {
      removed.push(channel);
      handlers.delete(channel);
    },
  };
}

/** One recorded invoke, and the reply it gave. */
interface Recorder {
  readonly calls: CommandCall[];
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
}

/**
 * A command route that records what it was handed.
 *
 * @param reply what the route answers with; `accepted` by default, because the
 *   answer is acknowledged rather than answered with a payload
 * @returns the recorded calls and the invoker
 */
function recorder(reply: CommandReply = { ok: true, completion: "accepted" }): Recorder {
  const calls: CommandCall[] = [];

  return {
    calls,
    invoke: async (call: CommandCall): Promise<CommandReply> => {
      calls.push(call);

      return reply;
    },
  };
}

/** @param call one recorded command @returns its body as a plain record */
function bodyOf(call: CommandCall | undefined): Record<string, unknown> {
  expect(call).toBeDefined();

  return call?.body ?? {};
}

/** The channel listener, asserted present. @param ipc the fake @returns the listener */
function listenerOf(ipc: FakeIpc): (event: unknown, raw: unknown) => Promise<unknown> | unknown {
  const listener = ipc.handlers.get(BRIDGE_CHANNEL_NAMES.approvalAnswer);

  expect(listener).toBeDefined();

  if (listener === undefined) throw new Error("the approval channel is not registered");

  return listener;
}

describe("readApprovalAnswerRequest", () => {
  it("keeps the answer, the agent and the conversation verbatim", () => {
    expect(
      readApprovalAnswerRequest({
        answer: { kind: "suggestion", requestId: REQUEST_ID, suggestionId: SAVE_DEFAULT },
        agentId: AGENT_ID,
        conversationId: CONVERSATION_ID,
      }),
    ).toEqual({
      answer: { kind: "suggestion", requestId: REQUEST_ID, suggestionId: SAVE_DEFAULT },
      agentId: AGENT_ID,
      conversationId: CONVERSATION_ID,
    });
  });

  it.each([
    ["no answer", { agentId: AGENT_ID, conversationId: CONVERSATION_ID }],
    [
      "an unknown answer kind",
      {
        answer: { kind: "maybe", requestId: REQUEST_ID },
        agentId: AGENT_ID,
        conversationId: CONVERSATION_ID,
      },
    ],
    [
      "no agent",
      { answer: { kind: "deny", requestId: REQUEST_ID }, conversationId: CONVERSATION_ID },
    ],
    [
      "an empty conversation",
      { answer: { kind: "deny", requestId: REQUEST_ID }, agentId: AGENT_ID, conversationId: "" },
    ],
    ["a non-object", "deny"],
  ])("refuses %s", (_label, raw) => {
    expect(readApprovalAnswerRequest(raw)).toBeNull();
  });
});

describe("registerApprovalAnswerIpc", () => {
  it("sends a suggestion answer once, naming the request and the pressed offer", async () => {
    const ipc = createFakeIpc();
    const route = recorder();

    registerApprovalAnswerIpc({ ipc, invoke: route.invoke });

    const reply = await listenerOf(ipc)(undefined, {
      answer: { kind: "suggestion", requestId: REQUEST_ID, suggestionId: SAVE_ALWAYS },
      agentId: AGENT_ID,
      conversationId: CONVERSATION_ID,
    });

    expect(reply).toEqual({ ok: true });
    expect(route.calls).toHaveLength(1);
    expect(route.calls[0]?.runtime).toEqual({
      agent_id: AGENT_ID,
      conversation_id: CONVERSATION_ID,
    });
    expect(bodyOf(route.calls[0])["payload"]).toMatchObject({
      request_id: REQUEST_ID,
      decision: { behavior: "allow", selected_permission_suggestion_ids: [SAVE_ALWAYS] },
    });
  });

  it("sends a refusal as a deny, with no suggestion ids anywhere in the body", async () => {
    const ipc = createFakeIpc();
    const route = recorder();

    registerApprovalAnswerIpc({ ipc, invoke: route.invoke });

    await listenerOf(ipc)(undefined, {
      answer: { kind: "deny", requestId: REQUEST_ID },
      agentId: AGENT_ID,
      conversationId: CONVERSATION_ID,
    });

    const body = JSON.stringify(bodyOf(route.calls[0]));

    expect(body).toContain('"behavior":"deny"');
    expect(body).not.toContain("selected_permission_suggestion_ids");
  });

  it("reads an accepted send as success, because that is its completion", async () => {
    const ipc = createFakeIpc();
    const route = recorder({ ok: true, completion: "accepted" });

    registerApprovalAnswerIpc({ ipc, invoke: route.invoke });

    await expect(
      listenerOf(ipc)(undefined, {
        answer: { kind: "deny", requestId: REQUEST_ID },
        agentId: AGENT_ID,
        conversationId: CONVERSATION_ID,
      }),
    ).resolves.toEqual({ ok: true });
  });

  it("marks the waiting request resolved once the answer is delivered", async () => {
    // The engine does not report an answer back: the request simply stops
    // appearing in later device snapshots. Without this the bar stays up and the
    // reader can press the same button a second time for a resolved request.
    const ipc = createFakeIpc();
    const route = recorder({ ok: true, completion: "accepted" });
    const resolved: string[] = [];

    registerApprovalAnswerIpc({
      ipc,
      invoke: route.invoke,
      onDelivered: (requestId) => resolved.push(requestId),
    });

    await listenerOf(ipc)(undefined, {
      answer: { kind: "allow", requestId: REQUEST_ID },
      agentId: AGENT_ID,
      conversationId: CONVERSATION_ID,
    });

    expect(resolved).toEqual([REQUEST_ID]);
  });

  it("leaves the request waiting when the answer was refused", async () => {
    // The opposite failure: a bar that vanishes on a send that never left would
    // tell the reader the engine had the answer when it did not.
    const ipc = createFakeIpc();
    const route = recorder({ ok: false, code: "NOT_CONNECTED", detail: "no channel" });
    const resolved: string[] = [];

    registerApprovalAnswerIpc({
      ipc,
      invoke: route.invoke,
      onDelivered: (requestId) => resolved.push(requestId),
    });

    await listenerOf(ipc)(undefined, {
      answer: { kind: "deny", requestId: REQUEST_ID },
      agentId: AGENT_ID,
      conversationId: CONVERSATION_ID,
    });

    expect(resolved).toEqual([]);
  });

  it("hands a malformed request back as a refusal and sends nothing", async () => {
    const ipc = createFakeIpc();
    const route = recorder();

    registerApprovalAnswerIpc({ ipc, invoke: route.invoke });

    expect(await listenerOf(ipc)(undefined, { answer: { kind: "deny" } })).toEqual({
      ok: false,
      code: "COMMAND_BAD_PAYLOAD",
      detail: "the approval answer is malformed",
      engineText: null,
    });
    expect(route.calls).toHaveLength(0);
  });

  it("answers a runtime with no command path instead of leaving the page waiting", async () => {
    const ipc = createFakeIpc();

    registerApprovalAnswerIpc({ ipc, invoke: undefined });

    expect(
      await listenerOf(ipc)(undefined, {
        answer: { kind: "deny", requestId: REQUEST_ID },
        agentId: AGENT_ID,
        conversationId: CONVERSATION_ID,
      }),
    ).toEqual({
      ok: false,
      code: "COMMAND_CHANNEL_UNAVAILABLE",
      detail: "the runtime was assembled without a command path",
      engineText: null,
    });
  });

  it("reports a command path that throws as a refusal, not as a rejection", async () => {
    const ipc = createFakeIpc();
    const invoke = async (): Promise<CommandReply> => {
      throw new Error("the pool closed");
    };

    registerApprovalAnswerIpc({ ipc, invoke });

    expect(
      await listenerOf(ipc)(undefined, {
        answer: { kind: "deny", requestId: REQUEST_ID },
        agentId: AGENT_ID,
        conversationId: CONVERSATION_ID,
      }),
    ).toEqual({
      ok: false,
      code: "COMMAND_BAD_PAYLOAD",
      detail: "the pool closed",
      engineText: null,
    });
  });

  it("removes only its own channel, and only once", () => {
    const ipc = createFakeIpc();

    const dispose = registerApprovalAnswerIpc({ ipc, invoke: undefined });

    dispose();
    dispose();

    expect(ipc.removed).toEqual([BRIDGE_CHANNEL_NAMES.approvalAnswer]);
    expect(ipc.handlers.size).toBe(0);
  });
});
