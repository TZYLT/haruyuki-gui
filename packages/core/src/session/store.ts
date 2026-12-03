/**
 * The session store: the assembly of the folds below it, and the members the
 * renderer contract names.
 *
 * Nothing here is a new rule. Every value this module publishes is produced by
 * one of the modules it joins. What the store owns is what none of them can own
 * alone:
 *
 * 1. **Where one change goes.** A merged change is one frame that several folds
 *    read: a message moves a turn, may create a block, may put a row in a queue
 *    and may complete an approval. The dispatch order below answers it once, so
 *    no fold has to know another.
 * 2. **What a revision means.** A snapshot is republished only when something
 *    visible moved, so a replayed or empty change costs no frame. The revision
 *    states what is published, not how many frames arrived - that difference is
 *    what keeps a busy engine from re-rendering at event rate.
 * 3. **The two seams between neighbours.** A turn's close is the only moment the
 *    unread badge may count; a loop state travels on its own change kind and only
 *    the device projector can hold it. Both are collaborations the parts name in
 *    their own documentation and leave to whoever builds them.
 *
 * Nothing throws (everything enters from a socket callback) and every table that
 * grows with traffic is bounded: neither a reconnect nor a long session may grow
 * one without limit.
 */

import type {
  ContextView,
  DeviceEntity,
  SelectRequest,
  SelectResult,
  SessionSnapshot,
  SessionStats,
  SessionStore,
  UsageEntity,
  ViewState,
} from "@haruyuki/protocol";
import { SESSION_UNKNOWN_SELECTOR } from "@haruyuki/protocol";

import { asRecord } from "../merge/envelope.js";
import type { MergerChange } from "../merge/types.js";
import { createApprovalTable } from "./approvals.js";
import { createBlockTable } from "./blocks.js";
import { deriveContextView } from "./context.js";
import { fileConversationWindows } from "./context-window.js";
import { createDeviceProjector } from "./device.js";
import { createAgentTable, createConversationTable } from "./entities.js";
import { createQueueTable, createSubagentTable } from "./queue.js";
import { createEntitySelectors } from "./selectors/entity.js";
import { createViewSelectors } from "./selectors/view.js";
import { createSnapshotBuilder, type SnapshotBuilder, type SnapshotMapField } from "./snapshot.js";
import { createDedupeTable, fingerprintOf } from "./store-dedupe.js";
import { createPublisher } from "./store-publish.js";
import {
  LIMIT_LAYER,
  limitsAfter,
  NO_LIMITS,
  loopStatusOf,
  readText,
  readTime,
  USAGE_HISTORY_LIMIT,
  type ContextLimits,
  type SelectorOutcome,
  type SessionSelection,
  type SessionStoreDeps,
} from "./store-types.js";
import { createSubscriptionTable } from "./subscriptions.js";
import { createTurnTable } from "./turns.js";
import { createUnreadCounter, type UnreadCounter } from "./unread.js";
import { createUsageAggregateStore } from "./usage-aggregate.js";
import { createViewStateStore } from "./view-state.js";

// Every name this module always exported is still exported from here, so a
// consumer keeps one import path. The vocabulary they name lives one file down.
export {
  DEDUPE_TURN_LIMIT,
  USAGE_HISTORY_LIMIT,
  type SessionSelection,
  type SessionStoreDeps,
} from "./store-types.js";

// The usage aggregate's contact and state are named here for the same reason: a
// caller that takes the contact through `SessionStoreDeps.onUsageAggregate` has
// to be able to type what it receives, and the package root publishes this
// module's names rather than the module itself.
export type { UsageAggregateContact, UsageAggregateState } from "./usage-aggregate.js";

// The reload advertisement's vocabulary is named by the construction option
// below, so it has to be reachable from the same surface. It stays types only:
// the reading itself is produced by the device projection, never by a caller.
export type {
  ReloadAdvertisement,
  ReloadAvailability,
  ReloadAvailabilityUpdate,
} from "./device.js";

/**
 * Build one session store. The returned object satisfies the renderer contract
 * member by member; the folds behind it are the ones this package ships.
 */
export function createSessionStore(deps: SessionStoreDeps = {}): SessionStore {
  const onView = deps.onView;

  const builder: SnapshotBuilder = createSnapshotBuilder();

  const agents = createAgentTable();
  const conversations = createConversationTable({ agents });
  const turns = createTurnTable();
  const blocks = createBlockTable({ turns });
  const queues = createQueueTable();
  const subagents = createSubagentTable();
  const approvals = createApprovalTable();

  /**
   * Rows whose derived reading moved, per kind, for the next publication.
   *
   * A derived reading is a value a selector answers that no snapshot map holds;
   * the command advertisement is the one today. It gets the same treatment as a
   * moved row so one publication carries both.
   */
  const derived = new Map<SnapshotMapField, Set<string>>();

  /**
   * Whether the store itself is withdrawing every answer.
   *
   * `rebase` withdraws the whole batch and then answers every subscription with
   * the new generation; publishing the batch as well would be a second answer for
   * one event.
   */
  let rebasing = false;

  /**
   * The publication, installed once the tables exist.
   *
   * The projector is built before the publisher - it is one of the publisher's
   * inputs - but an answer can only be withdrawn after `createSessionStore`
   * returns, so the indirection is filled in before any caller can reach it.
   */
  let publishNow: () => boolean = () => false;

  /** Record that one row's derived reading moved, for the next publication. */
  function noteDerived(field: SnapshotMapField, id: string): void {
    const ids = derived.get(field) ?? new Set<string>();

    ids.add(id);
    derived.set(field, ids);
  }

  /**
   * The projector, wired to the one publication path.
   *
   * Withdrawal is the only way an advertisement moves without a device frame, so
   * the projector reports it here and the store carries it through `publish`:
   * the same revision and the same subscription table as a moved row, not a second
   * notification route.
   */
  const device = createDeviceProjector({
    onWithdrawn: (agentIds) => {
      if (rebasing) {
        return;
      }

      for (const agentId of agentIds) {
        noteDerived("devices", agentId);
      }

      publishNow();
    },
  });

  /**
   * The only agent this store holds, or `null` when it holds none or several.
   *
   * A close or a watch request may arrive without an agent - a legacy frame, or
   * a fixture written before the frame named one. In a one-agent session that
   * owner is not a guess, and the single-agent boundary keeps counting exactly
   * as it did. With two agents the same fallback would attribute one agent's
   * work to another, so it answers `null` and the reading stays unattributed.
   */
  const soleAgentId = (): string | null => {
    const snapshot = builder.get();

    if (snapshot.agents.size !== 1) {
      return null;
    }

    const first = snapshot.agents.keys().next();

    return first.done === true ? null : first.value;
  };

  const unread: UnreadCounter = createUnreadCounter({
    // The badge's second half belongs to the approval table, which is the only
    // place one request reported by three paths is merged. Asked for one agent's
    // conversation: an approval row names the agent that has to answer it.
    countApprovals: (agentId, conversationId) =>
      approvals.pending(agentId).filter((row) => row.conversationId === conversationId).length,
  });

  const viewStates = createViewStateStore();

  /** The maps this store composes itself, because no fold publishes them. */
  const usageEntities = new Map<string, UsageEntity>();
  /**
   * The latest usage report per conversation *pair*.
   *
   * The conversation map is keyed by id alone, and every agent calls its primary
   * conversation `default`: one key therefore stands for two agents' conversations.
   * The report states the agent it was read for, so it is filed beside that agent
   * rather than on the shared id; a report with no agent is filed beside the owner
   * of the row it was read for. Deriving pressure from the pair is what keeps one
   * agent's figure off the other agent's row.
   */
  const contextReports = new Map<string, Readonly<Record<string, unknown>>>();
  /** Derived pressure per pair, so a publication hands back the same object. */
  const contextViews = new Map<
    string,
    {
      readonly report: Readonly<Record<string, unknown>> | null;
      readonly limits: ContextLimits;
      readonly view: ContextView;
    }
  >();
  const contextLimits = new Map<string, ContextLimits>();
  const devices = new Map<string, DeviceEntity>();
  /**
   * Which conversations hold a subagent list: the subagent table answers by
   * conversation, so the map keys are kept here; a keys() accessor there would
   * let this go. A known seam, not an oversight.
   */
  const subagentKeys = new Set<string>();

  /** Which snapshot fields the next publication carries. */
  const dirty = new Set<SnapshotMapField>();

  const counts = {
    ingests: 0,
    applied: 0,
    ignored: 0,
    coalesced: 0,
    lastPushAt: null as number | null,
  };

  /** Mark the fields a change touched. */
  const markDirty = (...fields: SnapshotMapField[]): void => {
    for (const field of fields) {
      dirty.add(field);
    }
  };

  // The suppression table: a replayed frame must not be folded twice. The table
  // itself, with the bound that keeps it finite, lives in store-dedupe.ts.
  const dedupe = createDedupeTable();
  const { isDuplicate } = dedupe;

  /** The limits one conversation has been given, in the contract's layer order. */
  const candidatesOf = (conversationId: string): ContextLimits =>
    contextLimits.get(conversationId) ?? NO_LIMITS;

  /**
   * The key one report's pair is filed under.
   *
   * A separator no id may contain keeps two ids that concatenate alike apart.
   */
  const pairKeyOf = (agentId: string, conversationId: string): string =>
    `${agentId}\u0000${conversationId}`;

  /**
   * One agent-conversation pair's pressure, or `null` when neither the pair nor
   * its conversation has stated anything.
   *
   * The report is looked up by the pair, never by the conversation id: the id may
   * name two agents' conversations, and a figure read through it alone would be
   * attributed to whichever agent happens to be drawn. A pair with no report of
   * its own has no ratio to draw, even when another agent's report shares the id.
   *
   * @param conversationId the conversation the row names
   * @param agentId the agent that owns the row
   * @returns the derived view, or `null` when there is nothing to derive
   */
  const contextOf = (conversationId: string, agentId: string): ContextView | null => {
    const key = pairKeyOf(agentId, conversationId);
    const report = contextReports.get(key) ?? null;
    const limits = candidatesOf(conversationId);
    const named =
      limits.conversationOverride !== null ||
      limits.agentConfig !== null ||
      limits.modelCatalog !== null;

    if (report === null && !named) {
      contextViews.delete(key);

      return null;
    }

    const cached = contextViews.get(key);

    if (cached !== undefined && cached.report === report && cached.limits === limits) {
      return cached.view;
    }

    const view = deriveContextView(report, limits);

    contextViews.set(key, { report, limits, view });

    return view;
  };

  /**
   * File one usage report: the latest, plus a bounded trail keyed by turn and
   * arrival time, so a replayed report replaces its own entry.
   *
   * The report is also filed under the pair it was read for. The agent comes from
   * the frame when the merge layer named one; a report that named none is
   * attributed to the owner of the row it was read for, which is the only proof
   * the report itself carries. A report nobody can attribute is kept as usage but
   * names no pressure: a figure with no owner is exactly the wrong reading this
   * path exists to prevent.
   */
  const recordUsage = (
    conversationId: string,
    usage: Readonly<Record<string, unknown>>,
    turnRef: string | null,
    at: number,
    reporterAgentId: string | null,
  ): void => {
    const previous = usageEntities.get(conversationId);
    const entry = { turnRef: turnRef ?? "", at, usage };
    const trail = (previous?.history ?? []).filter(
      (held) => held.turnRef !== entry.turnRef || held.at !== entry.at,
    );
    const history = [...trail, entry].slice(-USAGE_HISTORY_LIMIT);

    usageEntities.set(
      conversationId,
      Object.freeze({
        conversationId,
        latest: usage,
        history: Object.freeze(history.map((held) => Object.freeze(held))),
      }),
    );

    const owner = reporterAgentId ?? conversations.get(conversationId)?.agentId ?? soleAgentId();

    if (owner !== null) {
      contextReports.set(pairKeyOf(owner, conversationId), usage);
    }
  };

  /**
   * Feed one change to every fold that reads it. The order is not arbitrary: the
   * turn table sees a message before the block and queue folds can attribute
   * anything to it, and the badge reads the record only once it is closed.
   */
  const foldChange = (change: MergerChange): void => {
    const record = change as unknown as Readonly<Record<string, unknown>>;
    const conversationId = readText(record["conversationId"]);
    const kind = readText(record["kind"]);
    const at = readTime(record["at"]) ?? 0;

    // The turn table decides what this change is for the two folds that ask it;
    // every other fold refuses what it does not read, so all of them are fed.
    const signal = turns.ingest(change);

    if (signal.effect !== "ignored") {
      markDirty("turns");
    }

    if (signal.effect === "closed" && signal.turnRef !== null) {
      const closed = turns.get(signal.turnRef);

      // The count is asked of the closed record, not of the terminal frame: the
      // engine closes a turn with `end_turn` and may lose `turn.finished`, and
      // the badge counts closed turns. The badge decides which line counts.
      //
      // The owner comes from the frame that closed the turn - the agent that
      // authored it, or the connection that carried it - never from the
      // conversation id alone. A close that names neither is left unattributed:
      // putting it under the conversation would hand it to whichever agent's
      // row reads that id next.
      if (closed !== null) {
        const author = readText(record["authorAgentId"]) ?? readText(record["runtimeAgentId"]);

        unread.observe(author ?? soleAgentId(), closed);
      }
    }

    if (kind === "state.loop") {
      // The loop state is not in the device payload, so it is handed to the
      // projector that owns the row. Its eight statuses travel verbatim.
      const loop = loopStatusOf(record["value"]);

      if (loop !== null) {
        device.setLoop(loop);
      }
    }

    const reading = device.apply(change);

    if (reading.entity !== null) {
      devices.set(reading.entity.agentId, reading.entity);
      markDirty("devices");
    }

    if (reading.advertAgentId !== null) {
      // The row may have been refused, but the answer the engine stated is a
      // reading of its own: it is not in the snapshot, so it is reported through
      // the derived bookkeeping and carried by the same publication a moved row
      // would get. That is what keeps a menu from waiting for the next unrelated
      // frame.
      noteDerived("devices", reading.advertAgentId);
    }

    if (queues.apply(change).effect === "applied") {
      markDirty("queues");
    }

    const runs = subagents.apply(change);

    if (runs.effect === "applied" && runs.conversationId !== null) {
      subagentKeys.add(runs.conversationId);
      markDirty("subagents");
    }

    if (approvals.ingest(change).effect !== "ignored") {
      markDirty("approvals");
    }

    if (conversations.apply(change).effect !== "ignored") {
      markDirty("conversations");
    }

    if (kind === "usage.reported" && conversationId !== null) {
      const reported = asRecord(record["usage"]);

      if (reported !== null) {
        // The reporting agent is the frame's own statement: the author of the
        // turn it was read for, or the runtime that carried it. Without one the
        // report is attributed to the row's owner inside `recordUsage`.
        const reporter = readText(record["authorAgentId"]) ?? readText(record["runtimeAgentId"]);

        recordUsage(conversationId, reported, signal.turnRef, at, reporter);
        markDirty("usage", "conversations");
      }
    }
  };

  /** The entity table, read over the snapshot this store publishes. */
  const entitySelectors = createEntitySelectors({
    snapshot: () => builder.get(),
  });

  /** The view table, with the values whose owners live outside the snapshot. */
  const viewSelectors = createViewSelectors({
    snapshot: () => builder.get(),
    badgeOf: (agentId, conversationId) => unread.badgeOf(agentId, conversationId),
    conversationStateOf: (conversationId) => conversations.stateOf(conversationId),
    // The command advertisement is the one view value whose owner lives outside
    // the snapshot: it is a connection fact, fed by the device fold above.
    reloadAvailabilityOf: (agentId) => device.reload.availabilityOf(agentId),
  });

  /**
   * Run one selector through both tables, entity first. Only "nobody implements
   * that name" moves on to the second: a bad request shape or an offline source
   * is the same answer from either table, and running the other one would only
   * buy a second refusal.
   */
  const runSelector = (
    selector: string,
    params: Readonly<Record<string, unknown>>,
  ): SelectorOutcome => {
    const entity = entitySelectors.run(selector, params);

    if (entity.ok) {
      return { ok: true, value: entity.value };
    }

    if (entity.code !== SESSION_UNKNOWN_SELECTOR) {
      return { ok: false, code: entity.code };
    }

    const view = viewSelectors.run(selector, params);

    return view.ok ? { ok: true, value: view.value } : { ok: false, code: view.code };
  };

  /**
   * One selector answer stamped with the revision and generation it was read at.
   *
   * `code` is present only when the run failed; on a success it is `undefined`
   * and the caller reads nothing into it. The page maps a code to its own
   * wording, so a refusal is still an answer rather than a thrown error.
   */
  const select = (request: SelectRequest): SessionSelection => {
    const selector = readText(request?.selector) ?? "";
    const params = asRecord(request?.params) ?? {};
    let outcome: SelectorOutcome;

    try {
      outcome = runSelector(selector, params);
    } catch {
      // Both tables answer without throwing; this keeps a hostile request from
      // costing the caller its frame.
      outcome = { ok: false, code: SESSION_UNKNOWN_SELECTOR };
    }

    const result: SelectResult = Object.freeze({
      selector,
      params,
      revision: builder.revision,
      epoch: subscriptions.epoch,
      value: outcome.ok ? outcome.value : null,
    });

    return outcome.ok ? result : Object.freeze({ ...result, code: outcome.code });
  };

  const subscriptions = createSubscriptionTable({
    select,
    // The subscription table is the only place that sees view instances come and
    // go, so it is the one that reports a conversation becoming watched, and
    // therefore empties the badge at that moment.
    unread: {
      setActive: (agentId, conversationId, active) =>
        unread.setActive(agentId, conversationId, active),
      clear: (agentId, conversationId) => unread.clear(agentId, conversationId),
    },
    // A legacy watch can resolve to the only agent in the store. A watch with
    // an explicit agent uses that agent directly.
    legacyAgentOf: () => soleAgentId(),
    // Spread rather than assigned: with `exactOptionalPropertyTypes` a key that
    // is present and `undefined` is not the same type as an absent key, and an
    // absent key is how a caller asks for no burst window at all.
    ...(deps.schedule === undefined ? {} : { schedule: deps.schedule }),
    ...(deps.now === undefined ? {} : { now: deps.now }),
  });

  // The publication half: the caches it holds are what make a row nobody touched
  // stay the same object, which is what a revision is allowed to mean anything by.
  const { publish } = createPublisher({
    builder,
    dirty,
    derived,
    turns,
    blocks,
    conversations,
    agents,
    queues,
    subagents,
    approvals,
    usageEntities,
    devices,
    subagentKeys,
    contextOf,
    subscriptions,
    counts,
  });

  // The indirection the withdrawal path needed while the publisher did not exist
  // yet. From here on a withdrawal publishes synchronously.
  publishNow = publish;

  // The command advertisement is handed out before a single frame can arrive:
  // the contact already answers `unknown`, and its own subscribe replays the
  // current value, so no shell has to poll or reach into the projector. Handed
  // out after the publisher exists so a shell that withdraws inside this call
  // still gets one publication, not a movement that waits for the next frame.
  if (deps.onReloadAdvertisement !== undefined) {
    try {
      deps.onReloadAdvertisement(device.reload);
    } catch {
      // A shell sink that throws costs that shell's menu, not the session.
    }
  }

  // The usage aggregate is the second contact, handed out for the same reason: the
  // snapshot has no slot for it and no view selector is opened for it. It is built
  // only when a caller both supplies the command port and takes the contact, so a
  // surface that could never answer is never offered. Placed here, before any
  // frame can arrive, so a page that mounts on the first render already holds a
  // contact whose `stateOf` answers `never-read`.
  if (deps.usagePort !== undefined && deps.onUsageAggregate !== undefined) {
    try {
      deps.onUsageAggregate(
        createUsageAggregateStore({
          ports: deps.usagePort,
        }),
      );
    } catch {
      // A shell sink that throws costs that shell's usage panel, not the session.
    }
  }

  const store: SessionStore = {
    getSnapshot(): SessionSnapshot {
      return builder.get();
    },

    ingest(change: MergerChange): boolean {
      counts.ingests += 1;

      let key: string | null;

      try {
        const record = asRecord(change);

        key = record === null ? null : fingerprintOf(record);
      } catch {
        // A payload can be a proxy or a throwing getter; reading it is the one
        // step a hostile change could still fail at.
        key = null;
      }

      if (key === null) {
        counts.ignored += 1;

        return false;
      }

      // A replayed frame must not be folded twice: the folds allocate new turn
      // refs and would count the same turn again, so the answer is given here,
      // before any of them sees it.
      if (isDuplicate(key)) {
        counts.ignored += 1;

        return false;
      }

      try {
        foldChange(change);
      } catch {
        // Every fold answers without throwing; this guards the session against
        // one unexpected payload. The change is remembered above, so it cannot be
        // folded a second time either.
        counts.ignored += 1;

        return false;
      }

      const moved = publish();

      // A partition of `ingestCount`: a change either moved the published state or
      // it did not. A third bucket would be one nobody could name.
      counts[moved ? "applied" : "ignored"] += 1;

      return moved;
    },

    ingestAgents(rows) {
      try {
        agents.ingest(rows);
        markDirty("agents", "conversations");
        publish();
      } catch {
        // A page that hands in an unreadable list costs the store nothing.
      }
    },

    ingestConversations(rows, opts) {
      try {
        conversations.ingest(rows, opts);
        // The page is also where a conversation's own ceiling arrives: a row
        // states `context_window_limit` when that conversation was created with
        // one and omits the key otherwise. The stated ones are filed through the
        // same public entry a shell uses, so there is exactly one writing path
        // for a denominator and the burst window answers the page once.
        fileConversationWindows(rows, (id, limit, source) => {
          store.setContextLimit(id, limit, source);
        });
        // Direction matters: a conversation page arriving may move an agent's
        // conversation list, because the row names its agent. The reverse does
        // not hold - an agent row carries no conversation list - so this marks
        // agents dirty and an agent page never marks conversations.
        markDirty("conversations", "agents");
        publish();
      } catch {
        // Same standing as the agent page.
      }
    },

    ingestContent(conversationId, update) {
      try {
        // The turn table keeps the block ids of the turn the message belongs to;
        // the block table keeps the blocks. Two owners, two calls.
        if (turns.ingestContent(conversationId, update).effect !== "ignored") {
          markDirty("turns");
        }

        blocks.ingestContent(conversationId, update);
        markDirty("blocks");
        publish();
      } catch {
        // A malformed update costs the frames it carried, not the session.
      }
    },

    ingestUsage(conversationId, usage, turnRef) {
      try {
        const id = readText(conversationId);

        if (id === null) {
          return;
        }

        recordUsage(id, usage, turnRef, Date.now(), null);
        markDirty("usage", "conversations");
        publish();
      } catch {
        // Same standing.
      }
    },

    setContextLimit(conversationId, limit, source) {
      try {
        const id = readText(conversationId);

        if (id === null) {
          return;
        }

        const current = candidatesOf(id);
        const value =
          typeof limit === "number" && Number.isFinite(limit) && limit > 0 ? limit : null;

        // A later call overwrites an earlier one: the store's three slots are three
        // answers to one question, and the newest answer for a layer wins. A
        // source this layer does not know clears all three rather than guessing.
        const next = limitsAfter(current, LIMIT_LAYER[source], value);

        contextLimits.set(id, next);
        // The derived view is recomputed at publication from the pair's own
        // report and this layer's answer, so a limit change needs no second
        // writing path here.
        markDirty("conversations");
        publish();
      } catch {
        // Same standing.
      }
    },

    subscribe(request, emit) {
      return subscriptions.subscribe(request, (result) => {
        counts.lastPushAt = Date.now();

        try {
          emit(result);
        } finally {
          // The shell's own sink is told too, so a shell routing every frame
          // through one function need not pass a sink per call.
          onView?.({ ...result, instanceId: request.instanceId });
        }
      });
    },

    select,

    viewState(instanceId): ViewState | null {
      return viewStates.get(instanceId);
    },

    setViewState(instanceId, state) {
      viewStates.set(instanceId, state);
    },

    releaseViewState(instanceId) {
      viewStates.release(instanceId);
    },

    resolveApproval(requestId) {
      return this.settleApproval(requestId) !== null;
    },

    /**
     * Answer one request and hand back what it was.
     *
     * The entity is returned rather than a boolean because the caller that
     * delivered the answer needs the `toolCallId`: the engine sends nothing
     * between an answer and the result, so the block has to be moved out of the
     * approval gate by the shell that knows the answer left. A boolean would leave
     * it to look the request up again in a table that has already forgotten it --
     * `resolve` moves the row to the finished set, and a caller racing that would
     * read nothing.
     *
     * @param requestId the request that was answered
     * @returns the entity as it was before being resolved, or `null`
     */
    settleApproval(requestId) {
      // Answered here rather than learned from the engine: an answered request
      // just stops appearing in later device snapshots, and a page reading the
      // live set would keep drawing its bar until one arrived - long enough for a
      // reader to press the same button twice.
      try {
        const entity = approvals.get(requestId);

        if (!approvals.resolve(requestId)) return null;

        markDirty("approvals");

        // Publishing is what tells a subscriber; marking dirty alone would leave
        // the page drawing a bar for a request that is already answered.
        publish();

        return entity;
      } catch {
        // The table documents that it does not throw. If that regresses, one
        // answer must cost one answer rather than the store.
        return null;
      }
    },

    /**
     * The waiting requests this store holds.
     *
     * @returns the waiting entities, in the order they first appeared
     */
    pendingApprovals() {
      try {
        return approvals.pending();
      } catch {
        return [];
      }
    },

    rebase() {
      try {
        // Crossing a connection boundary: the generation advances and every live
        // subscription is answered again carrying it, so a page can tell a
        // reconnect from a freeze. The snapshot crosses first, so the frames sent
        // below already carry the revision they would read. The suppression table
        // is deliberately kept - the tail of the stream is about to be re-sent.
        const next = subscriptions.epoch + 1;

        // Withdraw the command advertisement first: it is a statement about the
        // link that just ended, and a page that re-reads during the re-answer
        // below must not see the old `supported` beside the new generation.
        // Until a device frame arrives on the new connection, `unknown` is the
        // only honest answer.
        //
        // The batch withdrawal is not published separately: the re-answer below
        // is this event's one publication, so a close that already withdrew one
        // agent must not cost a second frame here.
        rebasing = true;

        try {
          device.reload.rebind();
        } finally {
          rebasing = false;
        }

        builder.next({ epoch: next });
        subscriptions.rebaseEpoch(next);
      } catch {
        // A rebase that cannot run leaves the store exactly as it was.
      }
    },

    stats(): SessionStats {
      const pushed = subscriptions.stats();

      return Object.freeze({
        revision: builder.revision,
        epoch: subscriptions.epoch,
        ingestCount: counts.ingests,
        changesApplied: counts.applied,
        changesIgnored: counts.ignored,
        pushesSent: pushed.pushes,
        // Two different savings, added because both answer "how many frames did
        // a page not have to draw": a re-run whose value had not moved at all -
        // what the structure-sharing snapshot underneath buys - and an update
        // swallowed by the burst window in favour of a newer one for the same
        // instance. The second is what a fast producer is absorbed by, and the
        // subscription table counts it as it happens.
        pushesCoalesced: pushed.unchanged + pushed.coalesced + counts.coalesced,
        subscriptions: pushed.subscriptions,
        dedupeTurns: dedupe.size,
        viewStates: viewStates.size,
        lastPushAt: counts.lastPushAt,
      });
    },
  };

  return store;
}
