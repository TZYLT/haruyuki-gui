/**
 * The one frame that carries a search hit's message into a conversation document.
 *
 * Why this is a shared module and not a host or panel one
 *   Two processes speak this frame: the extension host, which proves the message
 *   exists and publishes the pointer, and the panel document, which pages its own
 *   feed until the pointer is drawn and then moves the reader to it. Both sides
 *   have to spell the kind and the fields the same way, and a copy in each would
 *   drift the first time one side added a field. The module is dependency-free on
 *   purpose: a host module that imported `vscode` would break the panel bundle the
 *   moment the document imported it back.
 *
 * Why the pointer names all three ids
 *   A message id alone is ambiguous across agents and homes, and a conversation
 *   document is opened for exactly one pair. The triple is what lets the document
 *   drop a pointer addressed to a different conversation instead of scrolling the
 *   reader to a message that is not in the list it draws.
 *
 * Why the document also answers
 *   The host holds a pointer until the document says it is listening. A panel that
 *   was only created has no document yet, so a pointer posted at creation would be
 *   lost between the two processes. The ready frame is that statement, and it is
 *   the reason the host never has to guess when a post will be heard.
 */

/** Panel document to host: this document is mounted and can receive a pointer. */
export const CONVERSATION_REVEAL_READY_KIND = "conversation.reveal.ready";

/** Host to panel document: move the reader to this message once it is drawn. */
export const CONVERSATION_REVEAL_MESSAGE_KIND = "conversation.reveal.message";

/** One message a search result named, as the host proved and the page draws it. */
export interface ConversationRevealMessage {
  /** The kind every reader narrows on. */
  readonly kind: typeof CONVERSATION_REVEAL_MESSAGE_KIND;
  /**
   * The host's id for this pointer.
   *
   * The document consumes a pointer once; the id is what lets it tell a repeated
   * post of one pointer from a second one for the same message.
   */
  readonly requestId: string;
  /** The agent that owns the conversation. */
  readonly agentId: string;
  /** The conversation the message belongs to. */
  readonly conversationId: string;
  /** The message the reader asked to see. */
  readonly messageId: string;
}

/** Panel document to host: the document now on screen is listening. */
export interface ConversationRevealReady {
  /** The kind the host narrows on. */
  readonly kind: typeof CONVERSATION_REVEAL_READY_KIND;
}

/** One value as a non-blank string, or `null` when it is not one. */
function readText(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * Build the frame that announces a listening document.
 *
 * @returns the ready frame
 */
export function conversationRevealReadyMessage(): ConversationRevealReady {
  return { kind: CONVERSATION_REVEAL_READY_KIND };
}

/**
 * Build the frame that carries one pointer into a conversation document.
 *
 * @param message the pointer's fields, already proven by the host
 * @returns the frame to post
 */
export function conversationRevealMessage(
  message: Omit<ConversationRevealMessage, "kind">,
): ConversationRevealMessage {
  return { kind: CONVERSATION_REVEAL_MESSAGE_KIND, ...message };
}

/**
 * Narrow one value to a pointer this document may act on.
 *
 * Every field is required and non-blank: a pointer with a missing id would either
 * scroll the reader to the top of the conversation or match another conversation's
 * list, and both look like the feature worked while showing the wrong message.
 *
 * @param raw whatever reached the listener, unvalidated
 * @returns the pointer, or `null` when this value is not one
 */
export function readConversationReveal(raw: unknown): ConversationRevealMessage | null {
  if (typeof raw !== "object" || raw === null) return null;

  const record = raw as Record<string, unknown>;

  if (record["kind"] !== CONVERSATION_REVEAL_MESSAGE_KIND) return null;

  const requestId = readText(record["requestId"]);
  const agentId = readText(record["agentId"]);
  const conversationId = readText(record["conversationId"]);
  const messageId = readText(record["messageId"]);

  if (requestId === null || agentId === null || conversationId === null || messageId === null) {
    return null;
  }

  return { kind: CONVERSATION_REVEAL_MESSAGE_KIND, requestId, agentId, conversationId, messageId };
}

/**
 * Read one host-side frame as the document's ready statement.
 *
 * @param raw whatever reached the panel's inbound subscription, unvalidated
 * @returns whether the value is that frame
 */
export function isConversationRevealReady(raw: unknown): boolean {
  if (typeof raw !== "object" || raw === null) return false;

  return (raw as Record<string, unknown>)["kind"] === CONVERSATION_REVEAL_READY_KIND;
}
