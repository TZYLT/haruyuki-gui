/**
 * The topic page's view contract and the mapping from the shell's answers onto it.
 *
 * ## Why the contract lives here rather than next to the hook
 *
 * The shared topic page body is not part of the renderer package's public entry
 * yet -- that layer exports the divider, and a shell may not reach into another
 * package's source path -- so the shell restates the shapes it will hand the body.
 * Keeping the restatement and the mapping in one module means the seam is one
 * file: a page-side rename is a change here, and the hook next door only moves
 * state. The members are copied from `packages/ui/src/page/topic/types.ts`, so a
 * wiring change that finally imports the body is a type check rather than a
 * rewrite.
 *
 * ## What this module refuses to guess
 *
 * - A block's `#n` comes only from a marker id the answer actually names. A block
 *   whose id the answer does not carry, or an answer that carries no markers at
 *   all, maps to `null` rather than a made-up number: the write-order series and
 *   the block series are unrelated, and a wrong number would address another
 *   marker on the next click.
 * - The agent-wide reading's degradation travels with its rows. This module never
 *   fills a reason the action did not mark and never drops the notice; it only
 *   drops a reason it cannot draw because it is not one of the five the page owns.
 * - A missing count, timestamp or budget is an unreadable answer, not a zero.
 * - The two numbering series are never merged: a block's `index` is not a marker
 *   number, and a marker's `number` is not a block index.
 *
 * ## Why every failure is a view, not an exception
 *
 * The transport never rejects for a foreseeable failure, and an unreadable answer
 * is a contract violation rather than something a page can act on. Both settle
 * into the page's failure arm, with the engine's own sentence when it wrote one,
 * so a refusal, a timeout and a lost link stay distinguishable strings instead of
 * one generic error.
 */

import type { TopicListMode, TopicTransport, TopicTransportFailure } from "./topic-transport.js";

/* ------------------------------------------------------------------------- */
/* The view contract, restated from the shared page                          */
/* ------------------------------------------------------------------------- */

/** The longest marker title a write accepts; the shared page's own rule. */
export const TOPIC_PAGE_MARK_TITLE_MAX = 60;

/** Who wrote a marker; an unknown word stays distinct from the three known. */
export type TopicPageAuthor = "agent" | "user" | "summarizer" | "unknown";

/** Every machine-readable reason an agent-wide reading is degraded. */
export const TOPIC_PAGE_DEGRADATION_REASONS = [
  "no-agent-wide-wire",
  "per-conversation-reads",
  "default-conversation-not-listed",
  "visibility-decided-by-host",
  "enumeration-truncated",
] as const;

/** One reason the agent-wide reading is not the engine's own answer. */
export type TopicPageDegradationReason = (typeof TOPIC_PAGE_DEGRADATION_REASONS)[number];

/** One marker row, numbered by write order. */
export interface TopicPageMarkerView {
  /** `#n`: the 1-based order markers were written in one conversation. */
  readonly number: number;
  /** The marker's own title; an empty string is drawn as an untitled marker. */
  readonly title: string;
  readonly author: TopicPageAuthor;
  /** ISO timestamp of the write, drawn verbatim. */
  readonly createdAt: string;
  /** The newest message of the topic; null when the marker had no anchor. */
  readonly anchorMessageId: string | null;
  /** Whether the reading still holds that anchor; the engine's `anchor_index`. */
  readonly anchorInContext: boolean;
  /** The engine's boundary that starts the topic, or `null` when no block names it. */
  readonly boundaryMessageId: string | null;
}

/** One marker of an agent-wide reading, with the conversation it belongs to. */
export interface TopicPageAllMarkerView extends TopicPageMarkerView {
  readonly conversationId: string;
}

/** One block row. Its `index` is the compaction series, unrelated to `#n`. */
export interface TopicPageBlockView {
  /** The block's position in the compaction series. Never a marker number. */
  readonly index: number;
  /** The block's topic name; null when no marker was written for it. */
  readonly title: string | null;
  /**
   * The write-order number of the marker this block carries, when the answer
   * named the marker. Null means the answer did not let this layer resolve one.
   */
  readonly markerNumber: number | null;
  readonly anchorMessageId: string | null;
  /** The engine's own first message of the block, copied verbatim. */
  readonly boundaryMessageId: string;
  readonly messageCount: number;
  readonly tokens: number;
  /** Earlier topic names this block absorbed; drawn only when non-empty. */
  readonly absorbedTitles: readonly string[];
  /** True when the engine reported holes in the block's transcript. */
  readonly sparse: boolean;
}

/** The default shape: the blocks of one conversation's current context. */
export interface TopicPageBlocksReading {
  readonly mode: "blocks";
  readonly conversationId: string;
  readonly contextMessageCount: number;
  /** Oldest first, as the engine reports them. */
  readonly blocks: readonly TopicPageBlockView[];
}

/** This conversation's markers, ordered by context position. */
export interface TopicPageContextReading {
  readonly mode: "context";
  readonly conversationId: string;
  readonly contextMessageCount: number;
  /**
   * Context order, not write order. Each row keeps its own write-order `number`,
   * so the order of the rows and the number on them disagree on purpose.
   */
  readonly markers: readonly TopicPageMarkerView[];
}

/** One conversation whose agent-wide read failed; its markers are missing. */
export interface TopicPageUnreadableConversation {
  readonly conversationId: string;
  /** The engine's or the channel's sentence, drawn verbatim. */
  readonly message: string;
}

/** The caveats an agent-wide reading carries, forwarded with its rows. */
export interface TopicPageDegradation {
  readonly reasons: readonly TopicPageDegradationReason[];
  readonly unreadableConversations: readonly TopicPageUnreadableConversation[];
  /** True when the host's fan-out stopped at its own conversation bound. */
  readonly capped: boolean;
}

/** Every marker the agent has recorded, newest first. */
export interface TopicPageAllReading {
  readonly mode: "all";
  readonly agentId: string;
  /** Newest first; each row's `number` counts inside its own conversation. */
  readonly markers: readonly TopicPageAllMarkerView[];
  readonly degradation: TopicPageDegradation;
}

/** The one reading a list surface draws. */
export type TopicPageListReading =
  TopicPageBlocksReading | TopicPageContextReading | TopicPageAllReading;

/** Why a read produced no reading. `refused` is the engine's own refusal. */
export interface TopicPageFailure {
  readonly kind: "refused" | "failed";
  /** The engine's sentence, or the channel's, drawn verbatim as detail. */
  readonly message: string;
}

/** The four arms a list read can be in. */
export type TopicPageListState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly reading: TopicPageListReading }
  | { readonly kind: "failure"; readonly failure: TopicPageFailure };

/** The marker a preview was rebuilt for. */
export interface TopicPageShowTarget {
  readonly number: number;
  readonly title: string;
  readonly author: TopicPageAuthor;
  readonly createdAt: string;
  /** True when the marker's anchor left the context; the transcript still holds it. */
  readonly evicted: boolean;
}

/** One rebuilt show/export text, already cut to its byte budget. */
export interface TopicPageShowView {
  readonly target: TopicPageShowTarget;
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
export type TopicPageShowState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly reading: TopicPageShowView }
  | { readonly kind: "failure"; readonly failure: TopicPageFailure };

/** One preview request: a marker inside the conversation that holds it. */
export interface TopicPageShowRequest {
  readonly conversationId: string;
  /** A marker selector: `#n`, `n`, or a title substring the host resolves. */
  readonly selector: string;
  /** Ask for the wider text tier; omitted means the ordinary budget. */
  readonly full?: boolean;
}

/** The host's preview plumbing, as the page consumes it. */
export interface TopicPageShowControls {
  readonly state: TopicPageShowState;
  readonly open: (request: TopicPageShowRequest) => void;
  readonly close?: () => void;
  readonly exportText?: (text: string) => void;
}

/** What a write is doing, from the surface's point of view. */
export type TopicPageMarkState =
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

/** One validated marker title, ready for the transport. */
export interface TopicPageMarkRequest {
  readonly title: string;
}

/** The host's write plumbing, as the page consumes it. */
export interface TopicPageMarkControls {
  readonly state: TopicPageMarkState;
  readonly submit: (request: TopicPageMarkRequest) => void;
}

/* ------------------------------------------------------------------------- */
/* The jump contract, restated from the shared page                          */
/* ------------------------------------------------------------------------- */

/**
 * One jump request: the conversation to open and the ids to try, in order.
 *
 * Restated here for the same reason the view rows are: this shell hands the
 * shared body a value of this shape, and the shape is the page's own.
 */
export interface TopicPageJumpRequest {
  readonly conversationId: string;
  /** The user-marked anchor, offered only while the reading still holds it. */
  readonly anchorMessageId: string | null;
  /** The engine's boundary that starts the topic; never computed by this layer. */
  readonly boundaryMessageId: string | null;
}

/** Which id a landed jump used. */
export type TopicPageJumpLanding = "anchor" | "boundary";

/** What one jump is doing, as the page draws it. */
export type TopicPageJumpState =
  | { readonly kind: "idle" }
  | { readonly kind: "pending"; readonly target: TopicPageJumpRequest }
  | {
      readonly kind: "landed";
      readonly target: TopicPageJumpRequest;
      readonly messageId: string;
      readonly landing: TopicPageJumpLanding;
    }
  | {
      readonly kind: "unavailable";
      readonly target: TopicPageJumpRequest;
      readonly reason: string;
    }
  | {
      readonly kind: "failed";
      readonly target: TopicPageJumpRequest;
      readonly message: string;
    };

/** What one landing came to, in the vocabulary the ladder answers with. */
export type TopicPageJumpOutcome =
  | {
      readonly kind: "landed";
      readonly messageId: string;
      readonly landing: TopicPageJumpLanding;
    }
  | { readonly kind: "unavailable"; readonly reason: string }
  | { readonly kind: "failed"; readonly reason: string };

/** The host's jump plumbing, as the page consumes it. */
export interface TopicPageJumpControls {
  readonly state: TopicPageJumpState;
  readonly jump: (target: TopicPageJumpRequest) => void;
}

/** Props of the shared topic page body, filled from the container's state. */
export interface TopicPageContainerProps {
  /** The shape currently drawn; the reader moves it through {@link onSelectMode}. */
  readonly mode: TopicListMode;
  readonly onSelectMode: (mode: TopicListMode) => void;
  readonly list: TopicPageListState;
  /** Read the current shape again; the page offers retry only when this exists. */
  readonly onRetryList: () => void;
  /** The preview plumbing; absent when the host injected no preview port. */
  readonly show?: TopicPageShowControls;
  /** The write plumbing; absent when there is no conversation to write in. */
  readonly mark?: TopicPageMarkControls;
  /** The jump plumbing; absent when this pane cannot open a conversation. */
  readonly jump?: TopicPageJumpControls;
  /** The host's read-only fact, passed through and never inferred here. */
  readonly readOnly: boolean;
  /** The host's sentence for why writing is unavailable; drawn verbatim. */
  readonly readOnlyReason?: string;
}

/* ------------------------------------------------------------------------- */
/* What the shell injects                                                    */
/* ------------------------------------------------------------------------- */

/**
 * The pane facts one topic page draws for.
 *
 * A conversation id alone does not name a conversation: every agent has an
 * implicit `default`, so two agents' `default` are two conversations under one
 * id. The pair is the scope, and `generation` makes a re-bind a different fact
 * even when the ids are unchanged.
 */
export interface TopicPageScope {
  readonly agentId: string | null;
  readonly conversationId: string | null;
  /** The host's document generation; a bump invalidates every in-flight answer. */
  readonly generation: number;
}

/** One preview request as this layer hands it to the injected port. */
export interface TopicShowTransportRequest {
  readonly conversationId: string;
  readonly selector: string;
  /** Ask for the data plane's wider text tier; omitted means the ordinary one. */
  readonly full?: boolean;
}

/** One preview answer: the reading, or a classified failure. */
export type TopicShowTransportReply =
  { readonly ok: true; readonly reading: Record<string, unknown> } | TopicTransportFailure;

/** One export receipt: the absolute path and the bytes measured on the file. */
export interface TopicExportTransportReceipt {
  readonly path: string;
  readonly bytes: number;
  /** True when the target existed before this write and was replaced. */
  readonly overwritten: boolean;
}

/** One export answer: the receipt, or a classified failure. */
export type TopicExportTransportReply =
  { readonly ok: true; readonly receipt: TopicExportTransportReceipt } | TopicTransportFailure;

/**
 * The preview port a host composes over its show route.
 *
 * The topic transport covers the list and the write only, so a host that can
 * rebuild a marker's text injects that one call here. The port owes the same
 * classification the list route gives: a claimed pane, an engine sentence on a
 * refusal, and `stale` for an answer that outlived its claim.
 *
 * `export` is the same question with a host write at the end: it takes the same
 * address, and the main process rebuilds the span again for the verified claim.
 * Without it the page draws no export control rather than a button that cannot
 * write.
 */
export interface TopicShowTransport {
  show(request: TopicShowTransportRequest): Promise<TopicShowTransportReply>;
  export?(request: TopicShowTransportRequest): Promise<TopicExportTransportReply>;
}

/** Everything the container reads; the page body is not mounted here yet. */
export interface TopicPageContainerOptions {
  /** The pane's transport, claim included. */
  readonly transport: TopicTransport;
  /** The pair and generation this page draws for, as the host verified them. */
  readonly scope: TopicPageScope;
  /** Lower the agent-wide fan-out bound; only the `all` shape reads it. */
  readonly maxConversations?: number;
  /** The preview port; absent means no preview and no export control. */
  readonly show?: TopicShowTransport;
  /** Where the complete preview text goes; absent means no export control. */
  readonly save?: (completeText: string) => void;
  /** The host's read-only fact; this layer never derives it. */
  readonly readOnly?: boolean;
  /** The host's sentence for the read-only fact. */
  readonly readOnlyReason?: string;
  /** The shape drawn before the reader moves it; defaults to `blocks`. */
  readonly initialMode?: TopicListMode;
}

/* ------------------------------------------------------------------------- */
/* Reading untrusted values                                                  */
/* ------------------------------------------------------------------------- */

/** @param value any value @returns whether it is a plain record */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns the string, or `null` when it is not text */
function textOf(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** @param value any value @returns the finite number, or `null` */
function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** @param value any value @returns the array, or `null` when it is not one */
function arrayOf(value: unknown): readonly unknown[] | null {
  return Array.isArray(value) ? value : null;
}

/** @param value any value @returns the author word, with anything else unknown */
function authorOf(value: unknown): TopicPageAuthor {
  return value === "agent" || value === "user" || value === "summarizer" ? value : "unknown";
}

/** @param value any value @returns the degradation reason, or `null` */
function degradationReasonOf(value: unknown): TopicPageDegradationReason | null {
  return typeof value === "string" &&
    (TOPIC_PAGE_DEGRADATION_REASONS as readonly string[]).includes(value)
    ? (value as TopicPageDegradationReason)
    : null;
}

/* ------------------------------------------------------------------------- */
/* Mapping one answer onto the page's shapes                                 */
/* ------------------------------------------------------------------------- */

/**
 * The marker id -> write-order number map an answer carries.
 *
 * The shared action's blocks reading does not carry the markers today, so a host
 * that wants a block's `#n` must answer with them beside the blocks (the decoded
 * payload has both). Without them every block draws no number; this module never
 * numbers a block from its own index, because the two series are unrelated.
 *
 * @param record the reading record
 * @returns the id-to-number map, empty when the answer names no markers
 */
function markerNumbersOf(record: Record<string, unknown>): ReadonlyMap<string, number> {
  const numbers = new Map<string, number>();
  const markers = arrayOf(record["markers"]);

  if (markers === null) return numbers;

  for (const item of markers) {
    if (!isRecord(item)) continue;

    const id = textOf(item["id"]);
    const number = numberOrNull(item["number"]);

    // An id that is not text, or a number that is not finite, cannot resolve
    // anything: skipping it keeps the block's number null instead of guessed.
    if (id !== null && id !== "" && number !== null) numbers.set(id, number);
  }

  return numbers;
}

/**
 * Read one marker row.
 *
 * @param value one marker from the answer
 * @returns the view row, or `null` when the number, title or timestamp is missing
 */
function markerOf(value: unknown): TopicPageMarkerView | null {
  if (!isRecord(value)) return null;

  const number = numberOrNull(value["number"]);
  const title = textOf(value["title"]);
  const createdAt = textOf(value["createdAt"]);
  const anchorIndex = numberOrNull(value["anchorIndex"]);

  if (number === null || title === null || createdAt === null) return null;

  return {
    number,
    title,
    author: authorOf(value["createdBy"]),
    createdAt,
    anchorMessageId: textOf(value["anchorMessageId"]),
    // The engine's own context position: `null` means a compaction carried the
    // anchor out of the page the reader is looking at, which is what the jump
    // reads to choose the boundary instead.
    anchorInContext: anchorIndex !== null,
    boundaryMessageId: textOf(value["boundaryMessageId"]),
  };
}

/**
 * Read one agent-wide marker row.
 *
 * @param value one marker from the answer
 * @returns the view row, or `null` when it cannot name its conversation
 */
function allMarkerOf(value: unknown): TopicPageAllMarkerView | null {
  const marker = markerOf(value);

  if (marker === null || !isRecord(value)) return null;

  const conversationId = textOf(value["conversationId"]);

  if (conversationId === null || conversationId === "") return null;

  return { ...marker, conversationId };
}

/**
 * Read one block row.
 *
 * @param value one block from the answer
 * @param markerNumbers the marker map the same answer carried
 * @returns the view row, or `null` when a required count is missing
 */
function blockOf(
  value: unknown,
  markerNumbers: ReadonlyMap<string, number>,
): TopicPageBlockView | null {
  if (!isRecord(value)) return null;

  const index = numberOrNull(value["index"]);
  const messageCount = numberOrNull(value["messageCount"]);
  const tokens = numberOrNull(value["tokens"]);

  if (index === null || messageCount === null || tokens === null) return null;

  const markerId = textOf(value["markerId"]);
  const absorbed = arrayOf(value["absorbedTitles"]);
  const boundaryMessageId = textOf(value["boundaryMessageId"]);

  // A block without its boundary is an answer this layer cannot draw: the jump
  // would have no engine-given fallback, and the page would have to invent one.
  if (boundaryMessageId === null) return null;

  return {
    index,
    title: textOf(value["title"]),
    // The only place a block gets a `#n`: from the marker the answer named.
    markerNumber: markerId === null ? null : (markerNumbers.get(markerId) ?? null),
    anchorMessageId: textOf(value["anchorMessageId"]),
    boundaryMessageId,
    messageCount,
    tokens,
    absorbedTitles:
      absorbed === null ? [] : absorbed.filter((item): item is string => typeof item === "string"),
    sparse: value["sparse"] === true,
  };
}

/**
 * Read one unreadable-conversation row.
 *
 * @param value one entry from the answer's degradation
 * @returns the view row, or `null` when it cannot name a conversation
 */
function unreadableConversationOf(value: unknown): TopicPageUnreadableConversation | null {
  if (!isRecord(value)) return null;

  const conversationId = textOf(value["conversationId"]);
  const message = textOf(value["message"]);

  if (conversationId === null || conversationId === "" || message === null) return null;

  return { conversationId, message };
}

/**
 * Read the agent-wide degradation.
 *
 * The reasons are forwarded in order and duplicates are kept: the notice a reader
 * sees is the one the host's answer stated. A reason outside the five the page
 * owns cannot be drawn, so it is dropped rather than replaced with a guess.
 *
 * @param value the answer's `degradation`
 * @returns the view degradation, or `null` when the answer carries none
 */
function degradationOf(value: unknown): TopicPageDegradation | null {
  if (!isRecord(value)) return null;

  const reasons = arrayOf(value["reasons"]);
  const conversations = arrayOf(value["unreadableConversations"]);

  if (reasons === null || conversations === null) return null;

  return {
    reasons: reasons
      .map(degradationReasonOf)
      .filter((reason): reason is TopicPageDegradationReason => reason !== null),
    unreadableConversations: conversations
      .map(unreadableConversationOf)
      .filter((row): row is TopicPageUnreadableConversation => row !== null),
    capped: value["capped"] === true,
  };
}

/**
 * Map one list answer onto the shape that was asked for.
 *
 * The answer's own `mode` is checked against the request: a `context` reading
 * drawn as `blocks` would label the wrong numbering series, so a mismatch is an
 * unreadable answer rather than something to reinterpret.
 *
 * @param mode the shape the reader asked for
 * @param reading the answer's reading record
 * @returns the view reading, or `null` when the answer cannot be drawn
 */
export function topicPageReadingOf(
  mode: TopicListMode,
  reading: Readonly<Record<string, unknown>>,
): TopicPageListReading | null {
  const answered = reading["mode"];

  if (answered !== undefined && answered !== mode) return null;

  if (mode === "all") {
    const agentId = textOf(reading["agentId"]);
    const rawMarkers = arrayOf(reading["markers"]);
    const degradation = degradationOf(reading["degradation"]);

    if (agentId === null || agentId === "" || rawMarkers === null || degradation === null) {
      return null;
    }

    return {
      mode: "all",
      agentId,
      markers: rawMarkers
        .map(allMarkerOf)
        .filter((marker): marker is TopicPageAllMarkerView => marker !== null),
      degradation,
    };
  }

  const conversationId = textOf(reading["conversationId"]);
  const contextMessageCount = numberOrNull(reading["contextMessageCount"]);

  if (conversationId === null || conversationId === "" || contextMessageCount === null) {
    return null;
  }

  if (mode === "context") {
    const rawMarkers = arrayOf(reading["markers"]);

    if (rawMarkers === null) return null;

    return {
      mode: "context",
      conversationId,
      contextMessageCount,
      // Context order is the answer's order; the numbers on the rows are write
      // order and are deliberately not used to re-sort.
      markers: rawMarkers
        .map(markerOf)
        .filter((marker): marker is TopicPageMarkerView => marker !== null),
    };
  }

  const rawBlocks = arrayOf(reading["blocks"]);

  if (rawBlocks === null) return null;

  const markerNumbers = markerNumbersOf(reading);

  return {
    mode: "blocks",
    conversationId,
    contextMessageCount,
    blocks: rawBlocks
      .map((block) => blockOf(block, markerNumbers))
      .filter((block): block is TopicPageBlockView => block !== null),
  };
}

/**
 * Map one show answer onto the page's preview shape.
 *
 * The target's write-order number arrives as `markerNumber` in the shared
 * reading, and it becomes the page's `target.number`.
 *
 * @param reading the answer's reading record
 * @returns the view reading, or `null` when a number the page draws is missing
 */
export function topicPageShowOf(
  reading: Readonly<Record<string, unknown>>,
): TopicPageShowView | null {
  const target = reading["target"];

  if (!isRecord(target)) return null;

  const number = numberOrNull(target["markerNumber"]);
  const title = textOf(target["title"]);
  const createdAt = textOf(target["createdAt"]);
  const text = textOf(reading["text"]);
  const completeText = textOf(reading["completeText"]);
  const bytes = numberOrNull(reading["bytes"]);
  const budgetBytes = numberOrNull(reading["budgetBytes"]);
  const completeBytes = numberOrNull(reading["completeBytes"]);
  const messageCount = numberOrNull(reading["messageCount"]);
  const shownMessageCount = numberOrNull(reading["shownMessageCount"]);
  const omittedMessageCount = numberOrNull(reading["omittedMessageCount"]);

  if (
    number === null ||
    title === null ||
    createdAt === null ||
    text === null ||
    completeText === null ||
    bytes === null ||
    budgetBytes === null ||
    completeBytes === null ||
    messageCount === null ||
    shownMessageCount === null ||
    omittedMessageCount === null
  ) {
    return null;
  }

  return {
    target: {
      number,
      title,
      author: authorOf(target["createdBy"]),
      createdAt,
      evicted: target["evicted"] === true,
    },
    text,
    completeText,
    bytes,
    budgetBytes,
    completeBytes,
    truncated: reading["truncated"] === true,
    messageCount,
    shownMessageCount,
    omittedMessageCount,
  };
}

/**
 * Read one write receipt.
 *
 * The turn gap is required to be stated: `null` means "the first marker of the
 * conversation", so a missing member is an unreadable receipt rather than a gap
 * this layer would have to invent.
 *
 * @param receipt the answer's receipt record
 * @returns the marker id and turn gap, or `null` when the receipt cannot be read
 */
export function topicPageMarkReceiptOf(
  receipt: Readonly<Record<string, unknown>>,
): { readonly markerId: string; readonly turnsSincePrevious: number | null } | null {
  const markerId = textOf(receipt["markerId"]);

  if (markerId === null || markerId === "") return null;

  const rawGap = receipt["turnsSincePrevious"];

  if (rawGap === null) return { markerId, turnsSincePrevious: null };

  const gap = numberOrNull(rawGap);

  return gap === null ? null : { markerId, turnsSincePrevious: gap };
}

/**
 * Classify one transport failure for the page's two-arm failure union.
 *
 * The engine's own words win over the channel's sentence: a refusal is labelled
 * as the engine's, and its sentence is what the reader fixes the conversation for.
 * A timeout, a lost link and a moved pane keep their own sentence in the `failed`
 * arm, so the facts stay distinguishable in the text even though the page has one
 * generic failure heading.
 *
 * @param failure the transport's classified failure
 * @returns the page's failure view
 */
export function topicPageFailureOf(failure: TopicTransportFailure): TopicPageFailure {
  return {
    kind: failure.code === "refused" ? "refused" : "failed",
    message: failure.engineText ?? failure.detail,
  };
}

/**
 * Check one marker title before it reaches the transport.
 *
 * The page's form already checks the title; this copy exists so a caller that
 * reaches the transport without the form (a keyboard path, a future surface) is
 * refused with a sentence instead of a round trip. Whitespace is collapsed the
 * way the engine normalises a title, and the bound is the engine's own 60.
 *
 * @param value the raw field value
 * @returns the title that would be written, or the sentence explaining the refusal
 */
export function checkTopicPageMarkTitle(
  value: string,
):
  { readonly ok: true; readonly title: string } | { readonly ok: false; readonly message: string } {
  const title = value.replace(/\s+/g, " ").trim();

  if (title === "") {
    return { ok: false, message: "A topic marker needs a title naming the topic that ended." };
  }

  if (title.length > TOPIC_PAGE_MARK_TITLE_MAX) {
    return {
      ok: false,
      message: `Topic title is ${title.length} characters; the maximum is ${TOPIC_PAGE_MARK_TITLE_MAX}.`,
    };
  }

  return { ok: true, title };
}

/* ------------------------------------------------------------------------- */
/* The scope                                                                 */
/* ------------------------------------------------------------------------- */

/** Two strings that cannot collide, so a scope key is one comparable value. */
const KEY_SEPARATOR = "\u0000";

/**
 * The scope key: the pair the pane bound plus the generation it bound under.
 *
 * @param scope the host's fact
 * @returns one comparable string
 */
export function topicPageScopeKey(scope: TopicPageScope): string {
  return [scope.agentId ?? "", scope.conversationId ?? "", String(scope.generation)].join(
    KEY_SEPARATOR,
  );
}

/**
 * Whether this shape can be read for this scope.
 *
 * `blocks` and `context` are one conversation's readings, so no conversation
 * means the page's idle arm rather than a request. `all` is the agent's, so it
 * needs the agent and not a conversation.
 *
 * @param scope the host's fact
 * @param mode the shape asked for
 * @returns whether a read should be sent
 */
export function canReadTopics(scope: TopicPageScope, mode: TopicListMode): boolean {
  return mode === "all" ? scope.agentId !== null : scope.conversationId !== null;
}
