/**
 * The three messages a panel page needs in order to talk.
 *
 * Why they exist as their own file
 *   `panel-messages.ts` already carries the status, the display preferences and
 *   the history request/answer pair; it is the panel's whole vocabulary and it is
 *   close to the size this repository allows a file. These three are the chat
 *   half of that vocabulary and they share one rule -- the panel asks, the host
 *   answers in the engine's own words when it has them -- so they belong
 *   together, apart from the messages that describe the shell itself.
 *
 * Why the answers carry a code and not a boolean
 *   A message that did not leave has to say why: "it did not work" is the one
 *   thing an error must never say, and the engine has usually already written the
 *   sentence. `reason` is that sentence, passed through untouched.
 */

import type { SendOutcome } from "@haruyuki/ui";

/** Webview to host: one message the reader sent. */
export interface ConversationSendRequest {
  readonly kind: "conversation.send";
  /** The text, already trimmed by the page. */
  readonly text: string;
}

/**
 * Host to webview: what happened to that message.
 *
 * The page does not get to decide that a message left: only the engine can say
 * whether it started or queued, and only the host hears it.
 */
export interface ConversationSendResult {
  readonly kind: "conversation.send.result";
  readonly outcome: SendOutcome;
}

/** Webview to host: stop the running turn. */
export interface ConversationStopRequest {
  readonly kind: "conversation.stop";
}

/**
 * Webview to host: read the draft this panel is typing into.
 *
 * Why the ask names itself
 *   A page can have two reads in flight: a restore still waiting on the disk when
 *   the reader switches conversation, or a re-render that asks again. The answer
 *   is a separate message and arrives whenever the disk is done with it, so
 *   without a name the page can only keep one slot -- and the older answer then
 *   settles the newer ask. That is how one conversation gets marked "no draft"
 *   because another conversation had none, and its sentence never comes back.
 */
export interface DraftReadRequest {
  readonly kind: "draft.read";
  /** The ask this is; the answer carries the same name. */
  readonly requestId: string;
}

/**
 * Host to webview: the answer to one read.
 *
 * `text` is the stored draft, `null` for a completed read of none, and absent
 * when the host could not answer at all. `requestId` names the ask it belongs
 * to; it is absent only for a read the host could not pair, which is answered
 * with no text -- the failure shape -- so the page keeps its slot unread and can
 * ask again instead of recording a claim it never made.
 */
export interface DraftReadResult {
  readonly kind: "draft.read.result";
  readonly requestId?: string;
  readonly text?: string | null;
}

/** Webview to host: write the draft back. The page debounces. */
export interface DraftWriteRequest {
  readonly kind: "draft.write";
  readonly text: string;
}

/** The longest draft this host carries; longer text is a panel bug. */
export const DRAFT_TEXT_LIMIT = 64 * 1024;

/** The longest name a page may give one draft read; longer is a panel bug too. */
export const DRAFT_READ_ID_LIMIT = 128;

/** The longest message a page may send; the engine's own limits are lower. */
export const MESSAGE_TEXT_LIMIT = 64 * 1024;

/**
 * Whether a message says it is one of the given kinds.
 *
 * A local discriminator rather than one on the shared reader: these three
 * messages have no payload beyond a string, so reading them fully would be three
 * functions that each only answer "is this mine".
 *
 * @param raw the untrusted message
 * @param kind the kind to test for
 * @returns whether the message claims that kind
 */
export function isKind(raw: unknown, kind: string): boolean {
  if (typeof raw !== "object" || raw === null) return false;

  return (raw as Record<string, unknown>)["kind"] === kind;
}

/**
 * Read a send request, or `null` when it is not one.
 *
 * @param raw the untrusted message
 * @returns the request, when it carries usable text
 */
export function readSendRequest(raw: unknown): ConversationSendRequest | null {
  if (typeof raw !== "object" || raw === null) return null;

  const record = raw as Record<string, unknown>;

  if (record["kind"] !== "conversation.send") return null;

  const text = record["text"];

  if (typeof text !== "string" || text.trim() === "") return null;
  if (text.length > MESSAGE_TEXT_LIMIT) return null;

  return { kind: "conversation.send", text };
}

/**
 * Read a draft read request, or `null` when it is not one this host can answer.
 *
 * The name is not decoration: it is the only thing that pairs an answer with the
 * ask it belongs to. A request without a usable one is therefore not a question
 * the host can answer, and is refused here rather than answered into the dark --
 * the page has no slot to put such an answer in.
 *
 * @param raw the untrusted message
 * @returns the request, when it carries a name
 */
export function readDraftRead(raw: unknown): DraftReadRequest | null {
  if (typeof raw !== "object" || raw === null) return null;

  const record = raw as Record<string, unknown>;

  if (record["kind"] !== "draft.read") return null;

  const requestId = record["requestId"];

  if (typeof requestId !== "string" || requestId === "") return null;
  if (requestId.length > DRAFT_READ_ID_LIMIT) return null;

  return { kind: "draft.read", requestId };
}

/**
 * Read a draft write, or `null` when it is not one.
 *
 * An empty draft is legal and means "the reader cleared the box", which is
 * different from a message that has no text.
 *
 * @param raw the untrusted message
 * @returns the request, when it carries a draft
 */
export function readDraftWrite(raw: unknown): DraftWriteRequest | null {
  if (typeof raw !== "object" || raw === null) return null;

  const record = raw as Record<string, unknown>;

  if (record["kind"] !== "draft.write") return null;

  const text = record["text"];

  if (typeof text !== "string") return null;
  if (text.length > DRAFT_TEXT_LIMIT) return null;

  return { kind: "draft.write", text };
}
