/**
 * The panel's conversation history: what the host publishes, and the store the
 * page reads it from.
 *
 * Split out of the transport seam because it grew a second verb and stopped
 * fitting beside the terminal router and the display preference. The seam this
 * module owns is one subject -- one conversation's message list, the pages it
 * arrives in, and the two ways a page asks for it (older, and newest again) --
 * so it can be read without the frame protocol around it.
 *
 * The store is an external one for the reason the display preference is: a reply
 * arrives from the host between a render and its effect, and React state would
 * miss it.
 */

import type { Block } from "@haruyuki/protocol";

import type { ConversationFeedStatus } from "@haruyuki/ui";

/**
 * Host to webview: which conversation the panel shows.
 *
 * Both ids are absent together when the host resolved and the engine named none;
 * a message never received means nobody has asked yet, which the page draws
 * differently.
 */
export interface ConversationIdentityMessage {
  readonly kind: "conversation.identity";
  /** The engine's id for the agent, when the host resolved one. */
  readonly agentId?: string;
  /** The engine's id for that agent's conversation, when the host resolved one. */
  readonly conversationId?: string;
}

/**
 * Host to webview: one page of history, or the reason it could not be read.
 *
 * The request id is what lets the store drop an answer it no longer waits on.
 */
export interface ConversationHistoryMessage {
  readonly kind: "conversation.history";
  /** The id the request carried. */
  readonly requestId: string;
  /** The page's blocks, oldest first; empty when `error` is set. */
  readonly blocks: readonly Block[];
  /** Whether the host reported an older page. */
  readonly hasMore: boolean;
  /** The oldest message id of this page, for the next request, or `null`. */
  readonly cursor: string | null;
  /** The engine's own text when the page could not be read, else `null`. */
  readonly error: string | null;
}

/** Webview to host: ask for one page of the conversation's history. */
export interface ConversationHistoryRequestMessage {
  readonly kind: "conversation.history.request";
  /** Minted here and echoed in the answer, so two pending asks cannot collide. */
  readonly requestId: string;
  /** The oldest message id already held, absent for the newest page. */
  readonly before?: string;
  /**
   * The conversation to read, absent for the one this panel shows.
   *
   * A subagent's transcript is the message list of the run's own conversation,
   * which is a different id from the panel's. An absent key keeps the original
   * meaning so the conversation's own paging travels exactly as before.
   */
  readonly conversationId?: string;
}

/** @param value any value @returns whether it is a non-empty string */
function isName(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/**
 * A `before` token for one block, or `null` when it carries none.
 *
 * A request names a *message*, and a block's id is derived from its content -- one
 * message can produce several blocks -- so the message id is the token to page
 * from, never the block id. The block arrived over the frame channel, so the
 * field is checked rather than trusted.
 *
 * @param block the block to anchor a request on, when there is one
 * @returns the message id to ask for what precedes it, or `null`
 */
function messageIdOf(block: Block | undefined): string | null {
  const messageId: unknown = block?.messageId;

  return typeof messageId === "string" && messageId !== "" ? messageId : null;
}

/**
 * Merge one answered page into the blocks already on screen.
 *
 * The held list is the spine and the page adds to it. A page block the held list
 * also has only refreshes it -- a message that finished streaming -- and keeps the
 * position the reader already sees it at, so nothing appears twice. A block only
 * the page has is placed relative to the blocks both sides share; a compaction
 * writes its summary at the cut, so the summary lands at the fold rather than on
 * top of the conversation, and the blocks the fold removed from the served page
 * stay above it, because the reader is looking at them.
 *
 * Why the held order wins rather than the page's
 *   Reading order is the one thing a wrong merge cannot repair later: an answer
 *   above its question misreads the conversation. The held list is what the reader
 *   has, so its order is the order; the page only decides where its new blocks go.
 *
 * Why blocks are matched by id
 *   A block id is derived from its source content, so the same message from either
 *   side carries the same id. Matching by position would duplicate every block
 *   above the fold, and matching by text would merge two identical replies.
 *
 * @param held the blocks already on screen, oldest first
 * @param page the page the host just answered, oldest first
 * @param direction whether the page precedes the held list (a walk back) or carries
 *   the newest end of it (the first load and the reload). A walk back can share
 *   nothing with the list -- the page before the oldest message is, by definition,
 *   before all of it -- and after a fold the newest page shares nothing with it
 *   either, so the two cases cannot be told apart from the blocks alone.
 * @returns the held blocks with the page's blocks merged in, oldest first
 */
function mergeHistoryPage(
  held: readonly Block[],
  page: readonly Block[],
  direction: "older" | "newest",
): readonly Block[] {
  if (held.length === 0) return page;
  if (page.length === 0) return held;

  const byId = new Map<string, Block>();
  const ordered: Block[] = [];

  for (const block of page) {
    // A page that names one block twice is a defect on the other side of the
    // channel; drawing it once is the only answer that does not duplicate it.
    if (byId.has(block.id)) continue;

    byId.set(block.id, block);
    ordered.push(block);
  }

  const at = new Map<string, number>();

  held.forEach((block, index) => {
    if (!at.has(block.id)) at.set(block.id, index);
  });

  // A block both sides carry keeps the position it already had and takes the
  // page's content, which is how a message that finished streaming is refreshed
  // without moving.
  const spine = held.map((block) => byId.get(block.id) ?? block);

  if (direction === "older") {
    // Everything the page has and the list does not comes before the list: the
    // request asked for what precedes the oldest block held.
    return [...ordered.filter((block) => !at.has(block.id)), ...spine];
  }

  const merged: Block[] = [];

  let copied = 0;
  let pending: Block[] = [];

  /** Copy the spine up to `target`, without an index that could be undefined. */
  const copyUntil = (target: number): void => {
    while (copied < target) {
      const block = spine[copied];

      if (block !== undefined) merged.push(block);

      copied += 1;
    }
  };

  for (const block of ordered) {
    const index = at.get(block.id);

    if (index === undefined) {
      pending.push(block);

      continue;
    }

    if (index < copied) {
      // The page's order disagreed with the list on screen about a block both of
      // them have. The list wins and the blocks that were waiting for this anchor
      // are dropped rather than guessed at: appending them would place content
      // where nothing says it belongs.
      pending = [];

      continue;
    }

    copyUntil(index);
    merged.push(...pending);
    pending = [];

    const anchor = spine[index];

    if (anchor !== undefined) merged.push(anchor);

    copied = index + 1;
  }

  copyUntil(spine.length);

  // What the newest page has after its last shared block is newer than everything
  // held -- it is the end of the conversation, and a message that arrived during
  // the fold belongs there. With nothing shared, the page is all of that; that is
  // the page a compaction just produced.
  merged.push(...pending);

  return merged;
}

/**
 * Read one host message as an identity publication.
 *
 * @param raw whatever reached the window listener, unvalidated
 * @returns the narrowed message, or `null` when it is another kind or half a pair
 */
export function readConversationIdentity(raw: unknown): ConversationIdentityMessage | null {
  if (typeof raw !== "object" || raw === null) return null;

  const record = raw as Record<string, unknown>;

  if (record["kind"] !== "conversation.identity") return null;

  const agentId = record["agentId"];
  const conversationId = record["conversationId"];

  if (agentId === undefined && conversationId === undefined) {
    return { kind: "conversation.identity" };
  }

  // Half a pair is not an identity, and the missing half must not be defaulted
  // here: a publisher with this bug cannot be allowed to clear a live page.
  if (!isName(agentId) || !isName(conversationId)) return null;

  return { kind: "conversation.identity", agentId, conversationId };
}

/**
 * Read one host message as a history answer.
 *
 * A reply with a usable id but an unreadable page becomes the error arm: the page
 * waits on that id, and dropping it would leave its control disabled forever.
 *
 * @param raw whatever reached the window listener, unvalidated
 * @returns the narrowed reply, or `null` when it is another kind or names no ask
 */
export function readConversationHistory(raw: unknown): ConversationHistoryMessage | null {
  if (typeof raw !== "object" || raw === null) return null;

  const record = raw as Record<string, unknown>;

  if (record["kind"] !== "conversation.history") return null;

  const requestId = record["requestId"];

  if (!isName(requestId)) return null;

  const blocks = record["blocks"];
  const hasMore = record["hasMore"];
  const cursor = record["cursor"];
  const error = record["error"];

  const readable =
    Array.isArray(blocks) &&
    typeof hasMore === "boolean" &&
    (cursor === null || typeof cursor === "string") &&
    (error === null || typeof error === "string");

  if (!readable) {
    return {
      kind: "conversation.history",
      requestId,
      blocks: [],
      hasMore: false,
      cursor: null,
      error: "the history reply could not be read",
    };
  }

  return {
    kind: "conversation.history",
    requestId,
    blocks: blocks as readonly Block[],
    hasMore: hasMore as boolean,
    cursor: cursor as string | null,
    error: error as string | null,
  };
}

/** What a page reads about its conversation's history. */
export interface ConversationFeedState {
  /** Which of the five states the host is in. */
  readonly status: ConversationFeedStatus;
  /** The blocks of every page loaded so far, oldest first. */
  readonly blocks: readonly Block[];
  /**
   * Whether the store can ask for a page older than the oldest block held.
   *
   * A reload answers with the newest page, which after a fold does not reach that
   * block; the answer's own `has_more` then describes a boundary inside the list
   * on screen, so it does not decide this flag.
   */
  readonly hasMore: boolean;
  /** The engine's own text when `status` is `error`; otherwise `null`. */
  readonly error: string | null;
}

/**
 * The conversation feed a page reads, and the one way it grows.
 *
 * An external store for the reason the display preference is one: a reply arrives
 * from the host between a render and its effect, and React state would miss it.
 */
export interface ConversationFeedStore {
  /** The state the page is showing; stable between changes. */
  getSnapshot(): ConversationFeedState;
  /** Observe changes; returns an idempotent unsubscribe. */
  subscribe(listener: (state: ConversationFeedState) => void): () => void;
  /** Adopt the identity the host published, loading the newest page for it. */
  adoptIdentity(published: ConversationIdentityMessage): void;
  /**
   * The pair this store adopted, or `null` before the host published one.
   *
   * Read rather than subscribed because the page asks for it at the moment it
   * sends, and a subscription would only tell it about changes it did not need.
   */
  identity(): { readonly agentId: string; readonly conversationId: string } | null;
  /** Adopt one page of history the host answered. */
  adoptHistory(published: ConversationHistoryMessage): void;
  /**
   * Ask for the next older page, or retry the failed one. Never rejects: it
   * settles when this request's answer is in.
   *
   * @returns once the request is answered, or at once when there is none to make
   */
  loadOlder(): Promise<void>;
  /**
   * Ask for the newest page again, merging it into the list when the answer
   * arrives.
   *
   * The blocks already drawn stay on screen until then, and they stay afterwards:
   * the newest page is shorter than what the reader holds as soon as a compaction
   * has folded anything, so replacing the list with it would delete messages the
   * reader can see. History can change underneath a reader -- a compaction folds
   * messages and the engine pushes no frame at all -- so a page needs a way to
   * re-read; emptying the list, or shrinking it to the answer, is not that way.
   *
   * Never rejects, for the same reason {@link loadOlder} does not.
   *
   * @returns once the request is answered, or at once when there is none to make
   */
  reload(): Promise<void>;
  /**
   * Read one other conversation's newest page, once.
   *
   * A subagent's transcript is the message list of the conversation the run
   * itself names, which is not the conversation this panel shows. The request
   * travels on the same history route with that id attached: one message reader
   * for both, so the paging rules and the parsing cannot drift apart.
   *
   * The read is kept apart from the feed's own `state` on purpose. It is a
   * different conversation, and folding it in would either replace the page the
   * reader is looking at or append a stranger's messages to it. Nothing here
   * falls back to the panel's conversation when the named one fails: the caller
   * gets the failure and decides what to say.
   *
   * @param conversationId the conversation to read
   * @returns the page, or the reason it could not be read
   */
  readTranscript(conversationId: string): Promise<{
    readonly blocks: readonly Block[];
    readonly error: string | null;
  }>;
}

/** @param status the state to build @returns a state with no blocks */
function emptyFeed(status: "loading" | "unavailable"): ConversationFeedState {
  return { status, blocks: [], hasMore: false, error: null };
}

/**
 * Build the conversation store over the page's outbound handle.
 *
 * The first page is loaded by the adoption of an identity, not by the page: the
 * identity is the host's answer, and asking before it arrives would name a
 * conversation nobody chose.
 *
 * @param post one request, on the channel this session already uses
 * @returns the store the panel reads
 */
export function createConversationFeedStore(
  post: (message: ConversationHistoryRequestMessage) => void,
): ConversationFeedStore {
  let state: ConversationFeedState = emptyFeed("loading");

  const listeners = new Set<(state: ConversationFeedState) => void>();

  /** The pair the page is reading, or `null` when there is none to read. */
  let identity: { readonly agentId: string; readonly conversationId: string } | null = null;
  /** The id of the request in flight, or `null` when none is. */
  let pending: string | null = null;
  /** Wakes the caller of `loadOlder` once the pending answer is in. */
  let settled: (() => void) | null = null;
  /**
   * The cursor the next page walk asks from; `null` asks for the newest page.
   *
   * Written when a request is made so a retry after a failure repeats that same
   * request, and rewritten from the answer so the walk follows the oldest block
   * actually held.
   */
  let nextBefore: string | null = null;
  /**
   * Which side of the held list the page in flight belongs to.
   *
   * A request with a cursor walks back, so its answer precedes the list on screen;
   * a request without one asks for the newest page, so its answer carries the end
   * of it. The merge needs the difference when the page shares no block with the
   * list, which is exactly what a walk back and a post-compaction reload both look
   * like.
   */
  let direction: "older" | "newest" = "newest";
  /** Requests minted so far; also what keeps two ids from colliding. */
  let minted = 0;
  /**
   * Transcript reads waiting on an answer, by the id they were asked with.
   *
   * Separate from `pending`, which guards the feed's own one-at-a-time paging:
   * a transcript read is a different conversation and must not be refused
   * because the reader happens to be loading an older page behind the overlay.
   */
  const transcripts = new Map<
    string,
    (reply: { readonly blocks: readonly Block[]; readonly error: string | null }) => void
  >();

  /** @param next the state to show */
  function show(next: ConversationFeedState): void {
    state = next;

    for (const listener of [...listeners]) {
      try {
        listener(state);
      } catch {
        // One reader's bug must not skip the others; there is no log here.
      }
    }
  }

  /** Wake a caller awaiting the request that just ended. */
  function wake(): void {
    const resume = settled;

    settled = null;
    resume?.();
  }

  /**
   * @param cursor the page's upper bound, or `null` for the newest page
   */
  function request(cursor: string | null): void {
    if (identity === null || pending !== null) return;

    minted += 1;
    pending = `panel-${String(minted)}`;
    nextBefore = cursor;
    direction = cursor === null ? "newest" : "older";

    post({
      kind: "conversation.history.request",
      requestId: pending,
      ...(cursor === null ? {} : { before: cursor }),
    });
  }

  return {
    identity() {
      // The pair this store adopted, for the page that has to address a message.
      // Read at send time rather than subscribed: a page asks once, when it sends.
      return identity === null
        ? null
        : { agentId: identity.agentId, conversationId: identity.conversationId };
    },

    getSnapshot(): ConversationFeedState {
      return state;
    },

    subscribe(listener: (state: ConversationFeedState) => void): () => void {
      listeners.add(listener);

      let subscribed = true;

      return () => {
        if (!subscribed) return;

        subscribed = false;
        listeners.delete(listener);
      };
    },

    adoptIdentity(published: ConversationIdentityMessage): void {
      if (!isName(published.agentId) || !isName(published.conversationId)) {
        // The host resolved and the engine named none; a caller awaiting an older
        // page is released rather than left on a control that never returns.
        identity = null;
        pending = null;

        show(emptyFeed("unavailable"));
        wake();

        return;
      }

      if (
        identity !== null &&
        identity.agentId === published.agentId &&
        identity.conversationId === published.conversationId
      ) {
        // The same pair again (a reload, or a settlement repeated after a restart)
        // is not a different conversation: asking would throw away loaded pages.
        return;
      }

      identity = { agentId: published.agentId, conversationId: published.conversationId };
      pending = null;
      nextBefore = null;

      // A caller awaiting the conversation just left is released here: its
      // request was dropped with that conversation.
      show(emptyFeed("loading"));
      wake();
      request(null);
    },

    adoptHistory(published: ConversationHistoryMessage): void {
      // A transcript read is waiting on this id rather than the feed's paging.
      // It is served first, and it never touches the feed's own state: it is a
      // different conversation, and folding it in would either replace the page
      // the reader is looking at or append a run's messages to it.
      const transcript = transcripts.get(published.requestId);

      if (transcript !== undefined) {
        transcripts.delete(published.requestId);

        transcript({ blocks: published.blocks, error: published.error });

        return;
      }

      // An answer to a request this page is no longer waiting on belongs to a
      // conversation it has left, or to an id it never minted.
      if (pending === null || published.requestId !== pending) return;

      pending = null;

      if (published.error !== null) {
        // What the reader already has stays: a failed older page is not a reason
        // to take the conversation away.
        show({
          status: "error",
          blocks: state.blocks,
          hasMore: state.hasMore,
          error: published.error,
        });
        wake();

        return;
      }

      // A `has_more` without a cursor cannot be followed: treat the end as reached.
      const blocks = mergeHistoryPage(state.blocks, published.blocks, direction);
      const oldest = blocks[0];
      // The page's paging facts describe the boundary at the oldest block it
      // returned. When the page is empty, or still reaches the oldest block held,
      // that boundary is ours and its answer is the truth. When it returned blocks
      // but no longer reaches that far -- a compaction folded away the rows above
      // its oldest -- the answer describes a boundary inside the list the reader is
      // looking at, so the control stays and its cursor is the oldest block held.
      // An empty answer therefore ends the walk: the list is unchanged and the
      // control goes away, once.
      const answeredAtOurOldest =
        published.blocks.length === 0 ||
        oldest === undefined ||
        published.blocks.some((block) => block.id === oldest.id);
      const cursor = answeredAtOurOldest ? published.cursor : messageIdOf(oldest);
      const hasMore = answeredAtOurOldest
        ? published.hasMore && published.cursor !== null
        : cursor !== null;

      nextBefore = cursor;

      show({
        status: blocks.length === 0 && !hasMore ? "empty" : "ready",
        blocks,
        hasMore,
        error: null,
      });
      wake();
    },

    loadOlder(): Promise<void> {
      // Nothing to ask about, or one request already in flight: this closes the
      // gap between two clicks and one commit.
      if (identity === null || pending !== null) return Promise.resolve();

      const done = new Promise<void>((resolve) => {
        settled = resolve;
      });

      // Which request a retry is follows the cursor, not the status: a failed
      // older page leaves a cursor behind and its retry must ask for that same
      // page, while a failure with no cursor asks for the newest page over an
      // empty list.
      request(nextBefore);

      return done;
    },

    reload(): Promise<void> {
      // Always the newest page, and never through `nextBefore`: a refresh is not a
      // page walk, so it carries no cursor. The answer is merged into the list
      // rather than swapped for it, because the newest page is shorter than what
      // the reader holds as soon as a compaction has folded anything.
      if (identity === null || pending !== null) return Promise.resolve();

      const done = new Promise<void>((resolve) => {
        settled = resolve;
      });

      request(null);

      return done;
    },

    readTranscript(
      conversationId: string,
    ): Promise<{ readonly blocks: readonly Block[]; readonly error: string | null }> {
      // The id travels with the request, and the host reads exactly that
      // conversation. Nothing here substitutes the panel's own conversation when
      // it fails: the caller is told what went wrong and says so, rather than
      // being shown the page that is already behind the overlay.
      minted += 1;

      const requestId = `panel-transcript-${String(minted)}`;

      return new Promise((resolve) => {
        transcripts.set(requestId, resolve);

        post({
          kind: "conversation.history.request",
          requestId,
          conversationId,
        });
      });
    },
  };
}
