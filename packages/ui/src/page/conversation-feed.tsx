/**
 * The conversation-history seam: what a page needs from a host that can load.
 *
 * Why a context rather than a call into a shell
 *   The same page is mounted by the desktop window and by the editor's panel.
 *   The window has an engine feed; the panel deliberately has none in this
 *   increment. A page that imported a transport would either fail to run in the
 *   panel or grow a branch per host, and the page's own states would be decided
 *   by whichever shell happened to draw it.
 *
 * Why the hook does not throw when no provider is mounted
 *   This is the one deliberate difference from `useDisplayPrefs`. That hook throws
 *   because a control rendered from a default would look live and do nothing.
 *   History is different: "this build cannot load a conversation" is a state the
 *   page can draw, and the panel shell legitimately mounts pages without an
 *   engine. A throw here would turn a readable sentence into an error boundary
 *   for every panel user, so the fallback is an explicit unavailable feed.
 *
 * Why `loadOlder` is the only fetch verb
 *   The page has exactly two occasions to ask for history: the first page, which
 *   the host loads on its own, and an older page, which the user asks for. The
 *   error state's retry is that same request, so a second "reload" verb would be
 *   a second spelling of a call the context already has.
 *
 * Why `loadOlder` returns a promise
 *   The affordance must be disabled while a load is in flight. A void verb would
 *   force every page to infer settlement from a changed block list, and a failed
 *   load changes nothing, so the button would stay disabled forever. The promise
 *   is the request's own lifetime; it never rejects -- the feed owns the error
 *   state -- and a page awaiting it only learns when to re-enable the control.
 */

import { createContext, useContext, type ReactElement, type ReactNode } from "react";

import type { Block } from "@haruyuki/protocol";

/**
 * What a page can know about the history it is drawing.
 *
 * `unavailable` is separate from `loading` because there is nothing to wait for:
 * no provider is mounted, or the host has no engine identity to ask about. A page
 * that drew skeletons for it would promise a result that can never arrive.
 */
export type ConversationFeedStatus = "unavailable" | "loading" | "empty" | "ready" | "error";

/** The value a page reads; `loadOlder` is the only verb. */
export interface ConversationFeedValue {
  /** Which of the five states the host is in. */
  readonly status: ConversationFeedStatus;
  /** The blocks parsed from every page loaded so far, oldest first. */
  readonly blocks: readonly Block[];
  /** Whether the engine reported another, older page when it answered. */
  readonly hasMore: boolean;
  /** Ask for the next older page, or retry the page that failed. Never rejects. */
  readonly loadOlder: () => Promise<void>;
  /** The engine's own text when `status` is `error`; otherwise `null`. */
  readonly error: string | null;
}

/** The no-op a page gets when the host has no feed. */
const NO_OLDER = async (): Promise<void> => undefined;

/**
 * The value `useConversationFeed` returns outside a provider.
 *
 * Frozen because a page could otherwise mutate the fallback and change what the
 * next consumer without a host sees.
 */
export const UNAVAILABLE_CONVERSATION_FEED: ConversationFeedValue = Object.freeze({
  status: "unavailable",
  blocks: Object.freeze([]) as readonly Block[],
  hasMore: false,
  loadOlder: NO_OLDER,
  error: null,
});

/** The context, private so the hook is the only way in. */
const ConversationFeedContext = createContext<ConversationFeedValue | null>(null);

/** Props of {@link ConversationFeedProvider}. */
export interface ConversationFeedProviderProps {
  /** The host's current feed value. */
  readonly value: ConversationFeedValue;
  /** The subtree whose pages may read it. */
  readonly children: ReactNode;
}

/**
 * Provide one host's conversation feed to a page subtree.
 *
 * The provider does not copy, reduce or cache the value: the host owns the state,
 * and a provider that grew its own would be a second place where "which page is
 * loaded" is decided.
 *
 * @param props the value and the subtree
 * @returns the provider element
 */
export function ConversationFeedProvider({
  value,
  children,
}: ConversationFeedProviderProps): ReactElement {
  return (
    <ConversationFeedContext.Provider value={value}>{children}</ConversationFeedContext.Provider>
  );
}

/**
 * Read the conversation feed of the surrounding provider.
 *
 * @returns the host's feed, or the explicit unavailable fallback when no provider
 *   is mounted; never throws, because a missing host is a state the page draws
 */
export function useConversationFeed(): ConversationFeedValue {
  return useContext(ConversationFeedContext) ?? UNAVAILABLE_CONVERSATION_FEED;
}
