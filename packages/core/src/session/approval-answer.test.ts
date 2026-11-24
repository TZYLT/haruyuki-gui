/**
 * The approval bar's answer, from the press to the command that carries it.
 *
 * What these cases are for
 *   The failure this module exists to prevent is quiet: an answer that reaches
 *   the engine with the wrong request id, or with none, is dropped there while
 *   this side reports success, and the turn stays blocked with no visible reason.
 *   So the assertions name the two ids explicitly -- the request the bar answered
 *   and the suggestion it pressed -- and one case drops the latter to prove the
 *   check can fail at all.
 *
 * The send is a double because this module's whole surface is the command it
 * builds; the transport's own payload tests already pin the wire bytes.
 */

import { describe, expect, it } from "vitest";

import { APPROVAL_ANSWER_PAYLOAD_KIND, APPROVAL_DENY_MESSAGE } from "../engine/client/index.js";
import type { CommandCall, CommandReply } from "../command/types.js";
import type { RuntimeScope } from "../engine/client/types.js";
import {
  answerApproval,
  approvalAnswerCommand,
  readBarApprovalAnswer,
  toCoreApprovalAnswer,
  type BarApprovalAnswer,
} from "./approval-answer.js";

/** The request id one engine run issues, in the shape the engine sends it. */
const REQUEST_ID = "perm-call_00_MAYWjIibGRokKxQKTUEm1940";

/** The two offer ids the engine attached to that request. */
const SAVE_DEFAULT = "save-default";
const SAVE_ALWAYS = "save-always-for-command";

/** The conversation the request came from. */
const RUNTIME: RuntimeScope = { agent_id: "agent-1", conversation_id: "default" };

/** One recorded invoke, and the reply it gave. */
interface Recorder {
  readonly calls: CommandCall[];
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
}

/**
 * A command route that records what it was handed.
 *
 * @param reply what the route answers with; `accepted` by default, because that
 *   is the completion `message.send` is classed as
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

describe("readBarApprovalAnswer", () => {
  it("reads the two shapes the bar emits", () => {
    expect(readBarApprovalAnswer({ kind: "deny", requestId: REQUEST_ID })).toEqual({
      kind: "deny",
      requestId: REQUEST_ID,
    });
    expect(
      readBarApprovalAnswer({
        kind: "suggestion",
        requestId: REQUEST_ID,
        suggestionId: SAVE_DEFAULT,
      }),
    ).toEqual({ kind: "suggestion", requestId: REQUEST_ID, suggestionId: SAVE_DEFAULT });
  });

  it("ignores fields the answer does not define", () => {
    // The boundary carries whatever the renderer wrote. Extra keys are dropped
    // rather than forwarded, so a page cannot smuggle a body key through an
    // answer the engine then refuses on a field nobody expected.
    expect(
      readBarApprovalAnswer({
        kind: "deny",
        requestId: REQUEST_ID,
        suggestionId: SAVE_DEFAULT,
        payload: { kind: "approval_response" },
      }),
    ).toEqual({ kind: "deny", requestId: REQUEST_ID });
  });

  it.each([
    ["an unknown kind", { kind: "maybe", requestId: REQUEST_ID }],
    ["a missing request id", { kind: "deny" }],
    ["an empty request id", { kind: "deny", requestId: "" }],
    ["a non-string request id", { kind: "deny", requestId: 7 }],
    ["a suggestion with no offer id", { kind: "suggestion", requestId: REQUEST_ID }],
    [
      "a suggestion with an empty offer id",
      { kind: "suggestion", requestId: REQUEST_ID, suggestionId: "" },
    ],
    ["a non-object", "deny"],
    ["null", null],
  ])("refuses %s rather than guessing at a decision", (_label, raw) => {
    // A coerced `deny` would answer the reader's request with a refusal they
    // never made, and the two silent failures look identical from the page.
    expect(readBarApprovalAnswer(raw)).toBeNull();
  });

  it("accepts the three answers that are well formed", () => {
    // The refusal table above owns "unknown"; this owns the other half, so a kind
    // that stops being legal is caught too rather than only the reverse.
    expect(readBarApprovalAnswer({ kind: "allow", requestId: REQUEST_ID })).toEqual({
      kind: "allow",
      requestId: REQUEST_ID,
    });
    expect(readBarApprovalAnswer({ kind: "deny", requestId: REQUEST_ID })).toEqual({
      kind: "deny",
      requestId: REQUEST_ID,
    });
    expect(
      readBarApprovalAnswer({ kind: "suggestion", requestId: REQUEST_ID, suggestionId: "s" }),
    ).toEqual({ kind: "suggestion", requestId: REQUEST_ID, suggestionId: "s" });
  });
});

describe("toCoreApprovalAnswer", () => {
  it("turns a pressed suggestion into an allow naming that one offer", () => {
    const answer: BarApprovalAnswer = {
      kind: "suggestion",
      requestId: REQUEST_ID,
      suggestionId: SAVE_DEFAULT,
    };

    expect(toCoreApprovalAnswer(answer)).toEqual({
      requestId: REQUEST_ID,
      behavior: "allow",
      suggestionIds: [SAVE_DEFAULT],
    });
  });

  it("turns a refusal into a deny with no suggestion ids", () => {
    const answer: BarApprovalAnswer = { kind: "deny", requestId: REQUEST_ID };
    const translated = toCoreApprovalAnswer(answer);

    expect(translated).toEqual({ requestId: REQUEST_ID, behavior: "deny" });
    // The two decisions must not collapse: a deny that carried ids would read as
    // "allow these", and the engine would honour the ids a refusal never named.
    expect("suggestionIds" in translated).toBe(false);
  });

  it("keeps the request id the bar answered, for both decisions", () => {
    const pressed = toCoreApprovalAnswer({
      kind: "suggestion",
      requestId: REQUEST_ID,
      suggestionId: SAVE_ALWAYS,
    });
    const refused = toCoreApprovalAnswer({ kind: "deny", requestId: REQUEST_ID });

    expect(pressed.requestId).toBe(REQUEST_ID);
    expect(refused.requestId).toBe(REQUEST_ID);
  });
});

describe("approvalAnswerCommand", () => {
  it("builds one message.send carrying the payload and the pair's scope", () => {
    const command = approvalAnswerCommand({
      answer: { kind: "suggestion", requestId: REQUEST_ID, suggestionId: SAVE_DEFAULT },
      runtime: RUNTIME,
    });

    expect(command.capability).toBe("message.send");
    // The scope travels as the request's sibling, never inside the body: a body
    // naming one is refused by the dispatcher as smuggled envelope work.
    expect(command.runtime).toEqual(RUNTIME);
    expect(Object.keys(bodyOf(command))).toEqual(["payload"]);
    expect(bodyOf(command)["payload"]).toEqual({
      kind: APPROVAL_ANSWER_PAYLOAD_KIND,
      request_id: REQUEST_ID,
      decision: { behavior: "allow", selected_permission_suggestion_ids: [SAVE_DEFAULT] },
    });
  });

  it("names the suggestion the reader pressed, not another offer on the same request", () => {
    const command = approvalAnswerCommand({
      answer: { kind: "suggestion", requestId: REQUEST_ID, suggestionId: SAVE_ALWAYS },
      runtime: RUNTIME,
    });

    expect(bodyOf(command)["payload"]).toEqual({
      kind: APPROVAL_ANSWER_PAYLOAD_KIND,
      request_id: REQUEST_ID,
      decision: { behavior: "allow", selected_permission_suggestion_ids: [SAVE_ALWAYS] },
    });
  });

  it("builds a deny with a message and no suggestion ids at all", () => {
    const command = approvalAnswerCommand({
      answer: { kind: "deny", requestId: REQUEST_ID },
      runtime: RUNTIME,
    });
    const payload = bodyOf(command)["payload"];

    expect(payload).toEqual({
      kind: APPROVAL_ANSWER_PAYLOAD_KIND,
      request_id: REQUEST_ID,
      decision: { behavior: "deny", message: APPROVAL_DENY_MESSAGE },
    });
    expect(JSON.stringify(payload)).not.toContain("selected_permission_suggestion_ids");
  });

  it("approves one request without naming any offer, and says so by omission", () => {
    // The engine accepts an allow with no ids, and that is the answer a request
    // with no standing offers needs. An empty array would be a different claim -
    // "these are the offers I accept" with none - so the key is left out, and the
    // test checks its absence rather than its emptiness.
    const command = approvalAnswerCommand({
      answer: { kind: "allow", requestId: REQUEST_ID },
      runtime: RUNTIME,
    });
    const payload = bodyOf(command)["payload"] as Record<string, unknown>;
    const decision = payload["decision"] as Record<string, unknown>;

    expect(decision["behavior"]).toBe("allow");
    expect(Object.hasOwn(decision, "selected_permission_suggestion_ids")).toBe(false);
    expect(JSON.stringify(payload)).not.toContain("selected_permission_suggestion_ids");
  });

  it("refuses an answer with no request id instead of sending one that correlates to nothing", () => {
    expect(() =>
      approvalAnswerCommand({
        answer: { kind: "deny", requestId: "" },
        runtime: RUNTIME,
      }),
    ).toThrow(TypeError);
  });

  it("keeps refusing distinct from approving when nothing is selected", () => {
    // The two must never collapse in translation: a refusal is not an approval
    // that happened to select nothing.
    const allowed = approvalAnswerCommand({
      answer: { kind: "allow", requestId: REQUEST_ID },
      runtime: RUNTIME,
    });
    const denied = approvalAnswerCommand({
      answer: { kind: "deny", requestId: REQUEST_ID },
      runtime: RUNTIME,
    });

    const behaviorOf = (command: Parameters<typeof bodyOf>[0]): unknown =>
      (bodyOf(command)["payload"] as Record<string, Record<string, unknown>>)["decision"]?.[
        "behavior"
      ];

    expect(behaviorOf(allowed)).toBe("allow");
    expect(behaviorOf(denied)).toBe("deny");
  });

  it("refuses a suggestion answer whose offer id is empty", () => {
    expect(() =>
      approvalAnswerCommand({
        answer: { kind: "suggestion", requestId: REQUEST_ID, suggestionId: "" },
        runtime: RUNTIME,
      }),
    ).toThrow(TypeError);
  });
});

describe("answerApproval", () => {
  it("sends the answer exactly once, on the route it was given", async () => {
    const route = recorder();

    const result = await answerApproval(route.invoke, {
      answer: { kind: "suggestion", requestId: REQUEST_ID, suggestionId: SAVE_DEFAULT },
      runtime: RUNTIME,
    });

    expect(result).toEqual({ ok: true });
    expect(route.calls).toHaveLength(1);
    expect(bodyOf(route.calls[0])["payload"]).toMatchObject({
      request_id: REQUEST_ID,
      decision: { behavior: "allow", selected_permission_suggestion_ids: [SAVE_DEFAULT] },
    });
  });

  it("reports an accepted send as success, because that is its completion", async () => {
    const route = recorder({ ok: true, completion: "accepted" });

    await expect(
      answerApproval(route.invoke, {
        answer: { kind: "deny", requestId: REQUEST_ID },
        runtime: RUNTIME,
      }),
    ).resolves.toEqual({ ok: true });
  });

  it("keeps a refusal's code, this side's line and the engine's own words", async () => {
    const route = recorder({
      ok: false,
      code: "NOT_CONNECTED",
      detail: "the channel is closed",
      engineText: "engine said no",
    });

    expect(
      await answerApproval(route.invoke, {
        answer: { kind: "deny", requestId: REQUEST_ID },
        runtime: RUNTIME,
      }),
    ).toEqual({
      ok: false,
      code: "NOT_CONNECTED",
      detail: "the channel is closed",
      engineText: "engine said no",
    });
  });

  it("reports a refusal that carried no strings as nulls rather than as empty text", async () => {
    const route = recorder({ ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE" });

    expect(
      await answerApproval(route.invoke, {
        answer: { kind: "deny", requestId: REQUEST_ID },
        runtime: RUNTIME,
      }),
    ).toEqual({
      ok: false,
      code: "COMMAND_CHANNEL_UNAVAILABLE",
      detail: null,
      engineText: null,
    });
  });

  it("never invokes the route when the answer cannot be built", async () => {
    const route = recorder();

    await expect(
      answerApproval(route.invoke, {
        answer: { kind: "suggestion", requestId: "", suggestionId: SAVE_DEFAULT },
        runtime: RUNTIME,
      }),
    ).rejects.toThrow(TypeError);

    // The point of refusing early: a body that lost its correlation must not
    // become a frame the engine silently drops.
    expect(route.calls).toHaveLength(0);
  });
});
