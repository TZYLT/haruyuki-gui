/**
 * The session facts a host hands down to every page in its frame.
 *
 * Why this is a second context and not props through `PageHost`
 *   The approval set and the queued count reached pages by being spread into the
 *   page's props at the one place the page is mounted. That works while the set
 *   of facts is small and every one of them arrives by push. It stops working the
 *   moment a fact needs a verb as well as a value -- opening a transcript is a
 *   request, and the panel that shows it is a component the host builds -- because
 *   then the seam is four things (`subagents`, `topicBoundaries`,
 *   `onOpenTranscript`, `transcript`) that must travel together and stay
 *   consistent with each other. Four props that only make sense in pairs is how a
 *   page ends up with a `transcript` and no way to open it.
 *
 * Why a context
 *   The same reason the approval seam is one: the values change while the frame
 *   is mounted, and every page in the tree reads the same ones. Threading them
 *   would couple the layout document to a session reading, which the frame host
 *   deliberately keeps apart.
 *
 * Why `null` means "this tree has no seam" and not "no facts"
 *   A frame mounted in a test, in the gallery, or in a shell that has not wired
 *   these yet has no source at all. That is the same drawing as a shell that has
 *   asked and been told nothing is there -- and a throw would turn the absence of
 *   a seam into a crash in the place that is supposed to degrade quietly. But the
 *   distinction has to stay available for the *fields*: a seam that exists and has
 *   not been answered yet omits the field, exactly as `SessionFacts` requires.
 */

import { createContext, useContext, type ReactElement, type ReactNode } from "react";
import { createElement } from "react";

import type { ApprovalEntity, SubagentEntity } from "@haruyuki/protocol";

import type { SessionFacts } from "../page/session-facts.js";

/** One block boundary, as a page draws a divider from it. */
export interface TopicBoundaryReading {
  readonly boundaryMessageId: string;
  /**
   * Where the marker was placed, before the engine rewound the cut.
   *
   * Optional so a host that only knows the cut keeps working: the page falls back
   * to `boundaryMessageId` then, which is what it always drew.
   */
  readonly anchorMessageId?: string | null;
  readonly title: string | null;
}

/** What a page may read, and the two verbs it may ask for. */
export interface FrameSessionFacts extends SessionFacts {
  /**
   * Where each topic the engine named ends, for this conversation.
   *
   * Absent means the host has not been answered yet -- not "no topics". A page
   * that read absence as empty would simply draw no dividers, which is the same
   * drawing, so the distinction is kept in the type rather than spent on screen.
   */
  readonly topicBoundaries?: readonly TopicBoundaryReading[];
  /**
   * Open one run's read-only transcript.
   *
   * Present only when the host can actually open one. A page that drew a
   * clickable line without a verb behind it would invite a press that does
   * nothing, which is the failure the anchor's own rule already prevents.
   */
  readonly onOpenTranscript?: (subagentId: string) => void;
  /**
   * The transcript panel the host has open, if any.
   *
   * Passed as an element rather than as a selection: the host owns the run list,
   * the fetch and the open/closed state, and a page that reconstructed any of
   * those from an id would be a second answer to all three.
   */
  readonly transcript?: ReactNode;
}

/**
 * Build the facts bag for one render, omitting every field the host has no
 * answer for.
 *
 * A helper rather than four conditional spreads at the call site, because
 * "omit the key" is the load-bearing rule and it is easy to lose one of them:
 * `exactOptionalPropertyTypes` rejects passing `undefined`, but it does not stop
 * a host from writing `subagents: []` as a placeholder, and that is the mistake
 * the rule exists to prevent.
 *
 * @param facts the fields this host actually knows
 * @returns the bag, with unknown fields absent
 */
export function sessionFactsOf(facts: {
  readonly pendingApprovals?: readonly ApprovalEntity[];
  readonly queuedCount?: number;
  readonly subagents?: readonly SubagentEntity[];
  readonly topicBoundaries?: readonly TopicBoundaryReading[];
  readonly onOpenTranscript?: (subagentId: string) => void;
  readonly transcript?: ReactNode;
}): FrameSessionFacts {
  // Each field is spread from a *narrowed* value, not from the input property.
  // Spreading an optional property carries its `undefined` into the result's
  // type, which consumers compiling with `exactOptionalPropertyTypes` reject --
  // and this package's own typecheck does not, because it turns that flag off.
  // The narrowing below is what keeps this file honest for its consumers rather
  // than merely for itself.
  return {
    ...(facts.pendingApprovals === undefined ? {} : { pendingApprovals: facts.pendingApprovals }),
    ...(facts.queuedCount === undefined ? {} : { queuedCount: facts.queuedCount }),
    ...(facts.subagents === undefined ? {} : { subagents: facts.subagents }),
    ...(facts.topicBoundaries === undefined ? {} : { topicBoundaries: facts.topicBoundaries }),
    ...(facts.onOpenTranscript === undefined ? {} : { onOpenTranscript: facts.onOpenTranscript }),
    ...(facts.transcript === undefined ? {} : { transcript: facts.transcript }),
  };
}

const CONTEXT = createContext<FrameSessionFacts | null>(null);

/**
 * Provide the session-facts seam to one frame tree.
 *
 * @param props the seam, and the subtree that reads it
 * @returns the provider element
 */
export function FrameSessionFactsProvider({
  value,
  children,
}: {
  readonly value: FrameSessionFacts;
  readonly children: ReactNode;
}): ReactElement {
  return createElement(CONTEXT.Provider, { value }, children);
}

/**
 * Read the session-facts seam, or `null` when this tree has none.
 *
 * @returns the seam, when this tree was given one
 */
export function useFrameSessionFacts(): FrameSessionFacts | null {
  return useContext(CONTEXT);
}
