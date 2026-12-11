/**
 * The topic page's jump: opening the conversation a topic belongs to, at the
 * message the reader asked for.
 *
 * ## What this module is not allowed to decide
 *
 * Two ids arrive from the document, and both were read from the engine: the
 * marker's anchor and the block's boundary. Neither is recomputed here. The
 * anchor is tried first because it is the message a person marked; the boundary
 * is the engine's own cut and is the fallback when the anchor is gone. A message
 * that is in the conversation but on an older page is not a fallback case: the
 * walk pages back through the engine's own cursor, exactly as the search caller
 * does, and only a message that is not in the conversation at all moves the
 * ladder on.
 *
 * ## Why the host verifies before it opens a panel
 *
 * A conversation panel opens on its newest page. Opening it for a message that
 * was deleted or compacted away would leave the reader in a tab that cannot show
 * what they asked for -- indistinguishable from a message they failed to find.
 * The walk therefore proves the message first and reports the reason when it
 * cannot: the engine's own sentence for a failed read, and this host's sentence
 * for a conversation that ends before the target.
 *
 * ## Why the pointer, not the panel params
 *
 * The message travels over the window's existing reveal channel, the same one a
 * search result uses. Panel params are persisted into the editor's saved state,
 * so a message id written there would be restored tomorrow and move a reader who
 * asked for nothing today.
 *
 * ## Why the answer carries an outcome rather than a boolean
 *
 * Landed, unavailable and failed are three different facts, and the page draws a
 * different sentence for each. A stale answer is the fourth: the home or the
 * panel's binding moved while the pages were being read, and nothing was opened.
 */

import type { Block } from "@haruyuki/protocol";

import type { TrustedBinding } from "./command-path.js";
import type { ConversationRevealPointer } from "./conversation-reveal.js";
import type {
  SearchHitBinding,
  SearchHitOpenPorts,
  SearchHitPage,
  SearchHitTarget,
} from "./search-hit-open.js";

/** One jump the document asked for. */
export interface TopicPageJumpFrame {
  readonly kind: "topic.page.jump";
  /** The document's own id, so the answer can be matched to the request. */
  readonly requestId: string;
  /** The conversation the topic belongs to; the agent-wide reading spans several. */
  readonly conversationId: string;
  /** The user-marked anchor, or `null` when the reading no longer holds it. */
  readonly anchorMessageId: string | null;
  /** The engine's boundary that starts the topic, or `null` when none names it. */
  readonly boundaryMessageId: string | null;
}

/** Which id a landed jump used. */
export type TopicJumpLanding = "anchor" | "boundary";

/** What one jump came to. */
export type TopicJumpOutcome =
  | {
      readonly kind: "landed";
      /** The message the conversation document was told to reveal. */
      readonly messageId: string;
      readonly landing: TopicJumpLanding;
    }
  | {
      readonly kind: "unavailable";
      /** This host's sentence for a target the conversation no longer holds. */
      readonly reason: string;
    }
  | {
      readonly kind: "failed";
      /** The read's sentence, or the stale-open sentence. */
      readonly reason: string;
    };

/** The one answer this host posts for a jump. */
export interface TopicJumpAnswerMessage {
  readonly kind: "topic.page.jumped";
  readonly requestId: string;
  readonly outcome: TopicJumpOutcome;
}

/** What one topic page link supplies for the jump. */
export interface TopicPageJumpDeps {
  /** Post one answer to this panel's document. */
  readonly post: (message: TopicJumpAnswerMessage) => void;
  /** The pair this panel was confirmed for, or `null` before one. */
  readonly binding: () => TrustedBinding | null;
  /** The window's open ports: the reader, the panel opener and the pointer. */
  readonly ports: Omit<SearchHitOpenPorts, "binding">;
  /** Diagnostic sink: codes and ids, never a title or a reading. */
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
}

/** The jump half of one topic page, with the panel's lifetime. */
export interface TopicPageJump {
  /**
   * Take one raw frame from the document.
   *
   * @param raw whatever reached the panel's inbound subscription
   * @returns whether this half recognised the frame and will answer it
   */
  receive(raw: unknown): boolean;
}

/** The sentence for a panel that has no confirmed conversation yet. */
const NO_BINDING = "This topic page has no confirmed conversation to open.";

/** The sentence for a conversation that ends before the message it was sent for. */
const MISSING_TARGET = "The message this topic points at is no longer in the conversation.";

/** The sentence for a read that completed while the panel moved on. */
const STALE = "The conversation changed while its topic was being located.";

/** @param value any value @returns whether it is a plain record */
function readRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;

  return value as Record<string, unknown>;
}

/** @param value any value @returns the non-blank string, or `null` */
function readText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** @param value any value @returns the id, `null` for an absent one, `undefined` for junk */
function readIdOrNull(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") return undefined;

  return value === "" ? null : value;
}

/**
 * Read one jump frame.
 *
 * A frame with no request id has nobody to answer; a frame with a blank
 * conversation or two absent ids addresses nothing. Both are reported as
 * unreadable so the caller can log and drop them, exactly like the other
 * families' readers.
 *
 * @param raw the frame
 * @returns the frame, or `null` when it is not a readable jump request
 */
export function readTopicPageJumpFrame(raw: unknown): TopicPageJumpFrame | null {
  const frame = readRecord(raw);

  if (frame === null) return null;
  if (frame["kind"] !== "topic.page.jump") return null;

  const requestId = readText(frame["requestId"]);
  const conversationId = readText(frame["conversationId"]);
  const anchor = readIdOrNull(frame["anchorMessageId"]);
  const boundary = readIdOrNull(frame["boundaryMessageId"]);

  if (requestId === null || conversationId === null) return null;
  if (anchor === undefined || boundary === undefined) return null;
  if (anchor === null && boundary === null) return null;

  return {
    kind: "topic.page.jump",
    requestId,
    conversationId,
    anchorMessageId: anchor,
    boundaryMessageId: boundary,
  };
}

/**
 * The ids a frame tries, in preference order.
 *
 * The anchor leads when the reading still held it; the boundary follows and is
 * deduplicated, so a host that probes each candidate once cannot ask the engine
 * about the same message twice.
 *
 * @param frame one readable jump frame
 * @returns the candidates, anchor first
 */
export function topicJumpCandidatesOf(
  frame: TopicPageJumpFrame,
): readonly { readonly messageId: string; readonly landing: TopicJumpLanding }[] {
  const candidates: { messageId: string; landing: TopicJumpLanding }[] = [];

  if (frame.anchorMessageId !== null) {
    candidates.push({ messageId: frame.anchorMessageId, landing: "anchor" });
  }

  if (frame.boundaryMessageId !== null && frame.boundaryMessageId !== frame.anchorMessageId) {
    candidates.push({ messageId: frame.boundaryMessageId, landing: "boundary" });
  }

  return candidates;
}

/** @param blocks one page @param messageId the message to look for */
function holdsMessage(blocks: readonly Block[], messageId: string): boolean {
  return blocks.some((block) => block.messageId === messageId);
}

/** What one presence walk came to. */
type Presence =
  | { readonly kind: "found" }
  | { readonly kind: "missing" }
  | { readonly kind: "failed"; readonly reason: string };

/**
 * Walk a conversation's message pages until one holds the message or the
 * conversation ends.
 *
 * The walk follows the engine's own `before` cursor and stops at its real end;
 * a cursor that does not advance is a failed read, not an end, because "the
 * conversation closed early" and "the message is gone" are different facts.
 *
 * @param messageId the message to prove
 * @param pair the conversation to read
 * @param ports the window's read ports
 * @returns what the walk proved
 */
async function locateMessage(
  messageId: string,
  pair: SearchHitBinding,
  ports: Omit<SearchHitOpenPorts, "binding">,
): Promise<Presence> {
  const seen = new Set<string>();
  let before: string | null = null;

  for (;;) {
    const page: SearchHitPage = await ports.readPage(
      { agentId: pair.agentId, conversationId: pair.conversationId, messageId },
      before,
    );

    if (page.error !== null) return { kind: "failed", reason: page.error };
    if (holdsMessage(page.blocks, messageId)) return { kind: "found" };
    if (!page.hasMore) return { kind: "missing" };

    const cursor = page.cursor;

    if (cursor === null) {
      return { kind: "failed", reason: "The conversation's page cursor did not advance." };
    }
    if (seen.has(cursor)) {
      return { kind: "failed", reason: "The conversation's page cursor repeated." };
    }

    seen.add(cursor);
    before = cursor;
  }
}

/**
 * Run one jump.
 *
 * The verification happens before the panel opens, so a target that is gone
 * leaves the reader on the topic page with a sentence rather than in a
 * conversation tab that cannot show it.
 *
 * @param frame one readable jump frame
 * @param deps the panel's binding and the window's open ports
 * @returns the outcome the document draws
 */
export async function runTopicJump(
  frame: TopicPageJumpFrame,
  deps: Pick<TopicPageJumpDeps, "binding" | "ports">,
): Promise<TopicJumpOutcome> {
  const binding = deps.binding();

  if (binding === null) return { kind: "failed", reason: NO_BINDING };

  const pair: SearchHitBinding = {
    agentId: binding.agentId,
    conversationId: frame.conversationId,
  };
  const generation = deps.ports.generation();

  for (const candidate of topicJumpCandidatesOf(frame)) {
    const presence = await locateMessage(candidate.messageId, pair, deps.ports);

    if (presence.kind === "failed") return { kind: "failed", reason: presence.reason };
    if (presence.kind === "missing") continue;

    // The panel may have moved while the pages were read: opening a conversation
    // for the binding that asked is the only open this action may perform.
    if (deps.ports.generation() !== generation) return { kind: "failed", reason: STALE };

    const pointer: ConversationRevealPointer = {
      agentId: pair.agentId,
      conversationId: pair.conversationId,
      messageId: candidate.messageId,
      generation,
    };

    deps.ports.openConversation(pair);
    deps.ports.holdPointer(pointer);

    return { kind: "landed", messageId: candidate.messageId, landing: candidate.landing };
  }

  return { kind: "unavailable", reason: MISSING_TARGET };
}

/**
 * Build the topic page's jump half for one panel.
 *
 * @param deps the panel's poster, its confirmed pair and the window's open ports
 * @returns the handle the page link drives and drops with its own lifetime
 */
export function createTopicPageJump(deps: TopicPageJumpDeps): TopicPageJump {
  return {
    receive(raw: unknown): boolean {
      const frame = readTopicPageJumpFrame(raw);

      if (frame === null) {
        // A frame of this family with no readable request cannot be answered; a
        // frame of another family belongs to the link, which sees it next.
        return readRecord(raw)?.["kind"] === "topic.page.jump";
      }

      void runTopicJump(frame, deps).then(
        (outcome) => {
          deps.post({ kind: "topic.page.jumped", requestId: frame.requestId, outcome });
        },
        () => {
          deps.log("TOPIC_PAGE_JUMP_FAILED", { conversationId: frame.conversationId });
          deps.post({
            kind: "topic.page.jumped",
            requestId: frame.requestId,
            outcome: { kind: "failed", reason: MISSING_TARGET },
          });
        },
      );

      return true;
    },
  };
}
