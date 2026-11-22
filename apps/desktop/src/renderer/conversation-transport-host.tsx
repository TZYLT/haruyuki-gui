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

import { useCallback, useMemo, useRef, type ReactElement, type ReactNode } from "react";

import {
  ConversationTransportProvider,
  UNAVAILABLE_TRANSPORT,
  type ConversationTransport,
} from "@haruyuki/ui";
import type { SendOutcome } from "@haruyuki/ui";

import { BRIDGE_CHANNEL_NAMES } from "../shared/bridge.js";
import { abortTurn } from "./turn-abort.js";
import type { LiveFeedStore } from "./live-feed-store.js";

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
  /**
   * The live store, so a sent message can be drawn.
   *
   * The engine never echoes a question, so this is the only place that can put
   * one on screen when it is sent rather than at the next history read.
   */
  readonly live: LiveFeedStore;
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
 * Read one draft reply.
 *
 * The channel answers `LayoutChannel.handleDraftGet`'s own shape -- `{ text }` at
 * the top level -- because the IPC handler passes it through untouched. A reader
 * that expected a command reply's `data` wrapper answered `null` for every
 * conversation, which looked exactly like "this conversation has no draft".
 *
 * @param reply an untrusted answer
 * @returns the stored text, or `null` when there is none
 */
export function readDraftReply(reply: unknown): string | null {
  if (typeof reply !== "object" || reply === null) return null;

  const text = (reply as { text?: unknown }).text;

  return typeof text === "string" ? text : null;
}

/**
 * Read one send reply.
 *
 * `SendResult` is `{ ok, disposition }` or `{ ok: false, code, engineText }`.
 * Looking for a `completion` field reported every successful send as "queued",
 * so a message that started answering told the reader to try again later.
 *
 * @param reply an untrusted answer
 * @returns what happened to the message
 */
export function readSendReply(reply: unknown): SendOutcome {
  const failure = failureOf(reply);

  if (failure !== null) return { kind: "failed", reason: failure };

  const disposition = (reply as { disposition?: unknown }).disposition;

  return disposition === "queued" ? { kind: "queued" } : { kind: "accepted" };
}

/**
 * Provide the conversation page's transport for this window.
 *
 * @param props the bridge, the conversation and the subtree
 * @returns the provider element
 */
export function ConversationTransportHost(props: ConversationTransportHostProps): ReactElement {
  const { bridge, conversationId, live } = props;

  // One id per send. The engine never names a question, so this is what keeps
  // two sends of the same words from landing on one block.
  const localSends = useRef(0);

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
        const outcome = readSendReply(reply);

        // The engine streams the answer and never repeats the question, so the
        // question is drawn here. A page that waited for a frame would show a
        // column of answers to sentences nobody can see, and only a restart --
        // which reads history -- would bring them back.
        if (outcome.kind !== "failed" && conversationId !== null) {
          live.appendUserMessage(
            conversationId,
            `local-user-${String(localSends.current + 1)}`,
            text,
          );
          localSends.current += 1;
        }

        return outcome;
      } catch (thrown: unknown) {
        return {
          kind: "failed",
          reason: thrown instanceof Error ? thrown.message : String(thrown),
        };
      }
    },
    // `conversationId` and `live` are read on the success path, so they belong
    // here: a callback closed over the first render's `null` id would never draw
    // anything, and every message after the first would vanish.
    [bridge, conversationId, live],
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

        return readDraftReply(reply);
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
