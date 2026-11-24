/**
 * How many turns the engine is holding for the conversation on screen, and the
 * three rules about reading it.
 *
 * Why the count is a host seam rather than something the page finds
 *   A page cannot ask the engine anything: it has no channel, no store and no
 *   conversation scope. `view.queuedCount` is answered per conversation, and the
 *   conversation on screen is the shell's fact, not the page's -- a page that
 *   counted the blocks it happens to hold, or the frames it happened to see,
 *   would report a figure that could disagree with the engine's. So the shell
 *   reads the pushed answer and hands the number over, and a page that is handed
 *   nothing draws nothing.
 *
 * Why "not known yet" is not zero
 *   Zero is a real answer: nothing is waiting. Before the first `session.view`
 *   answer arrives there is no answer at all, and the two must not draw the same
 *   way -- a line that said "0 waiting" before the engine had spoken would be a
 *   guess presented as a reading. An unknown count therefore travels as `null`
 *   here and is omitted from the page's props, which is the only shape that lets
 *   the page tell "nothing waiting" from "nothing heard yet".
 *
 * Why a second context rather than a field on the approval seam
 *   The two answers come from different selectors, are scoped differently (one
 *   agent's waiting requests, one conversation's queue), change independently,
 *   and are read by different subtrees. Folding them into one store would make
 *   every queued-count change re-render the approval bars and every approval
 *   change re-render the line -- two answers to two questions, sharing a
 *   render for no reason.
 *
 * Nothing here reads a clock, a socket or a host API; every function is pure and
 * every type is structural, so both shells can share them from this file.
 */

import { createContext, createElement, useContext, type ReactElement, type ReactNode } from "react";

/**
 * One count as this layer carries it: a number once the engine has answered,
 * `null` while it has not.
 */
export type QueuedCountReading = number | null;

/** "The engine has not answered about this conversation yet." */
export const QUEUED_COUNT_UNKNOWN: QueuedCountReading = null;

/**
 * The one prop a page that can report a queue accepts.
 *
 * Deliberately not part of `PageProps`: the page contract is what *every* page
 * receives, and a page with no queue to report must not be handed a number it
 * would have to ignore. `ConversationPageProps` narrows it itself, and a host
 * assembles it here, which is what keeps `PageProps` honest for the other pages.
 */
export interface PageQueueCountProps {
  /**
   * How many turns the engine is holding for the conversation on screen.
   *
   * Absent means "not known", never zero: a host that has no answer omits the
   * prop rather than passing a guess. The page's line treats both `0` and an
   * absent prop as nothing waiting, so an omitted prop is the safe default --
   * but only one of the two is a fact about the queue.
   */
  readonly queuedCount?: number;
}

/**
 * What a shell supplies so its page host can build {@link PageQueueCountProps}.
 *
 * The two read methods are stable for the lifetime of the store: the page host
 * subscribes with them through `useSyncExternalStore`, so a method that changed
 * identity on every render would re-subscribe on every render.
 */
export interface FrameQueueCount {
  /** The count right now, or `null` while the engine has not answered. */
  get(): QueuedCountReading;
  /** Called after each change; returns the unsubscribe handle. */
  subscribe(listener: () => void): () => void;
}

/** A subscribe function for a frame host that has no queue count. */
export const NO_QUEUE_COUNT_SUBSCRIPTION = (): (() => void) => () => undefined;

/**
 * Read a `view.queuedCount` value into the number a page draws.
 *
 * The value crossed a process boundary as JSON, so it is narrowed rather than
 * trusted: a core that answers a different shape is a version skew to leave
 * alone, not a reason to throw inside a bridge listener and not a zero. A
 * negative or fractional value is not a queue length either, and reading one as
 * a count would put a number on screen the engine never reported.
 *
 * @param value the frame's `value`
 * @returns the count, or `null` when the value is not one
 */
export function readQueuedCount(value: unknown): QueuedCountReading {
  if (typeof value !== "number") return null;
  if (!Number.isInteger(value) || value < 0) return null;

  return value;
}

/**
 * Whether a pushed count's own params name the conversation a host is showing.
 *
 * The selector restates the params it was asked with, and the count is scoped by
 * conversation, so the params are the answer's own statement of what it is about.
 * A frame that names no conversation is not "somewhere else" -- it is
 * unreadable, and the caller's value check refuses it -- while a frame naming a
 * different one is an answer that belongs to a page the reader is not looking at.
 * Both shells need the same rule here because both receive answers that can
 * overtake a conversation switch, and a second reading of "same conversation" in
 * the second shell is exactly the drift this module exists to prevent.
 *
 * @param params the answer's params, as the frame body carried them
 * @param conversationId the conversation the host is showing, or `null`
 * @returns whether the answer may be applied
 */
export function isQueuedCountOf(
  params: Readonly<Record<string, unknown>> | undefined,
  conversationId: string | null,
): boolean {
  if (params === undefined) return true;

  const named = params["conversationId"];

  // No readable scope on the answer: leave the decision to the value check
  // rather than inventing a mismatch.
  if (typeof named !== "string" || named === "") return true;

  return named === conversationId;
}

const CONTEXT = createContext<FrameQueueCount | null>(null);

/**
 * Provide the queue count to one frame tree.
 *
 * A context rather than props threaded through `AppFrame`: the count changes
 * while the frame is mounted, and every page in the tree reads the same one.
 * Threading it would make the layout document and a count share a render, which
 * is the coupling `badges` and the frame host already avoid.
 *
 * @param props the seam, and the subtree that reads it
 * @returns the provider element
 */
export function FrameQueueCountProvider({
  value,
  children,
}: {
  readonly value: FrameQueueCount;
  readonly children: ReactNode;
}): ReactElement {
  return createElement(CONTEXT.Provider, { value }, children);
}

/**
 * Read the queue-count seam, or `null` when this tree has none.
 *
 * `null` rather than a throw: a frame mounted in a test, in the gallery, or in a
 * shell that has not wired the count yet draws no line, which is the same state
 * as a shell with nothing waiting. A throw would make the absence of the seam a
 * crash in the one place that is supposed to degrade quietly.
 *
 * @returns the seam, when this tree was given one
 */
export function useFrameQueueCount(): FrameQueueCount | null {
  return useContext(CONTEXT);
}
