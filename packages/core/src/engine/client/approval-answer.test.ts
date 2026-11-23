/**
 * The approval answer: five decisions, and the id that ties each one to its request.
 *
 * What this suite is pinning, and why in this shape
 *   A payload here can be wrong in three ways that all look fine on screen: it can
 *   carry our own word for "always" instead of the engine's offer id, it can
 *   collapse a refusal into an empty selection, and it can answer the wrong
 *   request. None of the three makes a page crash, and all three are visible only
 *   on the wire — so every case below asserts the serialized payload rather than
 *   the object this module happened to return.
 *
 *   The engine's own examples are used verbatim, including a suggestion list of
 *   more than one entry in the engine's order: the engine issues the ids, so a
 *   test that reordered them would be testing this module's opinion of them.
 *
 * The five cases, and the fact each one holds down
 *   1. allow, no offers taken        -> the key is absent, not empty
 *   2. allow, one offer taken        -> exactly that id, in a one-element array
 *   3. allow, several offers taken   -> every id, in the order the engine sent
 *   4. deny                          -> the other behaviour arm, with a reason
 *   5. correlation                   -> the payload answers the id that was asked
 */

import { describe, expect, it } from "vitest";

import type { CommandRequest, CommandResult, RuntimeScope } from "./types.js";
import type { ApprovalAnswer } from "./approval-answer.js";
import {
  APPROVAL_ANSWER_PAYLOAD_KIND,
  APPROVAL_DENY_MESSAGE,
  buildApprovalAnswerPayload,
  sendApprovalAnswer,
} from "./approval-answer.js";

/** The scope an approval always travels in: `input` is a scoped capability. */
const RUNTIME: RuntimeScope = { agent_id: "agent-1", conversation_id: "default" };

/** The request id shape the engine issues, kept as measured. */
const REQUEST_ID = "perm-call_00_MAYWjIibGRokKxQKTUEm1940";

/** A different request id, used only to prove the correlation is not a constant. */
const OTHER_REQUEST_ID = "perm-call_00_ZZZZjIibGRokKxQKTUEm1940";

/** The engine's own offer ids for a shell command, in its order. */
const SAVE_DEFAULT = "save-default";
const SAVE_ALWAYS = "save-always-for-command";

/** A channel answer that states nothing but acceptance, as the engine does. */
const ACCEPTED: CommandResult = { ok: true, data: undefined, raw: { accepted: true } };

/**
 * A sender that records what it was handed and answers with one fixed result.
 *
 * Written out rather than left to `vi.fn()`: an untyped double infers zero
 * parameters, so `calls[0][0]` is a type error and the assertions below would
 * have to be cast — which is exactly how a test stops proving the shape it
 * claims to prove.
 *
 * @param result what the channel answers with
 * @returns the recorded requests and the sender to hand to the module
 */
function recordingSender(result: CommandResult = ACCEPTED): {
  readonly requests: CommandRequest[];
  readonly send: (request: CommandRequest) => Promise<CommandResult>;
} {
  const requests: CommandRequest[] = [];

  return {
    requests,
    send: async (request: CommandRequest): Promise<CommandResult> => {
      requests.push(request);
      return result;
    },
  };
}

/**
 * The payload as it reaches the engine.
 *
 * Round-tripped through JSON on purpose: the wire carries text, so a field that
 * survived as `undefined` in memory but vanished on serialization would pass a
 * structural assertion here and die in production.
 *
 * @param answer the answer to build for
 * @returns the parsed payload object
 */
function payloadOf(answer: ApprovalAnswer): Record<string, unknown> {
  return JSON.parse(JSON.stringify(buildApprovalAnswerPayload(answer))) as Record<string, unknown>;
}

describe("buildApprovalAnswerPayload", () => {
  it("allows once by leaving the selection out entirely", () => {
    const payload = payloadOf({ requestId: REQUEST_ID, behavior: "allow" });

    expect(payload).toEqual({
      kind: APPROVAL_ANSWER_PAYLOAD_KIND,
      request_id: REQUEST_ID,
      decision: { behavior: "allow" },
    });
    // Absence, not an empty list: `[]` claims a selection nobody made.
    expect(Object.hasOwn(payload["decision"] as object, "selected_permission_suggestion_ids")).toBe(
      false,
    );
  });

  it("allows once when the caller states an empty selection", () => {
    // A page that has no offers renders no offer buttons and may still hand back
    // an empty list; that is the same answer as "none taken", not a different one.
    expect(payloadOf({ requestId: REQUEST_ID, behavior: "allow", suggestionIds: [] })).toEqual({
      kind: APPROVAL_ANSWER_PAYLOAD_KIND,
      request_id: REQUEST_ID,
      decision: { behavior: "allow" },
    });
  });

  it("carries the one suggestion id the reader accepted", () => {
    expect(
      payloadOf({ requestId: REQUEST_ID, behavior: "allow", suggestionIds: [SAVE_DEFAULT] }),
    ).toEqual({
      kind: APPROVAL_ANSWER_PAYLOAD_KIND,
      request_id: REQUEST_ID,
      decision: { behavior: "allow", selected_permission_suggestion_ids: [SAVE_DEFAULT] },
    });
  });

  it("carries several suggestion ids in the engine's order", () => {
    const payload = payloadOf({
      requestId: REQUEST_ID,
      behavior: "allow",
      suggestionIds: [SAVE_DEFAULT, SAVE_ALWAYS],
    });

    expect(payload).toEqual({
      kind: APPROVAL_ANSWER_PAYLOAD_KIND,
      request_id: REQUEST_ID,
      decision: {
        behavior: "allow",
        selected_permission_suggestion_ids: [SAVE_DEFAULT, SAVE_ALWAYS],
      },
    });

    // The ids are the engine's vocabulary. A payload that carried our word for
    // "always" would be granting a rule nobody offered, so nothing but the ids
    // that were passed in may appear here.
    const decision = payload["decision"] as Record<string, unknown>;
    expect(decision["selected_permission_suggestion_ids"]).toEqual([SAVE_DEFAULT, SAVE_ALWAYS]);
    expect(Object.hasOwn(decision, "always")).toBe(false);
    expect(Object.hasOwn(decision, "remember")).toBe(false);
  });

  it("denies as its own behaviour, with a reason", () => {
    expect(
      payloadOf({ requestId: REQUEST_ID, behavior: "deny", message: "not this path" }),
    ).toEqual({
      kind: APPROVAL_ANSWER_PAYLOAD_KIND,
      request_id: REQUEST_ID,
      decision: { behavior: "deny", message: "not this path" },
    });
  });

  it("denies with a stated reason rather than an empty one", () => {
    // The engine's validator refuses a deny that carries no message, so a
    // refusal without a reason would leave the request waiting while this side
    // believed it had answered.
    for (const answer of [
      { requestId: REQUEST_ID, behavior: "deny" } as const,
      { requestId: REQUEST_ID, behavior: "deny", message: "   " } as const,
    ]) {
      const payload = payloadOf(answer);
      expect(payload["decision"]).toEqual({
        behavior: "deny",
        message: APPROVAL_DENY_MESSAGE,
      });
    }
  });

  it("answers the request id it was asked, never a fixed one", () => {
    const asked = payloadOf({ requestId: REQUEST_ID, behavior: "allow" });
    const other = payloadOf({ requestId: OTHER_REQUEST_ID, behavior: "allow" });

    expect(asked["request_id"]).toBe(REQUEST_ID);
    expect(other["request_id"]).toBe(OTHER_REQUEST_ID);
    expect(asked["request_id"]).not.toBe(other["request_id"]);
  });

  it("refuses an answer with no request id at all", () => {
    expect(() => buildApprovalAnswerPayload({ requestId: "", behavior: "allow" })).toThrow(
      /request id/,
    );
  });

  it("refuses an empty suggestion id rather than narrowing the answer silently", () => {
    // The engine ignores ids it did not issue. Sending one would turn "and don't
    // ask again" into a plain allow while the reader believed a rule was saved.
    expect(() =>
      buildApprovalAnswerPayload({ requestId: REQUEST_ID, behavior: "allow", suggestionIds: [""] }),
    ).toThrow(/suggestion ids/);
  });
});

describe("sendApprovalAnswer", () => {
  it("sends the payload under the sending capability, scoped to the conversation", async () => {
    const { requests, send } = recordingSender();

    await sendApprovalAnswer(send, {
      answer: { requestId: REQUEST_ID, behavior: "allow", suggestionIds: [SAVE_DEFAULT] },
      runtime: RUNTIME,
    });

    expect(requests).toHaveLength(1);
    expect(requests[0]).toEqual({
      capability: "message.send",
      body: {
        payload: {
          kind: APPROVAL_ANSWER_PAYLOAD_KIND,
          request_id: REQUEST_ID,
          decision: { behavior: "allow", selected_permission_suggestion_ids: [SAVE_DEFAULT] },
        },
      },
      runtime: RUNTIME,
    });
  });

  it("keeps the scope out of the body", async () => {
    // The send path owns `runtime`; a body that named one would be refused as a
    // smuggled envelope field, and the two spellings could disagree.
    const { requests, send } = recordingSender();

    await sendApprovalAnswer(send, {
      answer: { requestId: REQUEST_ID, behavior: "deny" },
      runtime: RUNTIME,
    });

    const body = requests[0]?.body as Record<string, unknown>;
    expect(Object.keys(body)).toEqual(["payload"]);
    expect(Object.hasOwn(body, "agent_id")).toBe(false);
    expect(Object.hasOwn(body, "conversation_id")).toBe(false);
    expect(Object.hasOwn(body, "request_id")).toBe(false);
  });

  it("reports the engine's accepted answer as sent and claims nothing more", async () => {
    const { send } = recordingSender();

    const result = await sendApprovalAnswer(send, {
      answer: { requestId: REQUEST_ID, behavior: "allow" },
      runtime: RUNTIME,
    });

    expect(result).toEqual({ ok: true });
  });

  it("keeps the classified code, this side's detail and the engine's words on a refusal", async () => {
    const { send } = recordingSender({
      ok: false,
      error: { code: "TIMEOUT", detail: "the answer was written but never acknowledged" },
    });

    expect(
      await sendApprovalAnswer(send, {
        answer: { requestId: REQUEST_ID, behavior: "allow" },
        runtime: RUNTIME,
      }),
    ).toEqual({
      ok: false,
      code: "TIMEOUT",
      detail: "the answer was written but never acknowledged",
      engineText: null,
    });
  });

  it("does not send when the answer cannot be built", async () => {
    const { requests, send } = recordingSender();

    await expect(
      sendApprovalAnswer(send, { answer: { requestId: "", behavior: "allow" }, runtime: RUNTIME }),
    ).rejects.toThrow(/request id/);

    expect(requests).toHaveLength(0);
  });
});
