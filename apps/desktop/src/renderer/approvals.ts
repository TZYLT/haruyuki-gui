/**
 * The approvals the desktop window is waiting on.
 *
 * Why the renderer has to ask
 *   The set of requests the engine is holding a turn for is folded by the core
 *   and pushed on `view.pendingApprovals`. The pushed form is the only source:
 *   the entity list is deduplicated and the selector already drops decided and
 *   expired rows, so anything reconstructed here -- from a tool card's status, a
 *   sentence in the transcript, or the device's pending count -- would be a
 *   second answer to "what is waiting" and the two would disagree on the first
 *   decision.
 *
 * Why the subscription is submitted as a frame
 *   The main process already installs the session wiring on its control-frame
 *   hook, so a `session.subscribe` submitted through the ordinary frame channel
 *   is answered with `session.view` frames on the deliver channel. Nothing on
 *   the main side has to change, and this module does not need a channel of its
 *   own: it speaks the one request vocabulary the protocol already defines.
 *
 * Why the answer is not a frame
 *   An answer is not a request for session state, so it does not belong in the
 *   frame channel: the runtime's own approval channel carries it, narrows it and
 *   calls the command layer, and the reply is the command layer's refusal arms.
 *   Sending an envelope from here would put a capability name in the renderer,
 *   which is the one thing the capability rule keeps out of a shell.
 *
 * Why a subscription is re-sent when the agent changes
 *   The selector is scoped by agent, and a window can outlive the agent it first
 *   named. A stale subscription would keep answering for an agent the reader is
 *   no longer looking at, so the previous one is cancelled first.
 */

import { EMPTY_APPROVALS, readPendingApprovals, sameApprovals } from "@haruyuki/ui";
import type { ApprovalAnswer, ApprovalScope, FrameApprovals } from "@haruyuki/ui";
import type { ApprovalEntity } from "@haruyuki/protocol";

import { BRIDGE_CHANNEL_NAMES } from "../shared/bridge.js";

/** The selector this module subscribes to, as the protocol spells it. */
const PENDING_APPROVALS_SELECTOR = "view.pendingApprovals";

/** The three members of the preload surface this module uses. */
export interface ApprovalsBridgeSurface {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** What the store needs; every field is already true before it is built. */
export interface ApprovalsStoreOptions {
  /** The preload's bridge, or `null` when it did not load. */
  readonly bridge: ApprovalsBridgeSurface | null;
  /**
   * The instance id these subscriptions belong to.
   *
   * The core keys its subscription table by instance, so a second id would be a
   * second subscription answering the same selector. It is the window's own
   * name, not any page tab's: the set is one per agent, not one per tab.
   */
  readonly instanceId: string;
  /** Diagnostic sink; codes only. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The store the bridge writes into and the frame reads. */
export interface ApprovalsStore extends FrameApprovals {
  /** Apply one `session.view` payload; anything else is ignored. */
  receive(payload: string): void;
  /** Follow one agent; a different agent replaces the current subscription. */
  watch(agentId: string, conversationId?: string): void;
  /** Release the current subscription. */
  unwatch(): void;
}

/** One `session.view` body, as the core sends it. */
interface SessionViewBody {
  readonly instanceId?: unknown;
  readonly selector?: unknown;
  readonly revision?: unknown;
  readonly value?: unknown;
}

/** A correlation id; the core does not answer a subscription on it. */
let nextRequest = 0;

/** @returns a fresh id for one request frame */
function nextRequestId(): string {
  nextRequest += 1;

  return `approvals-${String(nextRequest)}`;
}

/**
 * Build the frame text for one subscribe/unsubscribe pair.
 *
 * `seq` is zero, as it is for every renderer-originated control frame: numbering
 * what a renderer sends would collide with the numbers the core issues on the
 * same channel.
 *
 * @param type the request type
 * @param instanceId the instance the subscription belongs to
 * @param selector the selector being asked for
 * @param agentId the agent to scope it to, for a subscription
 * @returns the JSON text the main process hands to the wiring
 */
function frameOf(
  type: "session.subscribe" | "session.unsubscribe",
  instanceId: string,
  selector: string,
  agentId: string | null,
  conversationId?: string,
): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: type,
    body: {
      instanceId,
      selector,
      params:
        agentId === null
          ? {}
          : {
              agentId,
              ...(conversationId === undefined ? {} : { conversationId }),
            },
    },
    reqId: nextRequestId(),
  });
}

/**
 * Build the desktop's approvals store.
 *
 * @param options the bridge, the instance id and the log sink
 * @returns the store, ready to be handed to the frame
 */
export function createApprovalsStore(options: ApprovalsStoreOptions): ApprovalsStore {
  const log = options.log ?? ((): void => undefined);

  let held: readonly ApprovalEntity[] = EMPTY_APPROVALS;
  let watched: string | null = null;
  let watchedConversation: string | undefined;
  /** The highest revision applied, so a late frame cannot go back. */
  let seen = -1;

  const listeners = new Set<() => void>();

  /** Publish a new set, but only when it differs. */
  function commit(next: readonly ApprovalEntity[]): void {
    if (sameApprovals(next, held)) return;

    held = next;

    for (const listener of [...listeners]) listener();
  }

  /** Send one request frame, or report that there was nowhere to send it. */
  function submit(frame: string): void {
    if (options.bridge === null) {
      log("APPROVALS_NO_BRIDGE", {});
      return;
    }

    void options.bridge.invoke(BRIDGE_CHANNEL_NAMES.frameSubmit, frame).catch(() => {
      // A frame that could not be submitted leaves the subscription unopened,
      // and the next agent change re-sends it. There is nothing to show the
      // reader: "no approvals" and "the request did not leave" draw the same
      // page, and inventing a notice for the second would cry wolf on a reload.
      log("APPROVALS_SUBMIT_FAILED", {});
    });
  }

  return {
    get(): readonly ApprovalEntity[] {
      return held;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    receive(payload: string): void {
      let parsed: unknown;

      try {
        parsed = JSON.parse(payload);
      } catch {
        return;
      }

      if (typeof parsed !== "object" || parsed === null) return;

      const frame = parsed as Record<string, unknown>;

      if (frame["t"] !== "session.view") return;

      const body = frame["body"];

      if (typeof body !== "object" || body === null) return;

      const view = body as SessionViewBody;

      if (view.selector !== PENDING_APPROVALS_SELECTOR) return;
      if (watchedConversation !== undefined && view.instanceId !== options.instanceId) return;
      if (typeof view.revision !== "number") return;

      // A frame older than one already applied is a reordering, not news: the
      // core numbers its frames, but a withheld push and a later one can arrive
      // out of order, and applying the older value would put a bar back on a
      // request that has since been answered.
      if (view.revision < seen) return;

      seen = view.revision;

      const next = readPendingApprovals(view.value);

      // An unreadable value is a version skew, not an empty set: clearing every
      // bar because of it would hide requests the engine is still holding the
      // turn for.
      if (next === null) {
        log("APPROVALS_UNREADABLE", {});
        return;
      }

      commit(next);
    },

    watch(agentId: string, conversationId?: string): void {
      if (watched === agentId && watchedConversation === conversationId) return;

      if (watched !== null) {
        submit(
          frameOf("session.unsubscribe", options.instanceId, PENDING_APPROVALS_SELECTOR, null),
        );
      }

      watched = agentId;
      watchedConversation = conversationId;

      // A different agent's answers start at the beginning: a revision is only
      // comparable within one subscription, and reusing the old watermark would
      // drop every frame the new one sends until it caught up.
      seen = -1;

      submit(
        frameOf(
          "session.subscribe",
          options.instanceId,
          PENDING_APPROVALS_SELECTOR,
          agentId,
          conversationId,
        ),
      );
    },

    unwatch(): void {
      if (watched === null) return;

      watched = null;
      if (watchedConversation !== undefined) commit(EMPTY_APPROVALS);
      watchedConversation = undefined;
      seen = -1;

      submit(frameOf("session.unsubscribe", options.instanceId, PENDING_APPROVALS_SELECTOR, null));
    },

    answer(answer: ApprovalAnswer, scope: ApprovalScope): void {
      if (options.bridge === null) {
        log("APPROVALS_ANSWER_NO_BRIDGE", {});
        return;
      }

      // The message the runtime's approval channel reads: the answer as the bar
      // stated it, and the pair the request came from. The runtime narrows both
      // again, so a shape this side got wrong is a refusal there rather than a
      // command sent with a guessed scope.
      void options.bridge
        .invoke(BRIDGE_CHANNEL_NAMES.approvalAnswer, {
          answer,
          agentId: scope.agentId,
          conversationId: scope.conversationId,
        })
        .catch(() => {
          log("APPROVALS_ANSWER_FAILED", {});
        });
    },
  };
}
