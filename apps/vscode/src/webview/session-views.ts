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

import {
  EMPTY_APPROVALS,
  isQueuedCountOf,
  readPendingApprovals,
  readQueuedCount,
  sameApprovals,
} from "@haruyuki/ui";
import type { ApprovalEntity, SubagentEntity } from "@haruyuki/protocol";
import type { ContextReading, QueuedCountReading } from "@haruyuki/ui";

import {
  CONTEXT_LOADING,
  CONTEXT_UNAVAILABLE,
  CONTEXT_VIEW_SELECTOR,
  isContextAnswerOf,
  readContextReading,
} from "./context-reading.js";
import {
  SESSION_REQUEST_TYPES,
  postSessionRequest,
  type SessionRequest,
  type SessionRequestType,
} from "./session-requests.js";

/** One `session.view` body, as the core sends it. */
interface SessionViewBody {
  readonly instanceId: string;
  readonly selector: string;
  /** The params the answer was asked with; a scoped selector restates its scope. */
  readonly params?: Readonly<Record<string, unknown>>;
  readonly revision: number;
  readonly epoch: number;
  /** The selector's value; absent when the run failed. */
  readonly value?: unknown;
  /** A failure code, carried by a run that produced no value. */
  readonly code?: unknown;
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
  /**
   * How many turns the engine is holding for the conversation on screen.
   *
   * `null` until a `view.queuedCount` answer arrives, and `null` again the
   * moment the panel switches conversation: an unknown count is not a zero, so
   * the line it feeds draws nothing rather than claiming an empty queue nobody
   * reported. A third selector, and a third scope -- this one is the
   * conversation's, not the agent's.
   */
  readonly queuedCount: QueuedCountReading;
  /**
   * The subagent runs the engine attached to the conversation on screen.
   *
   * Read by a one-shot `session.select`, not by a subscription, and the
   * difference is the whole shape of this field. `entity.subagents` is one of the
   * selectors the core's wiring refuses to push -- its answer grows with how much
   * the engine has written rather than with how much of it is on screen, so the
   * core answers it only when asked (see the core session wiring's on-demand
   * set). A subscription to it is recorded and then never sends a frame, which is
   * why mirroring the queued-count subscription here would have produced a panel
   * that asked and was never told anything.
   *
   * `null` until an answer arrives, and `null` again the moment the panel switches
   * conversation: an unknown list is not an empty one, so the page is handed no
   * `subagents` key rather than a `[]` that would claim nothing was delegated. An
   * answer that is not a list is left unread for the same reason -- a version skew
   * must not be drawn as "no runs".
   */
  readonly subagents: readonly SubagentEntity[] | null;
  /**
   * The context pressure of the conversation on screen, for the agent showing it.
   *
   * Scoped by the pair rather than the id: every agent calls its primary
   * conversation `default`, so the id alone does not say whose reading an answer
   * carries, and an answer naming another owner is dropped.
   *
   * A reading rather than a nullable view, because the page tells five states
   * apart and this store can too: `loading` until the first answer arrives,
   * `empty` when the engine answered that the conversation has reported nothing,
   * `unavailable` when the answer cannot be read or this panel has no conversation
   * to ask about, `error` when the core named a failure code, and `ready` when a
   * view arrived. A store that started empty would hand the page a sentence about
   * an engine that had not spoken.
   *
   * Cleared to `unavailable` the moment the panel has no conversation to report
   * on, and to `loading` the moment it switches to another: the previous
   * conversation's figures are not this one's, and a wrong number looks exactly
   * like a right one.
   */
  readonly context: ContextReading;
  /**
   * What the agent on screen says it offers as the reload action.
   *
   * `null` means no answer for the binding on screen: before the identity is
   * known, after the panel switched, or after a connection boundary withdrew the
   * last one. That is not the same as `unknown` inside the reading, which is an
   * answer the core gave about a binding whose runtime has not reported yet --
   * both leave the action closed, and the difference is what this store can say
   * about which question was answered.
   */
  readonly reload: ReloadReading | null;
}

/** The reload advertisement for the agent this panel shows. */
export interface ReloadReading {
  /** The three-word answer; `unknown` until the runtime advertises. */
  readonly availability: "unknown" | "supported" | "unsupported";
  /** The agent this answer is about. */
  readonly agentId: string;
  /** The connection generation the answer was read in. */
  readonly epoch: number;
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
  /**
   * Subscribe this instance, and re-subscribe it when its activity changes.
   *
   * The agent travels with the conversation because every agent calls its
   * primary conversation `default`: a subscription that named only the
   * conversation would mark another agent's conversation watched, and the core
   * would empty that agent's badge.
   */
  watch(instanceId: string, agentId: string, conversationId: string, active: boolean): void;
  /** Subscribe the agent whose waiting approvals this panel draws.
   *
   * A separate instance id from the tab's figures, because the core keeps one
   * subscription per instance: asking for a second selector on the same instance
   * would replace the first, and the panel would lose one of the two answers it
   * asked for. The caller therefore passes an id of its own here, and the two
   * subscriptions live side by side.
   */
  watchApprovals(instanceId: string, agentId: string, conversationId?: string): void;
  /** Release the approval subscription, by the id it was opened with. */
  unwatchApprovals(instanceId: string): void;
  /**
   * Follow one agent's reload advertisement.
   *
   * The subscription is the panel saying which runtime it is showing, so the
   * child opens that agent's connection on it. Re-watching the same pair is a
   * no-op; watching a different agent replaces the subscription and drops the
   * previous answer, which was about another runtime.
   *
   * @param instanceId this panel's subscription instance
   * @param agentId the agent whose runtime is on screen
   */
  watchReload(instanceId: string, agentId: string): void;
  /** Release the reload subscription, by the id it was opened with. */
  unwatchReload(instanceId: string): void;
  /**
   * Subscribe the conversation whose queued turns this panel reports.
   *
   * A third instance id for the same reason the approvals one has its own: one
   * instance is one subscription. Changing the conversation replaces the
   * subscription and drops the count back to unknown until the new answer
   * arrives, so the previous conversation's figure is never carried forward.
   */
  watchQueueCount(instanceId: string, conversationId: string): void;
  /** Release the queue-count subscription, by the id it was opened with. */
  unwatchQueueCount(instanceId: string): void;
  /**
   * Subscribe the context pressure of the conversation on screen, for the agent
   * that shows it.
   *
   * Its own instance id again, for the same reason the approvals and queue ones
   * have theirs. Every agent calls its primary conversation `default`, so the id
   * alone does not say whose reading an answer carries: the agent travels with
   * it, and an answer that names another owner is dropped. A caller that names no
   * agent keeps the id-only request it had before the pair existed.
   *
   * A different pair replaces the subscription and clears the reading back to
   * `loading`, then asks: the figures on screen belong to the pair the reader just
   * left, and carrying them over would make an old reading look like a fresh one.
   * The connection epoch is compared as well as the revision, so a frame from a
   * connection this panel has left never becomes the reading on screen.
   */
  watchContext(instanceId: string, conversationId: string, agentId?: string): void;
  /** Release the context subscription and forget its reading, by instance id. */
  unwatchContext(instanceId: string): void;
  /** Ask for the reading again, after a failed run. A no-op when unwatched. */
  retryContext(instanceId: string): void;
  /** Release this instance's subscription. */
  unwatch(instanceId: string): void;
  /** Ask a one-shot question; the answer arrives as its own frame. */
  select(instanceId: string, selector: string, params: Record<string, unknown>): void;
  /**
   * Read the subagent runs of one conversation, once.
   *
   * A pull rather than a subscription, and the reason is a property of the
   * engine's wiring rather than a preference here: `entity.subagents` is one of
   * the selectors the core answers only on demand, because its value grows with
   * how much the engine has written instead of with how much of it is on screen.
   * A `session.subscribe` naming it is recorded by the core and then never sends
   * a frame -- see the core session wiring's on-demand set and the early return
   * in its view emitter. Mirroring the queued-count subscription here would
   * therefore have produced a panel that asked, believed it was subscribed, and
   * was never told anything at all.
   *
   * The consequence is that nothing corrects this reading on its own. The caller
   * re-reads after a turn finishes, which is when a run can appear or change.
   */
  readSubagents(instanceId: string, conversationId: string): void;
}

/** The empty snapshot; a module constant so an idle panel never re-renders. */
const EMPTY: SessionViewsSnapshot = Object.freeze({
  tabActivity: null,
  pendingApprovals: EMPTY_APPROVALS,
  queuedCount: null,
  subagents: null,
  context: CONTEXT_UNAVAILABLE,
  reload: null,
});

/** The selector the reload advertisement is read with, as the protocol spells it. */
const RELOAD_SELECTOR = "view.reloadAvailability";

/** The selector the subagent runs are read with, as the protocol spells it. */
const SUBAGENTS_SELECTOR = "entity.subagents";

/**
 * Read one `entity.subagents` answer into the list a page draws, or `null`.
 *
 * A `null` return is "not understood", never "nothing was delegated". The two
 * facts are drawn differently: the first leaves the page with no `subagents` key
 * at all, while the second would claim on screen that the engine delegated
 * nothing -- a claim this side is in no position to make about an answer it could
 * not read. The same distinction the queued count draws between an unreadable
 * value and a real zero.
 *
 * @param value the one-shot answer's `value`
 * @returns the runs, when the value is a list of them
 */
function readSubagentList(value: unknown): readonly SubagentEntity[] | null {
  if (!Array.isArray(value)) return null;

  const runs: SubagentEntity[] = [];

  for (const row of value) {
    if (typeof row !== "object" || row === null) return null;

    const record = row as Record<string, unknown>;
    const subagentId = record["subagentId"];
    const status = record["status"];

    // The two fields the anchor cannot draw a line without. The rest are carried
    // as they arrived: the transcript needs the run's own `conversationId`, and
    // the entity's `type` and `description` are what the list is for, so this
    // reader narrows the shape it must understand and leaves the payload intact.
    if (typeof subagentId !== "string" || subagentId === "") return null;
    if (status !== "pending" && status !== "running") {
      if (status !== "completed" && status !== "error") return null;
    }

    runs.push(row);
  }

  return runs;
}

/**
 * Read a `session.result` body as one answered select, or `null`.
 *
 * The answer is a control frame the bridge routed like any other, so it crosses
 * the boundary as JSON text. Only the answered arm carries a value; the refusal
 * arm names a code and no value, and it is deliberately not an empty answer --
 * an engine that refused to list the runs did not report that there are none.
 *
 * @param value the frame's `body`
 * @returns the correlation id and the value, when the body is an answered select
 */
function readSelectAnswer(value: unknown): {
  readonly reqId: string;
  readonly selector: string;
  readonly value: unknown;
} | null {
  if (typeof value !== "object" || value === null) return null;

  const record = value as Record<string, unknown>;

  if (record["t"] !== "session.result") return null;

  const reqId = record["reqId"];

  if (typeof reqId !== "string" || reqId === "") return null;

  const body = record["body"];

  if (typeof body !== "object" || body === null) return null;

  const answer = body as Record<string, unknown>;

  if (answer["ok"] !== true) return null;

  const selector = answer["selector"];

  if (typeof selector !== "string") return null;

  return { reqId, selector, value: answer["value"] };
}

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

/** The selector this store reads the queued-turn count from. */
const QUEUED_COUNT_SELECTOR = "view.queuedCount";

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
  namespace?: string,
): SessionViewsStore {
  const scoped = (id: string): string => (namespace === undefined ? id : `${namespace}:${id}`);

  function post(type: SessionRequestType, request: SessionRequest): boolean {
    const instanceId = scoped(request.instanceId);
    const params = request.params;

    return postSessionRequest(type, {
      ...request,
      instanceId,
      reqId: scoped(request.reqId),
      ...(params?.["instanceId"] === undefined ? {} : { params: { ...params, instanceId } }),
    });
  }
  let snapshot: SessionViewsSnapshot = EMPTY;
  const listeners = new Set<() => void>();
  const revisions: Revisions = new Map();
  /** The instance currently subscribed, so a re-watch replaces itself. */
  let watched: string | null = null;
  /** The instance subscribed to the agent's approvals; a separate id. */
  let watchedApprovals: string | null = null;
  /** The instance subscribed to the conversation's queue; a third id. */
  let watchedQueue: string | null = null;
  /** The instance subscribed to the conversation's context pressure. */
  let watchedContext: string | null = null;
  /** The reload subscription this panel holds, if any. */
  let watchedReload: { readonly instanceId: string; readonly agentId: string } | null = null;
  /** The conversation whose queue this panel reports, or `null` for none. */
  let shownConversation: string | null = null;
  /**
   * The conversation whose context reading this panel holds, or `null` for none.
   *
   * Kept apart from `shownConversation`: the context boundary and the queue
   * boundary are mounted independently, so one of them naming a conversation is
   * no statement about the other's subscription.
   */
  let shownContext: string | null = null;
  /**
   * The agent the context reading is scoped to, or `null` when the subscription
   * names none.
   *
   * Every agent calls its primary conversation `default`, so the conversation id
   * alone does not say whose reading an answer carries. A subscription that names
   * an agent requires the answer to restate it.
   */
  let shownContextAgent: string | null = null;
  /**
   * The highest revision applied for the context reading, within one connection.
   *
   * Kept apart from the per-selector table because the context branch also tracks
   * the connection epoch: a revision only compares within one connection, and a
   * reconnect reopens the floor.
   */
  let contextSeen = -1;
  /** The connection generation the newest applied context answer was read in. */
  let contextEpoch = -1;
  /**
   * One-shot reads this panel is waiting on, by the id it minted.
   *
   * A map rather than a slot because two reads can be in flight -- a subagent
   * list and a topic index are asked about the same conversation independently --
   * and a slot would let the second request overwrite the first's entry, so the
   * first answer would be dropped as unknown.
   *
   * The conversation is recorded with the request rather than read from
   * `shownConversation` at answer time: the panel can leave a conversation while
   * an answer is in flight, and comparing against the current value would then
   * attribute the old answer to the new conversation.
   */
  const pendingReads = new Map<string, { readonly conversationId: string }>();
  /**
   * The conversation the current run list belongs to, or `null` for none.
   *
   * Kept separate from `shownConversation`, which only the queued-count
   * subscription sets: the run list is read by its own host, and gating it on a
   * subscription another host owns would make this reading silently depend on
   * that host being mounted. A select's answer is compared against the read that
   * asked for it instead.
   */
  let readConversation: string | null = null;

  /**
   * Apply one answered one-shot read, if this panel is still waiting on it.
   *
   * An answer whose id this side never minted is not news: it belongs to a
   * previous document, or to a request that has already been dropped. An answer
   * for a conversation the panel has since left is dropped for the reason the
   * queued-count push is: the run list of the conversation the reader can no
   * longer see must not be drawn as the one they are looking at, and a wrong list
   * looks exactly like a right one.
   *
   * @param answer the correlated answer, already narrowed
   */
  function applySelect(answer: {
    readonly reqId: string;
    readonly selector: string;
    readonly value: unknown;
  }): void {
    const asked = pendingReads.get(answer.reqId);

    if (asked === undefined) return;

    pendingReads.delete(answer.reqId);

    // Compared against the read that asked, not against the queue host's
    // conversation: this reading is taken by its own host, and it must not
    // depend on another host being mounted. A read taken before a switch is
    // dropped because the panel has since moved on; the switch itself clears
    // the list and the pending reads.
    if (asked.conversationId !== readConversation) return;

    if (answer.selector !== SUBAGENTS_SELECTOR) return;

    const subagents = readSubagentList(answer.value);

    // An answer this side could not read is a skew, not an empty list. Leaving
    // the previous reading in place would be the lesser evil only if it were
    // still about this conversation; it was cleared when the conversation
    // changed, so the page simply keeps drawing nothing.
    if (subagents === null) return;

    commit({ ...snapshot, subagents });
  }

  /**
   * Apply one reload advertisement, if it answers the question on screen.
   *
   * Three things have to line up: the answer is about the agent this panel is
   * watching, it is one of the three words the protocol defines, and it does not
   * come from an older connection. A frame that fails any of those is a frame
   * about a binding the reader is no longer looking at - it would turn the action
   * on for a runtime nobody is showing, and the wrong answer looks exactly like
   * a right one.
   *
   * @param view the narrowed `session.view` body
   */
  function applyReload(view: SessionViewBody): void {
    const watched = watchedReload;

    if (watched === null) return;

    const agentId = view.params?.["agentId"];

    if (agentId !== watched.agentId) return;

    const availability = view.value;

    if (
      availability !== "supported" &&
      availability !== "unsupported" &&
      availability !== "unknown"
    ) {
      return;
    }

    // A newer generation is a reconnect: its first answer is authoritative even
    // when it says `unknown`, which is what lets the action close again until a
    // fresh frame re-confirms it.
    if (snapshot.reload !== null && view.epoch < snapshot.reload.epoch) return;

    commit({
      ...snapshot,
      reload: { availability, agentId: watched.agentId, epoch: view.epoch },
    });
  }

  /**
   * Apply one pushed context reading, if it answers the pair on screen.
   *
   * Two things have to line up: the answer is about the conversation and agent
   * this panel shows, and it is not older than the answer already applied. The
   * generation is compared before the revision because the two connections number
   * their snapshots independently: a late frame from the connection this panel
   * has left is not news about the reading on screen, however new its own revision
   * looks, and a first answer from a newer connection reopens the revision floor.
   *
   * @param view the narrowed `session.view` body
   */
  function applyContext(view: SessionViewBody): void {
    if (!isContextAnswerOf(view.params, shownContext, shownContextAgent)) return;

    // A frame with no readable generation is read as the generation already
    // applied, which leaves the revision floor deciding it.
    const frameEpoch = typeof view.epoch === "number" ? view.epoch : contextEpoch;

    if (frameEpoch < contextEpoch) return;
    if (frameEpoch === contextEpoch && view.revision < contextSeen) return;

    if (frameEpoch > contextEpoch) {
      contextEpoch = frameEpoch;
      contextSeen = -1;
    }

    contextSeen = view.revision;

    commit({ ...snapshot, context: readContextReading(view) });
  }

  /** Publish a new snapshot, but only when it differs. */ function commit(
    next: SessionViewsSnapshot,
  ): void {
    if (next === snapshot) return;

    // Every field is compared: the selectors commit independently, so a change
    // to any one is news and a repeat of any one is not. Checking only the tab's
    // figures would swallow every approval frame, and checking only the
    // approvals would leave the queued line frozen at its first answer.
    if (
      next.tabActivity === snapshot.tabActivity &&
      sameApprovals(next.pendingApprovals, snapshot.pendingApprovals) &&
      next.queuedCount === snapshot.queuedCount &&
      next.subagents === snapshot.subagents &&
      next.context === snapshot.context &&
      next.reload === snapshot.reload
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

      // The one-shot answers share this listener with the pushes, because both
      // arrive as control frames on the same bridge and a second listener would
      // be a second place the envelope is read. They are not views: a select is
      // answered once, on its own correlation id, and names no instance.
      const answer = readSelectAnswer(frame);

      if (answer !== null) {
        applySelect(answer);

        return;
      }

      if (frame["t"] !== "session.view") return;

      const body = frame["body"];

      if (typeof body !== "object" || body === null) return;

      const view = body as SessionViewBody;

      if (typeof view.selector !== "string") return;
      if (typeof view.revision !== "number") return;

      if (namespace !== undefined) {
        const owner =
          view.selector === "view.tabActivity"
            ? watched
            : view.selector === PENDING_APPROVALS_SELECTOR
              ? watchedApprovals
              : view.selector === RELOAD_SELECTOR
                ? (watchedReload?.instanceId ?? null)
                : view.selector === CONTEXT_VIEW_SELECTOR
                  ? watchedContext
                  : watchedQueue;

        if (owner === null || view.instanceId !== scoped(owner)) return;
      }

      // The context reading is the one branch that also tracks the connection
      // generation, so it is applied before the per-selector revision floor: an
      // answer from a newer connection carries a lower revision, and the shared
      // floor would read that as a reordering.
      if (view.selector === CONTEXT_VIEW_SELECTOR) {
        applyContext(view);

        return;
      }

      // A frame older than one already applied is a reordering, not news. The
      // core numbers its frames, but a withheld push and a later one can arrive
      // out of order across a rebuild, and applying the older value would show
      // a badge that has already moved on.
      const seen = revisions.get(view.selector) ?? -1;

      if (view.revision < seen) return;

      revisions.set(view.selector, view.revision);

      if (view.selector === RELOAD_SELECTOR) {
        applyReload(view);

        return;
      }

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
      if (view.selector === PENDING_APPROVALS_SELECTOR && pendingApprovals !== null) {
        commit({ ...snapshot, pendingApprovals });

        return;
      }

      if (view.selector !== QUEUED_COUNT_SELECTOR) return;

      // A count scoped to a conversation this panel is no longer showing is a
      // frame that overtook the switch. Applying it would put the previous
      // conversation's figure on a line about the new one, and the wrong number
      // looks exactly like a right one -- so it is dropped, not committed. The
      // rule is the shared seam's, so a window and a panel cannot disagree.
      if (!isQueuedCountOf(view.params, shownConversation)) return;

      const queuedCount = readQueuedCount(view.value);

      // Unreadable is a skew, not an empty queue: reading it as zero would claim
      // nothing is waiting on the strength of a value this side could not read.
      if (queuedCount === null) return;

      commit({ ...snapshot, queuedCount });
    },

    watch(instanceId: string, agentId: string, conversationId: string, active: boolean): void {
      watched = instanceId;

      post("session.subscribe", {
        instanceId,
        selector: "view.tabActivity",
        params: { instanceId, agentId, conversationId },
        active,
        reqId: newRequestId(),
      });
    },

    watchApprovals(instanceId: string, agentId: string, conversationId?: string): void {
      watchedApprovals = instanceId;

      post("session.subscribe", {
        instanceId,
        selector: PENDING_APPROVALS_SELECTOR,
        params: { agentId, ...(conversationId === undefined ? {} : { conversationId }) },
        active: true,
        reqId: newRequestId(),
      });
    },

    unwatch(instanceId: string): void {
      if (watched === instanceId) watched = null;

      post("session.unsubscribe", {
        instanceId,
        selector: "view.tabActivity",
        reqId: newRequestId(),
      });
    },

    unwatchApprovals(instanceId: string): void {
      if (watchedApprovals === instanceId) watchedApprovals = null;

      post("session.unsubscribe", {
        instanceId,
        selector: PENDING_APPROVALS_SELECTOR,
        reqId: newRequestId(),
      });
    },

    watchReload(instanceId: string, agentId: string): void {
      // The same pair again is the same question: re-posting would make the core
      // replace the entry with itself and cost a frame for nothing.
      if (watchedReload?.instanceId === instanceId && watchedReload.agentId === agentId) return;

      watchedReload = { instanceId, agentId };

      // A different agent starts from "no answer for this binding". The previous
      // reading was about another runtime, and keeping it would offer the action
      // for an agent whose advertisement has not been read.
      if (snapshot.reload !== null) commit({ ...snapshot, reload: null });

      post("session.subscribe", {
        instanceId,
        selector: RELOAD_SELECTOR,
        params: { agentId },
        active: true,
        reqId: newRequestId(),
      });
    },

    unwatchReload(instanceId: string): void {
      if (watchedReload?.instanceId !== instanceId) return;

      watchedReload = null;

      // Nothing is watching this advertisement any more, so nothing is known: a
      // value left in place would keep the action open on the strength of an
      // answer nobody is listening for.
      if (snapshot.reload !== null) commit({ ...snapshot, reload: null });

      post("session.unsubscribe", {
        instanceId,
        selector: RELOAD_SELECTOR,
        reqId: newRequestId(),
      });
    },

    watchQueueCount(instanceId: string, conversationId: string): void {
      // A different conversation starts from "not known yet". Leaving the last
      // figure in place while the new subscription is answered would show this
      // reader a queue belonging to a page they can no longer see, and the old
      // number would look exactly like a fresh one.
      if (shownConversation !== conversationId) {
        // The runs of the conversation the reader left are not this one's, so
        // they go with the queue figure: a list left in place would draw
        // another conversation's delegation on the page now on screen, and it
        // would look exactly like a fresh answer.
        readConversation = null;
        commit({ ...snapshot, queuedCount: null, subagents: null });

        // Answers still in flight for the previous conversation are forgotten
        // rather than matched against the new one at answer time.
        pendingReads.clear();
      }

      watchedQueue = instanceId;
      shownConversation = conversationId;

      post("session.subscribe", {
        instanceId,
        selector: QUEUED_COUNT_SELECTOR,
        params: { conversationId },
        active: true,
        reqId: newRequestId(),
      });
    },

    unwatchQueueCount(instanceId: string): void {
      if (watchedQueue === instanceId) {
        watchedQueue = null;
        shownConversation = null;

        // Nothing is watching a queue any more, so nothing is known: a figure
        // left behind here would keep a line on screen that no subscription is
        // reporting on. The run list goes with it for the same reason -- it was
        // read for the conversation this boundary named, and no boundary names
        // one now.
        pendingReads.clear();
        readConversation = null;
        commit({ ...snapshot, queuedCount: null, subagents: null });
      }

      post("session.unsubscribe", {
        instanceId,
        selector: QUEUED_COUNT_SELECTOR,
        reqId: newRequestId(),
      });
    },

    watchContext(instanceId: string, conversationId: string, agentId?: string): void {
      const nextAgentId = agentId ?? null;
      const moved = shownContext !== conversationId || shownContextAgent !== nextAgentId;

      watchedContext = instanceId;
      shownContext = conversationId;
      shownContextAgent = nextAgentId;

      // A different pair starts from "no answer yet": the same conversation id
      // under another agent is another conversation, and a revision is only
      // comparable within one subscription. Leaving the last reading in place
      // while the new subscription is answered would show this reader figures
      // belonging to a pair they can no longer see, and they would look exactly
      // like fresh ones.
      if (moved) {
        contextSeen = -1;
        commit({ ...snapshot, context: CONTEXT_LOADING });
      }

      const sent = post("session.subscribe", {
        instanceId,
        selector: CONTEXT_VIEW_SELECTOR,
        params: { conversationId, ...(agentId === undefined ? {} : { agentId }) },
        active: true,
        reqId: newRequestId(),
      });

      // A document with no host records nothing: no core will answer, and the
      // page must say the figures are unavailable rather than wait forever on a
      // subscription that was never sent.
      if (!sent) commit({ ...snapshot, context: CONTEXT_UNAVAILABLE });
    },

    unwatchContext(instanceId: string): void {
      if (watchedContext !== instanceId) return;

      watchedContext = null;
      shownContext = null;
      shownContextAgent = null;
      contextSeen = -1;

      // Nothing is reporting on a conversation any more, so nothing is known:
      // the skeleton would claim a subscription that is no longer there.
      commit({ ...snapshot, context: CONTEXT_UNAVAILABLE });

      post("session.unsubscribe", {
        instanceId,
        selector: CONTEXT_VIEW_SELECTOR,
        reqId: newRequestId(),
      });
    },

    retryContext(instanceId: string): void {
      if (watchedContext !== instanceId || shownContext === null) return;

      contextSeen = -1;
      commit({ ...snapshot, context: CONTEXT_LOADING });

      // Re-subscribing the same instance replaces the earlier entry in the core,
      // so this is the one retry primitive the protocol needs.
      const sent = post("session.subscribe", {
        instanceId,
        selector: CONTEXT_VIEW_SELECTOR,
        params: {
          conversationId: shownContext,
          ...(shownContextAgent === null ? {} : { agentId: shownContextAgent }),
        },
        active: true,
        reqId: newRequestId(),
      });

      if (!sent) commit({ ...snapshot, context: CONTEXT_UNAVAILABLE });
    },

    select(instanceId: string, selector: string, params: Record<string, unknown>): void {
      post("session.select", {
        instanceId,
        selector,
        params,
        reqId: newRequestId(),
      });
    },

    readSubagents(instanceId: string, conversationId: string): void {
      const reqId = newRequestId();

      // A read for a different conversation starts from "not known yet": the
      // list on screen belongs to the conversation the reader left, and it would
      // draw another page's delegation while looking exactly like a fresh answer.
      if (readConversation !== conversationId) {
        readConversation = conversationId;
        pendingReads.clear();

        if (snapshot.subagents !== null) commit({ ...snapshot, subagents: null });
      }

      // Registered before the request is posted: an answer can arrive before the
      // post returns when the host answers from a settled channel, and an answer
      // this side had not recorded would be dropped as unknown.
      pendingReads.set(scoped(reqId), { conversationId });

      post("session.select", {
        instanceId,
        selector: SUBAGENTS_SELECTOR,
        params: { conversationId },
        reqId,
      });
    },
  };
}

/** The three request types, re-exported so a page does not import two modules. */
export { SESSION_REQUEST_TYPES };
