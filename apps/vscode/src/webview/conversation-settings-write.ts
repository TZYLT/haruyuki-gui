/**
 * The settings family a conversation document can speak for its working directory.
 *
 * Why a conversation document needs its own client
 *   The settings page is a sibling document, and the bridge that owns its
 *   actions is mounted there and nowhere else. A conversation command that sets
 *   the working directory still has to go through that page's own write: the
 *   host answers the same settings action family for a conversation document,
 *   and the write it carries is the page's `writeCwd`, checked against the
 *   trusted pair and the connection generation and confirmed by the engine's
 *   read-back. This module is the client for that family in a conversation
 *   document; it adds no channel, no action and no write of its own.
 *
 * Why the settings document never mounts it
 *   That document's own bridge registers the same family first and stops a
 *   message once it has read it. A second listener there would either be starved
 *   or, worse, starve the page's bridge if registration order ever changed. The
 *   page id the host writes on the document says which document this is, so this
 *   client is simply absent from the settings page's document.
 *
 * Why the context is read rather than assumed
 *   A settings write is fenced with the pair and the generation the host
 *   verified, not with an epoch a document counted. The host states both as its
 *   answer to `settings.context.read` and pushes the new one when a home change
 *   or a child restart moves it. Until that answer arrives there is no write to
 *   offer, which is what keeps `/cd` from pretending to succeed before the host
 *   is bound.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { SessionCwdWriteRequest, SessionReading, Settled } from "@haruyuki/ui";

import { readSettingsPanelMessage, SETTINGS_PANEL_PAGE_ID } from "../shared/settings-panel.js";
import { webviewApi } from "./bridge.js";
import { resolvePageId } from "./page-host.js";

/** How long one write may wait before the page gives up, as the page's own bridge does. */
const ACTION_TIMEOUT_MS = 60_000;

/** The fixed sentence a failed transport becomes, as the settings page words it. */
const ACTION_FAILED = "The settings action failed.";

/** The pair the host states for the document, and the generation it stamps. */
export interface ConversationSettingsContext {
  readonly scope: { readonly agentId: string; readonly conversationId: string } | null;
  readonly generation: number;
}

/** What a conversation document can ask of the settings family. */
export interface ConversationSettingsWrite {
  /** The host's answer to the context read, or `null` before it arrives. */
  readonly context: ConversationSettingsContext | null;
  /** The settings page's own working-directory verb, answered by the same action. */
  readonly writeCwd: (request: SessionCwdWriteRequest) => Promise<Settled<SessionReading>>;
}

/** One action waiting for the host's answer, by the id this document minted. */
type Waiter = {
  readonly resolve: (value: Settled<SessionReading>) => void;
  readonly timer: ReturnType<typeof setTimeout>;
};

/** Request ids only have to be unique inside one document's lifetime. */
let requestSequence = 0;

/** @param kind the family the id names @returns one id the host can match */
function mintRequestId(kind: string): string {
  requestSequence += 1;

  return `${kind}-${Date.now().toString(36)}-${String(requestSequence)}`;
}

/** @returns the failure arm the page's own bridge returns for a refused action */
function failed(detail: string): Settled<SessionReading> {
  return { ok: false, failure: { phase: "read", detail } };
}

/**
 * Read one action value as the page's own settled reading.
 *
 * The family reader has already bounded the value; this check is about the arm
 * itself, because a malformed result must become a refusal rather than a throw
 * inside the command that asked.
 *
 * @param value the action result's value, unvalidated
 * @returns the settled reading, or `null` when the arm is not one
 */
function settledReadingOf(value: unknown): Settled<SessionReading> | null {
  if (typeof value !== "object" || value === null) return null;

  const record = value as Record<string, unknown>;

  if (record["ok"] === true) {
    return "value" in record ? (value as Settled<SessionReading>) : null;
  }

  if (record["ok"] !== false) return null;

  const failure = record["failure"];

  if (typeof failure !== "object" || failure === null) return null;

  return value as Settled<SessionReading>;
}

/**
 * Read the settings family this conversation document may use.
 *
 * @param bound whether this document has a pair to fence a write with; a
 *   document with none has nothing to ask the host about, so it asks nothing
 * @returns the client, or `null` when this document cannot own the family
 */
export function useConversationSettingsWrite(bound: boolean): ConversationSettingsWrite | null {
  // The one document the family already belongs to. The attribute is the host's
  // own statement and is written before this bundle runs, so it is never a race.
  const enabled = bound && resolvePageId() !== SETTINGS_PANEL_PAGE_ID;
  const [context, setContext] = useState<ConversationSettingsContext | null>(null);
  const pending = useRef(new Map<string, Waiter>());

  useEffect(() => {
    if (!enabled) return;

    const api = webviewApi();

    if (api === null) return;

    const onMessage = (event: MessageEvent): void => {
      const message = readSettingsPanelMessage(event.data);

      if (message === null) return;

      if (message.kind === "settings.context") {
        // This family is not part of the conversation bridge's vocabulary; stop
        // it before the shared listener counts a valid answer as unknown.
        event.stopImmediatePropagation();
        setContext({ scope: message.scope, generation: message.generation });

        return;
      }

      if (message.kind === "settings.action.result" || message.kind === "settings.action.failed") {
        const waiter = pending.current.get(message.requestId);

        if (waiter === undefined) return;

        pending.current.delete(message.requestId);
        clearTimeout(waiter.timer);
        event.stopImmediatePropagation();

        if (message.kind === "settings.action.result") {
          waiter.resolve(settledReadingOf(message.value) ?? failed(ACTION_FAILED));
        } else {
          waiter.resolve(failed(message.message));
        }
      }
    };

    globalThis.addEventListener?.("message", onMessage, true);

    const requestId = mintRequestId("context");

    try {
      api.postMessage({ kind: "settings.context.read", requestId });
    } catch {
      // A document with no channel has no host to ask; the route then states no
      // write rather than one that would wait forever.
    }

    return () => {
      globalThis.removeEventListener?.("message", onMessage, true);

      for (const waiter of pending.current.values()) clearTimeout(waiter.timer);

      pending.current.clear();
    };
  }, [enabled]);

  const writeCwd = useCallback(
    async (request: SessionCwdWriteRequest): Promise<Settled<SessionReading>> => {
      const api = webviewApi();

      if (api === null) return failed(ACTION_FAILED);

      const requestId = mintRequestId("action");

      return new Promise<Settled<SessionReading>>((resolve) => {
        const timer = setTimeout(() => {
          pending.current.delete(requestId);
          resolve(failed("The settings action did not answer in time."));
        }, ACTION_TIMEOUT_MS);

        pending.current.set(requestId, { resolve, timer });

        try {
          api.postMessage({
            kind: "settings.action",
            requestId,
            action: "writeCwd",
            params: request,
          });
        } catch {
          clearTimeout(timer);
          pending.current.delete(requestId);
          resolve(failed(ACTION_FAILED));
        }
      });
    },
    [],
  );

  return useMemo(() => (enabled ? { context, writeCwd } : null), [context, enabled, writeCwd]);
}
