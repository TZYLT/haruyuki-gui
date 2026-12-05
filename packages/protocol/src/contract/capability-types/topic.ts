/**
 * Capability IO for the `topic` family.
 *
 * Three capabilities. `topic.index` reads the derived per-agent index of every
 * marker the engine wrote, paged by an opaque keyset cursor; `topic.list` reads
 * one conversation's topic markers and the topic blocks cut at each marker's
 * effective boundary; `topic.mark` appends one marker and answers its ids. Only
 * `topic.mark` writes, so the other two are plain reads whose reply carries the
 * data (and, on a refusal, `error`) in one shape.
 *
 * The reply is not a discriminated union on `success`: `markers` and `blocks`
 * are present in both cases so a client reads one shape, and `error` is the
 * only thing a refusal adds. That is why `success` stays a boolean here rather
 * than narrowing the payload.
 *
 * `agent_id` is optional on the wire: the backend resolves the owning agent
 * from a listed conversation. The implicit `default` conversation is the
 * exception — that id is keyed per agent (`default:<agent_id>`) and is never
 * listed, so a request without `agent_id` there is refused rather than resolved
 * to another agent's conversation. The field stays optional because the wire
 * accepts it absent; the refusal is a runtime answer, not a shape.
 */

/** Who wrote a marker, mirroring the transcript row's own vocabulary. */
export type TopicMarkerAuthor = "agent" | "user" | "summarizer";

/**
 * One topic marker, projected for a client.
 *
 * `anchor_index` is the marker's context position: its index in the in-context
 * message list, or `null` once compaction moved the anchor out of the context.
 * It is a different value from a block's `boundary_message_id`, which names the
 * first message the topic *starts* at; a marker names where a topic *ended*
 * being written.
 */
export interface TopicMarker {
  readonly id: string;
  readonly title: string;
  readonly created_by: TopicMarkerAuthor;
  /** `null` for a marker written into an empty context: nothing to anchor to. */
  readonly anchor_message_id: string | null;
  /** Index into the in-context list; `null` when the anchor is no longer held. */
  readonly anchor_index: number | null;
  /** When the marker was written, not when its content starts. */
  readonly created_at: string;
  /** The per-topic section, when the marker carries one. */
  readonly summary?: string;
}

/**
 * One topic block: the region between two effective boundaries.
 *
 * Boundaries are decided by the engine, so a client never recomputes a cut point
 * the backend already settled. `title` is `null` for the trailing open topic,
 * and `absorbed_titles` lists the markers whose boundary clamped onto this
 * block instead of opening one of their own.
 */
export interface TopicBlock {
  /** 1-based, oldest to newest. */
  readonly index: number;
  readonly title: string | null;
  readonly marker_id: string | null;
  readonly created_by: TopicMarkerAuthor | null;
  readonly summary?: string;
  /** The block starts at a compaction summary rather than written messages. */
  readonly compaction?: true;
  /** Anchor of the marker that ended the block (display only). */
  readonly anchor_message_id: string | null;
  /** When that marker was written; absent on the trailing block. */
  readonly tagged_at?: string;
  readonly absorbed_titles: readonly string[];
  /** First message of the block, the effective boundary that starts it. */
  readonly boundary_message_id: string;
  readonly start_index: number;
  readonly end_index: number;
  readonly rewind_turns: number;
  readonly start_marker_anchor_message_id: string | null;
  readonly message_count: number;
  readonly tokens: number;
  readonly starts_at: string;
  readonly sparse: boolean;
}

export interface TopicListInput {
  readonly conversation_id: string;
  /** Omitted for a listed conversation; the backend resolves the owner. */
  readonly agent_id?: string;
}

export interface TopicListOutput {
  readonly success: boolean;
  readonly conversation_id: string;
  /** Every marker in the transcript, oldest first. */
  readonly markers: readonly TopicMarker[];
  /** Blocks cut at each marker's effective boundary, oldest first. */
  readonly blocks: readonly TopicBlock[];
  /** Size of the current context, the list `blocks` index into. */
  readonly context_message_count: number;
  /** Present only on a refusal; the lists are then empty. */
  readonly error?: string;
}

/**
 * One row of the derived per-agent index, projected for a client.
 *
 * This is the index's own shape, not a conversation's topic list: an index row
 * names the conversation it came from and whether its anchor survived
 * compaction, and it never carries block boundaries because the index does not
 * hold the transcript those are cut from.
 */
export interface TopicIndexEntry {
  /** The conversation this marker was written in. */
  readonly conversation_id: string;
  /** The marker record's append-only id. */
  readonly topic_id: string;
  readonly title: string;
  readonly created_by: TopicMarkerAuthor;
  /** When the marker was written, not when its content starts. */
  readonly created_at: string;
  /** `null` for a marker written into an empty context. */
  readonly anchor_message_id: string | null;
  /** The anchor is no longer in that conversation's context (compaction). */
  readonly evicted: boolean;
  /** Present only when the marker carries one; absent is not an empty section. */
  readonly section?: string;
}

/**
 * What `topic_index` accepts.
 *
 * `agent_id` selects the index file, so it is the one identity the command has
 * and the one field a request cannot omit. The rest either filter the index
 * (`keyword`, `days`) or page it (`limit`, `cursor`); `limit` is bounded by the
 * engine (default 100, maximum 200), and an invalid range or cursor is refused
 * by the handler rather than dropped by the inbound shape guard.
 */
export interface TopicIndexInput {
  readonly agent_id: string;
  readonly keyword?: string;
  readonly days?: number;
  readonly limit?: number;
  readonly cursor?: string;
}

/**
 * The page, or a refusal.
 *
 * Every key is present in both cases, so a client reads one shape and `success`
 * decides whether the rest means anything. A refusal carries empty entries and
 * zero counts plus `error`. `total` is the matching non-hidden marker count and
 * is the same on every page; `has_more` says whether `next_cursor` continues.
 * Hidden conversations are counted (`hidden_conversations`, `hidden_markers`)
 * but never quoted.
 */
export interface TopicIndexOutput {
  readonly success: boolean;
  readonly agent_id: string;
  readonly entries: readonly TopicIndexEntry[];
  readonly total: number;
  readonly has_more: boolean;
  readonly next_cursor: string | null;
  readonly hidden_conversations: number;
  readonly hidden_markers: number;
  /** Present only on a refusal. */
  readonly error?: string;
}

/** What `topic.mark` accepts; `agent_id` is needed only for the implicit default. */
export interface TopicMarkInput {
  readonly conversation_id: string;
  readonly agent_id?: string;
  readonly title: string;
  readonly summary?: string;
}

/** The receipt; every key is present, and a refusal carries null ids. */
export interface TopicMarkOutput {
  readonly success: boolean;
  readonly conversation_id: string;
  readonly marker_id: string | null;
  readonly anchor_message_id: string | null;
  readonly context_message_count: number;
  /** `null` for the first marker of a conversation. */
  readonly turns_since_previous: number | null;
  readonly error?: string;
}

export interface TopicIo {
  readonly "topic.index": {
    readonly input: TopicIndexInput;
    readonly output: TopicIndexOutput;
  };
  readonly "topic.list": { readonly input: TopicListInput; readonly output: TopicListOutput };
  readonly "topic.mark": { readonly input: TopicMarkInput; readonly output: TopicMarkOutput };
}
