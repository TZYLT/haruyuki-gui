/**
 * The topic page's view shapes, as this shell builds them.
 *
 * ## Why this is its own module
 *
 * The page link owns the message family, the data plane composition and the
 * lifetime; the mapping from the data plane's readings onto the view shapes the
 * page draws is a separate concern that changes for a different reason. It also
 * had to leave the link to keep that file under the repository's per-file line
 * limit when the jump answer joined the family.
 *
 * ## Why nothing is recomputed here
 *
 * Every member is the data plane's own fact. A marker keeps its write-order
 * number, a block keeps the engine's boundary id verbatim and the marker's anchor
 * state, and a failure keeps the sentence the engine wrote. A mapper that derived
 * any of them would be a second authority over the transcript.
 */

import type {
  TopicAllReading,
  TopicBlockRow,
  TopicFailure,
  TopicListReading,
  TopicMarkerRow,
  TopicShowReading,
} from "@haruyuki/core";
import type {
  TopicAllReadingView,
  TopicBlockView,
  TopicBlocksReadingView,
  TopicContextReadingView,
  TopicDegradationView,
  TopicFailureView,
  TopicListReadingView,
  TopicMarkerView,
  TopicShowView,
} from "@haruyuki/ui";

/**
 * Read one rebuilt preview as the page's view shape.
 *
 * Every member is the data plane's own fact: the marker number is the write-order
 * number a list row prints, the two texts are the assemblies it produced, and the
 * byte counts are measured over them. This layer recomputes nothing.
 *
 * @param reading the data plane's reading
 * @returns the view the shared panel draws
 */
export function showViewOf(reading: TopicShowReading): TopicShowView {
  return {
    target: {
      number: reading.target.markerNumber,
      title: reading.target.title,
      author: reading.target.createdBy,
      createdAt: reading.target.createdAt,
      evicted: reading.target.evicted,
    },
    text: reading.text,
    completeText: reading.completeText,
    bytes: reading.bytes,
    budgetBytes: reading.budgetBytes,
    completeBytes: reading.completeBytes,
    truncated: reading.truncated,
    messageCount: reading.messageCount,
    shownMessageCount: reading.shownMessageCount,
    omittedMessageCount: reading.omittedMessageCount,
  };
}

/**
 * Read one marker row as the page's view row.
 *
 * @param marker the decoded marker
 * @returns the view row
 */
function markerViewOf(marker: TopicMarkerRow): TopicMarkerView {
  return {
    number: marker.number,
    title: marker.title,
    author: marker.createdBy,
    createdAt: marker.createdAt,
    anchorMessageId: marker.anchorMessageId,
    anchorInContext: marker.anchorIndex !== null,
    boundaryMessageId: marker.boundaryMessageId,
  };
}

/**
 * Read one block row as the page's view row.
 *
 * A block's `#n` would come from the marker the same answer named, but the data
 * plane's blocks reading carries blocks only: the markers are not part of that
 * reading. The number therefore stays `null`, which the page draws as "the host
 * could not resolve one" rather than as "this block has no marker", and the
 * marker view is where a write-order number is read from.
 *
 * @param block the decoded block
 * @returns the view row
 */
function blockViewOf(block: TopicBlockRow): TopicBlockView {
  return {
    index: block.index,
    title: block.title,
    markerNumber: null,
    anchorMessageId: block.anchorMessageId,
    boundaryMessageId: block.boundaryMessageId,
    messageCount: block.messageCount,
    tokens: block.tokens,
    absorbedTitles: block.absorbedTitles,
    sparse: block.sparse,
  };
}

/**
 * Read the agent-wide reading's caveats as the page's view shape.
 *
 * @param reading the decoded agent-wide reading
 * @returns the degradation the page draws beside the rows
 */
function degradationViewOf(reading: TopicAllReading): TopicDegradationView {
  return {
    reasons: reading.degradation.reasons,
    unreadableConversations: reading.degradation.unreadableConversations.map((row) => ({
      conversationId: row.conversationId,
      message: row.message,
    })),
    capped: reading.degradation.capped,
  };
}

/**
 * Map one decoded reading onto the view shape the page draws.
 *
 * @param reading the data plane's reading
 * @returns the view reading
 */
export function readingViewOf(reading: TopicListReading): TopicListReadingView {
  switch (reading.mode) {
    case "blocks": {
      const view: TopicBlocksReadingView = {
        mode: "blocks",
        conversationId: reading.conversationId,
        contextMessageCount: reading.contextMessageCount,
        blocks: reading.blocks.map(blockViewOf),
      };

      return view;
    }
    case "context": {
      const view: TopicContextReadingView = {
        mode: "context",
        conversationId: reading.conversationId,
        contextMessageCount: reading.contextMessageCount,
        markers: reading.markers.map(markerViewOf),
      };

      return view;
    }
    case "all": {
      const view: TopicAllReadingView = {
        mode: "all",
        agentId: reading.agentId,
        markers: reading.markers.map((marker) => ({
          ...markerViewOf(marker),
          conversationId: marker.conversationId,
        })),
        degradation: degradationViewOf(reading),
      };

      return view;
    }
  }
}

/**
 * Map one classified failure onto the page's failure arm.
 *
 * Only an engine-written refusal gets the refusal heading; every other failure
 * -- a timeout, a lost channel, an unreadable answer -- is the page's generic
 * failure, told apart by the sentence the host sends.
 *
 * @param failure the data plane's failure
 * @returns the failure the page draws
 */
export function failureViewOf(failure: TopicFailure): TopicFailureView {
  return {
    kind: failure.code === "refused" ? "refused" : "failed",
    message: failure.message,
  };
}
