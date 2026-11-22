/**
 * Sending one message into a conversation that is already bound.
 *
 * Why sending is separate from binding
 *   The engine accepts `input` only for a runtime it has started, so a send is
 *   always the second of two calls. Keeping them in two modules keeps the two
 *   failure stories apart: a bind that fails means "the engine could not open a
 *   conversation", a send that fails means "the conversation is open and this
 *   message did not go in". A page shows those differently, and one function
 *   returning both would have to describe which half failed anyway.
 *
 * Why the acknowledgement is a discriminated union every caller reads
 *   `input_accepted` distinguishes a turn that started from one that was queued
 *   behind a running turn. That difference is user-visible -- "the answer is
 *   coming" and "your message is waiting" are two different states -- and an
 *   acknowledgement reporting `started` for a queued message would make the
 *   composer show a turn that never runs. The parse therefore has its own arm for
 *   each, and an unknown disposition is reported as unknown rather than folded
 *   into either.
 *
 * Why the empty text is refused here, not at the engine
 *   A blank message is not a message. Sending one would open a turn that produces
 *   an answer to nothing, and the engine's refusal (if any) would reach the reader
 *   as an error about a thing they did not mean to do. The check costs one trim
 *   and keeps the wire untouched.
 *
 * Why the wire shape is not the body shape
 *   The measured frame is `input` with `runtime: { agent_id, conversation_id }`
 *   and `payload: { kind: "create_message", messages: [...] }`. The command layer,
 *   though, builds `runtime` from the *call's* scope field and refuses a body that
 *   names `agent_id` / `conversation_id` at all, so the two ids travel as
 *   `call.runtime` here while `payload` is the only body key. Writing the
 *   measured frame into `body` would look right next to the recording and be
 *   refused as a smuggled envelope field.
 */

import type { CommandErrorCode, CommandReply } from "@haruyuki/core";

/**
 * The capability this module is the one to name.
 *
 * A capability name may only appear in the module that issues the call, and this
 * file is that module for sending: the renderer knows a send button, never a
 * capability.
 */
const MESSAGE_SEND = "message.send";

/**
 * How long to keep retrying a send that met a channel which was not up yet.
 *
 * The first turn of a fresh home binds a runtime and sends into it, and the
 * engine behind that bind takes seconds to become reachable -- measured at about
 * six on a developer machine, which one 250 ms retry never covered. The wait is
 * bounded so a channel that is never coming up still fails inside one send.
 */
const READY_RETRY_TOTAL_MS = 8_000;

/** The pause between those attempts: long enough for a local dial to land. */
const RETRY_AFTER_NOT_READY_MS = 250;

/**
 * How an accepted message was taken by the engine.
 *
 * - `started`  a turn began; the answer will arrive as frames.
 * - `queued`   the engine put the message behind a running turn.
 * - `unknown`  the engine accepted it without saying which, or said something
 *              this build does not know. Reported as its own value so no page
 *              claims a state the engine did not state.
 */
export type SendDisposition = "started" | "queued" | "unknown";

/**
 * How one send ended.
 *
 * The failure arm carries both the code (for branching) and the engine's own
 * sentence (for showing) because a page needs the second to explain itself and a
 * caller needs the first to decide whether retrying is a thing to offer.
 */
export type SendResult =
  | {
      readonly ok: true;
      /** What the engine said it did with the message. */
      readonly disposition: SendDisposition;
    }
  | {
      readonly ok: false;
      readonly code: CommandErrorCode;
      /** The engine's own words, or `null` when it said nothing. */
      readonly engineText: string | null;
      /** This side's one-line account, for a log rather than a page. */
      readonly detail: string | null;
    };

/** The one call a send makes. */
export type SendInvoker = (call: {
  readonly capability: string;
  readonly body: Record<string, unknown>;
  readonly runtime: { readonly agent_id: string | null; readonly conversation_id: string };
}) => Promise<CommandReply>;

/** What to send, and where. */
export interface SendMessageRequest {
  /** The engine's id for the agent whose conversation this is. */
  readonly agentId: string;
  /** The engine's id for the conversation the runtime is bound to. */
  readonly conversationId: string;
  /** The reader's text, verbatim. Surrounding whitespace is not trimmed away. */
  readonly text: string;
}

/**
 * Send one message into a bound conversation.
 *
 * @param invoke the command path for the current engine
 * @param request the pair and the text
 * @returns the acknowledgement, or the refusal; never rejects
 */
export async function sendMessage(
  invoke: SendInvoker,
  request: SendMessageRequest,
): Promise<SendResult> {
  const text = request.text;

  // Whitespace-only is the same as empty: it would send a turn whose only input
  // is spacing, which many engines answer -- with an answer to nothing.
  if (text.trim() === "") {
    return {
      ok: false,
      code: "COMMAND_BAD_PAYLOAD",
      engineText: null,
      detail: "the message text is empty",
    };
  }

  /** One attempt at handing the message over. */
  const attempt = async (): Promise<CommandReply> =>
    invoke({
      capability: MESSAGE_SEND,
      // `payload` is the whole body: the ids travel as the call's scope, and a
      // body naming them is refused by the command layer as envelope work.
      body: { payload: createMessagePayload(text) },
      runtime: { agent_id: request.agentId, conversation_id: request.conversationId },
    });

  let reply: CommandReply;

  try {
    reply = await attempt();

    // The first turn of a fresh home binds a runtime and then sends into it. A
    // bind creates the channel, and the pool hands a channel out before its
    // connection is up, so this send can be refused as "the engine has not become
    // ready" while the channel is in fact still coming up. Retry until the ready
    // budget runs out, then let the engine's own words reach the reader: a
    // channel that never comes up still fails inside one send.
    const deadline = Date.now() + READY_RETRY_TOTAL_MS;

    while (!reply.ok && reply.code === "NOT_CONNECTED" && Date.now() < deadline) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, RETRY_AFTER_NOT_READY_MS);
      });

      reply = await attempt();
    }
  } catch {
    // The command path answers refusal as a value; a throw here is a wiring bug.
    // It is still one more way the message did not go out, and the composer shows
    // it the same way it shows any other refusal.
    return {
      ok: false,
      code: "COMMAND_CHANNEL_UNAVAILABLE",
      engineText: null,
      detail: "the send failed before the engine answered",
    };
  }

  return mapInputAccepted(reply);
}

/**
 * The engine's `input` payload for one reader turn.
 *
 * One message, one role: the wire takes a list because a caller may batch, and
 * batching here would put two reader turns in one request with no way for the
 * page to tell them apart afterwards.
 *
 * @param text the reader's text, verbatim
 * @returns the payload object
 */
function createMessagePayload(text: string): Record<string, unknown> {
  return { kind: "create_message", messages: [{ role: "user", content: text }] };
}

/**
 * Read one `input` answer into the send result.
 *
 * The capability table classes `input` as a request/response wire even though its
 * acknowledgement is a one-way notice, so the command layer hands the body back
 * as an `answered` payload. The frame reader has already dropped the verdict
 * fields by then, which is why `accepted` is not re-checked here: a reply that
 * reached this side with `ok` is one the engine accepted, and the only field left
 * worth reading is what it says it did with the message.
 *
 * @param reply the command's answer, untrusted
 * @returns the acknowledgement, or the refusal
 */
export function mapInputAccepted(reply: CommandReply): SendResult {
  if (!reply.ok) {
    return {
      ok: false,
      code: reply.code,
      engineText: reply.engineText ?? null,
      detail: reply.detail ?? null,
    };
  }

  if (reply.completion !== "answered") {
    // A written-but-unacknowledged send is not a failed send: the frame may still
    // have reached the engine. Reporting it as accepted-with-unknown-disposition
    // is the one claim the evidence supports.
    return { ok: true, disposition: "unknown" };
  }

  return { ok: true, disposition: dispositionOf(reply.data) };
}

/**
 * Read the disposition out of an acknowledgement payload.
 *
 * Exported so a caller holding the payload -- the frame path, which sees the
 * acknowledgement as it arrives -- uses the same reading rather than a second one
 * that would drift.
 *
 * @param data the acknowledgement payload, untrusted
 * @returns the disposition it states, or `unknown`
 */
export function dispositionOf(data: unknown): SendDisposition {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return "unknown";

  const disposition = (data as Record<string, unknown>)["disposition"];

  return disposition === "started" || disposition === "queued" ? disposition : "unknown";
}
