/**
 * The shapes the topic page draws, and the actions it asks its host to run.
 *
 * ## Why these are view shapes rather than engine rows
 *
 * The renderer may not value-import the engine client and may not know a wire id.
 * A host that can reach the engine decodes one answer and hands this page values
 * from this file; the page then owns only what it can prove from that answer. The
 * split is what lets this module compile and be tested without a socket, and it is
 * why the page never builds a request on its own: `show.open`, `mark.submit` and
 * `onRetryList` are the only doors out.
 *
 * ## Two numbering series that are never merged
 *
 * A marker's `#n` is the order markers were written in one conversation. It is
 * what a preview or a show takes, and it is the number the marker list prints. A
 * block's `index` is a different series over the compaction blocks, and the two
 * are never renumbered into each other. The page keeps them visibly apart --
 * `#n` in a chip, `Block n` as a label -- because a reader who saw one number
 * where two exist would address the wrong object.
 *
 * ## The agent-wide reading is a fan-out, and says so
 *
 * The engine exposes no agent-wide topic list. An `all` reading is assembled by
 * reading one conversation at a time, so it is not one atomic snapshot, and the
 * page renders the limitations it was handed rather than presenting the rows as
 * the engine's own complete answer.
 *
 * ## Why absence has its own arms
 *
 * A load that has not started, one still running, one that failed and one the
 * engine refused are four different facts, so {@link TopicListState} carries
 * four arms instead of one nullable view. A surface that folded them together
 * would draw "no topics" for a request that never ran.
 */

import type { TopicCopyKey, TopicTranslator } from "./copy.js";

/** The three list shapes, in the order the page offers them. */
export const TOPIC_LIST_MODES = ["blocks", "context", "all"] as const;

/** One shape of the topic list. */
export type TopicListMode = (typeof TOPIC_LIST_MODES)[number];

/**
 * The longest marker title a write accepts.
 *
 * This is the engine's own marker rule. The renderer may not value-import the
 * engine client, so the number is repeated here for the form's immediate check;
 * a host still validates the request it sends, and this copy stays a convenience
 * rather than the authority.
 */
export const TOPIC_MARK_TITLE_MAX = 60;

/** Who wrote a marker; an unknown word stays distinct from the three known. */
export type TopicAuthorView = "agent" | "user" | "summarizer" | "unknown";

/** Every machine-readable reason an agent-wide reading is degraded. */
export const TOPIC_DEGRADATION_REASONS = [
  "no-agent-wide-wire",
  "per-conversation-reads",
  "default-conversation-not-listed",
  "visibility-decided-by-host",
  "enumeration-truncated",
] as const;

/** One reason the agent-wide reading is not the engine's own answer. */
export type TopicDegradationReason = (typeof TOPIC_DEGRADATION_REASONS)[number];

/** One marker row. */
export interface TopicMarkerView {
  /**
   * `#n`: the 1-based order markers were written in this conversation.
   *
   * Never a block index. It is what the preview action addresses.
   */
  readonly number: number;
  /** The marker's own title. An empty string is drawn as an untitled marker. */
  readonly title: string;
  readonly author: TopicAuthorView;
  /** ISO timestamp of the write, drawn verbatim. */
  readonly createdAt: string;
  /** The newest message of the topic; null when the marker had no anchor. */
  readonly anchorMessageId: string | null;
}

/** One marker of an agent-wide reading, with the conversation it belongs to. */
export interface TopicAllMarkerView extends TopicMarkerView {
  /**
   * The conversation this marker belongs to.
   *
   * In the agent-wide shape `number` counts inside this conversation, so the row
   * has to name the conversation for the number to mean anything.
   */
  readonly conversationId: string;
}

/** One block row. Its `index` is the compaction series, unrelated to `#n`. */
export interface TopicBlockView {
  /** The block's position in the compaction series. Never a marker number. */
  readonly index: number;
  /** The block's topic name; null when no marker was written for it. */
  readonly title: string | null;
  /**
   * The write-order number of the marker this block carries, when the host could
   * resolve it. Null means the host could not, not that there is no marker.
   */
  readonly markerNumber: number | null;
  /** The anchor message the block was tagged against, when one exists. */
  readonly anchorMessageId: string | null;
  /** Messages the engine counted in this block. */
  readonly messageCount: number;
  /** Tokens the engine counted in this block. */
  readonly tokens: number;
  /** Earlier topic names this block absorbed; drawn only when non-empty. */
  readonly absorbedTitles: readonly string[];
  /** True when the engine reported holes in the block's transcript. */
  readonly sparse: boolean;
}

/** The default shape: the blocks of one conversation's current context. */
export interface TopicBlocksReadingView {
  readonly mode: "blocks";
  readonly conversationId: string;
  /** Messages the engine reports in the current context. */
  readonly contextMessageCount: number;
  /** Oldest first, as the engine reports them. */
  readonly blocks: readonly TopicBlockView[];
}

/** This conversation's markers, ordered by context position. */
export interface TopicContextReadingView {
  readonly mode: "context";
  readonly conversationId: string;
  readonly contextMessageCount: number;
  /**
   * Context order, not write order. Each row keeps its own write-order `number`,
   * so the order of the rows and the number on them disagree on purpose.
   */
  readonly markers: readonly TopicMarkerView[];
}

/** One conversation whose agent-wide read failed; its markers are missing. */
export interface TopicUnreadableConversationView {
  readonly conversationId: string;
  /** The engine's or the channel's sentence, drawn verbatim. */
  readonly message: string;
}

/**
 * The caveats an agent-wide reading carries.
 *
 * A surface must draw these with the rows. Presenting an assembled reading as one
 * engine answer would claim a wire the engine does not have.
 */
export interface TopicDegradationView {
  readonly reasons: readonly TopicDegradationReason[];
  /** Conversations whose read failed; their markers are not in the rows. */
  readonly unreadableConversations: readonly TopicUnreadableConversationView[];
  /** True when the host's fan-out stopped at its own conversation bound. */
  readonly capped: boolean;
}

/** Every marker the agent has recorded, newest first. */
export interface TopicAllReadingView {
  readonly mode: "all";
  readonly agentId: string;
  /** Newest first; each row's `number` counts inside its own conversation. */
  readonly markers: readonly TopicAllMarkerView[];
  readonly degradation: TopicDegradationView;
}

/** The one reading a list surface draws. */
export type TopicListReadingView =
  TopicBlocksReadingView | TopicContextReadingView | TopicAllReadingView;

/** Why a read produced no reading. `refused` is the engine's own refusal. */
export interface TopicFailureView {
  readonly kind: "refused" | "failed";
  /** The engine's sentence, or the channel's, drawn verbatim as detail. */
  readonly message: string;
}

/** The four arms a list read can be in. */
export type TopicListState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly reading: TopicListReadingView }
  | { readonly kind: "failure"; readonly failure: TopicFailureView };

/** The marker a preview was rebuilt for. */
export interface TopicShowTargetView {
  /** The marker's write-order number, `#n`. */
  readonly number: number;
  readonly title: string;
  readonly author: TopicAuthorView;
  readonly createdAt: string;
  /** True when the marker's anchor left the context; the transcript still holds it. */
  readonly evicted: boolean;
}

/** One rebuilt show/export text, already cut to its byte budget. */
export interface TopicShowView {
  readonly target: TopicShowTargetView;
  /** The preview text, with the byte budget already applied. */
  readonly text: string;
  /** The full text `exportText` receives; what a file would contain. */
  readonly completeText: string;
  /** UTF-8 bytes of {@link text}. */
  readonly bytes: number;
  /** The budget `text` was cut to. */
  readonly budgetBytes: number;
  /** UTF-8 bytes of {@link completeText}. */
  readonly completeBytes: number;
  /** True when {@link text} is not the complete text. */
  readonly truncated: boolean;
  readonly messageCount: number;
  readonly shownMessageCount: number;
  readonly omittedMessageCount: number;
}

/** The four arms a show read can be in. */
export type TopicShowState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly reading: TopicShowView }
  | { readonly kind: "failure"; readonly failure: TopicFailureView };

/** One preview request: a marker inside one conversation. */
export interface TopicShowRequestView {
  readonly conversationId: string;
  /** A marker selector: `#n`, `n`, or a title substring the host resolves. */
  readonly selector: string;
}

/** The host's preview plumbing. */
export interface TopicShowControls {
  readonly state: TopicShowState;
  /** Ask the host to rebuild one marker's text. */
  readonly open: (request: TopicShowRequestView) => void;
  /** Offered only when the host may dismiss the preview. */
  readonly close?: () => void;
  /**
   * Hand the complete text to the host, which decides what to write.
   *
   * Absent when the host has no export path; the button is then not drawn, so no
   * control promises a file this surface cannot produce.
   */
  readonly exportText?: (text: string) => void;
}

/** One validated marker title, ready for the host. */
export interface TopicMarkRequestView {
  readonly title: string;
}

/** What a write is doing, from the surface's point of view. */
export type TopicMarkState =
  | { readonly kind: "idle" }
  | { readonly kind: "saving" }
  | {
      readonly kind: "written";
      readonly markerId: string;
      /** Null for the first marker of the conversation. */
      readonly turnsSincePrevious: number | null;
    }
  | { readonly kind: "refused"; readonly message: string }
  | { readonly kind: "failed"; readonly message: string };

/** The host's write plumbing. */
export interface TopicMarkControls {
  readonly state: TopicMarkState;
  /** Send one already-validated title. */
  readonly submit: (request: TopicMarkRequestView) => void;
}

/** Props of the shared topic page body. */
export interface TopicPageBodyProps {
  /** The shape currently drawn. The host owns it because it decides what is read. */
  readonly mode: TopicListMode;
  /** Ask the host for another shape. */
  readonly onSelectMode: (mode: TopicListMode) => void;
  /** The current read, in one of its four arms. */
  readonly list: TopicListState;
  /** Offered only when the host can read again; no retry is invented without it. */
  readonly onRetryList?: () => void;
  /** The preview plumbing. Absent when this host cannot rebuild a topic's text. */
  readonly show?: TopicShowControls;
  /** The write plumbing. Absent when this host has no marker write action. */
  readonly mark?: TopicMarkControls;
  /**
   * True when this conversation may not be written to.
   *
   * The host decides -- a hidden conversation and a policy refusal look the same
   * here on purpose -- and the page then draws no write form at all rather than a
   * disabled one, because a control that cannot act is a promise it cannot keep.
   */
  readonly readOnly?: boolean;
  /** The host's sentence for why writing is unavailable; drawn verbatim when set. */
  readonly readOnlyReason?: string;
  /**
   * The translator. Absent means the module's English defaults.
   *
   * A host that owns the catalogue passes its own `t` here and the page draws
   * every sentence through it.
   */
  readonly t?: TopicTranslator;
}

/**
 * A translator for the sentences this module draws.
 *
 * Shaped like the shared catalogue's `t`, but keyed by this module's own keys: the
 * shared catalogues are owned elsewhere, so the module ships English defaults for
 * these keys and accepts a host's resolution through this signature. Declared in
 * `copy.ts` next to those keys.
 */
export type { TopicCopyKey, TopicTranslator } from "./copy.js";
