/**
 * The ordering barrier the reload cases use: a release must have been handled by
 * the child before the case writes the marker the child reads from disk.
 *
 * Why this is a module of its own
 *   The barrier only works if it names the same selector and agent as the
 *   subscription being released, so it owns the selector constant the cases also
 *   build their subscriptions with. Keeping one definition is what makes the
 *   pair match by construction instead of by review: a second copy of the string
 *   in either place would let the barrier watch a selector nothing subscribes to
 *   and still look green.
 *
 * What it deliberately does not own
 *   When a case needs the ordering. The barrier only produces the edge "the
 *   release has happened"; the cases, and their reasons for needing it, stay in
 *   the test file.
 */

import { type RunningCore } from "./entry-harness.js";

/** The internal selector the reload advertisement is read with. */
export const RELOAD_SELECTOR = "view.reloadAvailability";

/**
 * One one-shot select, used as an ordering barrier rather than for its answer.
 *
 * Why a barrier is needed
 *   An unsubscribe travels to the child on the IPC channel; the marker the cases
 *   write to make the engine's sockets close travels on the filesystem. There is
 *   no happens-before between those two, so a release followed immediately by a
 *   marker write says nothing about which the child saw first -- on a slower
 *   host the marker can win, the child then observes a socket loss while the
 *   interest is still live, and the recovery it is supposed to stop legitimately
 *   asks the engine again. That is a race in the case, not a product defect.
 *
 * Why this request supplies the ordering
 *   The child's message loop handles one message to completion, and the wiring
 *   answers a one-shot select synchronously on the same loop: its reply cannot
 *   be produced before an unsubscribe that arrived earlier on the same channel
 *   has been handled and the interest released. Awaiting that reply therefore
 *   orders the release strictly before the marker write.
 *
 * Why the request must name the same binding
 *   The barrier reads the same selector for the same agent as the subscription
 *   being released, and its body is checked for that pair in the answer below.
 *   A select for some other conversation would be answered by a different part
 *   of the store and could return while the release was still queued, which is a
 *   barrier that only looks like one. The selector is the constant above, which
 *   the cases also subscribe with, so the two cannot drift apart; the correlation
 *   id is per release, so an answer left over from an earlier case can never
 *   satisfy it.
 *
 * @param reqId the correlation id the barrier's answer carries
 * @param agentId the agent the released subscription watched
 * @returns the request whose `session.result` is the "release has happened" edge
 */
export function releaseBarrier(reqId: string, agentId: string): Record<string, unknown> {
  return {
    kind: "session.request",
    payload: JSON.stringify({
      v: 1,
      ch: "control",
      seq: 0,
      t: "session.select",
      body: {
        instanceId: `release-barrier-${reqId}`,
        selector: RELOAD_SELECTOR,
        params: { agentId },
      },
      reqId,
    }),
  };
}

/**
 * Wait until an unanswered release has certainly been handled by the child.
 *
 * The wait is satisfied only by a `session.result` carrying the requested
 * correlation id *and* an answer for the same selector and agent, so a reply to
 * any other request cannot release it.
 *
 * @param core the running child
 * @param reqId the barrier's correlation id, distinct per release
 * @param agentId the agent the released subscription watched
 */
export async function awaitRelease(
  core: RunningCore,
  reqId: string,
  agentId: string,
): Promise<void> {
  const from = core.sent.length;

  core.child.send(releaseBarrier(reqId, agentId));

  await core.nextFrameAfter(
    from,
    (frame) => {
      const payload = frame["payload"];

      if (typeof payload !== "string") return false;

      try {
        const parsed = JSON.parse(payload) as {
          t?: unknown;
          reqId?: unknown;
          body?: { selector?: unknown; params?: { agentId?: unknown } };
        };

        if (parsed.t !== "session.result" || parsed.reqId !== reqId) return false;
        if (parsed.body?.selector !== RELOAD_SELECTOR) return false;

        return parsed.body.params?.agentId === agentId;
      } catch {
        return false;
      }
    },
    30_000,
  );
}
