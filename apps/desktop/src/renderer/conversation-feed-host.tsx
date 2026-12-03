/**
 * The desktop shell's provider for the conversation-history seam.
 *
 * The page layer owns the context and the states; this module is the shell half:
 * which conversation to ask about, what the context says while the main process
 * is being asked, and how one reply becomes the page's blocks.
 *
 * Why the identity is a prop rather than something this module discovers
 *   The engine owns both halves: an agent id is its own, and the conversation an
 *   agent reads by default is its own notion too. The main process resolves the pair
 *   once, when the engine becomes ready, and the shell hands it down -- from the boot
 *   URL for a window created after the resolution, from the runtime status for a
 *   window that was already open. A host that guessed one still would be a second
 *   source of truth for a fact the engine owns, so it accepts the pair and reports
 *   `unavailable` when it has none.
 *
 * Why the page is read over the bridge, not with a command call and a parser
 *   `@haruyuki/core` is a Node package: its engine transport reaches `node:module`,
 *   so a renderer bundle that value-imports it throws while the module graph loads.
 *   That failure happens before React renders, which is why it took the whole window
 *   down rather than one page. The content model is the only value the renderer
 *   wanted from that package, so the parse moved to the main process
 *   (`main/runtime/conversation-history.ts`) and this module receives blocks. Every
 *   remaining import of `@haruyuki/core` under `src/renderer` is a type import, and a
 *   source scan keeps it that way.
 *
 * Why the reply is narrowed again here
 *   The value crossed `ipcRenderer.invoke`, so it is data, not a typed page. A main
 *   process built a version earlier can answer with a shape this renderer has not
 *   seen, and a page that destructured it blind would crash instead of showing a
 *   refusal. Narrowing once here keeps that decision out of the state machine.
 *
 * Why the cursor is a message id, and which message it names
 *   The next request asks for what precedes a message, not for the next slot, so
 *   one reversed page is enough to append the older page in front of it. Which
 *   message that is follows the list on screen: the oldest block held is where the
 *   reader stopped reading, and after a fold the newest page no longer reaches that
 *   far. A `has_more` without a cursor cannot be followed; the host treats that as
 *   the end, because the alternative is a control that does nothing.
 *
 * Why a reload merges instead of replacing
 *   A reload exists to show what changed underneath the reader, and a compaction
 *   commits no frame at all -- it writes a summary where it folded history away, so
 *   the only way to see it is to read the newest page again. That page is short: it
 *   no longer contains everything the reader had already read. Replacing the list
 *   with it therefore deleted messages that were on screen a moment earlier, and,
 *   because the short page reported the end of history, left not even a control to
 *   ask for them back. Merging keeps the held list and adds what is new.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";

import type { Block } from "@haruyuki/protocol";
import { ConversationFeedProvider, type ConversationFeedValue } from "@haruyuki/ui";

import {
  CONVERSATION_HISTORY_CHANNEL,
  type ConversationHistoryReply,
  type ConversationHistoryRequest,
} from "../shared/bridge.js";

/**
 * The slice of `window.haruyuki` this module uses.
 *
 * Structural rather than the renderer's `ShellBridge`: a test passes a fake, and
 * the preload's declaration is for the global, not for one consumer of it.
 */
export interface ConversationFeedBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** The one agent and conversation this host reads. */
export interface ConversationIdentity {
  /** The engine's id for the agent whose conversation is shown. */
  readonly agentId: string;
  /** The engine's id for that agent's conversation. */
  readonly conversationId: string;
}

/** Props of {@link ConversationFeedHost}. */
export interface ConversationFeedHostProps {
  /** The preload's bridge, or `null` when it did not load. */
  readonly bridge: ConversationFeedBridge | null;
  /**
   * The pair to read.
   *
   * - a pair: read it.
   * - `null`: the shell asked and there is none. There is nothing to show, and
   *   saying so is the honest answer.
   * - `undefined`: the shell has not been told yet, because the engine is still
   *   starting. This is a wait, not an answer, and the page must draw it as one:
   *   rendering "unavailable" here tells the reader their conversation is gone
   *   during the few seconds before the engine can answer at all.
   */
  readonly identity: ConversationIdentity | null | undefined;
  /** The subtree that may read the feed. */
  readonly children: ReactNode;
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A reply that carries no page and one reason. */
function refused(error: string): ConversationHistoryReply {
  return { blocks: [], hasMore: false, cursor: null, error };
}

/**
 * Read the main process's answer, without trusting its shape.
 *
 * Unknown extra fields are dropped rather than forwarded: the reply type is the
 * whole contract a page may rely on.
 *
 * @param raw the untrusted answer from the preload
 * @returns the page, or a refusal naming what could not be read
 */
export function readHistoryReply(raw: unknown): ConversationHistoryReply {
  if (!isRecord(raw)) return refused("the history reply is not a page object");

  const blocks = raw["blocks"];
  const hasMore = raw["hasMore"];
  const cursor = raw["cursor"];
  const error = raw["error"];

  if (!Array.isArray(blocks) || typeof hasMore !== "boolean") {
    return refused("the history reply carries no page");
  }

  if (cursor !== null && typeof cursor !== "string") {
    return refused("the history reply carries no cursor");
  }

  if (error !== null && typeof error !== "string") {
    return refused("the history reply carries no status");
  }

  return { blocks: blocks as readonly Block[], hasMore, cursor, error };
}

/**
 * Read the agent and conversation pair from a boot query string.
 *
 * Both halves are required: half an identity is not an identity, and completing
 * it with a default would be the second source of truth this module avoids. An
 * absent or incomplete pair returns `null`, which the host publishes as
 * `unavailable` rather than as a request nobody can answer.
 *
 * @param search the window's query string, with or without its leading `?`
 * @returns the pair, or `null` when the URL names no complete one
 */
export function readConversationIdentity(search: string): ConversationIdentity | null {
  const query = search.startsWith("?") ? search.slice(1) : search;
  const params = new URLSearchParams(query);
  const agentId = params.get("agentId");
  const conversationId = params.get("conversationId");

  if (agentId === null || agentId === "" || conversationId === null || conversationId === "") {
    return null;
  }

  return { agentId, conversationId };
}

/**
 * A `before` token for one block, or `null` when it carries none.
 *
 * A request names a *message*, and a block's id is derived from its content -- one
 * message can produce several blocks -- so the message id is the token to page
 * from, never the block id. The block crossed two process boundaries, so the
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
 * @param page the page the engine just answered, oldest first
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
    // bridge; drawing it once is the only answer that does not duplicate it.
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
 * The request body for one page.
 *
 * `limit` is left out on purpose: the page size belongs to the module that reads
 * the engine's answer, and a copy here would drift from it. `before` is absent
 * for the newest page and names the oldest message already held otherwise.
 */
function requestBody(
  identity: ConversationIdentity,
  cursor: string | null,
): ConversationHistoryRequest {
  return {
    agentId: identity.agentId,
    conversationId: identity.conversationId,
    ...(cursor === null ? {} : { before: cursor }),
  };
}

/** The feed state the host renders from; the two verbs are added by the provider. */
type FeedState = Omit<ConversationFeedValue, "loadOlder" | "reload">;

/** The value before any request has been made for a known identity. */
const LOADING: FeedState = Object.freeze({
  status: "loading",
  blocks: Object.freeze([]) as readonly Block[],
  hasMore: false,
  error: null,
});

/** The value when there is no bridge or no identity to ask about. */
const UNAVAILABLE: FeedState = Object.freeze({
  status: "unavailable",
  blocks: Object.freeze([]) as readonly Block[],
  hasMore: false,
  error: null,
});

/**
 * Load one conversation's history and publish it through the feed context.
 *
 * The first page is loaded on mount. `loadOlder` loads the page before the
 * oldest block held, or retries the request that failed; either way it is one
 * request, and the page's affordance is disabled while it runs. `reload` asks for
 * the newest page again and merges it into the list, which is what a page uses
 * when history changed underneath it.
 *
 * @param props the bridge, the identity and the subtree
 * @returns the feed provider element
 */
export function ConversationFeedHost({
  bridge,
  identity,
  children,
}: ConversationFeedHostProps): ReactElement {
  // The request is keyed on the two ids, not on the object that carries them. The pair
  // can arrive after mount, and a parent that publishes a fresh object for the same
  // conversation would otherwise restart the load and throw away the pages already
  // read -- a reload is for a different conversation, never for a new wrapper.
  const agentId = identity?.agentId ?? null;
  const conversationId = identity?.conversationId ?? null;
  const identityPending = identity === undefined;
  const known = useMemo<ConversationIdentity | null>(
    () => (agentId === null || conversationId === null ? null : { agentId, conversationId }),
    [agentId, conversationId],
  );

  const [state, setState] = useState<FeedState>(() => {
    // No bridge is a shell that cannot ask at all. An identity that is still
    // undefined is a shell whose engine is starting: a wait, and the page draws
    // a wait. Only a settled `null` means "there is no conversation to read".
    if (bridge === null) return UNAVAILABLE;

    return identity === undefined ? LOADING : known === null ? UNAVAILABLE : LOADING;
  });

  /** The cursor for the next older page; `null` asks for the newest page. */
  const nextBefore = useRef<string | null>(null);
  /**
   * The blocks the reader holds, oldest first.
   *
   * The requests are the only thing that changes this list, so it is kept beside
   * the render state rather than read back from it: an answer arrives after the
   * render that asked for it, and a merge has to look at the blocks that were on
   * screen when the request was made, not at the ones from before that render.
   */
  const held = useRef<readonly Block[]>([]);
  /** One request at a time; a second click while one runs is not a second page. */
  const pending = useRef(false);
  /** Bumped when the identity changes or the host unmounts, to drop stale answers. */
  const generation = useRef(0);

  /**
   * What one request is for, which decides what it does to the list.
   *
   * Three modes rather than one function with flags, because the three differ in
   * what goes on screen while the request is in flight.
   *
   * - `first` is the mount load. Nothing is on screen, so it may show a wait.
   * - `older` asks for what precedes the oldest block held and puts the answer in
   *   front of it.
   * - `replace` asks for the newest page again. What is already loaded stays
   *   visible until the answer arrives: history can change underneath a reader --
   *   a compaction folds messages and the engine pushes no frame at all -- and
   *   emptying the page for the length of the request is a worse answer than
   *   showing the stale list one moment longer.
   *
   * All three merge their answer into the held list; what the mode changes is the
   * wait on screen, not what an answer is allowed to delete.
   */
  type LoadMode = "first" | "older" | "replace";

  const load = useCallback(
    async (cursor: string | null, mode: LoadMode): Promise<void> => {
      if (bridge === null || known === null || pending.current) return;

      pending.current = true;
      const run = generation.current;
      const kept = mode === "first" ? [] : held.current;

      held.current = kept;
      setState((current) => ({
        // A first page has nothing to keep on screen, so it may show the wait.
        // An older page or a refresh over loaded blocks stays as it is: replacing
        // the conversation with skeletons would take away the very control the
        // user just pressed, and the page disables that control itself.
        status:
          mode === "first" ? "loading" : current.status === "loading" ? "ready" : current.status,
        blocks: kept,
        hasMore: current.hasMore,
        error: null,
      }));

      try {
        const raw = await bridge.invoke(CONVERSATION_HISTORY_CHANNEL, requestBody(known, cursor));

        if (run !== generation.current) return;

        const page = readHistoryReply(raw);

        if (page.error !== null) {
          setState((current) => ({
            status: "error",
            blocks: held.current,
            hasMore: current.hasMore,
            error: page.error,
          }));
          return;
        }

        const merged = mergeHistoryPage(
          held.current,
          page.blocks,
          mode === "older" ? "older" : "newest",
        );
        const oldest = merged[0];
        // The page's paging facts describe the boundary at the oldest block it
        // returned. When the page is empty, or still reaches the oldest block
        // held, that boundary is ours and its answer is the truth. When it
        // returned blocks but no longer reaches that far -- a compaction folded
        // away the rows above its oldest -- the answer describes a boundary
        // inside the list the reader is looking at, so the control stays and its
        // cursor is the oldest block held. An empty answer therefore ends the
        // walk: the list is unchanged and the control goes away, once.
        const answeredAtOurOldest =
          page.blocks.length === 0 ||
          oldest === undefined ||
          page.blocks.some((block) => block.id === oldest.id);
        // A `has_more` without a cursor cannot be followed; treating the end as
        // reached is the one answer that does not leave a control that does
        // nothing.
        const nextCursor = answeredAtOurOldest ? page.cursor : messageIdOf(oldest);
        const hasMore = answeredAtOurOldest
          ? page.hasMore && page.cursor !== null
          : nextCursor !== null;

        held.current = merged;
        nextBefore.current = nextCursor;

        setState({
          status: merged.length === 0 && !hasMore ? "empty" : "ready",
          blocks: merged,
          hasMore,
          error: null,
        });
      } catch (error) {
        if (run !== generation.current) return;

        setState((current) => ({
          status: "error",
          blocks: held.current,
          hasMore: current.hasMore,
          error: error instanceof Error ? error.message : "the history request failed",
        }));
      } finally {
        if (run === generation.current) {
          pending.current = false;
        }
      }
    },
    [bridge, known],
  );

  useEffect(() => {
    generation.current += 1;
    pending.current = false;
    nextBefore.current = null;
    // A different conversation is a different list: nothing of the previous one
    // may survive into a merge with its first page.
    held.current = [];

    if (bridge === null) {
      setState(UNAVAILABLE);

      return;
    }

    // An identity nobody has reported yet is the engine still starting, and the
    // page has to say "wait" rather than "there is nothing here". The two were
    // the same value before, which is why the first few seconds of every launch
    // looked like a conversation that had been lost.
    if (identityPending) {
      setState(LOADING);

      return;
    }

    if (known === null) {
      setState(UNAVAILABLE);

      return;
    }

    setState(LOADING);
    void load(null, "first");

    return () => {
      // A late answer from this generation must not overwrite the next one.
      generation.current += 1;
      pending.current = false;
    };
  }, [bridge, identityPending, known, load]);

  const loadOlder = useCallback(async (): Promise<void> => {
    // The error state's retry is the same request: with no cursor it asks for the
    // newest page again, and after a failed older page it asks for that same
    // older page because the cursor was not advanced.
    //
    // Which of the two it is follows the cursor, not the status. A failed older
    // page leaves a cursor behind and its retry must still prepend; only a
    // failure with no cursor asks for the newest page, and that one starts from an
    // empty list anyway.
    if (state.status === "error" || (state.status === "ready" && state.hasMore)) {
      const cursor = nextBefore.current;

      await load(cursor, cursor === null ? "replace" : "older");
    }
  }, [load, state.hasMore, state.status]);

  const reload = useCallback(async (): Promise<void> => {
    // Always the newest page, and never through `nextBefore`: a refresh is not a
    // page walk, so it carries no cursor. The answer is merged into the list
    // rather than swapped for it, because the newest page is shorter than what the
    // reader holds as soon as a compaction has folded anything.
    await load(null, "replace");
  }, [load]);

  const value = useMemo<ConversationFeedValue>(
    () => ({ ...state, loadOlder, reload }),
    [state, loadOlder, reload],
  );

  return <ConversationFeedProvider value={value}>{children}</ConversationFeedProvider>;
}
