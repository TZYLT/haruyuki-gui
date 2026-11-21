/**
 * The desktop shell's provider for the conversation-history seam.
 *
 * The page layer owns the context and the states; this module is the shell half:
 * which conversation to ask about, how one page becomes blocks, and what the
 * context says while the engine is being asked.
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
 * Why the parser is reached through `createContentModel`
 *   `parseHistoryPage` is module-local to `@haruyuki/core` by that package's
 *   contract; the exported history path is the content model's `parseMessages`,
 *   which calls it and keeps no state between pages. Reimplementing the parse in
 *   the shell, or deep-importing another package's internals, would be two ways
 *   to read the same wire page.
 *
 * Why a page is reversed before parsing
 *   The wire pages newest first (`order: "desc"`, which the request states
 *   explicitly), and a conversation is read oldest first. Reversing one page is
 *   enough because the cursor is the page's oldest message id, not an index:
 *   the next request asks for what precedes that message, not for the next slot.
 *
 * Why the request does not ask for one extra row
 *   The response carries `has_more`, so the page size is exactly the page size.
 *   Asking for one more row and inferring "there is probably another page" from
 *   its presence would be a second rule for a fact the wire already states, and
 *   the two rules could disagree on an exactly-full page.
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

import { createContentModel, type CommandReply, type SourceMessage } from "@haruyuki/core";
import type { Block } from "@haruyuki/protocol";
import { ConversationFeedProvider, type ConversationFeedValue } from "@haruyuki/ui";

import { createCommandClient } from "./command.js";

/** How many messages one request asks for. */
const PAGE_LIMIT = 50;

/** The capability this host reads. */
const MESSAGE_LIST = "message.list";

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
  /** The pair to read, or `null` when the shell does not know it. */
  readonly identity: ConversationIdentity | null;
  /** The subtree that may read the feed. */
  readonly children: ReactNode;
}

/** One parsed page: blocks in reading order and the facts needed to page back. */
export interface MessageListPage {
  /** The page's blocks, oldest first. */
  readonly blocks: readonly Block[];
  /** Whether the engine says an older page exists. */
  readonly hasMore: boolean;
  /** The oldest message id of this page, to pass as the next `before`. */
  readonly nextBefore: string | null;
}

/** Read the engine's page off a response, or throw when it is not one. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Turn one `message.list` answer into blocks.
 *
 * Accepts the whole response frame as the recorder wrote it as well as the payload
 * the command layer hands back: both carry the three fields read here, and the
 * frame's `type`, `request_id` and `success` are transport facts this mapping does
 * not need.
 *
 * @param response the engine's answer, untrusted
 * @returns the page's blocks and paging facts
 * @throws TypeError when the answer does not carry the three required fields
 */
export function mapMessageListPage(response: unknown): MessageListPage {
  if (!isRecord(response)) {
    throw new TypeError("message.list answered without a page object");
  }

  const messages = response["messages"];
  if (!Array.isArray(messages)) {
    throw new TypeError("message.list answered without a message array");
  }

  const hasMore = response["has_more"];
  if (typeof hasMore !== "boolean") {
    throw new TypeError("message.list answered without a has_more flag");
  }

  const nextBefore = response["next_before"];
  if (nextBefore !== null && typeof nextBefore !== "string") {
    throw new TypeError("message.list answered without a next_before cursor");
  }

  // The model's history path keeps nothing between calls, so a fresh model per
  // page is equivalent to calling the parser directly.
  const blocks = createContentModel().parseMessages(
    [...messages].reverse() as readonly SourceMessage[],
  );

  return { blocks, hasMore, nextBefore };
}

/**
 * The text an engine refusal should show.
 *
 * The engine's own sentence first: it is the only text that can tell a user why
 * this conversation was refused. The shell's `detail` is a log line, and the code
 * is the last resort when the refusal carried neither.
 *
 * @param reply the failed command reply
 * @returns the text for the error state
 */
function refusalText(reply: Extract<CommandReply, { readonly ok: false }>): string {
  return reply.engineText ?? reply.detail ?? reply.code;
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

/** The request body for one page; the pair is named in the query, not in a scope. */
function requestBody(
  identity: ConversationIdentity,
  cursor: string | null,
): Record<string, unknown> {
  const query: Record<string, unknown> = {
    agent_id: identity.agentId,
    limit: PAGE_LIMIT,
    // Stated rather than left to the engine's default: the mapping reverses the
    // page, and a future default change must not silently flip the conversation.
    order: "desc",
  };

  if (cursor !== null) {
    query["before"] = cursor;
  }

  return { conversation_id: identity.conversationId, query };
}

/** The feed state the host renders from; `loadOlder` is added by the provider. */
type FeedState = Omit<ConversationFeedValue, "loadOlder">;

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
 * cursor the previous answer returned, or retries the newest page after the
 * first load failed; either way it is one request, and the page's affordance is
 * disabled while it runs.
 *
 * @param props the bridge, the identity and the subtree
 * @returns the feed provider element
 */
export function ConversationFeedHost({
  bridge,
  identity,
  children,
}: ConversationFeedHostProps): ReactElement {
  const client = useMemo(() => (bridge === null ? null : createCommandClient(bridge)), [bridge]);

  // The request is keyed on the two ids, not on the object that carries them. The pair
  // can arrive after mount, and a parent that publishes a fresh object for the same
  // conversation would otherwise restart the load and throw away the pages already
  // read -- a reload is for a different conversation, never for a new wrapper.
  const agentId = identity?.agentId ?? null;
  const conversationId = identity?.conversationId ?? null;
  const known = useMemo<ConversationIdentity | null>(
    () => (agentId === null || conversationId === null ? null : { agentId, conversationId }),
    [agentId, conversationId],
  );

  const [state, setState] = useState<FeedState>(() =>
    client === null || known === null ? UNAVAILABLE : LOADING,
  );

  /** The cursor for the next older page; `null` asks for the newest page. */
  const nextBefore = useRef<string | null>(null);
  /** One request at a time; a second click while one runs is not a second page. */
  const pending = useRef(false);
  /** Bumped when the identity changes or the host unmounts, to drop stale answers. */
  const generation = useRef(0);

  const load = useCallback(
    async (cursor: string | null): Promise<void> => {
      if (client === null || known === null || pending.current) return;

      pending.current = true;
      const run = generation.current;

      setState((current) => ({
        // A first page has nothing to keep on screen, so it may show the wait.
        // An older page or a retry over loaded blocks stays `ready`: replacing
        // the conversation with skeletons would take away the very control the
        // user just pressed, and the page disables that control itself.
        status: cursor === null ? "loading" : "ready",
        blocks: cursor === null ? [] : current.blocks,
        hasMore: current.hasMore,
        error: null,
      }));

      try {
        const reply = await client.invoke(MESSAGE_LIST, requestBody(known, cursor));

        if (run !== generation.current) return;

        if (!reply.ok) {
          setState((current) => ({
            status: "error",
            blocks: current.blocks,
            hasMore: current.hasMore,
            error: refusalText(reply),
          }));
          return;
        }

        if (reply.completion !== "answered") {
          setState((current) => ({
            status: "error",
            blocks: current.blocks,
            hasMore: current.hasMore,
            error: "the engine sent no message page",
          }));
          return;
        }

        let page: MessageListPage;

        try {
          page = mapMessageListPage(reply.data);
        } catch (error) {
          setState((current) => ({
            status: "error",
            blocks: current.blocks,
            hasMore: current.hasMore,
            error: error instanceof Error ? error.message : "the message page could not be read",
          }));
          return;
        }

        // A `has_more` without a cursor cannot be followed; treating the end as
        // reached is the one answer that does not leave a control that does
        // nothing.
        const hasMore = page.hasMore && page.nextBefore !== null;
        nextBefore.current = page.nextBefore;

        setState((current) => {
          const blocks = cursor === null ? page.blocks : [...page.blocks, ...current.blocks];

          return {
            status: blocks.length === 0 && !hasMore ? "empty" : "ready",
            blocks,
            hasMore,
            error: null,
          };
        });
      } catch (error) {
        if (run !== generation.current) return;

        setState((current) => ({
          status: "error",
          blocks: current.blocks,
          hasMore: current.hasMore,
          error: error instanceof Error ? error.message : "the history request failed",
        }));
      } finally {
        if (run === generation.current) {
          pending.current = false;
        }
      }
    },
    [client, known],
  );

  useEffect(() => {
    generation.current += 1;
    pending.current = false;
    nextBefore.current = null;

    if (client === null || known === null) {
      setState(UNAVAILABLE);
      return;
    }

    setState(LOADING);
    void load(null);

    return () => {
      // A late answer from this generation must not overwrite the next one.
      generation.current += 1;
      pending.current = false;
    };
  }, [client, known, load]);

  const loadOlder = useCallback(async (): Promise<void> => {
    // The error state's retry is the same request: with no cursor it asks for the
    // newest page again, and after a failed older page it asks for that same
    // older page because the cursor was not advanced.
    if (state.status === "error" || (state.status === "ready" && state.hasMore)) {
      await load(nextBefore.current);
    }
  }, [load, state.hasMore, state.status]);

  const value = useMemo<ConversationFeedValue>(() => ({ ...state, loadOlder }), [state, loadOlder]);

  return <ConversationFeedProvider value={value}>{children}</ConversationFeedProvider>;
}
