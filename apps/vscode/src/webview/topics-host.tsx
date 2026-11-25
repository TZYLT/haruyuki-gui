/**
 * The topic-boundary seam inside a panel.
 *
 * Why a request and not a pushed view
 *   The topic index is a capability's answer, not a session selector's: the
 *   panel asks the engine for it through the host, which is the side that may
 *   name a capability. Nothing pushes a correction either, so this seam reads
 *   once per conversation and again when a turn ends -- the moment the agent may
 *   have written a marker -- exactly like the subagent list beside it.
 *
 * Why the agent travels with the request
 *   The `default` conversation's id is keyed per agent and is never listed, so a
 *   request naming only the conversation cannot be resolved to its owner. The
 *   backend refuses it rather than resolving it to some other agent's
 *   conversation, and the refusal is a real answer, not a bug to paper over.
 *
 * Why an unanswered conversation adds no key
 *   An absent `topicBoundaries` draws no dividers. An empty array would be a
 *   claim that the conversation has no topics, which is not something this side
 *   knows before an answer arrives or after one it could not read.
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import type { TopicBoundaryReading } from "@haruyuki/ui";

import { webviewApi } from "./bridge.js";
import type { SessionViewsStore } from "./session-views.js";

/** Webview to host: read one conversation's topic index. */
interface TopicReadRequest {
  readonly kind: "topic.read";
  /** The conversation to read. */
  readonly conversationId: string;
  /** The agent that owns it; see this module's header. */
  readonly agentId: string;
}

/** Host to webview: the boundaries, or the reason there are none. */
interface TopicReadAnswer {
  readonly kind: "topic.read.result";
  readonly conversationId: string;
  readonly boundaries?: readonly TopicBoundaryReading[];
  readonly error?: string;
}

/**
 * Read one message as a topic answer.
 *
 * @param raw whatever reached the window listener, unvalidated
 * @returns the answer, when the message is one
 */
function readAnswer(raw: unknown): TopicReadAnswer | null {
  if (typeof raw !== "object" || raw === null) return null;

  const record = raw as Record<string, unknown>;

  if (record["kind"] !== "topic.read.result") return null;

  const conversationId = record["conversationId"];

  if (typeof conversationId !== "string" || conversationId === "") return null;

  const boundaries = record["boundaries"];
  const error = record["error"];

  if (error !== undefined) {
    return { kind: "topic.read.result", conversationId, error: String(error) };
  }

  if (!Array.isArray(boundaries)) return null;

  const readings: TopicBoundaryReading[] = [];

  for (const row of boundaries) {
    if (typeof row !== "object" || row === null) continue;

    const item = row as Record<string, unknown>;
    const boundaryMessageId = item["boundaryMessageId"];

    if (typeof boundaryMessageId !== "string" || boundaryMessageId === "") continue;

    const title = item["title"];
    const anchor = item["anchorMessageId"];

    readings.push({
      boundaryMessageId,
      // The place the marker was set, when the host sends one. The page draws the
      // divider there and falls back to the cut otherwise.
      ...(typeof anchor === "string" && anchor !== "" ? { anchorMessageId: anchor } : {}),
      title: typeof title === "string" ? title : null,
    });
  }

  return { kind: "topic.read.result", conversationId, boundaries: readings };
}

/**
 * Read the topic boundaries of one conversation, re-reading when a turn ends.
 *
 * The turn-end edge is the same one the subagent list uses: the tab-activity
 * view carries `streaming`, folded from the conversation's open turns, so a
 * true-to-false edge is "the turn finished". That is when a marker can have
 * been written, and the only moment a fresh read is worth its request.
 *
 * @param views the store the turn signal is read from
 * @param conversationId the conversation on screen, or `null` before one exists
 * @param agentId the agent that owns it, or `null` before one exists
 * @returns the boundaries, or `undefined` while nothing is known
 */
export function usePanelTopics(
  views: SessionViewsStore | null,
  conversationId: string | null,
  agentId: string | null,
): readonly TopicBoundaryReading[] | undefined {
  const [reading, setReading] = useState<{
    readonly conversationId: string;
    readonly boundaries: readonly TopicBoundaryReading[];
  } | null>(null);

  /** The conversation the last request was asked for. */
  const asked = useRef<string | null>(null);

  const ask = useCallback((conversation: string, agent: string): void => {
    // The same handle every other panel message leaves through. A document
    // without a host simply asks nothing, which is the honest state: there is no
    // engine behind it to answer.
    asked.current = conversation;

    webviewApi()?.postMessage({
      kind: "topic.read",
      conversationId: conversation,
      agentId: agent,
    } satisfies TopicReadRequest);
  }, []);

  useEffect(() => {
    if (conversationId === null || agentId === null) return;

    ask(conversationId, agentId);
  }, [agentId, ask, conversationId]);

  // The turn-end edge, read from the same push the subagent list watches. Read
  // through a subscription rather than a snapshot call so a frame arriving
  // between a render and its effect is not missed.
  const running = useSyncExternalStore(
    views?.subscribe ?? (() => () => undefined),
    () => views?.getSnapshot().tabActivity?.streaming ?? null,
  );

  const wasRunning = useRef<boolean | null>(null);

  useEffect(() => {
    const previous = wasRunning.current;

    wasRunning.current = running;

    if (conversationId === null || agentId === null) return;
    if (running === null) return;
    if (previous === null) return;
    if (previous === running) return;
    if (running) return;

    ask(conversationId, agentId);
  }, [agentId, ask, conversationId, running]);

  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      const answer = readAnswer(event.data);

      if (answer === null) return;
      if (answer.conversationId !== asked.current) return;

      // A refusal leaves the reading unknown rather than empty: no dividers is
      // the honest drawing for "the engine would not say", and it is also what
      // absence draws, so nothing is lost by not keeping a separate state.
      if (answer.error !== undefined) {
        setReading(null);

        return;
      }

      setReading({ conversationId: answer.conversationId, boundaries: answer.boundaries ?? [] });
    };

    globalThis.addEventListener?.("message", onMessage);

    return () => {
      globalThis.removeEventListener?.("message", onMessage);
    };
  }, []);

  // A switch clears the reading for the same reason the store clears the run
  // list: the previous conversation's topics are not this one's, and a divider
  // left in place would name a topic that never happened here.
  if (conversationId === null) return undefined;
  if (reading === null) return undefined;
  if (reading.conversationId !== conversationId) return undefined;

  return reading.boundaries;
}
