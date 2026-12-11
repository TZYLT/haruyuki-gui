/**
 * Content blocks: the stable shape a conversation is described with.
 *
 * A block is plain data. It never carries a renderer, a parser, a timestamp
 * or a store handle: the model that produces blocks owns the in-flight state,
 * the store owns the turns, and a surface decides how to draw one. Keeping the
 * union this narrow is what lets three consumers (the desktop shell, the VS Code
 * webview and the future export path) agree without sharing an implementation.
 *
 * Every block carries the same five identity fields:
 *
 * - `id` is derived from the source message and the block's position in it, so
 *   replaying the same conversation produces the same ids;
 * - `messageId` names the source message the block was read from; for reasoning
 *   it is the parent assistant message, for a tool call the message that first
 *   mentioned the call;
 * - `runId` is the run that produced the message, or `null` for history pages;
 * - `role` is the speaker the surface should attribute the block to.
 *
 * There is deliberately no `turnId` here. A turn is a conversation-store
 * concept; a block does not know which turn it will be filed under.
 */

/** Stable identifier of one block; equal only for the same source content. */
export type BlockId = string;

/** Speaker a block is attributed to. */
export type BlockRole = "user" | "assistant" | "tool" | "system";

/** Fields every block shares. */
export interface BlockBase {
  readonly id: BlockId;
  readonly messageId: string;
  readonly runId: string | null;
  readonly role: BlockRole;
}

/** Lifecycle of a block that grows while a message streams. */
export type BlockStatus = "streaming" | "complete";

/**
 * Assistant or user prose.
 *
 * `flavor` is a promise about the text, not a request to render it: the text
 * is Markdown as written. A surface may render it as plain text and stay
 * correct; it must not assume the block was sanitised into HTML.
 */
export interface TextBlock extends BlockBase {
  readonly type: "text";
  readonly text: string;
  readonly flavor: "markdown";
  readonly status: BlockStatus;
}

/**
 * A fenced code block split out of prose.
 *
 * `info` is the raw text after the opening fence (`ts`, `ts title=a.ts`,
 * empty). No language detection and no alias normalisation happens here: the
 * surface decides what to highlight from the same string the author wrote.
 * `closed` records whether a closing fence was seen, which is different from
 * `status`: an unterminated fence is still a complete block once the message
 * is complete.
 */
export interface CodeBlock extends BlockBase {
  readonly type: "code";
  readonly text: string;
  readonly info: string;
  readonly closed: boolean;
  readonly status: BlockStatus;
}

/** Where an image's bytes come from; never decoded by this layer. */
export type ImageSource =
  | { readonly kind: "base64"; readonly mediaType: string; readonly data: string }
  | { readonly kind: "url"; readonly url: string };

/** An image part of a message. `alt` is the author's text when present. */
export interface ImageBlock extends BlockBase {
  readonly type: "image";
  readonly source: ImageSource;
  readonly alt: string | null;
}

/**
 * Tool call lifecycle.
 *
 * `awaiting_approval` is the only state entered from an approval request;
 * `running` covers both a streamed call and a client-side start; `success` and
 * `error` are terminal and are only reached from the final return, never from
 * the client-side end marker; `incomplete` is assigned when a turn finishes
 * while the call is still open.
 */
export type ToolStatus = "awaiting_approval" | "running" | "success" | "error" | "incomplete";

/**
 * One tool call, keyed by `toolCallId`.
 *
 * All messages that mention the same call collapse into one block: the
 * arguments are assembled from fragments, the result is overwritten by the
 * final return, and the block keeps the position where the call first
 * appeared. `argumentsText` is the raw assembled string, which is not promised
 * to be valid JSON. `orphan` marks a result whose call was never seen in the
 * same page or message; such a block keeps its output instead of being dropped.
 */
export interface ToolCallBlock extends BlockBase {
  readonly type: "tool_call";
  readonly toolCallId: string;
  readonly name: string | null;
  readonly argumentsText: string;
  readonly result: unknown;
  readonly status: ToolStatus;
  readonly orphan: boolean;
}

/**
 * A reasoning segment.
 *
 * The text is the provider's reasoning as it arrived, ordered by the provider's
 * own sequence. A surface may collapse it; the shape does not say how.
 */
export interface ReasoningBlock extends BlockBase {
  readonly type: "reasoning";
  readonly text: string;
}

/**
 * A system-side note attached to a conversation, separated from user prose.
 *
 * `task-notification` notes are extracted from user messages (their result is
 * not part of what the user typed); `system` notes are reserved for sources
 * that are neither task notifications nor ordinary messages. `title` is the
 * notification summary when one was present.
 */
export interface NoticeBlock extends BlockBase {
  readonly type: "notice";
  readonly category: "task-notification" | "system";
  readonly title: string | null;
  readonly text: string;
}

/** A message that reported an error rather than content. */
export interface ErrorBlock extends BlockBase {
  readonly type: "error";
  readonly message: string;
  readonly errorType: string | null;
  readonly detail: string | null;
  /**
   * What produced this block, when the engine said more than "an error".
   *
   * Absent on every ordinary error, so a reader that ignores it sees exactly what
   * it saw before. Present when the engine's own account of the failure is the
   * only thing that identifies it: a terminal loop error carries the turn's stop
   * reason in {@link ErrorBlock.errorType}, and that is a word an ordinary error
   * can share, so it cannot say where the block came from.
   */
  readonly source?: string;
}

/**
 * Content this layer does not understand, preserved instead of refused.
 *
 * `rawType` is the original message or part type, so a surface can still label
 * it, and `raw` is the original payload cleaned to the JSON subset. A future
 * version may teach the model a new type without invalidating stored blocks.
 */
export interface UnknownBlock extends BlockBase {
  readonly type: "unknown";
  readonly rawType: string;
  readonly raw: unknown;
}

/**
 * The summary a compaction wrote in place of the history it folded away.
 *
 * A compaction removes messages from the conversation and leaves one of these
 * where they used to start. It is content, not a status: the rows below it are
 * the messages that were kept, the rows above it no longer exist, and this block
 * is what a reader has instead of them.
 *
 * Why `summary` is text and not Markdown
 *   The engine writes the summary as prose it generated, and nothing marks it as
 *   Markdown, so no surface may promise a rendering the source does not declare.
 *   The text keeps its own newlines: they are the paragraph breaks the summariser
 *   wrote.
 *
 * Why `raw` is here as well as the mirror fields
 *   The same rule as {@link UnknownBlock}: the fields above are the ones this
 *   version reads, and `raw` keeps whatever else the engine put on the row. A
 *   field added by a newer engine reaches a surface through `raw` instead of
 *   being dropped, which is what makes reading the mirror fields safe.
 *
 * Why `compactionStats` is optional and flat
 *   The engine writes it only when it measured the fold, and it is absent
 *   otherwise -- so absence is a fact, and a zero here would claim a measurement
 *   that was never taken. The fields are the ones the engine actually writes,
 *   named as it names them; anything else stays in `raw`.
 */
export interface SummaryBlock extends BlockBase {
  readonly type: "summary";
  /** The summary text the engine generated, with its own line breaks. */
  readonly summary: string;
  /** What the engine measured about the fold, when it recorded any. */
  readonly compactionStats?: SummaryCompactionStats;
  /** The row this block was read from, as the engine wrote it. */
  readonly raw: unknown;
}

/**
 * What the engine recorded about one fold.
 *
 * Every field is optional because the engine's own record is: it writes the
 * counts it has and omits the rest. A consumer that reads these must treat a
 * missing value as "not recorded", never as zero.
 */
export interface SummaryCompactionStats {
  readonly contextTokensBefore?: number;
  readonly messagesCountBefore?: number;
  readonly messagesCountAfter?: number;
  readonly trim?: SummaryTrimStats;
}

/** How the engine chose what to fold, when it recorded the decision. */
export interface SummaryTrimStats {
  readonly source?: string;
  readonly topicTitle?: string | null;
  readonly summarizedTitles?: readonly string[];
  readonly rewindTurns?: number;
  readonly requestedRetentionTokens?: number;
  readonly retentionTokens?: number;
  readonly retentionCapTokens?: number | null;
  readonly foldedTopicIds?: readonly string[];
}

/**
 * Passive memory recall injected before a user turn.
 *
 * Rendered as a collapsed-by-default disclosure block in the conversation
 * stream showing how many passages were recalled from earlier conversations and
 * memory files.
 */
export interface RecallBlock extends BlockBase {
  readonly type: "recall";
  /** Total recalled passages reported by the engine marker. */
  readonly items: number;
  /** Number of passages from earlier conversations. */
  readonly transcript: number;
  /** Number of passages from memory files. */
  readonly memory: number;
  /** The recalled body text with the XML marker stripped. */
  readonly text: string;
}

/** Every block a conversation can contain. */
export type Block =
  | TextBlock
  | CodeBlock
  | ImageBlock
  | ToolCallBlock
  | ReasoningBlock
  | RecallBlock
  | NoticeBlock
  | ErrorBlock
  | SummaryBlock
  | UnknownBlock;

/** Block types by discriminator, for consumers that switch on `type`. */
export type BlockType = Block["type"];

/**
 * One batch of block changes for a single source message.
 *
 * `upserts` replaces a block with the same `id` in place (same array position,
 * new object), which is how a streamed message updates without reordering.
 * `removes` is only used when a message is reset and its blocks must disappear.
 * The message id at the top level is the one the store files the batch under;
 * per-block ids remain authoritative for updates.
 */
export interface ContentUpdate {
  readonly messageId: string;
  readonly upserts: readonly Block[];
  readonly removes: readonly BlockId[];
}
