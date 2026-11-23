/**
 * The panel's session views: the state the core pushes at the page.
 *
 * Why the page subscribes at all
 *   Badges, streaming and pending approvals are folded from every engine change,
 *   not from the conversation the page happens to be drawing. The page cannot
 *   derive them: a turn that finished in another tab changes this tab's badge,
 *   and no `content.update` frame will ever say so.
 *
 * Why the store invents no state of its own
 *   One subscription per instance, and the last answer per selector. The core
 *   owns the fold, replaces a re-subscribed instance itself, and withholds an
 *   answer too large for the control channel -- so this side only ever reads what
 *   arrived. A page that reconstructed a value would be a second fold.
 *
 * Why the view is read through `useSyncExternalStore`
 *   A frame arrives between a render and its effect. React state set from a
 *   listener loses that update, which is the same failure the live feed exists to
 *   avoid; an external store is read at the point of the render.
 */

import { EMPTY_APPROVALS, readPendingApprovals, sameApprovals } from "@haruyuki/ui";
import type { ApprovalEntity } from "@haruyuki/protocol";

import { SESSION_REQUEST_TYPES, postSessionRequest } from "./session-requests.js";

/** One `session.view` body, as the core sends it. */
interface SessionViewBody {
  readonly instanceId: string;
  readonly selector: string;
  readonly revision: number;
  readonly epoch: number;
  readonly value: unknown;
}

/** What a page reads. */
export interface SessionViewsSnapshot {
  /** The last tab activity the core reported: streaming, approvals, unread. */
  readonly tabActivity: TabActivity | null;
  /**
   * The requests the engine is holding a turn for.
   *
   * A different selector from the tab's figures and a different scope: approvals
   * are bucketed by agent, so this is one agent's waiting set rather than one
   * conversation's count. Both are pushed to this panel because both are folded
   * from every engine change; the page cannot derive either of them.
   */
  readonly pendingApprovals: readonly ApprovalEntity[];
}

/** The tab's own figures, as `view.tabActivity` answers them. */
export interface TabActivity {
  readonly streaming: boolean;
  readonly approvals: number;
  readonly unread: number;
}

/** The store the bridge writes into and the page reads. */
export interface SessionViewsStore {
  getSnapshot(): SessionViewsSnapshot;
  subscribe(listener: () => void): () => void;
  /** Decode and apply one `session.view` payload; anything else is ignored. */
  receive(payload: string): void;
  /** Subscribe this instance, and re-subscribe it when its activity changes. */
  watch(instanceId: string, conversationId: string, active: boolean): void;
  /**
   * Subscribe the agent whose waiting approvals this panel draws.
   *
   * A separate instance id from the tab's figures, because the core keeps one
   * subscription per instance: asking for a second selector on the same instance
   * would replace the first, and the panel would lose one of the two answers it
   * asked for. The caller therefore passes an id of its own here, and the two
   * subscriptions live side by side.
   */
  watchApprovals(instanceId: string, agentId: string): void;
  /** Release the approval subscription, by the id it was opened with. */
  unwatchApprovals(instanceId: string): void;
  /** Release this instance's subscription. */
  unwatch(instanceId: string): void;
  /** Ask a one-shot question; the answer arrives as its own frame. */
  select(instanceId: string, selector: string, params: Record<string, unknown>): void;
}

/** The empty snapshot; a module constant so an idle panel never re-renders. */
const EMPTY: SessionViewsSnapshot = Object.freeze({
  tabActivity: null,
  pendingApprovals: EMPTY_APPROVALS,
});

/**
 * Read the tab activity out of one view body, or `null` when it is not one.
 *
 * The value crossed a process boundary as JSON, so it is narrowed rather than
 * trusted: a core that folds a different shape is a version skew to leave alone,
 * not a reason to throw inside a bridge listener.
 *
 * @param body the frame body
 * @returns the figures, when the body carries them
 */
function readTabActivity(body: SessionViewBody): TabActivity | null {
  if (body.selector !== "view.tabActivity") return null;

  const value = body.value;

  if (typeof value !== "object" || value === null) return null;

  const record = value as Record<string, unknown>;
  const streaming = record["streaming"];
  const approvals = record["approvals"];
  const unread = record["unread"];

  if (typeof streaming !== "boolean") return null;
  if (typeof approvals !== "number" || !Number.isFinite(approvals)) return null;
  if (typeof unread !== "number" || !Number.isFinite(unread)) return null;

  return { streaming, approvals, unread };
}

/** The highest revision applied per selector, so a late frame cannot go back. */
type Revisions = Map<string, number>;

/** The selector this store draws bars from, as the protocol spells it. */
const PENDING_APPROVALS_SELECTOR = "view.pendingApprovals";

/**
 * Build the panel's session views.
 *
 * @param newRequestId supplies correlation ids; injected so a test can count them
 * @returns the store the panel's composition root owns
 */
export function createSessionViews(
  newRequestId: () => string = (() => {
    let next = 0;

    return () => {
      next += 1;

      return `panel-${String(next)}`;
    };
  })(),
): SessionViewsStore {
  let snapshot: SessionViewsSnapshot = EMPTY;
  const listeners = new Set<() => void>();
  const revisions: Revisions = new Map();
  /** The instance currently subscribed, so a re-watch replaces itself. */
  let watched: string | null = null;
  /** The instance subscribed to the agent's approvals; a separate id. */
  let watchedApprovals: string | null = null;

  /** Publish a new snapshot, but only when it differs. */
  function commit(next: SessionViewsSnapshot): void {
    if (next === snapshot) return;

    // Both fields are compared: two selectors commit independently, so a change
    // to either one is news and a repeat of either one is not. Checking only the
    // tab's figures would swallow every approval frame, and checking only the
    // approvals would make the badge stop moving.
    if (
      next.tabActivity === snapshot.tabActivity &&
      sameApprovals(next.pendingApprovals, snapshot.pendingApprovals)
    ) {
      return;
    }

    snapshot = next;

    for (const listener of [...listeners]) listener();
  }

  return {
    getSnapshot(): SessionViewsSnapshot {
      return snapshot;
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

      if (typeof view.selector !== "string") return;
      if (typeof view.revision !== "number") return;

      // A frame older than one already applied is a reordering, not news. The
      // core numbers its frames, but a withheld push and a later one can arrive
      // out of order across a rebuild, and applying the older value would show
      // a badge that has already moved on.
      const seen = revisions.get(view.selector) ?? -1;

      if (view.revision < seen) return;

      revisions.set(view.selector, view.revision);

      const tabActivity = readTabActivity(view);

      if (tabActivity !== null) {
        commit({ ...snapshot, tabActivity });

        return;
      }

      const pendingApprovals = readPendingApprovals(view.value);

      // An unreadable value is a skew, not an empty set: clearing every bar
      // because of it would hide requests the engine is still holding the turn
      // for. Only the selector this store knows is read at all, so a value that
      // is an array is already this selector's -- `readPendingApprovals` still
      // answers `null` for anything else.
      if (view.selector !== PENDING_APPROVALS_SELECTOR || pendingApprovals === null) return;

      commit({ ...snapshot, pendingApprovals });
    },

    watch(instanceId: string, conversationId: string, active: boolean): void {
      watched = instanceId;

      postSessionRequest("session.subscribe", {
        instanceId,
        selector: "view.tabActivity",
        params: { instanceId, conversationId },
        active,
        reqId: newRequestId(),
      });
    },

    watchApprovals(instanceId: string, agentId: string): void {
      watchedApprovals = instanceId;

      postSessionRequest("session.subscribe", {
        instanceId,
        selector: PENDING_APPROVALS_SELECTOR,
        params: { agentId },
        active: true,
        reqId: newRequestId(),
      });
    },

    unwatch(instanceId: string): void {
      if (watched === instanceId) watched = null;

      postSessionRequest("session.unsubscribe", {
        instanceId,
        selector: "view.tabActivity",
        reqId: newRequestId(),
      });
    },

    unwatchApprovals(instanceId: string): void {
      if (watchedApprovals === instanceId) watchedApprovals = null;

      postSessionRequest("session.unsubscribe", {
        instanceId,
        selector: PENDING_APPROVALS_SELECTOR,
        reqId: newRequestId(),
      });
    },

    select(instanceId: string, selector: string, params: Record<string, unknown>): void {
      postSessionRequest("session.select", {
        instanceId,
        selector,
        params,
        reqId: newRequestId(),
      });
    },
  };
}

/** The three request types, re-exported so a page does not import two modules. */
export { SESSION_REQUEST_TYPES };
