/**
 * Answering one waiting approval, through the assembly.
 *
 * What only this case can show is the wiring: a message from a panel document is
 * read by the page link, narrowed, turned into the envelope the engine reads, and
 * carried on the child's command channel with the request id the bar answered.
 * The two directions are graded separately -- the webview's own suite proves the
 * message leaves with both ids, and this one proves what the host does with it.
 *
 * The refusal arms are here too, because they are where this route differs from
 * sending a message: the engine answers "already decided" for a request another
 * window answered, and that has to be a log line rather than a page state.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { answerPanelApproval, readApprovalAnswerRequest } from "../approval-answer.js";

import type { ApprovalAnswerInvoker } from "@haruyuki/core";

/** One answer message, as the webview posts it. */
function answerMessage(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: "approval.answer",
    answer: { kind: "suggestion", requestId: "req-7", suggestionId: "allow-once" },
    agentId: "agent-1",
    conversationId: "conv-1",
    ...overrides,
  };
}

/**
 * A command route that records the calls it was handed.
 *
 * @param reply what the engine answers, or a thrower
 * @returns the invoker and the recorded calls
 */
function recorder(reply: CommandReply | (() => never) = { ok: true, completion: "accepted" }): {
  invoke: ApprovalAnswerInvoker;
  calls: CommandCall[];
} {
  const calls: CommandCall[] = [];

  const invoke = vi.fn((call: CommandCall): Promise<CommandReply> => {
    calls.push(call);

    if (typeof reply === "function") throw reply();

    return Promise.resolve(reply);
  });

  return { invoke, calls };
}

/** A log sink that keeps the codes it was given, typed as the module wants it. */
function logSink(): {
  log: (code: string, detail?: Record<string, unknown>) => void;
  codes: string[];
} {
  const codes: string[] = [];
  const log = vi.fn((code: string) => {
    codes.push(code);
  });

  return { log, codes };
}

describe("reading one approval answer off a panel", () => {
  it("carries the answer's request id and the entity's own pair", () => {
    expect(readApprovalAnswerRequest(answerMessage())).toEqual({
      answer: { kind: "suggestion", requestId: "req-7", suggestionId: "allow-once" },
      agentId: "agent-1",
      conversationId: "conv-1",
    });
  });

  it("reads a deny, which names no suggestion", () => {
    const read = readApprovalAnswerRequest(
      answerMessage({ answer: { kind: "deny", requestId: "req-8" } }),
    );

    expect(read?.answer).toEqual({ kind: "deny", requestId: "req-8" });
  });

  it("refuses a message it cannot send honestly", () => {
    // A suggestion answer with no id to send would answer the engine's request
    // with nothing, and a shape guessed from it would look like a decision.
    for (const raw of [
      null,
      "approval.answer",
      answerMessage({ kind: "conversation.send" }),
      answerMessage({ answer: { kind: "suggestion", requestId: "req-7" } }),
      answerMessage({ answer: { kind: "deny", requestId: "" } }),
      answerMessage({ answer: { kind: "maybe", requestId: "req-7" } }),
      answerMessage({ agentId: "" }),
      answerMessage({ conversationId: undefined }),
    ]) {
      expect(readApprovalAnswerRequest(raw)).toBeNull();
    }
  });
});

describe("sending one approval answer", () => {
  it("invokes the engine's send capability with the answered request id", async () => {
    const { invoke, calls } = recorder();
    const { log, codes } = logSink();

    const handled = await answerPanelApproval({ invoke, log }, answerMessage());

    expect(handled).toBe(true);
    expect(calls).toHaveLength(1);

    const call = calls[0];

    expect(call?.capability).toBe("message.send");
    // The scope is the request's, not the window's: a request from a subagent is
    // answerable, and answering with "this panel's conversation" would send this
    // reader's decision to a different agent.
    expect(call?.runtime).toEqual({ agent_id: "agent-1", conversation_id: "conv-1" });

    const payload = (call?.body as { payload: Record<string, unknown> }).payload;

    expect(payload).toEqual({
      kind: "approval_response",
      request_id: "req-7",
      decision: { behavior: "allow", selected_permission_suggestion_ids: ["allow-once"] },
    });

    expect(codes).toEqual([]);
  });

  it("sends a deny without a suggestion list", async () => {
    const { invoke, calls } = recorder();

    await answerPanelApproval(
      { invoke, log: () => undefined },
      answerMessage({ answer: { kind: "deny", requestId: "req-9" } }),
    );

    const payload = (calls[0]?.body as { payload: Record<string, unknown> }).payload;

    // A deny names no offer: a list here would suggest the engine had ids to
    // honour on a refusal. The message is the builder's own default, kept because
    // the bar has no field for one and this side does not invent a sentence.
    expect(payload).toEqual({
      kind: "approval_response",
      request_id: "req-9",
      decision: { behavior: "deny", message: "The user declined this tool call." },
    });
  });

  it("logs a refusal instead of throwing it", async () => {
    const { invoke } = recorder({ ok: false, code: "REJECTED", detail: "already decided" });
    const { log, codes } = logSink();

    await expect(answerPanelApproval({ invoke, log }, answerMessage())).resolves.toBe(true);

    expect(codes).toEqual(["PANEL_APPROVAL_REFUSED"]);
  });

  it("swallows a route that throws, so the panel keeps running", async () => {
    const { invoke } = recorder(() => {
      throw new Error("the child is gone");
    });
    const { log, codes } = logSink();

    await expect(answerPanelApproval({ invoke, log }, answerMessage())).resolves.toBe(true);

    expect(codes).toEqual(["PANEL_APPROVAL_THREW"]);
  });

  it("leaves another family's message alone", async () => {
    const { invoke, calls } = recorder();

    const handled = await answerPanelApproval(
      { invoke, log: () => undefined },
      { kind: "conversation.send", text: "hello" },
    );

    expect(handled).toBe(false);
    expect(calls).toHaveLength(0);
  });
});
