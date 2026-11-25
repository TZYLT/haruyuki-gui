/**
 * What the page needs from its shell in order to talk.
 *
 * Why a context and not `PageProps`
 *   `params` is persisted in the host's layout document and handed back on
 *   restore, so anything put there becomes part of what the host writes to disk:
 *   a function would be dropped, and a handle would be a lie about what survives a
 *   reload. The four verbs below are session state, which is exactly what the
 *   feed and display-preference contexts already carry.
 *
 * Why the shell supplies the conversation id
 *   The page does not know which conversation it is showing. The shell resolved
 *   that when it bound a runtime, and the id is the key the draft store and the
 *   live path are both looked up by. A page that guessed would read somebody
 *   else's draft.
 *
 * Why the fallback answers rather than throws
 *   The panel mounts this page before a runtime exists, by design. Sending then
 *   has to fail in a way the composer can show, and a throw during render would
 *   take the whole page down for a state the page already draws.
 */

import { createContext, useContext, type ReactElement, type ReactNode } from "react";

import type { CompactionEntryOutcome } from "./pages/compaction-entry.js";
import type { SendOutcome } from "./use-composer.js";

/** The verbs a conversation page calls. */
export interface ConversationTransport {
  /**
   * The conversation this page shows, or `null` before a runtime is bound.
   *
   * A value rather than a function because it is read during render as the key
   * of two lookups, and a page cannot await one.
   */
  readonly conversationId: string | null;
  /** Send one message into it. */
  readonly send: (text: string) => Promise<SendOutcome>;
  /** Ask the engine to stop the running turn. */
  readonly stop: () => void;
  /** Read the stored draft for one conversation. */
  readonly readDraft: (conversationId: string) => Promise<string | null>;
  /** Write one conversation's draft back. The page debounces. */
  readonly writeDraft: (conversationId: string, text: string) => Promise<void>;
  /**
   * Ask for a compaction preview of this page's conversation.
   *
   * A verb with no arguments, because the page knows which conversation it draws
   * but not which agent owns it: the owner travels with the window's binding and
   * is resolved by the host, which is also the only side that may name the
   * capability. It answers where the preview goes from there -- the phase is
   * published by the host, not returned here.
   *
   * Optional so a host that cannot compact yet still satisfies the interface; a
   * page that calls it where it is absent gets a refusal rather than a throw.
   */
  readonly compact?: () => Promise<CompactionEntryOutcome>;
}

/**
 * The value a page gets when its shell injected nothing.
 *
 * Every verb refuses, in the one shape each already has a branch for: the composer
 * shows the engine's own words, and a draft read answers empty. Nothing throws,
 * because a page mounted without a runtime is an ordinary state.
 */
export const UNAVAILABLE_TRANSPORT: ConversationTransport = Object.freeze({
  conversationId: null,
  send: (): Promise<SendOutcome> =>
    Promise.resolve({ kind: "failed", reason: "this window has no engine to send to yet" }),
  stop: (): void => undefined,
  readDraft: (): Promise<string | null> => Promise.resolve(null),
  writeDraft: (): Promise<void> => Promise.resolve(),
  compact: (): Promise<CompactionEntryOutcome> =>
    Promise.resolve({ kind: "failed", reason: "this window has no engine to compact with yet" }),
});

/** The context, private so the hook is the only way in. */
const TransportContext = createContext<ConversationTransport | null>(null);

/** Props of {@link ConversationTransportProvider}. */
export interface ConversationTransportProviderProps {
  /** The shell's verbs. */
  readonly value: ConversationTransport;
  /** The subtree that may use them. */
  readonly children: ReactNode;
}

/**
 * Provide one shell's transport to a page subtree.
 *
 * @param props the value and the subtree
 * @returns the provider element
 */
export function ConversationTransportProvider(
  props: ConversationTransportProviderProps,
): ReactElement {
  return (
    <TransportContext.Provider value={props.value}>{props.children}</TransportContext.Provider>
  );
}

/**
 * Read the transport of the surrounding provider.
 *
 * @returns the shell's verbs, or the explicit refusing ones; never throws
 */
export function useConversationTransport(): ConversationTransport {
  return useContext(TransportContext) ?? UNAVAILABLE_TRANSPORT;
}
