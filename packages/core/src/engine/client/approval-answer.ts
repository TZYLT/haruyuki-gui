/**
 * Answering one approval request: the payload, and the one call that sends it.
 *
 * ## Why this module lives under `client/`
 *
 * Answering an approval is the only product action whose body is *named by the
 * protocol* rather than by us: the engine accepts an `input` whose payload kind
 * and `decision` spelling it defines, and a payload built from any other
 * vocabulary would be a frame the engine cannot read. `client/` is the one
 * directory in `packages/core/src/engine` where wire vocabulary is allowed to be
 * spelled (`scripts/check-forbidden-literals.mjs`, `TRANSPORT_SCOPE`); every
 * layer above it reaches the same body through a name or a type instead of a
 * literal. So this file is in `client/` for the same reason `send.ts` is: it
 * assembles bytes the peer reads.
 *
 * The temptation this placement invites is to treat the module as the *domain*
 * answer and let pages import it directly. It is not: what it returns is a
 * payload, and the decision of which of the engine's offers a reader accepted is
 * made above it, from the entity the engine sent. A page that gained a dependency
 * here would gain the wire vocabulary with it.
 *
 * ## An answer names the engine's offers; it never invents a behaviour
 *
 * The engine sends each request with its own `permission_suggestions[]`, a list
 * of `{id, text}`. Those ids are the whole vocabulary of "not just this once":
 * `save-default` means the engine itself will persist a rule for this command in
 * this project. So the answer carries the chosen ids through
 * `selected_permission_suggestion_ids` and carries nothing else. There is
 * deliberately no `alwaysAllow` flag, no `remember` boolean and no
 * "scope" of our own: each of those would be a second vocabulary for a thing the
 * engine already named, and the two could disagree — at which point a reader
 * clicking one button grants whatever the other vocabulary happened to say.
 *
 * ## Allow once is the field's absence, which the wire treats as its own case
 *
 * "Approve this one request, accept none of the offers" is
 * `{behavior: "allow"}` with **no** `selected_permission_suggestion_ids` key.
 * The field is optional in the contract and the engine reads a missing list as
 * no ids (`decision.selected_permission_suggestion_ids ?? []`), so absence is a
 * legal, exact statement rather than a shorthand we invented.
 *
 * An empty array would be read identically, and it is still not sent: `[]` is a
 * value that says "the reader selected nothing from a list", which is a claim
 * about a selection nobody made. Absence says the question did not arise. The
 * two are kept apart in the payload because a log of the frames should read like
 * the click that produced them.
 *
 * ## Deny is a different behaviour, not an empty selection
 *
 * `{behavior: "deny"}` is the other arm of a union the engine switches on, so
 * "refused" and "approved once" can never be confused by the engine or by a
 * reader of a frame. Clearing the suggestion list to mean "no" would answer a
 * question the engine did not ask.
 *
 * The deny arm requires a `message`, and that requirement is the engine's, not
 * this module's taste: its own validator rejects a deny without one. A refusal
 * that arrives with no reason would therefore never reach the tool at all — the
 * request would stay waiting while this side believed it had answered. So the
 * message is part of the answer, defaulted to the one sentence that is true
 * rather than to an invented reason (see {@link APPROVAL_DENY_MESSAGE}).
 *
 * ## The correlation is the approval's own id, not the tool call's and not this frame's
 *
 * The payload carries `request_id` = the approval request's id (`perm-…`). Two
 * nearby ids are *not* it:
 *
 * - the **tool call id** is on the request body (`tool_call_id`) and is a
 *   different string; the request id is derived from it but lowercased, so the
 *   tool call id cannot be recovered by parsing — which is why the entity keeps
 *   both fields and why this module only ever receives the request id;
 * - the **frame's** `request_id` is minted by the send path for this one `input`
 *   and correlates the acknowledgement back to us. It is a different value
 *   addressing a different question.
 *
 * Answering with the wrong one of those three would answer someone else's
 * request or nothing at all, so the answer type carries the id rather than
 * letting a caller pair it positionally, and the tests prove the id on the
 * payload is the one that was asked.
 *
 * ## The acknowledgement says very little, and this module does not pretend otherwise
 *
 * The reply to this payload is the same acknowledgement the message send gets: it
 * states that the answer was accepted (`accepted`, not `success`) and — measured
 * on the real engine — carries no disposition for an approval answer at all. So a
 * successful send means one thing only: the engine took the answer under this
 * request id. Whether the tool then ran, or the turn continued, arrives later as
 * frames. Nothing here reads `success`, and nothing here claims an effect.
 */

import type { CapabilityInput } from "@haruyuki/protocol";

import type { EngineClientErrorCode } from "./errors";
import type { CommandRequest, CommandResult, RuntimeScope } from "./types";

/** The capability this module is the one to name. */
const MESSAGE_SEND = "message.send" as const;

/**
 * The payload kind the engine reads for an answer, and the kind of no other.
 *
 * Typed against the contract rather than restated: {@link MessageSendPayload} is
 * derived from `message.send`'s own row, so a rename in `@haruyuki/protocol`
 * breaks this file instead of silently building a frame nobody reads.
 */
const APPROVAL_ANSWER_KIND = "approval_response" as const;

/** One `message.send` body, straight from the capability's typed row. */
type MessageSendInput = CapabilityInput<"message.send">;

/**
 * The payload arm this module builds.
 *
 * `Extract` rather than a hand-written object type: the row already says the
 * payload is a union of kinds, and picking one arm here means the fields below
 * cannot drift from the contract that validates them.
 */
export type ApprovalAnswerPayload = Extract<
  MessageSendInput["payload"],
  { readonly kind: typeof APPROVAL_ANSWER_KIND }
>;

/**
 * The sentence a refusal carries when the caller supplies none.
 *
 * The engine requires a reason on a deny, and it forwards that sentence to the
 * model as the reason the tool did not run. A fabricated reason ("not
 * permitted") would attribute to the reader a judgement they did not make, so
 * the default states only what happened: the reader declined. Callers that have
 * a real reason — a comment box, a policy sentence — pass it and this default is
 * never used.
 */
export const APPROVAL_DENY_MESSAGE = "The user declined this tool call.";

/**
 * One answer to one approval request.
 *
 * A discriminated union on the wire's own `behavior` word rather than on a kind
 * of ours, so there is no translation step where "allow once" could become
 * "always". {@link ApprovalAnswer.suggestionIds} exists only on the allow arm:
 * the engine has no ids to honour on a refusal, and a type that let a deny carry
 * them would invite a caller to try.
 *
 * `requestId` is required on both arms — an answer with no correlation is not an
 * answer, and making it optional would move that failure to the engine, where it
 * would be invisible.
 */
export type ApprovalAnswer =
  | {
      /** The id of the request being answered, as the engine sent it. */
      readonly requestId: string;
      readonly behavior: "allow";
      /**
       * The engine's own offer ids the reader accepted, in the engine's order.
       *
       * Absent (or empty) means "this request only": no standing offer was
       * accepted. See the module header on why absence, not `[]`, is sent.
       */
      readonly suggestionIds?: readonly string[];
    }
  | {
      readonly requestId: string;
      readonly behavior: "deny";
      /** Why the reader refused; defaults to {@link APPROVAL_DENY_MESSAGE}. */
      readonly message?: string;
    };

/** One call to send: the answer, and the conversation it belongs to. */
export interface ApprovalAnswerCall {
  readonly answer: ApprovalAnswer;
  /** The scope of the conversation the request came from; `input` is scoped. */
  readonly runtime: RuntimeScope;
}

/**
 * How one delivery of an answer ended.
 *
 * `ok` means the engine acknowledged this answer under this request id. It does
 * not mean the tool ran: that is observed as frames, and this module has no
 * business claiming it. The failure arm carries the classified code, this side's
 * one-line account for a log, and the engine's own words when it said any.
 */
export type ApprovalAnswerResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: EngineClientErrorCode;
      readonly detail: string;
      readonly engineText: string | null;
    };

/**
 * The one thing this module needs from a channel: `send`.
 *
 * Structural, exactly like the command layer's own port: the frozen `Channel`
 * satisfies it, and so does a test double that does nothing else. Both would be
 * true of a nominal `Channel` too, but taking the narrow shape keeps this module
 * from depending on a channel's lifecycle it never touches.
 */
export interface ApprovalAnswerSender {
  (request: CommandRequest): Promise<CommandResult>;
}

/**
 * Build the payload the engine reads for one answer.
 *
 * Pure: no ids are minted, no frames are built, nothing is sent. The frame's own
 * request id and the runtime scope are the send path's business and are not
 * accepted here — a body that assembled part of the envelope would be refused by
 * `send.ts` anyway, and refusing it here first makes that a compile-time shape
 * rather than a runtime surprise.
 *
 * @param answer the decision to express
 * @returns the payload, exactly as it should appear under `body.payload`
 * @throws TypeError when the answer cannot be expressed honestly (see below)
 */
export function buildApprovalAnswerPayload(answer: ApprovalAnswer): ApprovalAnswerPayload {
  const requestId = answer.requestId;

  // A missing correlation is refused before anything is built. An empty string
  // is the shape this arrives as from a page that lost its entity: the engine
  // gates its own reply handling on a truthy id, so sending one would produce an
  // answer that correlates to nothing while this side reports success.
  if (typeof requestId !== "string" || requestId.length === 0) {
    throw new TypeError(
      "an approval answer needs the request id it answers; without one the engine could not " +
        "tell which waiting request it belongs to",
    );
  }

  if (answer.behavior === "deny") {
    const message =
      typeof answer.message === "string" && answer.message.trim() !== ""
        ? answer.message
        : APPROVAL_DENY_MESSAGE;

    return {
      kind: APPROVAL_ANSWER_KIND,
      request_id: requestId,
      decision: { behavior: "deny", message },
    };
  }

  const suggestionIds = answer.suggestionIds;

  // Refused rather than filtered: an empty id is not one of the engine's offers,
  // and the engine ignores ids it did not issue — which would turn "always allow
  // this command" into a plain single allow, silently, with the reader believing
  // a standing rule exists. A refused call names the problem at the click.
  if (suggestionIds !== undefined) {
    for (const id of suggestionIds) {
      if (typeof id !== "string" || id.length === 0) {
        throw new TypeError(
          "an approval answer may only select suggestion ids the engine issued; an empty id is " +
            "not one of them and would be ignored, silently narrowing the answer",
        );
      }
    }
  }

  return {
    kind: APPROVAL_ANSWER_KIND,
    request_id: requestId,
    // The absence of the key is the statement (module header). A truthiness test
    // would also skip `[]`, which is correct here for the same reason, but the
    // explicit length check says which case is being decided.
    decision:
      suggestionIds === undefined || suggestionIds.length === 0
        ? { behavior: "allow" }
        : { behavior: "allow", selected_permission_suggestion_ids: [...suggestionIds] },
  };
}

/**
 * Send one answer to the engine.
 *
 * One attempt, one frame. Retrying is the caller's decision (the pool's
 * readiness is a channel concern), and a second send here would be a second
 * answer to a question that accepts one.
 *
 * @param send the channel's send; the frozen `Channel` satisfies it
 * @param call the answer and the conversation's scope
 * @returns the acknowledgement, or the classified refusal; never rejects
 * @throws TypeError when {@link buildApprovalAnswerPayload} refuses the answer
 */
export async function sendApprovalAnswer(
  send: ApprovalAnswerSender,
  call: ApprovalAnswerCall,
): Promise<ApprovalAnswerResult> {
  const payload = buildApprovalAnswerPayload(call.answer);

  const result = await send({
    capability: MESSAGE_SEND,
    // `payload` is the whole body. The two ids of the scope travel as the
    // request's `runtime`, never inside the body: the send path owns that field,
    // and a body naming one is refused as smuggled envelope work.
    body: { payload },
    runtime: call.runtime,
  });

  if (result.ok) {
    return { ok: true };
  }

  return {
    ok: false,
    code: result.error.code,
    detail: result.error.detail,
    engineText: result.error.engineText ?? null,
  };
}

/**
 * The payload kind this module builds, for a caller that must not spell it.
 *
 * Exported as a value so a shell handling several payload kinds can compare
 * without importing a wire literal of its own, which is the same reason
 * capability names exist above the transport.
 */
export const APPROVAL_ANSWER_PAYLOAD_KIND = APPROVAL_ANSWER_KIND;
