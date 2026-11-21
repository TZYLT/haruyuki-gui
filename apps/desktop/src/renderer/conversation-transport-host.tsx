/**
 * The desktop shell's answer to "can this page talk?".
 *
 * Why the conversation id is a prop and not read here
 *   The identity the runtime settled on lives in the composition root's own
 *   external store, beside the one `ConversationFeedHost` already reads. Reading
 *   it here as well would mean two subscriptions to one fact, and the feed and the
 *   composer could then disagree about which conversation the page is showing:
 *   the reader would see one conversation and send into another.
 *
 * Why the four verbs are built here rather than passed down
 *   They are three IPC channels. Handing that shape down from the composition root
 *   would put channel names in the file this shell keeps small on purpose.
 */

import { useCallback, useMemo, type ReactElement, type ReactNode } from "react";

import {
  ConversationTransportProvider,
  UNAVAILABLE_TRANSPORT,
  type ConversationTransport,
} from "@haruyuki/ui";
import type { SendOutcome } from "@haruyuki/ui";

import { BRIDGE_CHANNEL_NAMES } from "../shared/bridge.js";
import { abortTurn } from "./turn-abort.js";

/** The bridge surface this boundary needs. */
export interface TransportBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** Props of {@link ConversationTransportHost}. */
export interface ConversationTransportHostProps {
  /** The preload bridge, when this window has one. */
  readonly bridge: TransportBridge | null;
  /** The conversation the runtime settled on, or `null` before one exists. */
  readonly conversationId: string | null;
  /** The page subtree. */
  readonly children: ReactNode;
}

/**
 * Read one reply's failure, in the engine's own words when it wrote any.
 *
 * @param reply an untrusted answer
 * @returns the sentence a reader can act on, or `null` when the reply was fine
 */
function failureOf(reply: unknown): string | null {
  if (typeof reply !== "object" || reply === null) return "the shell answered nothing";

  const record = reply as {
    readonly ok?: boolean;
    readonly code?: string;
    readonly detail?: string;
    readonly engineText?: string;
  };

  if (record.ok === true) return null;

  // The engine's sentence first, then this side's log line, then the code: the
  // reader can paste a code even when nobody wrote prose.
  return record.engineText ?? record.detail ?? record.code ?? "the shell refused the request";
}

/**
 * Provide the conversation page's transport for this window.
 *
 * @param props the bridge, the conversation and the subtree
 * @returns the provider element
 */
export function ConversationTransportHost(props: ConversationTransportHostProps): ReactElement {
  const { bridge, conversationId } = props;

  const send = useCallback(
    async (text: string): Promise<SendOutcome> => {
      if (bridge === null) {
        return { kind: "failed", reason: "this window has no bridge to send on" };
      }

      try {
        // The channel takes only the text: the shell knows which conversation it
        // bound, and a page that named one could address a conversation that is
        // not the one it is showing.
        const reply = await bridge.invoke(BRIDGE_CHANNEL_NAMES.conversationSend, { text });

        const failure = failureOf(reply);

        if (failure !== null) return { kind: "failed", reason: failure };

        const completion = (reply as { completion?: string }).completion;

        return completion === "accepted" ? { kind: "accepted" } : { kind: "queued" };
      } catch (thrown: unknown) {
        return {
          kind: "failed",
          reason: thrown instanceof Error ? thrown.message : String(thrown),
        };
      }
    },
    [bridge],
  );

  const stop = useCallback((): void => {
    if (bridge === null || conversationId === null) return;

    // Through the abort module rather than a channel of its own: stopping a turn
    // is a capability call, and that module is the one place allowed to name it.
    // Fire and forget, because the state changes when the turn ends.
    void abortTurn(
      {
        invoke: (capability, body) =>
          bridge.invoke(BRIDGE_CHANNEL_NAMES.commandInvoke, { capability, body }),
      },
      conversationId,
    );
  }, [bridge, conversationId]);

  const readDraft = useCallback(
    async (id: string): Promise<string | null> => {
      if (bridge === null) return null;

      try {
        const reply = await bridge.invoke(BRIDGE_CHANNEL_NAMES.draftRead, { conversationId: id });
        const data = (reply as { data?: unknown }).data;

        if (typeof data !== "object" || data === null) return null;

        const text = (data as { text?: unknown }).text;

        return typeof text === "string" ? text : null;
      } catch {
        // No draft is the ordinary case for a new conversation; a failed read
        // must not stop the page from opening.
        return null;
      }
    },
    [bridge],
  );

  const writeDraft = useCallback(
    async (id: string, text: string): Promise<void> => {
      if (bridge === null) return;

      await bridge.invoke(BRIDGE_CHANNEL_NAMES.draftWrite, { conversationId: id, text });
    },
    [bridge],
  );

  const value = useMemo<ConversationTransport>(
    () => ({ conversationId, send, stop, readDraft, writeDraft }),
    [conversationId, send, stop, readDraft, writeDraft],
  );

  // A window with no bridge is a page that can read and not write: the refusing
  // value already says so in the shape each verb owns, and it costs no provider.
  if (bridge === null) {
    return (
      <ConversationTransportProvider value={UNAVAILABLE_TRANSPORT}>
        {props.children}
      </ConversationTransportProvider>
    );
  }

  return (
    <ConversationTransportProvider value={value}>{props.children}</ConversationTransportProvider>
  );
}
