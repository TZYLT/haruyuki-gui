/**
 * The live approval set a view draws: the rows still waiting on a decision.
 *
 * The snapshot buckets approvals by agent and puts the waiting rows before the
 * finished ones, each half in the order the requests first appeared. Filtering
 * the bucket therefore keeps that first-appearance order, which is the same
 * order `ApprovalTable.pending()` documents and the order a page draws: the
 * request somebody has been waiting on longest is at the top. Sorting here - by
 * requestedAt or by id - would be a second ordering rule for one list, and it
 * would reorder rows whose stamps tie.
 *
 * Why this exists rather than reusing `entity.approvals`: that row returns every
 * approval the store holds, history included, and a pushed frame that measures
 * over the channel's ceiling is dropped rather than truncated. A page watching
 * that row would lose a live approval silently as soon as its history grew past
 * the ceiling. This view carries only the live set, so the thing waiting for an
 * answer is the thing in the frame.
 *
 * Delegated runs are included on purpose: a subagent started by this agent can
 * ask for approval too, and its request waits on the same person.
 */

import type { ApprovalEntity, SessionSnapshot } from "@haruyuki/protocol";

/**
 * The approvals still waiting on a decision, for one agent.
 *
 * @param agentId the agent whose bucket to read
 * @param snapshot the snapshot holding the buckets
 * @param conversationId narrow the answer to one conversation, or `null` for all
 * @returns the waiting rows, first appearance first; empty when nothing waits
 */
export function pendingApprovalsOf(
  agentId: string,
  snapshot: SessionSnapshot,
  conversationId: string | null,
): readonly ApprovalEntity[] {
  const pending: ApprovalEntity[] = [];
  const own = snapshot.approvals.get(agentId) ?? [];

  for (const row of own) {
    if (
      row.state === "pending" &&
      (conversationId === null || row.conversationId === conversationId)
    ) {
      pending.push(row);
    }
  }

  if (conversationId !== null) {
    const delegated = new Set(
      (snapshot.subagents.get(conversationId) ?? [])
        .filter((run) => run.parentAgentId === agentId)
        .map((run) => run.conversationId),
    );
    delegated.delete(conversationId);
    delegated.delete(null);

    if (delegated.size > 0) {
      for (const rows of snapshot.approvals.values()) {
        for (const row of rows) {
          if (row.state === "pending" && delegated.has(row.conversationId)) pending.push(row);
        }
      }
    }
  }

  return Object.freeze(pending);
}
