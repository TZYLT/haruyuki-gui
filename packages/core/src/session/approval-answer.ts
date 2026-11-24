/**
 * The approval bar's answer, turned into the command the engine reads.
 *
 * Why this module exists
 *   The bar and the engine describe one decision with two vocabularies, and
 *   neither is wrong on its own side. The bar names the offer the reader pressed
 *   (`kind: "suggestion"` plus the offer's own id) because that is what it drew;
 *   the engine names the outcome (`behavior: "allow"` plus the ids it issued)
 *   because that is what it honours. Something has to say which bar shape is
 *   which engine shape, once, and this is that place.
 *
 * Why the two types are translated rather than unified
 *   A shared type would have to be wide enough for both, which means it would
 *   admit a bar answer with no request id and an engine answer with no
 *   behaviour. Both are unrepresentable states that the engine refuses late and
 *   quietly: an answer without a correlation is dropped on the engine's side, so
 *   the page would report success over a turn that stayed blocked. Keeping the
 *   two shapes apart means the translation is the only place an id can be lost,
 *   and a test can point at that line.
 *
 * Why the send goes through the caller's invoker
 *   The payload builder already exists in the transport layer, and it is the one
 *   authority on what `message.send` accepts. What it deliberately does not do is
 *   choose a route: it sends on a channel it is handed. A shell has no channel of
 *   its own -- the renderer-originated commands it already runs go through the
 *   dispatcher, which is what applies the capability table, the scope rule and
 *   the envelope rules before a byte moves. So this module builds the same
 *   envelope a page's command arrives in and hands it to the same invoker. One
 *   route, already exercised, and no second one to keep in step.
 *
 * What a successful answer does and does not claim
 *   The engine acknowledges the answer and nothing more: the reply says the
 *   answer was taken under this request id. Whether the tool then ran, whether
 *   the turn continued, and whether the standing rule from a suggestion was
 *   actually registered all arrive later as frames. Nothing here claims any of
 *   those, so the success arm carries no data at all.
 */

import type { CapabilityName } from "@haruyuki/protocol";

import type { CommandCall, CommandErrorCode, CommandReply } from "../command/types.js";
import type { RuntimeScope } from "../engine/client/types.js";
import { buildApprovalAnswerPayload } from "../engine/client/index.js";

/**
 * The capability an approval answer travels on.
 *
 * The same command a message is sent with: an answer is an input to the
 * conversation, not a separate channel. Named here once rather than at each call
 * site so a rename in the contract is one edit, and typed against the frozen
 * table so a misspelling is a compile error rather than a runtime refusal.
 */
const MESSAGE_SEND = "message.send" satisfies CapabilityName;

/**
 * One answer as the approval bar states it.
 *
 * Structurally what the bar emits, restated here rather than imported: the bar
 * lives in the UI package, which this package must not depend on, and a
 * structural restatement is what lets the renderer's own type keep its
 * `kind`-discriminated shape instead of being widened to suit this side.
 *
 * The deny arm carries no message. The bar has no field for one, and this side
 * does not invent a sentence on the reader's behalf beyond the default the
 * payload builder already documents.
 */
export type BarApprovalAnswer =
  | {
      /** The button the reader pressed was one of the engine's suggestions. */
      readonly kind: "suggestion";
      /** The request being answered, exactly as the bar received it. */
      readonly requestId: string;
      /** Which suggestion, by the engine's own id for it. */
      readonly suggestionId: string;
    }
  | {
      /**
       * The reader approved this one request and accepted no standing offer.
       *
       * A request the engine offered no option for can still be approved; without
       * this arm the only reachable answer would be a refusal, which would make
       * the reader reject the tool call they meant to permit.
       */
      readonly kind: "allow";
      /** The request being answered, exactly as the bar received it. */
      readonly requestId: string;
    }
  | {
      /** The reader refused the tool call. */
      readonly kind: "deny";
      /** The request being answered, exactly as the bar received it. */
      readonly requestId: string;
    };

/** One answer, and the conversation it belongs to. */
export interface BarApprovalAnswerCall {
  readonly answer: BarApprovalAnswer;
  /** The scope of the conversation the request came from; `input` is scoped. */
  readonly runtime: RuntimeScope;
}

/**
 * How one answer ended.
 *
 * The failure arm keeps the code, this side's line and the engine's own words,
 * because a page that cannot send an answer has to be able to say why: a refusal
 * from a disconnected engine and a refusal from a payload the engine rejected
 * are the same red badge and completely different problems.
 */
export type BarApprovalAnswerResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: CommandErrorCode;
      /** This side's one-line account, or `null` when it had none to add. */
      readonly detail: string | null;
      /** The engine's own sentence, or `null` when it said nothing. */
      readonly engineText: string | null;
    };

/**
 * The one ability this module needs from a shell: run one command.
 *
 * The desktop runtime's command lifecycle and the panel's command service both
 * satisfy it, and so does a test double that records what it was handed. Taking
 * the narrow shape rather than either shell's handle keeps this module from
 * depending on a lifecycle it never touches.
 */
export interface ApprovalAnswerInvoker {
  (call: CommandCall): Promise<CommandReply>;
}

/**
 * Read one bar answer off the boundary, or refuse it.
 *
 * The bar's answer crosses a process boundary as untrusted JSON in both shells,
 * so the shape is checked once, here, rather than once per shell. A reader that
 * coerced an unknown `kind` to `deny` would answer the reader's request with a
 * refusal they never made -- the worst of the two silent failures, because it
 * looks like the engine's decision.
 *
 * @param raw whatever arrived
 * @returns the answer, or `null` when it is not one
 */
export function readBarApprovalAnswer(raw: unknown): BarApprovalAnswer | null {
  if (typeof raw !== "object" || raw === null) return null;

  const record = raw as Record<string, unknown>;
  const requestId = record["requestId"];

  if (typeof requestId !== "string" || requestId === "") return null;

  const kind = record["kind"];

  if (kind === "deny") return { kind: "deny", requestId };

  // Approving with nothing selected is an answer in its own right, and it is the
  // one a request with no offers can give. It carries only the request id.
  if (kind === "allow") return { kind: "allow", requestId };

  if (kind !== "suggestion") return null;

  const suggestionId = record["suggestionId"];

  if (typeof suggestionId !== "string" || suggestionId === "") return null;

  return { kind: "suggestion", requestId, suggestionId };
}

/**
 * Translate one bar answer into the engine's own vocabulary.
 *
 * The two ids are carried, never derived: `requestId` becomes the correlation the
 * engine matches on, and the pressed suggestion's id becomes the single member of
 * `selected_permission_suggestion_ids`. A bar answer names exactly one offer, so
 * the array has exactly one member -- and a refusal names none, because the
 * engine has no ids to honour on a deny and a list there would suggest otherwise.
 *
 * @param answer the answer as the bar states it
 * @returns the answer in the engine's vocabulary
 */
export function toCoreApprovalAnswer(
  answer: BarApprovalAnswer,
): Parameters<typeof buildApprovalAnswerPayload>[0] {
  if (answer.kind === "deny") {
    return { requestId: answer.requestId, behavior: "deny" };
  }

  // Approving one request while accepting none of the engine's standing offers.
  // The engine's payload states that by leaving the ids out entirely, which is a
  // different claim from an empty list, so it is expressed by not setting them.
  if (answer.kind === "allow") {
    return { requestId: answer.requestId, behavior: "allow" };
  }

  return {
    requestId: answer.requestId,
    behavior: "allow",
    suggestionIds: [answer.suggestionId],
  };
}

/**
 * Build the command one answer travels in.
 *
 * Pure: no id is minted, nothing is sent, and the body is exactly the payload the
 * engine reads. The scope is the request's sibling rather than part of the body
 * because the send path owns that field, and a body naming one is refused as
 * smuggled envelope work.
 *
 * @param call the answer and the conversation's scope
 * @returns the envelope, or the reason it cannot be built
 * @throws TypeError when the answer cannot be expressed honestly (a missing or
 *   empty id), before any command exists
 */
export function approvalAnswerCommand(call: BarApprovalAnswerCall): CommandCall {
  const payload = buildApprovalAnswerPayload(toCoreApprovalAnswer(call.answer));

  return {
    capability: MESSAGE_SEND,
    body: { payload },
    runtime: call.runtime,
  };
}

/**
 * Send one answer through the caller's command route.
 *
 * Exactly one invoke, exactly one frame. The engine accepts one answer per
 * request, so a retry here would be a second answer to a question already
 * answered; whether the channel was ready is the caller's decision, and the
 * refusal arm tells it what the channel said.
 *
 * @param invoke the shell's command route
 * @param call the answer and the conversation's scope
 * @returns the acknowledgement, or the refusal; never rejects on the send's
 *   behalf, and throws only when the answer itself cannot be built
 */
export async function answerApproval(
  invoke: ApprovalAnswerInvoker,
  call: BarApprovalAnswerCall,
): Promise<BarApprovalAnswerResult> {
  const command = approvalAnswerCommand(call);
  const reply = await invoke(command);

  if (reply.ok) {
    // Both arms are success. `accepted` is what `message.send` is classed as --
    // its acknowledgement is a one-way notice -- so treating it as a failure
    // would report a delivered answer as one that never left.
    return { ok: true };
  }

  return {
    ok: false,
    code: reply.code,
    detail: reply.detail ?? null,
    engineText: reply.engineText ?? null,
  };
}
