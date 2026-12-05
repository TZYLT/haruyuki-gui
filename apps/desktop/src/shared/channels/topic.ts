/**
 * The topic routes: the three list shapes, the one write, and one marker's
 * rebuilt text with its export.
 *
 * Three channels rather than one verb channel: reading, writing and a preview
 * answer different shapes, and a page that asked for a list must not be handed a
 * receipt because the request and the answer no longer share a discriminator.
 * The preview is its own route because it reads a paginated transcript rather
 * than the index, and a page that asked for a marker must not be handed the list
 * the selector was resolved from. Nothing is pushed afterwards, because a topic
 * read is a question about the conversation at a moment, not a subscription to
 * it.
 *
 * The preview channel carries two operations: the preview itself and the export
 * of the same rebuild. An export is the preview's question with a host write at
 * the end, so the payload states the operation instead of a fourth channel
 * repeating the claim and the selector.
 *
 * The names live here, beside the other domain declarations, because the preload
 * allowlist, the main-process registrars and the renderer's calls must name one
 * string each. The registrars in `main/runtime/topic-ipc.ts` and
 * `main/runtime/topic-show-ipc.ts` declare the same literals so they can be
 * tested without this catalogue; the channel test asserts each name equals its
 * route's declaration, and the allowlist is what makes the names reachable from
 * the page at all.
 *
 * The request and reply shapes are declared beside the names for the same reason
 * the conversation channels declare theirs: the main process answers these and
 * the renderer asks them, and neither side may value-import the Node package that
 * owns the topics. The request keeps the spelling the main process decodes -- the
 * camel-case product names it reads for `mode`, `maxConversations`, `title`,
 * `summary`, `conversationId` and `selector`, and the claim it verifies -- so a
 * caller that passes one of these values is sending a payload the route accepts.
 *
 * The reply's reading is deliberately opaque here: the route forwards the shared
 * action's reading untouched, and the shapes that decode it live in the Node
 * package the renderer may only type-import. A surface that needs a field
 * type-imports it from the action rather than re-deriving it from this file.
 */

/** The three list shapes the page offers. */
export const TOPIC_RUN_LIST_MODES = ["blocks", "context", "all"] as const;

/** One shape of the topic list. */
export type TopicRunListMode = (typeof TOPIC_RUN_LIST_MODES)[number];

/** The claim a pane presents: the token and the pair it was issued for. */
export interface TopicRunClaim {
  /** The opaque value the pane's own bind returned. */
  readonly token: string;
  readonly agentId: string;
  readonly conversationId: string;
}

/** One list request, as the route decodes it. */
export interface TopicListRunPayload {
  /** The shape to read; required, so the transport never chooses one for the page. */
  readonly mode: TopicRunListMode;
  /** Lower the agent-wide fan-out bound; only the `all` shape reads it. */
  readonly maxConversations?: number;
  readonly claim: TopicRunClaim;
}

/** One write request, as the route decodes it. */
export interface TopicMarkRunPayload {
  /** The topic's title; the shared action collapses whitespace and bounds it. */
  readonly title: string;
  /** Optional summary; the shared action bounds it and omits an empty one. */
  readonly summary?: string;
  readonly claim: TopicRunClaim;
}

/** One preview request, as the route decodes it. */
export interface TopicShowRunPayload {
  /**
   * The conversation the selector is addressed against, as the pane sees it.
   *
   * The route checks this against the verified claim: a page cannot name a
   * conversation its own pane was not bound to.
   */
  readonly conversationId: string;
  /** `#n`, `n`, or a title substring; the data plane resolves it. */
  readonly selector: string;
  /**
   * The wider text tier (`30 000` bytes instead of `8 000`).
   *
   * One explicit parameter rather than a guessed length: a caller that wants the
   * wider reading says so, and the data plane picks the budget.
   */
  readonly full?: boolean;
  readonly claim: TopicRunClaim;
}

/**
 * One export request: the preview's address, with the write operation.
 *
 * The file is the same rebuild the preview drew; the page names no text, so a
 * renderer string can never become the file's content.
 */
export type TopicExportRunPayload = TopicShowRunPayload;

/** One export receipt: the absolute path and the bytes measured on disk. */
export interface TopicExportRunReceipt {
  readonly path: string;
  readonly bytes: number;
  /** True when the target existed before this write and was replaced. */
  readonly overwritten: boolean;
}

/** One export answer: the receipt, or a classified refusal. */
export type TopicExportRunReply =
  { readonly ok: true; readonly receipt: TopicExportRunReceipt } | TopicRunFailureReply;

/** The failure codes the main process can answer with. */
export const TOPIC_RUN_FAILURE_CODES = [
  /** The payload is not a topic request with a readable claim. */
  "invalid-request",
  /** The sender is not a window this process tracks, or the claim is gone. */
  "not-claimed",
  /** The claim still resolves, but to another agent or conversation. */
  "claim-mismatch",
  /** The engine refused; its sentence travels as `engineText`. */
  "refused",
  /** The action could not read anything, or answered a code the route cannot classify. */
  "unavailable",
  /** The engine did not answer inside the request's budget. */
  "timeout",
  /** There was no live link to send the request on. */
  "disconnected",
  /** The answer arrived but could not be read as a reading or a receipt. */
  "unreadable-answer",
  /** The action itself broke its port contract (it threw). */
  "transport-failed",
  /** The pane moved while the request was out; the answer is not delivered. */
  "stale",
  /** The export's target or confirmation was dismissed; nothing was written. */
  "cancelled",
  /** The export's chosen target is not a usable absolute path; nothing was written. */
  "invalid-target",
  /** The export's write or its size read-back did not hold. */
  "write-failed",
] as const;

/** One failure code from {@link TOPIC_RUN_FAILURE_CODES}. */
export type TopicRunFailureCode = (typeof TOPIC_RUN_FAILURE_CODES)[number];

/**
 * One refusal, with the engine's own words when it wrote any.
 *
 * `engineText` is `null` when the engine wrote nothing; it is shown as text and
 * never parsed for control flow.
 */
export interface TopicRunFailureReply {
  readonly ok: false;
  readonly code: TopicRunFailureCode;
  /** English ASCII sentence for a log; never translated. */
  readonly detail: string;
  /** The engine's sentence, verbatim, or `null`. */
  readonly engineText: string | null;
}

/**
 * One list answer.
 *
 * The reading is forwarded untouched -- the three shapes, their blocks and the
 * agent-wide fan-out's degradation reasons are the shared action's vocabulary --
 * so this declaration proves only that an answer arrived, not its fields.
 */
export type TopicListRunReply =
  { readonly ok: true; readonly reading: unknown } | TopicRunFailureReply;

/** One write answer; the receipt is forwarded untouched for the same reason. */
export type TopicMarkRunReply =
  { readonly ok: true; readonly receipt: unknown } | TopicRunFailureReply;

/**
 * One preview answer.
 *
 * The reading is forwarded untouched -- the target's write-order number, the
 * rebuilt text, its byte counts and the truncation flag are the shared action's
 * vocabulary -- so this declaration proves only that a preview arrived, not its
 * fields.
 */
export type TopicShowRunReply =
  { readonly ok: true; readonly reading: unknown } | TopicRunFailureReply;

/** One conversation's topic list, read and answered by the main process. */
export const TOPIC_LIST_CHANNEL = "bridge:control.topic.list";

/** One topic marker, written by the main process at the page's request. */
export const TOPIC_MARK_CHANNEL = "bridge:control.topic.mark";

/** One marker's rebuilt text, read and answered by the main process. */
export const TOPIC_SHOW_CHANNEL = "bridge:control.topic.show";

/** All three topic routes, collected so a registrar can name them once. */
export const TOPIC_CHANNELS = Object.freeze({
  list: TOPIC_LIST_CHANNEL,
  mark: TOPIC_MARK_CHANNEL,
  show: TOPIC_SHOW_CHANNEL,
} as const);
