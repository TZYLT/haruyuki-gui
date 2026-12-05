/**
 * Capability IO for the `topic` family.
 *
 * One capability. `topic.list` reads a conversation's topic markers and the
 * topic blocks cut at each marker's effective boundary; it never writes, so the
 * shape is a plain read and a reply that carries both lists together.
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
  readonly "topic.list": { readonly input: TopicListInput; readonly output: TopicListOutput };
  readonly "topic.mark": { readonly input: TopicMarkInput; readonly output: TopicMarkOutput };
}
