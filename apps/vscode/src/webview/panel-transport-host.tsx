/**
 * The panel's answer to "can this page talk?".
 *
 * Why the page does not post directly
 *   A webview's `postMessage` is the raw channel to the extension host, and its
 *   message shapes are the panel's own vocabulary -- the same one the status and
 *   the display preferences travel on. A page that posted these three messages
 *   itself would have to know that vocabulary, and it would be the only page that
 *   did.
 *
 * Why the answers are matched by kind and not by a request id
 *   There is at most one draft and at most one send in flight per panel: the
 *   composer disables itself while sending, and the box holds one draft. A
 *   correlation id would be a second way to lose an answer.
 *
 * Why a missing send answer is not a timeout
 *   The host may legitimately never answer a send -- the panel can be closed while
 *   the engine works. The composer's own state machine reports a turn as running
 *   from the frames the page receives, so this module only resolves the immediate
 *   question: did the request leave.
 */

import { useCallback, useEffect, useMemo, useRef, type ReactElement, type ReactNode } from "react";

import { ConversationTransportProvider, type ConversationTransport } from "@haruyuki/ui";
import type { SendOutcome } from "@haruyuki/ui";

import { webviewApi } from "./bridge.js";

/** One message this module posts or hears. */
type ChatMessage =
  | { readonly kind: "conversation.send"; readonly text: string }
  | { readonly kind: "conversation.stop" }
  | { readonly kind: "draft.read" }
  | { readonly kind: "draft.write"; readonly text: string }
  | { readonly kind: "conversation.send.result"; readonly outcome: SendOutcome }
  | { readonly kind: "draft.read.result"; readonly text: string | null };

/** Props of {@link PanelTransportHost}. */
export interface PanelTransportHostProps {
  /** The conversation the host resolved, or `null` before one exists. */
  readonly conversationId: string | null;
  /** The page subtree. */
  readonly children: ReactNode;
}

/**
 * Post one message to the extension host, when this page is a webview.
 *
 * @param message the message to post
 */
function post(message: ChatMessage): void {
  webviewApi()?.postMessage(message);
}

/**
 * Provide the conversation page's transport inside a panel.
 *
 * @param props the conversation and the subtree
 * @returns the provider element
 */
export function PanelTransportHost(props: PanelTransportHostProps): ReactElement {
  /**
   * The sends waiting for the host's word, oldest first.
   *
   * A queue rather than one slot: the composer can be told to send twice (a
   * queued follow-up is a real thing the engine does), and a single slot would
   * overwrite the first promise, which then never settles and leaves its caller
   * awaiting forever. Answers arrive in the order the asks were made.
   */
  const pendingSend = useRef<((outcome: SendOutcome) => void)[]>([]);

  /** The draft read that is waiting, if one is. */
  const pendingDraft = useRef<((text: string | null) => void) | null>(null);

  useEffect(() => {
    // The answer to a send, or to a draft read. One listener for both because a
    // panel has one page and the kinds do not overlap.
    const onMessage = (event: MessageEvent): void => {
      const data: unknown = event.data;

      if (typeof data !== "object" || data === null) return;

      const kind = (data as { kind?: unknown }).kind;

      if (kind === "conversation.send.result") {
        const outcome = (data as { outcome?: unknown }).outcome;
        const settle = pendingSend.current.shift();

        // An answer nobody asked for is a late reply from a send the reader
        // already gave up on. Resolving nothing is what keeps it from clearing a
        // box the reader has since typed into.
        if (settle === undefined) return;

        settle(readOutcome(outcome));

        return;
      }

      if (kind === "draft.read.result") {
        const text = (data as { text?: unknown }).text;
        const resolved = typeof text === "string" ? text : null;
        const settle = pendingDraft.current;

        pendingDraft.current = null;
        settle?.(resolved);
      }
    };

    // The webview's own channel: the host posts into the document with
    // `postMessage`, which arrives here as a message event.
    globalThis.addEventListener?.("message", onMessage);

    return () => {
      globalThis.removeEventListener?.("message", onMessage);
    };
  }, []);

  const send = useCallback((text: string): Promise<SendOutcome> => {
    const api = webviewApi();

    if (api === null) {
      return Promise.resolve({ kind: "failed", reason: "this page is not a panel" });
    }

    return new Promise<SendOutcome>((resolve) => {
      pendingSend.current.push(resolve);
      api.postMessage({ kind: "conversation.send", text });
    });
  }, []);

  const stop = useCallback((): void => {
    post({ kind: "conversation.stop" });
  }, []);

  const readDraft = useCallback((): Promise<string | null> => {
    const api = webviewApi();

    // Asked every time rather than served from a copy: the host owns the file, and
    // a page that cached it would show a draft the reader had since cleared in
    // another window.
    if (api === null) return Promise.resolve(null);

    return new Promise<string | null>((resolve) => {
      pendingDraft.current = resolve;
      api.postMessage({ kind: "draft.read" });
    });
  }, []);

  const writeDraft = useCallback((_id: string, text: string): Promise<void> => {
    post({ kind: "draft.write", text });

    return Promise.resolve();
  }, []);

  const value = useMemo<ConversationTransport>(
    () => ({ conversationId: props.conversationId, send, stop, readDraft, writeDraft }),
    [props.conversationId, send, stop, readDraft, writeDraft],
  );

  return (
    <ConversationTransportProvider value={value}>{props.children}</ConversationTransportProvider>
  );
}

/**
 * Read one send outcome off an untrusted answer.
 *
 * @param value whatever the host posted
 * @returns the outcome, defaulting to a failure that says so
 */
function readOutcome(value: unknown): SendOutcome {
  if (typeof value !== "object" || value === null) {
    return { kind: "failed", reason: "the panel answered nothing" };
  }

  const record = value as { readonly kind?: unknown; readonly reason?: unknown };

  if (record.kind === "accepted" || record.kind === "queued") return { kind: record.kind };

  return {
    kind: "failed",
    reason: typeof record.reason === "string" ? record.reason : "the panel refused the message",
  };
}
