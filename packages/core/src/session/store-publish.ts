/**
 * Snapshot publication: which rows moved, and whether telling anyone is worth a
 * revision.
 *
 * A snapshot is republished only when something visible moved, so a replayed or
 * empty change costs no frame. The comparison is by reference, and the caches
 * below are what make it mean something: a fold that produced the row it already
 * had hands back the same entity, so a row nobody touched keeps its reference and
 * no subscriber is woken. That is why the published entities are cached here and
 * only here - a second cache would be a second answer to "is this the same row".
 *
 * The revision states what is published, not how many frames arrived; that
 * difference is what keeps a busy engine from re-rendering at event rate.
 */

import type {
  ApprovalEntity,
  ConversationEntity,
  ContextView,
  DeviceEntity,
  SubagentEntity,
  TurnEntity,
  UsageEntity,
} from "@haruyuki/protocol";

import type { ApprovalTable } from "./approvals.js";
import type { BlockTable } from "./blocks.js";
import type { AgentTable, ConversationTable } from "./entities.js";
import type { QueueTable, SubagentTable } from "./queue.js";
import type { SnapshotBuilder, SnapshotMapField, SnapshotPatch } from "./snapshot.js";
import { sameIds, sameMap } from "./store-types.js";
import type { SubscriptionTable } from "./subscriptions.js";
import type { TurnRecord, TurnTable } from "./turns.js";

/** Everything a publication reads. Every table here is owned by the store. */
export type PublisherDeps = {
  /** The snapshot being published, and the revision it carries. */
  readonly builder: SnapshotBuilder;
  /** The fields the next publication carries; this module clears it. */
  readonly dirty: Set<SnapshotMapField>;
  /**
   * Rows whose derived reading moved since the last publication, per kind.
   *
   * A derived reading is a value a selector answers that no snapshot map holds -
   * the command advertisement is the one today. It can move while the row's
   * published entity stays the same, most sharply when the device row itself was
   * refused, so it has its own bookkeeping. Like {@link dirty} this module
   * consumes and clears it: one movement is carried by exactly one publication.
   */
  readonly derived: Map<SnapshotMapField, Set<string>>;
  readonly turns: TurnTable;
  readonly blocks: BlockTable;
  readonly conversations: ConversationTable;
  readonly agents: AgentTable;
  readonly queues: QueueTable;
  readonly subagents: SubagentTable;
  readonly approvals: ApprovalTable;
  /** The maps the store composes itself, because no fold publishes them. */
  readonly usageEntities: ReadonlyMap<string, UsageEntity>;
  readonly devices: ReadonlyMap<string, DeviceEntity>;
  readonly subagentKeys: ReadonlySet<string>;
  /**
   * One agent-conversation pair's pressure, or `null` when that pair has none.
   *
   * Asked with the pair rather than the id: the conversation map is keyed by id
   * alone, and two agents' `default` share one key, so a figure read by the id
   * could belong to the other agent. The owner comes from the row being
   * published, which is the only agent this row can carry a reading for.
   */
  readonly contextOf: (conversationId: string, agentId: string) => ContextView | null;
  readonly subscriptions: SubscriptionTable;
  /** The publication counter; the store owns the object and reads the others. */
  readonly counts: { coalesced: number };
};

/** The outward member. */
export interface Publisher {
  /**
   * Republish what moved and tell the subscriptions that read it; a publication
   * with nothing new is not a revision, so no subscriber is woken.
   *
   * @returns whether the revision advanced
   */
  publish(): boolean;
}

/**
 * Build one publisher.
 *
 * @param deps the tables, the snapshot being published and the counters
 * @returns the publication member and the published-entity caches behind it
 */
export function createPublisher(deps: PublisherDeps): Publisher {
  const {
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
  } = deps;

  // Published entities per record, so a turn or a row nobody touched keeps its
  // reference and the map comparison below still recognises it.
  const turnEntities = new Map<
    string,
    { readonly record: TurnRecord; readonly entity: TurnEntity }
  >();
  const conversationEntities = new Map<
    string,
    {
      source: ConversationEntity;
      context: ContextView | null;
      incomplete: readonly string[];
      published: ConversationEntity;
    }
  >();

  /** The turn refs of one conversation, in the order the turn table holds them. */
  const turnRefsOf = (conversationId: string): readonly string[] =>
    turns.turns(conversationId).map((record) => record.turnRef);

  /** The turns of one conversation that may be missing content. */
  const incompleteRefsOf = (conversationId: string): readonly string[] =>
    turns
      .turns(conversationId)
      .filter((record) => record.incomplete)
      .map((record) => record.turnRef);

  /**
   * Keep a conversation's turn list in step with the turn table: the table states
   * the order and the entity carries it, and neither may own both. A list that
   * did not move is not rewritten, so an untouched row keeps its reference.
   */
  const syncTurns = (conversationId: string): void => {
    const held = conversations.get(conversationId);

    if (held === null) {
      return;
    }

    const refs = turnRefsOf(conversationId);

    if (sameIds(held.turns, refs)) {
      return;
    }

    conversations.setTurns(conversationId, refs);
  };

  /** Bring every held conversation's turn list up to date before publishing. */
  const syncAllTurns = (): void => {
    for (const conversationId of conversations.map().keys()) {
      syncTurns(conversationId);
    }
  };

  /**
   * The published form of one conversation row: the entity's own members, plus
   * the pressure derived from usage reports and the list of turns that may be
   * missing content.
   */
  const publishedConversation = (entity: ConversationEntity): ConversationEntity => {
    // The pair's pressure, not the id's: the row is the only place its owner is
    // stated, and a figure belonging to another agent's conversation under the
    // same id is not this row's reading.
    const context = contextOf(entity.conversationId, entity.agentId);
    const incomplete = incompleteRefsOf(entity.conversationId);
    const cached = conversationEntities.get(entity.conversationId);

    if (
      cached !== undefined &&
      cached.source === entity &&
      cached.context === context &&
      sameIds(cached.incomplete, incomplete)
    ) {
      return cached.published;
    }

    const published = Object.freeze({
      ...entity,
      context,
      incompleteTurnRefs: Object.freeze(incomplete),
    });

    conversationEntities.set(entity.conversationId, {
      source: entity,
      context,
      incomplete,
      published,
    });

    return published;
  };

  /** The published form of one turn: the contract's shape, without the internal field. */
  const publishedTurn = (record: TurnRecord): TurnEntity => {
    const cached = turnEntities.get(record.turnRef);

    if (cached !== undefined && cached.record === record) {
      return cached.entity;
    }

    // The record also says which agent line it belongs to, which the published
    // shape has no slot for. That is deliberate and not a loss: the unread badge
    // is the only reader of the field and it reads the record, not the snapshot.
    const entity: TurnEntity = Object.freeze({
      turnRef: record.turnRef,
      turnId: record.turnId,
      runId: record.runId,
      conversationId: record.conversationId,
      stopReason: record.stopReason,
      open: record.open,
      blocks: record.blocks,
      usage: record.usage,
      ...(record.steps === undefined ? {} : { steps: record.steps }),
      ...(record.inputTokens === undefined ? {} : { inputTokens: record.inputTokens }),
      ...(record.outputTokens === undefined ? {} : { outputTokens: record.outputTokens }),
      ...(record.reasoningTokens === undefined ? {} : { reasoningTokens: record.reasoningTokens }),
      incomplete: record.incomplete,
      startedAt: record.startedAt,
      finishedAt: record.finishedAt,
    });

    turnEntities.set(record.turnRef, { record, entity });

    return entity;
  };

  /**
   * The patch for the fields that moved. A field whose rows are all the
   * references already published is left out, so a change some fold refused
   * cannot advance the revision here. Turns come first: a turn also moves its
   * conversation's list and its "may be missing content" mark.
   */
  const patchOf = (): {
    readonly patch: SnapshotPatch;
    readonly moved: ReadonlyMap<SnapshotMapField, readonly string[]>;
  } => {
    // The patch is written field by field here; the contract's shape is readonly
    // because a published snapshot is, and this is the one place that assembles
    // it before it is published.
    const patch: Record<string, unknown> = {};
    const published = builder.get() as Readonly<Record<string, unknown>>;

    /**
     * Which keys moved, per field, gathered as the patch is written.
     *
     * A field in the patch says "something of this kind changed", which is all a
     * bookmark needs and not enough for a subscriber: a page watching one
     * conversation must not be told that another conversation's turn arrived.
     * Collecting the keys here is free - the two maps being compared are already
     * in hand - so the notification can name what moved instead of a whole kind.
     */
    const moved = new Map<SnapshotMapField, readonly string[]>();

    /**
     * The id a subscription is scoped by, for one row of one field.
     *
     * Most maps are keyed by the same id their readers narrow on. Two are not:
     * turns are keyed by their own ref while a page narrows on the conversation,
     * and blocks are keyed by block id while a page narrows on the turn that
     * holds them. Sending the map key for those would match no subscriber at
     * all - quieter than the bug being fixed, and worse, because the value would
     * simply stop arriving.
     */
    const scopeIdOf = <V>(field: SnapshotMapField, key: string, value: V): string => {
      if (field === "turns") {
        const conversationId = (value as { readonly conversationId?: unknown } | null)
          ?.conversationId;

        return typeof conversationId === "string" && conversationId !== "" ? conversationId : key;
      }

      if (field === "blocks") {
        const turnRef = (value as { readonly turnRef?: unknown } | null)?.turnRef;

        return typeof turnRef === "string" && turnRef !== "" ? turnRef : key;
      }

      return key;
    };

    /** Remember one id that moved, once per field. */
    const noteMoved = <V>(field: SnapshotMapField, key: string, value: V): void => {
      const scopeId = scopeIdOf(field, key, value);

      if (scopeId === "") {
        return;
      }

      const held = moved.get(field);

      if (held === undefined) {
        moved.set(field, [scopeId]);

        return;
      }

      if (!held.includes(scopeId)) {
        moved.set(field, [...held, scopeId]);
      }
    };

    /** Put a field in the patch, unless every one of its rows is already there. */
    const keep = <V>(field: SnapshotMapField, candidate: ReadonlyMap<string, V>): void => {
      const previous = published[field] as ReadonlyMap<string, V> | undefined;

      if (previous !== undefined && sameMap(candidate, previous)) {
        return;
      }

      patch[field] = candidate;

      // A field that had no rows before is wholly new; nothing to compare, and
      // every key in it is one a subscriber has not seen.
      if (previous === undefined) {
        for (const [key, value] of candidate) {
          noteMoved(field, key, value);
        }

        return;
      }

      for (const [key, value] of candidate) {
        if (previous.get(key) !== value) {
          noteMoved(field, key, value);
        }
      }

      // A row that disappeared still moved: a page scoped to it has to hear that
      // its value is gone, or it would keep drawing the last one it was sent.
      for (const [key, value] of previous) {
        if (!candidate.has(key)) {
          noteMoved(field, key, value);
        }
      }
    };

    /**
     * Whether two approval buckets hold the same rows, in the same order, by
     * reference.
     *
     * Order is part of the answer: a page draws waiting approvals in the order they
     * arrived, so a reordering is a visible change even when the set is identical.
     *
     * @param left the bucket the last publish sent
     * @param right the bucket built from the current state
     * @returns `true` when nothing a page can see has moved
     */
    function sameRows(left: readonly ApprovalEntity[], right: readonly ApprovalEntity[]): boolean {
      if (left.length !== right.length) {
        return false;
      }

      return left.every((row, index) => row === right[index]);
    }

    /** Key rows by one of their own fields, keeping the order they arrived in. */
    const keyed = <T>(rows: Iterable<T>, key: (row: T) => string): Map<string, T> => {
      const held = new Map<string, T>();

      for (const row of rows) {
        held.set(key(row), row);
      }

      return held;
    };

    if (dirty.has("turns")) {
      // Keyed by ref, so the comparison sees one entry per turn.
      const held = new Map<string, TurnEntity>();

      for (const record of turns.turns()) {
        held.set(record.turnRef, publishedTurn(record));
      }

      keep("turns", held);

      // A turn that moved also moves its conversation's list.
      dirty.add("conversations");
    }

    if (dirty.has("blocks")) {
      keep(
        "blocks",
        keyed(blocks.blocks(), (entity) => entity.blockId),
      );
    }

    if (dirty.has("conversations")) {
      syncAllTurns();

      const held = new Map<string, ConversationEntity>();

      for (const [conversationId, entity] of conversations.map()) {
        held.set(conversationId, publishedConversation(entity));
      }

      keep("conversations", held);

      // A conversation that left the latest complete list keeps its entity and
      // its last readable row: only its state changes, and that state lives on
      // the table rather than on the published row. So the map comparison above
      // sees nothing move, and without this a page watching that conversation
      // would never be told it is gone - it would keep drawing the row it was
      // last sent for the life of the tab.
      for (const conversationId of conversations.gone()) {
        const entity = held.get(conversationId);

        if (entity !== undefined) {
          noteMoved("conversations", conversationId, entity);
        }
      }
    }

    if (dirty.has("agents")) {
      keep("agents", agents.map());
    }

    if (dirty.has("queues")) {
      keep(
        "queues",
        keyed(queues.queues(), (entity) => entity.conversationId),
      );
    }

    if (dirty.has("subagents")) {
      const held = new Map<string, readonly SubagentEntity[]>();

      for (const conversationId of subagentKeys) {
        held.set(conversationId, subagents.subagents(conversationId) ?? Object.freeze([]));
      }

      keep("subagents", held);
    }

    if (dirty.has("usage")) {
      keep("usage", usageEntities);
    }

    if (dirty.has("approvals")) {
      const held = new Map<string, ApprovalEntity[]>();
      const before = published["approvals"] as ReadonlyMap<string, ApprovalEntity[]> | undefined;

      // Bucketed by agent, because that is the key `entity.approvals` is asked
      // with - not by conversation. The badge counts waiting requests per
      // conversation, a different question that stays on its own path. Waiting
      // rows first, because a page draws the ones somebody still has to answer.
      for (const row of [...approvals.pending(), ...approvals.resolved()]) {
        const bucket = held.get(row.agentId);

        if (bucket === undefined) {
          held.set(row.agentId, [row]);
        } else {
          bucket.push(row);
        }
      }

      // A bucket whose rows are the same objects in the same order is the bucket
      // the last publish sent, so it keeps that array's identity. Without this the
      // map is new on every approval publish -- including one for a different
      // agent -- and `keep` reads every bucket as changed, which wakes every
      // agent's approval bar for a request that is none of its business. The rows
      // are compared by reference because that is exactly how every other field
      // here decides whether anything visible moved.
      if (before !== undefined) {
        for (const [agentId, bucket] of held) {
          const previous = before.get(agentId);

          if (previous !== undefined && sameRows(previous, bucket)) {
            held.set(agentId, previous as ApprovalEntity[]);
          }
        }
      }

      keep("approvals", held);
    }

    if (dirty.has("devices")) {
      keep("devices", devices);
    }

    // Every field above is set only when it holds a map; the optional members
    // are the shape's way of saying "not named", so the assembled value is a
    // patch even though the two spellings differ on whether a field may be
    // `undefined`.
    return { patch: patch as SnapshotPatch, moved };
  };

  /**
   * Republish what moved and tell the subscriptions that read it. A publication
   * with nothing new is not a revision: no subscriber is woken.
   *
   * Two kinds of movement count: a row the snapshot holds, and a derived reading
   * a selector answers from outside the snapshot (the command advertisement).
   * The second one is why this can advance a revision with no patch at all - the
   * revision states what a subscriber reads, and a derived reading is read.
   */
  const publish = (): boolean => {
    if (dirty.size === 0 && derived.size === 0) {
      return false;
    }

    const before = builder.revision;
    const { patch, moved } = patchOf();
    const fields = Object.keys(patch) as SnapshotMapField[];

    dirty.clear();

    // One report for both kinds, so a change that moves a row and a derived
    // reading of that row is one publication and one wake-up per subscriber.
    const report = new Map<SnapshotMapField, readonly string[]>(moved);

    for (const [field, ids] of derived) {
      const known = new Set(report.get(field) ?? []);

      for (const id of ids) {
        known.add(id);
      }

      if (known.size > 0) {
        report.set(field, [...known]);
      }
    }

    derived.clear();

    if (fields.length > 0) {
      builder.next(patch);
    }

    if (builder.revision === before) {
      if (report.size === 0) {
        return false;
      }

      // Nothing in the snapshot moved, but a derived reading did. The revision
      // still has to advance: it is the field a subscriber compares before
      // re-reading, and a frame carrying the old one is dropped.
      builder.advanceDerived();
    }

    // Only the watchers of what moved are told, and only after the revision they
    // would read has advanced: a frame stamped with a stale revision is dropped.
    //
    // The report names the ids, not just the kinds. Naming only the kind would
    // wake every subscriber of it - a page watching one conversation would be
    // re-run because another conversation's turn arrived - and at a few hundred
    // changes a second that is the whole window re-rendering per change.
    const sent = subscriptions.notify(Object.fromEntries(report));

    // Every live subscription this publication did not have to answer: nothing it
    // reads moved. A change that touches one conversation must not cost a frame
    // per open tab, so the number of frames avoided is worth counting next to the
    // number sent.
    counts.coalesced += Math.max(0, subscriptions.stats().subscriptions - sent);

    return true;
  };

  return { publish };
}
