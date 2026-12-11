/**
 * The topic plane's shared shapes: the wire rows, the readings a surface draws,
 * the failures it branches on, the ports the host injects and the bounds.
 *
 * The other topic modules import from here and nothing imports back, so this is
 * the bottom of the topic dependency graph. It is split out from the actions
 * only because the shapes are needed by both the codec and the locator, and a
 * cycle between those two would be invisible until a bundler resolved it.
 *
 * ## Numbering: `#n` is a marker's write order, never a block's index
 *
 * A list reply carries two 1-based series. Markers are in write order, so the
 * marker at array position `i` is `#(i + 1)` — what `/topic show` takes, and the
 * same number the terminal's marker list prints. Blocks are a different series
 * over `blocks.index`, which `/compact` takes. The two are never renumbered into
 * each other, and the `--context` rows keep the write-order number even when
 * their rows are sorted by context position.
 */

import type { CapabilityInput } from "@haruyuki/protocol";

import type { EngineClientError } from "./errors.js";
import type { CommandRequest, CommandResult } from "./types.js";

/* ------------------------------------------------------------------------- */
/* Bounds and budgets                                                        */
/* ------------------------------------------------------------------------- */

/** Longest agent, conversation, message or marker id this layer accepts. */
export const TOPIC_MAX_ID_CHARS = 256;

/** Longest timestamp accepted; an ISO 8601 instant with a zone fits easily. */
export const TOPIC_MAX_TIMESTAMP_CHARS = 64;

/** Longest topic title accepted in a mark request. */
export const TOPIC_MARK_TITLE_MAX_CHARS = 60;

/** Longest per-topic summary accepted in a mark request or from the engine. */
export const TOPIC_MARK_SUMMARY_MAX_CHARS = 600;

/**
 * Bytes the ordinary show text may occupy before it is cut.
 *
 * The terminal's tiers are 8 000 and 30 000 characters; this layer reports and
 * budgets UTF-8 bytes because the number it hands back is what a file-size
 * decision is made of. For ASCII the two coincide; for CJK the byte budget is
 * the stricter one, the safe direction for a report.
 */
export const TOPIC_SHOW_DISPLAY_MAX_BYTES = 8_000;

/** Bytes the `--full` show text may occupy before it is cut. */
export const TOPIC_SHOW_FULL_MAX_BYTES = 30_000;

/** How many ambiguous title matches are reported before "and N more". */
export const TOPIC_SHOW_AMBIGUOUS_MATCH_LIMIT = 5;

/** How many conversations one agent-wide list fans out over. */
export const TOPIC_ALL_MAX_CONVERSATIONS = 100;

/** Messages requested per transcript page while rebuilding a span. */
export const TOPIC_TRANSCRIPT_PAGE_LIMIT = 100;

/** Pages one span rebuild may read before it gives up. */
export const TOPIC_TRANSCRIPT_MAX_PAGES = 50;

/**
 * Entries requested per page of the agent's derived topic index.
 *
 * The engine's own default is 100 and its maximum 200; asking for a value the
 * handler accepts keeps a short page the engine's answer rather than a default
 * this build forgot to state.
 */
export const TOPIC_INDEX_PAGE_LIMIT = 100;

/**
 * Index pages one title read may walk before it refuses.
 *
 * Title lookup must see the whole index to answer "no match" honestly, so this
 * bound is large enough for a long-lived agent (ten thousand markers) and small
 * enough that a broken cursor cannot spin: reaching it is a failure the surface
 * reports, not a quietly shortened list.
 */
export const TOPIC_INDEX_MAX_PAGES = 100;

/**
 * Why the agent-wide reading is not the engine's own answer.
 *
 * `visibility-decided-by-host` is the permission boundary: the conversation
 * enumerator is the only thing that decides which conversations this reading can
 * see (hidden ones are excluded by the terminal's topic index, and a shell may
 * narrow or widen the set it enumerates). This layer never adds a conversation
 * the host did not list, so it cannot widen that scope on its own.
 */
export const TOPIC_ALL_DEGRADATION_REASONS = [
  "no-agent-wide-wire",
  "per-conversation-reads",
  "default-conversation-not-listed",
  "visibility-decided-by-host",
] as const;

/** One machine-readable reason an agent-wide reading is degraded. */
export type TopicAllDegradationReason =
  (typeof TOPIC_ALL_DEGRADATION_REASONS)[number] | "enumeration-truncated";

/* ------------------------------------------------------------------------- */
/* Wire rows, as decoded                                                     */
/* ------------------------------------------------------------------------- */

/** Who wrote a marker; an unknown word stays distinct from the three known. */
export type TopicAuthor = "agent" | "user" | "summarizer" | "unknown";

/** One marker, decoded, carrying its write-order number. */
export interface TopicMarkerRow {
  /** `#n`: 1-based write order. This is what `/topic show` takes. */
  readonly number: number;
  readonly id: string;
  readonly title: string;
  readonly createdBy: TopicAuthor;
  /** The message the marker was written against; null when there was none. */
  readonly anchorMessageId: string | null;
  /** Context position of that anchor; null once it left the context. */
  readonly anchorIndex: number | null;
  readonly createdAt: string;
  readonly summary?: string;
  /**
   * The engine's boundary that starts this marker's topic, or `null`.
   *
   * Joined from the same answer's blocks: the block whose `marker_id` is this
   * marker names its first message. `null` means no block names this marker (it
   * was absorbed into another topic), not that the topic starts nowhere. A client
   * never computes this value; see `topic-jump.ts`.
   */
  readonly boundaryMessageId: string | null;
}

/** One marker of an agent-wide reading, with the conversation it belongs to. */
export interface TopicAllMarkerRow extends TopicMarkerRow {
  readonly conversationId: string;
}

/** One block, decoded. Its `index` is the unrelated block series. */
export interface TopicBlockRow {
  readonly index: number;
  readonly title: string | null;
  readonly markerId: string | null;
  readonly createdBy: TopicAuthor | null;
  readonly anchorMessageId: string | null;
  readonly taggedAt: string | null;
  readonly absorbedTitles: readonly string[];
  readonly boundaryMessageId: string;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly rewindTurns: number;
  readonly startMarkerAnchorMessageId: string | null;
  readonly messageCount: number;
  readonly tokens: number;
  readonly startsAt: string;
  readonly sparse: boolean;
  readonly compaction: boolean;
  readonly summary: string | null;
}

/** One list reply, decoded: markers in write order, blocks oldest first. */
export interface TopicListPayload {
  readonly conversationId: string;
  readonly contextMessageCount: number;
  readonly markers: readonly TopicMarkerRow[];
  readonly blocks: readonly TopicBlockRow[];
}

/** One successful topic write, decoded. */
export interface TopicMarkReceipt {
  readonly markerId: string;
  readonly anchorMessageId: string | null;
  readonly contextMessageCount: number;
  /** Null for the first marker of a conversation; reported, never enforced. */
  readonly turnsSincePrevious: number | null;
  /** The conversation the engine says it wrote to. */
  readonly conversationId: string;
}

/** The member of a list reply a build could not read. */
export type TopicDecodeProblem = "payload" | "markers" | "blocks" | "context";

/** The list decode's three arms: a list, an engine refusal, or a broken reply. */
export type TopicListDecoded =
  | { readonly ok: true; readonly list: TopicListPayload }
  | { readonly ok: false; readonly kind: "refusal"; readonly message: string }
  | { readonly ok: false; readonly kind: "problem"; readonly problem: TopicDecodeProblem };

/** The receipt decode's three arms. */
export type TopicMarkDecoded =
  | { readonly ok: true; readonly receipt: TopicMarkReceipt }
  | { readonly ok: false; readonly kind: "refusal"; readonly message: string }
  | { readonly ok: false; readonly kind: "problem"; readonly problem: "payload" | "receipt" };

/* ------------------------------------------------------------------------- */
/* Readings                                                                  */
/* ------------------------------------------------------------------------- */

/** The three shapes a list surface offers. */
export type TopicListMode = "blocks" | "context" | "all";

/** The default list: blocks of the current context, oldest first. */
export interface TopicBlocksReading {
  readonly mode: "blocks";
  readonly conversationId: string;
  readonly contextMessageCount: number;
  /** The row indexes are the `/compact` series, not marker numbers. */
  readonly blocks: readonly TopicBlockRow[];
}

/** This conversation's markers: rows in context order, numbers in write order. */
export interface TopicContextReading {
  readonly mode: "context";
  readonly conversationId: string;
  readonly contextMessageCount: number;
  readonly markers: readonly TopicMarkerRow[];
}

/** One conversation whose agent-wide read failed. */
export interface TopicUnreadableConversation {
  readonly conversationId: string;
  readonly message: string;
}

/**
 * The caveats a UI must carry when it draws an agent-wide reading.
 *
 * A surface must present these limitations with the rows; an `all` reading is
 * never equivalent to one engine snapshot, and presenting it as complete would
 * claim a wire the engine does not have.
 */
export interface TopicAllDegradation {
  readonly reasons: readonly TopicAllDegradationReason[];
  /** Conversations whose list could not be read; their markers are missing. */
  readonly unreadableConversations: readonly TopicUnreadableConversation[];
  /** True when the fan-out stopped at its own conversation bound. */
  readonly capped: boolean;
}

/** Every marker the agent has recorded, newest first, without block numbers. */
export interface TopicAllReading {
  readonly mode: "all";
  readonly agentId: string;
  readonly markers: readonly TopicAllMarkerRow[];
  readonly degradation: TopicAllDegradation;
}

/** The one reading a list surface draws. */
export type TopicListReading = TopicBlocksReading | TopicContextReading | TopicAllReading;

/** A marker located by number or title, with the facts a show needs. */
export interface TopicTarget {
  readonly conversationId: string;
  readonly markerId: string;
  /** `#n`, write order, 1-based. */
  readonly markerNumber: number;
  readonly title: string;
  readonly createdBy: TopicAuthor;
  readonly createdAt: string;
  /** The marker's own anchor: the newest message of the topic. */
  readonly anchorMessageId: string | null;
  /** The anchor is no longer in the context; the transcript still holds it. */
  readonly evicted: boolean;
  /** The anchor of the marker written before this one, or null for the first. */
  readonly previousAnchorMessageId: string | null;
  /** The previous marker's author: a summarizer's anchor belongs to the next topic. */
  readonly previousCreatedBy: TopicAuthor | null;
}

/** One message of a rebuilt body, already cleaned and numbered. */
export interface TopicBodyMessage {
  readonly position: number;
  readonly role: "user" | "assistant";
  readonly text: string;
}

/** One assembled show or export text. */
export interface TopicShowReading {
  readonly target: TopicTarget;
  readonly header: string;
  /** The displayed body, after the byte budget. */
  readonly body: string;
  /** `header + "\n\n" + body`. */
  readonly text: string;
  /** `header + "\n\n" + every kept message`. What `--out` writes. */
  readonly completeText: string;
  /** Kept messages in the span, before the budget cut. */
  readonly messageCount: number;
  readonly shownMessageCount: number;
  readonly omittedMessageCount: number;
  readonly chars: number;
  readonly bytes: number;
  readonly completeChars: number;
  readonly completeBytes: number;
  readonly budgetBytes: number;
  /** True when at least one message, or part of one, is not in `text`. */
  readonly truncated: boolean;
  /**
   * The message this topic ends at: the marker's own anchor.
   *
   * Null when the marker was written with no anchor. This is the topic's end,
   * which is a different fact from the session's end below.
   */
  readonly topicEndMessageId: string | null;
  /** The newest message the session held when this reading was built. */
  readonly conversationEndMessageId: string | null;
  /**
   * How many messages of the session are newer than this topic's end.
   *
   * Zero means the topic ends the session as it stands. The count is over the
   * pages read backward from the newest page, so it is complete for any topic
   * that could be rebuilt at all, and it is never inferred from byte lengths.
   */
  readonly newerMessageCount: number;
  /** True when this topic ends at the session's newest message. */
  readonly endsConversation: boolean;
  /** True when this topic starts at the session's oldest readable message. */
  readonly startsConversation: boolean;
  /**
   * True when the previous topic's boundary is no longer in the session.
   *
   * The span is then read from the session's start, which is a recoverable
   * fallback but not the boundary the marker recorded.
   */
  readonly olderAnchorMissing: boolean;
}

/* ------------------------------------------------------------------------- */
/* Failures                                                                  */
/* ------------------------------------------------------------------------- */

/** Why this module refused, before or instead of an engine answer. */
const TOPIC_FAILURE_CODES = [
  "invalid-request",
  "unreadable-answer",
  "refused",
  "no-topic-match",
  "ambiguous",
  "no-such-marker",
  "stale-index",
  "unavailable",
  "unreadable-transcript",
  "transcript-too-long",
] as const;

/** One branch key; an engine client code is passed through unchanged. */
export type TopicFailureCode = (typeof TOPIC_FAILURE_CODES)[number] | EngineClientError["code"];

/** One failure. `code` is the branch key; `message` is for a reader. */
export interface TopicFailure {
  readonly code: TopicFailureCode;
  readonly message: string;
  /** For `ambiguous`: the matches to choose between, at most five. */
  readonly candidates?: readonly TopicTitleIndexEntry[];
  /** For `no-such-marker`: how many markers the conversation actually has. */
  readonly available?: number;
}

/** Every operation answers with this union; a failure is never a throw. */
export type TopicSettled<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: TopicFailure };

/* ------------------------------------------------------------------------- */
/* Ports                                                                     */
/* ------------------------------------------------------------------------- */

/** The request body this module builds for the registered list capability. */
export type TopicListBody = CapabilityInput<"topic.list">;

/**
 * The mark request body.
 *
 * Mirrors the engine's own command shape because no capability row exists for
 * it yet (see `topic.ts`). When the row lands this alias becomes
 * `CapabilityInput<"topic.mark">` and nothing else changes.
 */
export interface TopicMarkBody {
  readonly conversation_id: string;
  readonly agent_id: string;
  readonly title: string;
  readonly summary?: string;
}

/** What the injected mark port answers: the raw reply, or a classified failure. */
export type TopicMarkSent =
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly error: EngineClientError };

/** What the injected conversation enumerator answers. */
export type TopicConversationsRead =
  | {
      readonly ok: true;
      readonly ids: readonly string[];
      /** False when the host's own enumeration was already truncated. */
      readonly complete: boolean;
    }
  | { readonly ok: false; readonly error: EngineClientError };

/** One transcript row, with the content already reduced to what a person saw. */
export interface TopicTranscriptRow {
  readonly id: string;
  /** `other` covers everything a body never prints: tools, system, injections. */
  readonly role: "user" | "assistant" | "other";
  readonly text: string;
}

/** One transcript page the reader hands back; rows are newest first. */
export interface TopicTranscriptPage {
  readonly rows: readonly TopicTranscriptRow[];
  readonly nextBefore: string | null;
  readonly hasMore: boolean;
}

/** One request to the injected paginated transcript reader. */
export interface TopicTranscriptPageRequest {
  readonly agentId: string;
  readonly conversationId: string;
  /** Cursor from the previous page; omitted for the newest page. */
  readonly before?: string;
  /** At most {@link TOPIC_TRANSCRIPT_PAGE_LIMIT}. */
  readonly limit: number;
}

/** What the injected transcript reader answers. */
export type TopicTranscriptPageRead =
  | { readonly ok: true; readonly page: TopicTranscriptPage }
  | { readonly ok: false; readonly error: EngineClientError };

/** One searchable title of the agent, as the host's index knows it. */
export interface TopicTitleIndexEntry {
  readonly title: string;
  readonly conversationId: string;
  readonly markerId: string;
  readonly createdAt: string;
  readonly createdBy: TopicAuthor;
}

/** What the injected title index reader answers. */
export type TopicTitleIndexRead =
  | { readonly ok: true; readonly entries: readonly TopicTitleIndexEntry[] }
  | { readonly ok: false; readonly error: EngineClientError };

/**
 * What this module needs from its owner.
 *
 * All five ports are structural, and the host decides how each reaches the
 * engine. Nothing is cached: two reads are two questions.
 */
export interface TopicPorts {
  /** Sends the registered list capability. The channel's `send` satisfies it. */
  readonly send: (request: CommandRequest) => Promise<CommandResult>;
  /** Sends the mark command; no capability row exists yet (see `topic.ts`). */
  readonly mark: (body: TopicMarkBody) => Promise<TopicMarkSent>;
  /** Enumerates one agent's conversations for the agent-wide reading. */
  readonly listConversations: (agentId: string) => Promise<TopicConversationsRead>;
  /** Reads one page of one conversation's transcript, newest first. */
  readonly readTranscriptPage: (
    request: TopicTranscriptPageRequest,
  ) => Promise<TopicTranscriptPageRead>;
  /** Reads the agent's searchable topic titles for a title lookup. */
  readonly readTitleIndex: (agentId: string) => Promise<TopicTitleIndexRead>;
}

/** A validated mark request, with the title and summary already normalised. */
export interface TopicMarkInput {
  readonly agentId: string;
  readonly conversationId: string;
  readonly title: string;
  readonly summary?: string;
}

/** The mark validation result: the normalised input, or the sentence to show. */
export type TopicMarkInputRead =
  | { readonly ok: true; readonly input: TopicMarkInput }
  | { readonly ok: false; readonly message: string };

/* ------------------------------------------------------------------------- */
/* Requests and service                                                      */
/* ------------------------------------------------------------------------- */

/** One list request. The conversation is required by two of the three shapes. */
export interface TopicListRequest {
  readonly agentId: string;
  /** Required for `blocks` and `context`; ignored by `all`. */
  readonly conversationId?: string;
  /** Defaults to `blocks`, the shape that opens the topic page. */
  readonly mode?: TopicListMode;
  /** Lower the agent-wide fan-out bound for one call. */
  readonly maxConversations?: number;
}

/** One selector, in product terms. */
export interface TopicResolveRequest {
  readonly agentId: string;
  /** The conversation whose `#n` numbering the selector addresses. */
  readonly conversationId: string;
  /** A marker number (`3` or `#3`), or a title substring. */
  readonly selector: string;
}

/** One show/export request: a selector plus the display budget choice. */
export interface TopicShowRequest extends TopicResolveRequest {
  /** The wider 30 000-byte tier instead of the ordinary 8 000-byte one. */
  readonly full?: boolean;
  /** Start paging from a known newer message instead of the newest page. */
  readonly transcriptBefore?: string;
}

/** One write request; validated before anything is sent. */
export interface TopicMarkRequest {
  readonly agentId: string;
  readonly conversationId: string;
  readonly title: string;
  readonly summary?: string;
}

/** The one object a topic surface mounts. */
export interface TopicService {
  readonly list: (request: TopicListRequest) => Promise<TopicSettled<TopicListReading>>;
  readonly show: (request: TopicShowRequest) => Promise<TopicSettled<TopicShowReading>>;
  readonly mark: (request: TopicMarkRequest) => Promise<TopicSettled<TopicMarkReceipt>>;
  readonly resolve: (request: TopicResolveRequest) => Promise<TopicSettled<TopicTarget>>;
}
