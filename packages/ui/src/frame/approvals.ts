/**
 * The waiting approvals a host can hand a page, and the four rules about them.
 *
 * Why the pair is a host seam rather than something the page finds
 *   A page cannot ask the engine anything: it has no channel, no store and no
 *   conversation scope. The set of requests the engine is holding a turn for is
 *   folded by the core and pushed to whichever shell subscribed to
 *   `view.pendingApprovals`, so only the shell holds it. The page therefore
 *   receives the set and the verb, and draws a bar only when it has both.
 *
 * Why these live in the frame layer rather than in the page
 *   Both shells assemble the same page contract, and both have to answer the
 *   same questions about the same JSON: what is a readable pending request, has
 *   the set actually changed, and which conversation does this answer belong to.
 *   A second answer in the second shell would be the drift this module exists to
 *   prevent, and the third question in particular has a wrong answer that looks
 *   right -- scoping the answer to the conversation the window is showing rather
 *   than the one that asked.
 *
 * Why the set is not per tab
 *   An approval belongs to an agent, not to a tab: two pages showing the same
 *   agent are waiting on the same requests, and a request from a subagent is
 *   answerable from the page that never opened it. So the seam is one set for
 *   the shell's window, not a lookup by instance id, and a page draws what is
 *   waiting rather than what is waiting "for it".
 *
 * Nothing here reads a clock, a socket or a host API; every function is pure and
 * every type is structural, so both shells can share them from this file.
 */

import { createContext, createElement, useContext, type ReactElement, type ReactNode } from "react";
import type { ApprovalEntity } from "@haruyuki/protocol";

import type { ApprovalAnswer } from "../page/message/approval-bar.js";

/**
 * The answer a bar emits, re-exported so a shell has one name for it.
 *
 * The bar's own module owns the shape; this layer is where a shell meets it, and
 * a shell that imported the bar's module directly would be reaching past the
 * frame's surface into a page's internals.
 */
export type { ApprovalAnswer };

/**
 * The two props a page that can answer approvals accepts.
 *
 * Deliberately not part of `PageProps`: the page contract is what *every* page
 * receives, and a page that only renders must not be handed a verb it cannot
 * use. `ConversationPageProps` narrows the pair itself, and a host assembles it
 * here, which is what keeps `PageProps` honest for the other pages.
 */
export interface PageApprovalsProps {
  /**
   * Every request the engine reported, waiting or not.
   *
   * The whole set is handed over on purpose: each entry is checked for
   * `pending` before it becomes a bar, so a decided or expired request draws
   * nothing and the page never has to reason about which filter to trust.
   */
  readonly pendingApprovals?: readonly ApprovalEntity[];
  /** Send the reader's answer back to the engine. */
  readonly onAnswerApproval?: (answer: ApprovalAnswer) => void;
}

/**
 * What a shell supplies so its page host can build {@link PageApprovalsProps}.
 *
 * The two read methods are stable for the lifetime of the store: the page host
 * subscribes with them through `useSyncExternalStore`, so a method that changed
 * identity on every render would re-subscribe on every render.
 */
export interface FrameApprovals {
  /** The set waiting right now; the same reference while nothing has changed. */
  get(): readonly ApprovalEntity[];
  /** Called after each change; returns the unsubscribe handle. */
  subscribe(listener: () => void): () => void;
  /**
   * Send one answer, scoped to the request it answers.
   *
   * The scope is an argument rather than something this side derives from a
   * fresh read: see {@link scopeOfApprovalAnswer}. Never throws, because the
   * caller is a click handler.
   */
  answer(answer: ApprovalAnswer, scope: ApprovalScope): void;
}

/** The empty set, as one frozen array so an idle shell never re-renders. */
export const EMPTY_APPROVALS: readonly ApprovalEntity[] = Object.freeze([]);

/** A subscribe function for a frame host that has no approvals. */
export const NO_APPROVALS_SUBSCRIPTION = (): (() => void) => () => undefined;

/** Where one answer has to be sent: the request's own scope. */
export interface ApprovalScope {
  readonly agentId: string;
  readonly conversationId: string;
}

/**
 * Whether two sets name the same requests, by reference.
 *
 * A fast path, not the whole answer: the reader builds a fresh entity per row, so
 * two frames carrying the same requests are two different arrays of different
 * objects here. Two sets that came from one read are identical, which is the case
 * this catches -- a store asked twice for the same snapshot must not wake its
 * listeners twice.
 *
 * Comparing *lengths* alone would be wrong in the other direction: a decision on
 * one request and an arrival of another leave the length unchanged, and a store
 * that treated that as "no change" would keep drawing a bar for a request the
 * engine has already answered. So a caller that wants to know whether a frame is
 * news has to compare the request ids, and both stores do it by taking every
 * readable frame as news: the core already withholds a frame whose value has not
 * moved, so a frame that arrives at all is one the engine decided to send.
 *
 * @param left one set
 * @param right another
 * @returns whether the two are the same array of the same rows
 */
export function sameApprovals(
  left: readonly ApprovalEntity[],
  right: readonly ApprovalEntity[],
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;

  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }

  return true;
}

/**
 * The scope the answered request belongs to.
 *
 * Read off the entity, never off the window: the entity carries the agent and
 * conversation that asked, and a request from a subagent is still answerable.
 * Answering with "whatever this window is showing" would send this reader's
 * decision to a different agent, which is the one failure a bar must never have.
 *
 * `drawn` is the set the press was drawn from rather than the set as it is now.
 * The two can differ -- another window can decide the request between this one's
 * last frame and the click -- and the request was still ours when the bar was
 * drawn, so its scope is still known. The engine decides whether a late answer
 * is refused, and it has a code for saying so; a lookup that consulted only the
 * freshest set would turn that refusal into a silent drop here.
 *
 * @param answer the answer the reader gave
 * @param drawn the set the bar that produced it was rendered from
 * @returns the scope, or `null` when that set does not hold the request
 */
export function scopeOfApprovalAnswer(
  answer: ApprovalAnswer,
  drawn: readonly ApprovalEntity[],
): ApprovalScope | null {
  const found = drawn.find((approval) => approval.requestId === answer.requestId);

  if (found === undefined) return null;

  return { agentId: found.agentId, conversationId: found.conversationId };
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns it when it is a non-empty string */
function readText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * Read one engine suggestion, or `null` when it cannot be answered with.
 *
 * An offer without a usable id is not an offer: rendering it would draw a button
 * whose press has nothing to send, and the reader would take the resulting
 * silence for a decision that was made.
 *
 * @param raw one entry of `suggestions`
 * @returns the suggestion, or `null`
 */
function readSuggestion(raw: unknown): { id: string; text: string } | null {
  if (!isRecord(raw)) return null;

  const id = readText(raw["id"]);
  const text = readText(raw["text"]);

  if (id === null || text === null) return null;

  return { id, text };
}

/**
 * Read one approval entity out of untrusted JSON.
 *
 * The value arrived as a frame body, so this side cannot tell a version skew
 * from a bug and must not throw inside a listener. Two fields decide whether the
 * row may be drawn at all:
 *
 * - **the state.** `pending` is the only drawable state, and an unreadable state
 *   is not `pending`: a bar for a request the engine may already have decided
 *   offers an answer that will be refused, which reads as a broken button. That
 *   row is dropped.
 * - **the ids.** A request with no id cannot be answered or scoped, so it is
 *   dropped as well.
 *
 * Every other field degrades instead of dropping the row, because hiding a
 * waiting request is worse than drawing it plainly: an unreadable `input`
 * becomes an empty one, an unreadable call id becomes "unnamed", and a stamp
 * that is not a number becomes zero.
 *
 * @param raw one entry of the pushed array
 * @returns the entity, or `null` when the row cannot be drawn
 */
function readApproval(raw: unknown): ApprovalEntity | null {
  if (!isRecord(raw)) return null;

  const requestId = readText(raw["requestId"]);
  const agentId = readText(raw["agentId"]);
  const conversationId = readText(raw["conversationId"]);
  const state = raw["state"];

  if (requestId === null || agentId === null || conversationId === null) return null;
  if (state !== "pending") return null;

  const toolName = readText(raw["toolName"]) ?? "";
  const toolCallId = readText(raw["toolCallId"]);
  const blockedPath = readText(raw["blockedPath"]);
  const requestedAt = raw["requestedAt"];
  const suggestions = raw["suggestions"];
  const input = raw["input"];

  const offers = Array.isArray(suggestions)
    ? suggestions.map(readSuggestion).filter((offer) => offer !== null)
    : [];

  return {
    requestId,
    agentId,
    conversationId,
    toolName,
    input: isRecord(input) ? input : {},
    toolCallId,
    suggestions: Object.freeze(offers),
    blockedPath,
    state,
    // Keep "the arrival stated no time" as `null`: defaulting to 0 would date
    // the request to 1970 and make an unknown stamp look like the oldest one.
    requestedAt:
      typeof requestedAt === "number" && Number.isFinite(requestedAt) ? requestedAt : null,
  };
}

/**
 * Read a `view.pendingApprovals` value into the set a page draws.
 *
 * `null` means "this frame is not one I can read", which the caller treats as no
 * news rather than as an empty set: a value of the wrong shape is a skew, and
 * clearing every bar because of it would hide requests the engine is still
 * holding the turn for.
 *
 * @param value the frame's `value`
 * @returns the frozen set, or `null` when the value is not one
 */
export function readPendingApprovals(value: unknown): readonly ApprovalEntity[] | null {
  if (!Array.isArray(value)) return null;

  const held: ApprovalEntity[] = [];

  for (const raw of value) {
    const approval = readApproval(raw);

    if (approval !== null) held.push(approval);
  }

  return Object.freeze(held);
}

const CONTEXT = createContext<FrameApprovals | null>(null);

/**
 * Provide the approval seam to one frame tree.
 *
 * A context rather than props threaded through `AppFrame`: the set changes while
 * the frame is mounted, and every page in the tree reads the same one. Threading
 * it would make the layout document and the approval set share a render, which is
 * the coupling `badges` and the frame host already avoid.
 *
 * @param props the seam, and the subtree that reads it
 * @returns the provider element
 */
export function FrameApprovalsProvider({
  value,
  children,
}: {
  readonly value: FrameApprovals;
  readonly children: ReactNode;
}): ReactElement {
  return createElement(CONTEXT.Provider, { value }, children);
}

/**
 * Read the approval seam, or `null` when this tree has none.
 *
 * `null` rather than a throw: a frame mounted in a test, in the gallery, or in a
 * shell that has not wired approvals yet draws no bar, which is the same state as
 * a shell with nothing waiting. A throw would make the absence of the seam a
 * crash in the one place that is supposed to degrade quietly.
 *
 * @returns the seam, when this tree was given one
 */
export function useFrameApprovals(): FrameApprovals | null {
  return useContext(CONTEXT);
}
