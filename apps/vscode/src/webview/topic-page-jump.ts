/**
 * The jump frames the topic page's document posts and receives, and the hook
 * that owns the jump state.
 *
 * ## Why the frames live here
 *
 * The container is about the list, the write form and the preview; a jump is one
 * request with three outcomes, and keeping its vocabulary in its own module lets
 * the container stay a few lines shorter than its file-size ceiling. The host
 * half mirrors these shapes in its own module, the same way the preview family
 * is split.
 *
 * ## Why the hook returns undefined when the host cannot act
 *
 * A plain browser has no extension host, so no jump can be performed. The hook
 * then answers `undefined` and the page draws no jump control at all: a button
 * that posts into nothing would promise an open that cannot happen. The same
 * rule the write form follows.
 *
 * ## Why one request at a time
 *
 * The page is asking the host to move the reader to another panel; a second press
 * while the first is still being verified is the newer intent, so the pending id
 * is replaced. An answer whose id is no longer the pending one is dropped, which
 * keeps a slow read from moving the page after the reader asked for another row.
 */

import { useCallback, useEffect, useRef, useState } from "react";

import type { TopicJumpControls, TopicJumpRequestView, TopicJumpState } from "@haruyuki/ui";

/* ------------------------------------------------------------------------- */
/* The document's request                                                    */
/* ------------------------------------------------------------------------- */

/** Webview to host: open the conversation this topic belongs to, at one of its ids. */
export interface TopicPageJumpRequestMessage {
  readonly kind: "topic.page.jump";
  /** This document's id for the jump, so its answer can be matched. */
  readonly requestId: string;
  /** The conversation the topic belongs to. */
  readonly conversationId: string;
  /** The anchor the reading still holds, or `null` when it does not. */
  readonly anchorMessageId: string | null;
  /** The engine's boundary for the topic, or `null` when no block names it. */
  readonly boundaryMessageId: string | null;
}

/* ------------------------------------------------------------------------- */
/* The host's answer                                                         */
/* ------------------------------------------------------------------------- */

/** Which id a landed jump used. */
export type TopicPageJumpLanding = "anchor" | "boundary";

/** What the host's jump came to, in the shapes the page draws. */
export type TopicPageJumpOutcome =
  | {
      readonly kind: "landed";
      readonly messageId: string;
      readonly landing: TopicPageJumpLanding;
    }
  | { readonly kind: "unavailable"; readonly reason: string }
  | { readonly kind: "failed"; readonly reason: string };

/** Host to webview: one jump was answered, landed or not. */
export interface TopicPageJumpedMessage {
  readonly kind: "topic.page.jumped";
  readonly requestId: string;
  readonly outcome: TopicPageJumpOutcome;
}

/** The channel a jump needs; the container's own port satisfies it structurally. */
export interface TopicJumpChannel {
  post(message: TopicPageJumpRequestMessage): void;
  subscribe(listener: (message: unknown) => void): () => void;
}

/** @param value any value @returns whether it is a plain record */
function readRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;

  return value as Record<string, unknown>;
}

/** @param value any value @returns the non-blank string, or `null` */
function readText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * Read one jump answer.
 *
 * @param raw whatever reached the document
 * @returns the answer, or `null` when the frame is not one this page draws
 */
export function readTopicPageJumpAnswer(raw: unknown): TopicPageJumpedMessage | null {
  const frame = readRecord(raw);

  if (frame === null) return null;
  if (frame["kind"] !== "topic.page.jumped") return null;

  const requestId = readText(frame["requestId"]);
  const outcome = readRecord(frame["outcome"]);

  if (requestId === null || outcome === null) return null;

  if (outcome["kind"] === "landed") {
    const messageId = readText(outcome["messageId"]);
    const landing = outcome["landing"];

    if (messageId === null) return null;
    if (landing !== "anchor" && landing !== "boundary") return null;

    return {
      kind: "topic.page.jumped",
      requestId,
      outcome: { kind: "landed", messageId, landing },
    };
  }

  const reason = readText(outcome["reason"]);

  if (reason === null) return null;

  return outcome["kind"] === "unavailable"
    ? { kind: "topic.page.jumped", requestId, outcome: { kind: "unavailable", reason } }
    : { kind: "topic.page.jumped", requestId, outcome: { kind: "failed", reason } };
}

/** @param outcome the host's answer @param target the request it answers */
function stateOf(outcome: TopicPageJumpOutcome, target: TopicJumpRequestView): TopicJumpState {
  switch (outcome.kind) {
    case "landed":
      return {
        kind: "landed",
        target,
        messageId: outcome.messageId,
        landing: outcome.landing,
      };
    case "unavailable":
      return { kind: "unavailable", target, reason: outcome.reason };
    case "failed":
      return { kind: "failed", target, message: outcome.reason };
  }
}

/** The prefix every jump request id this document mints begins with. */
const JUMP_ID_PREFIX = "topic-jump";

/**
 * The page's jump control, or `undefined` when this document has no host.
 *
 * @param channel the panel channel
 * @param enabled whether a host is behind it
 * @returns the control the shared body draws, or `undefined`
 */
export function useTopicPageJump(
  channel: TopicJumpChannel,
  enabled: boolean,
): TopicJumpControls | undefined {
  const [state, setState] = useState<TopicJumpState>({ kind: "idle" });
  const sequence = useRef(0);
  const asked = useRef<string | null>(null);
  /** The request the pending answer belongs to, so a late one keeps its target. */
  const target = useRef<TopicJumpRequestView | null>(null);

  useEffect(
    () =>
      channel.subscribe((raw: unknown): void => {
        const answer = readTopicPageJumpAnswer(raw);

        if (answer === null) return;
        if (answer.requestId !== asked.current) return;

        const request = target.current;

        asked.current = null;

        if (request !== null) setState(stateOf(answer.outcome, request));
      }),
    [channel],
  );

  const jump = useCallback(
    (request: TopicJumpRequestView): void => {
      sequence.current += 1;

      const requestId = `${JUMP_ID_PREFIX}-${String(sequence.current)}`;

      asked.current = requestId;
      target.current = request;
      setState({ kind: "pending", target: request });

      channel.post({
        kind: "topic.page.jump",
        requestId,
        conversationId: request.conversationId,
        anchorMessageId: request.anchorMessageId,
        boundaryMessageId: request.boundaryMessageId,
      });
    },
    [channel],
  );

  return enabled ? { state, jump } : undefined;
}
