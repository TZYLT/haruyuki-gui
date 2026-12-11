/**
 * What the pending-changes section can say, and which of those things the report
 * actually supports.
 *
 * ## What the section is about
 *
 * A conversation holds a frozen context prefix and a live set of declarations.
 * The engine can compare them and answer whether a registered change is waiting
 * to be applied. That answer is a different fact from "how full the window is":
 * it says nothing about tokens, nothing about a limit, and nothing about whether
 * the conversation is healthy.
 *
 * ## Why the answer has more than two arms
 *
 * "Nothing waiting" and "nobody answered" are not the same claim, and neither is
 * "this backend cannot report it". The engine's own report separates three
 * absences that a single boolean would merge:
 *
 * - `hasSnapshot: false` means the conversation has no frozen prefix to compare
 *   against. It is not a clean conversation; there is nothing to compare.
 * - `memoryReachable: false` means the memory half of the comparison could not be
 *   read. It is absent when memory is off for the agent, which is a third state
 *   and not a match.
 * - `dirty` is the uncommitted memory working tree. It is deliberately not part
 *   of `hasPending`, so a section that read it as "something is waiting" would
 *   report a change nobody registered.
 *
 * This module keeps those apart in the state it hands the renderer, and
 * {@link pendingSummaryOf} says what a report supports - including the case where
 * the report does not attribute a waiting change to one half.
 *
 * ## Why the page never asks
 *
 * The page draws no engine call. The host owns the transport, the conversation it
 * is bound to and the fence that decides whether an answer still belongs to the
 * conversation on screen; the page receives the answer. That is the same
 * division every other section of this page follows, and it is why this module
 * has no port, no callback and no request id.
 */

import type { ContextPendingReply, ContextPendingReport } from "../conversation-transport.js";

/**
 * The pending section's state.
 *
 * `hidden` is the first arm and the default a host should choose when it has no
 * route to the report: the entry is then not drawn at all, which is the required
 * treatment instead of a disabled control or a "coming soon" line.
 *
 * The three failure arms are kept apart because the sentences differ: a refusal
 * is the engine answering, `unsupported` is it answering that it cannot serve the
 * read at all, and an unanswered read is nobody answering - a timeout, a dropped
 * frame, a call that threw. Worded as one arm, a timeout would claim something
 * about the engine that nothing measured.
 */
export type ContextPendingState =
  | { readonly status: "hidden" }
  | { readonly status: "loading" }
  | { readonly status: "unanswered"; readonly detail: string }
  | { readonly status: "unsupported"; readonly detail: string }
  | { readonly status: "refused"; readonly detail: string }
  | { readonly status: "report"; readonly report: ContextPendingReport };

/** The state a host without the route supplies; also what an absent injection means. */
export const CONTEXT_PENDING_HIDDEN: ContextPendingState = Object.freeze({ status: "hidden" });

/* ------------------------------------------------------------------------- */
/* Classifying the transport's answer                                        */
/* ------------------------------------------------------------------------- */

/**
 * The section's state for one answer from the host's transport.
 *
 * The transport's three arms are the page's own three failure arms, plus the
 * report; the mapping exists so both shells classify one answer the same way
 * instead of each deciding what `unsupported` means. It sends nothing and asks
 * nothing.
 *
 * @param reply the host's answer
 * @returns the state to draw
 */
export function pendingStateOf(reply: ContextPendingReply): ContextPendingState {
  switch (reply.kind) {
    case "refused":
      return reply.unsupported
        ? { status: "unsupported", detail: reply.reason }
        : { status: "refused", detail: reply.reason };
    case "no-answer":
      return { status: "unanswered", detail: reply.reason };
    case "report":
      return { status: "report", report: reply.report };
  }
}

/* ------------------------------------------------------------------------- */
/* Reading the report honestly                                              */
/* ------------------------------------------------------------------------- */

/** What the report says overall. */
export type PendingHeadline = "no-snapshot" | "waiting" | "clear";

/** What the report says about the memory half. */
export type PendingMemoryVerdict = "unknown" | "off" | "pending" | "clean" | "unattributed";

/** Everything the section may print, decided from one report. */
export interface PendingSummary {
  /** The overall claim, or the absence that makes a claim impossible. */
  readonly headline: PendingHeadline;
  /** Whether the tool declarations differ from the frozen ones. */
  readonly toolsChanged: boolean;
  /** Tool names only in the live set, in the report's order. */
  readonly added: readonly string[];
  /** Tool names only in the frozen set, in the report's order. */
  readonly removed: readonly string[];
  /** What may be said about the memory half. */
  readonly memory: PendingMemoryVerdict;
  /** Whether the memory working tree holds uncommitted changes. */
  readonly dirty: boolean;
}

/**
 * The summary one report supports.
 *
 * ## Why the memory verdict is derived rather than copied
 *
 * The report states whether anything is pending, not which half changed. So:
 *
 * - a report with nothing pending says the memory half has nothing pending too,
 *   because `hasPending` covers the registered change;
 * - a report with something pending *and no tool change* says the waiting change
 *   is in the memory half;
 * - a report with something pending *and a tool change* does not say which half,
 *   so it is `unattributed` rather than a guess in either direction;
 * - a reachable `false` is `unknown`, and an absent `memoryReachable` is `off`:
 *   memory is not part of the report, which is not the same as a match.
 *
 * `dirty` never changes any of the above: it is reported beside them, exactly as
 * the engine states it.
 *
 * @param report the engine's report, as the host narrowed it
 * @returns the summary to draw
 */
export function pendingSummaryOf(report: ContextPendingReport): PendingSummary {
  return {
    headline: !report.hasSnapshot ? "no-snapshot" : report.hasPending ? "waiting" : "clear",
    toolsChanged: report.tools.changed,
    added: report.tools.added,
    removed: report.tools.removed,
    memory: memoryVerdictOf(report),
    dirty: report.dirty,
  };
}

/**
 * What may be said about the memory half of one report.
 *
 * @param report the narrowed report
 * @returns the verdict
 */
function memoryVerdictOf(report: ContextPendingReport): PendingMemoryVerdict {
  if (report.memoryReachable === false) return "unknown";
  if (report.memoryReachable === undefined) return "off";
  if (!report.hasPending) return "clean";
  if (report.tools.changed) return "unattributed";

  return "pending";
}

/* ------------------------------------------------------------------------- */
/* Narrowing a boundary payload                                              */
/* ------------------------------------------------------------------------- */

/** A plain record, or `null`. */
function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** The strings a name list holds, or `null` when it is not a list of them. */
function namesOf(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) return null;
  if (!value.every((entry): entry is string => typeof entry === "string")) return null;

  return value;
}

/**
 * One report off the boundary.
 *
 * Every flag is checked exactly: a report is only a report when the booleans are
 * booleans and both name lists are lists of names. A missing `memoryReachable` is
 * kept absent, because it means memory is not part of this report.
 *
 * @param value the untrusted report
 * @returns the report, or `null` when it is not one this build can reason about
 */
function readReport(value: unknown): ContextPendingReport | null {
  const report = recordOf(value);

  if (report === null) return null;

  const hasSnapshot = report["hasSnapshot"];
  const hasPending = report["hasPending"];
  const dirty = report["dirty"];
  const reachable = report["memoryReachable"];
  const tools = recordOf(report["tools"]);

  if (typeof hasSnapshot !== "boolean" || typeof hasPending !== "boolean") return null;
  if (typeof dirty !== "boolean") return null;
  if (reachable !== undefined && typeof reachable !== "boolean") return null;
  if (tools === null) return null;

  const changed = tools["changed"];
  const added = namesOf(tools["added"]);
  const removed = namesOf(tools["removed"]);

  if (typeof changed !== "boolean" || added === null || removed === null) return null;

  return {
    hasSnapshot,
    hasPending,
    dirty,
    ...(reachable === undefined ? {} : { memoryReachable: reachable }),
    tools: { changed, added, removed },
  };
}

/**
 * Narrow one pending state as it crossed a process boundary.
 *
 * The desktop's bridge and the editor panel hand this state over as JSON, so it
 * arrives untrusted even though this module produced it. A payload this build
 * cannot read is `null` and the caller hides the section.
 *
 * @param value the untrusted state
 * @returns the state, or `null` when it is not one this build can read
 */
export function readPendingState(value: unknown): ContextPendingState | null {
  const state = recordOf(value);

  if (state === null) return null;

  switch (state["status"]) {
    case "hidden":
      return CONTEXT_PENDING_HIDDEN;
    case "loading":
      return { status: "loading" };
    case "unanswered":
    case "unsupported":
    case "refused": {
      const detail = state["detail"];

      return typeof detail === "string" ? { status: state["status"], detail } : null;
    }
    case "report": {
      const report = readReport(state["report"]);

      return report === null ? null : { status: "report", report };
    }
    default:
      return null;
  }
}
