/**
 * The jump action: where in the conversation a topic row lands, and what the
 * surface says when it cannot land there.
 *
 * ## Why the request carries two ids instead of one
 *
 * A topic has two addresses and they are answers to different questions. The
 * reader's marker names where the topic *ended* being written -- the message the
 * person marked -- and the engine's boundary names where the topic *starts*. The
 * marker is the more recognisable of the two, so it is preferred; the boundary is
 * the engine's own cut and is the fallback when the anchor is not available. This
 * module never derives either id: `anchorMessageId` is only offered while the
 * reading says the anchor is still held, and `boundaryMessageId` is copied from
 * the engine's block (see `TopicMarkerRow.boundaryMessageId` and
 * `TopicBlockView.boundaryMessageId`).
 *
 * ## Why the fallback is decided here rather than by paging
 *
 * "The anchor is not in this page" is a fact of the reading, not a guess about a
 * transcript: a marker whose `anchor_index` is `null` was carried out of the
 * context by a compaction, and its anchor is not the page a reader is looking at.
 * Sending that id anyway would make the host page backwards through history for a
 * message the reading already says is not there. So a marker whose anchor left the
 * context sends the boundary as its only candidate, which is also the honest
 * description of what the reader will see. A row with neither id offers no jump
 * at all rather than a button that cannot land anywhere.
 *
 * ## Why the outcome has four arms
 *
 * Landed, not-in-the-conversation, refused and failed are different facts. A
 * deleted target is not a network error, and a host that cannot act is not a
 * conversation that lost the message; folding them into one "error" would make a
 * reader unable to tell whether the target exists.
 */

import type { TopicBlockView, TopicJumpRequestView, TopicMarkerView } from "./types.js";

/**
 * The ids one request tries, in preference order.
 *
 * The anchor comes first because it is the message the reader marked; the
 * boundary follows it because the engine reported that cut. A duplicate is
 * removed so a host that reads each candidate once cannot probe the same message
 * twice, and a request with neither id answers with no candidate at all.
 *
 * @param target the request
 * @returns the ids to try, anchor first
 */
export function topicJumpCandidates(target: TopicJumpRequestView): string[] {
  const ids: string[] = [];

  if (target.anchorMessageId !== null) ids.push(target.anchorMessageId);
  if (target.boundaryMessageId !== null && target.boundaryMessageId !== target.anchorMessageId) {
    ids.push(target.boundaryMessageId);
  }

  return ids;
}

/**
 * The request one block row makes.
 *
 * A block always carries the engine's boundary, because the engine cut it there.
 * Its `anchorMessageId` is the marker that ended the block, which is a user-marked
 * position when one exists; whether that message is still held is the host's
 * question, so this row offers it and lets the host fall back.
 *
 * @param conversationId the conversation the block belongs to
 * @param block the block row
 * @returns the request, or `null` when the row has no id at all
 */
export function topicJumpRequestOfBlock(
  conversationId: string,
  block: TopicBlockView,
): TopicJumpRequestView | null {
  const request: TopicJumpRequestView = {
    conversationId,
    anchorMessageId: block.anchorMessageId,
    boundaryMessageId: block.boundaryMessageId,
  };

  return topicJumpCandidates(request).length === 0 ? null : request;
}

/**
 * The request one marker row makes.
 *
 * The anchor is offered only when the reading says the marker's anchor is still
 * in the context. A marker whose anchor was carried out (or that never had one)
 * is a boundary-only request, and a marker no block names has no request at all:
 * there is no message this row could honestly claim to open.
 *
 * @param conversationId the conversation the marker belongs to
 * @param marker the marker row
 * @returns the request, or `null` when the row has no id at all
 */
export function topicJumpRequestOfMarker(
  conversationId: string,
  marker: TopicMarkerView,
): TopicJumpRequestView | null {
  const request: TopicJumpRequestView = {
    conversationId,
    anchorMessageId: marker.anchorInContext ? marker.anchorMessageId : null,
    boundaryMessageId: marker.boundaryMessageId,
  };

  return topicJumpCandidates(request).length === 0 ? null : request;
}

/**
 * Whether two requests address the same topic.
 *
 * Used to mark the row the reader jumped from, so returning to this page still
 * shows which topic they went to; a request is compared by ids, never by object
 * identity, because the host answers with a freshly built request.
 *
 * @param left one request
 * @param right another
 * @returns whether they are the same request
 */
export function sameTopicJump(left: TopicJumpRequestView, right: TopicJumpRequestView): boolean {
  return (
    left.conversationId === right.conversationId &&
    left.anchorMessageId === right.anchorMessageId &&
    left.boundaryMessageId === right.boundaryMessageId
  );
}
