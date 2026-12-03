/**
 * The context pressure one conversation row carries: whose report it is, and
 * whose ceiling it is divided by.
 *
 * Why this is its own module
 *   The conversation map is keyed by id alone, and every agent calls its primary
 *   conversation `default`, so one key stands for two agents' conversations. Both
 *   halves of the reading therefore have to be filed by pair: a usage report
 *   states the agent it was read for, and a ceiling must be filed with the owner
 *   that stated it. Keeping the two maps and the ownership evidence beside each
 *   other is what keeps one agent's figure off the other agent's row; spread
 *   through the store, either half could be read by id again without the other
 *   noticing.
 *
 * Why an id-only write is kept apart
 *   An older caller names no owner. For a conversation id that names one agent
 *   that write still means what it always did, and it is answered from its own map
 *   only while the id is proven unique. Once two agents have named the id, an
 *   ownerless write has no proof of whose ceiling it is: answering it as either
 *   agent's would put a number nobody stated next to somebody's share, so the
 *   reading is "no ceiling" instead.
 *
 * Nothing here reads the engine or publishes: the store calls these members from
 * its own writing paths and attaches the answer to the row it publishes.
 */

import type { ContextView } from "@haruyuki/protocol";

import { asRecord } from "../merge/envelope.js";
import { deriveContextView } from "./context.js";
import {
  LIMIT_LAYER,
  limitsAfter,
  NO_LIMITS,
  readText,
  type ContextLimits,
} from "./store-types.js";

/**
 * How one conversation pair's context pressure is filed and read.
 *
 * The pair is always stated explicitly and the conversation id alone is never
 * enough to answer: the id may name two agents' conversations.
 */
export interface ContextBook {
  /**
   * One agent-conversation pair's pressure, or `null` when neither the pair nor
   * its conversation has stated anything.
   *
   * @param conversationId the conversation the row names
   * @param agentId the agent that owns the row
   * @returns the derived view, or `null` when there is nothing to derive
   */
  contextOf(conversationId: string, agentId: string): ContextView | null;

  /**
   * File one usage report beside the agent it was read for.
   *
   * @param conversationId the conversation the report was read for
   * @param usage the report, as the merge layer wrote it
   * @param owner the agent the report is attributed to, or `null` when nobody
   * proved one; an unattributed report names no pressure
   */
  report(
    conversationId: string,
    usage: Readonly<Record<string, unknown>>,
    owner: string | null,
  ): void;

  /**
   * File one layer of one conversation's ceiling.
   *
   * @param conversationId the conversation the answer is about
   * @param limit the ceiling this layer states, or `null` to clear the layer
   * @param source which layer said it
   * @param agentId the owner the caller proved, when it named one
   */
  writeLimit(
    conversationId: string,
    limit: number | null,
    source: ContextView["source"],
    agentId?: string,
  ): void;

  /**
   * Note the agent every readable row of one page names.
   *
   * @param rows one page of raw conversation rows, untrusted
   */
  noteOwners(rows: readonly Readonly<Record<string, unknown>>[]): void;
}

/**
 * Build one context reading book.
 *
 * @returns the members the store's writing paths call
 */
export function createContextBook(): ContextBook {
  /** The latest usage report per conversation pair. */
  const reports = new Map<string, Readonly<Record<string, unknown>>>();
  /** Derived pressure per pair, so a publication hands back the same object. */
  const views = new Map<
    string,
    {
      readonly report: Readonly<Record<string, unknown>> | null;
      readonly limits: ContextLimits;
      readonly view: ContextView;
    }
  >();
  /**
   * The ceilings one pair has been given, in the contract's layer order.
   *
   * Keyed by the pair rather than by the conversation id: an id-keyed map lets one
   * agent's statement overwrite the other's, and the page then divides one
   * agent's share by the other agent's ceiling. A write that names its owner is
   * filed here.
   */
  const limits = new Map<string, ContextLimits>();
  /**
   * The ceilings a caller filed without naming an owner.
   *
   * Kept apart from {@link limits} because an ownerless write proves nothing about
   * which of two agents sharing an id it belongs to. It answers only for a
   * conversation id that has never named a second agent - the normal case, where
   * the old id-only call still means the same thing - and is ignored once the id
   * is known to be shared.
   */
  const unattributed = new Map<string, ContextLimits>();
  /**
   * The one agent a conversation id has named, or `null` once it has named two.
   *
   * The conversation table is keyed by the id alone and keeps only the latest row,
   * so it cannot answer whether the id is unique. This table keeps the history the
   * key cannot: `undefined` means no row has named the id yet, a string means
   * exactly one agent has, and `null` means two agents share it.
   */
  const owners = new Map<string, string | null>();

  /**
   * The key one pair is filed under.
   *
   * A separator no id may contain keeps two ids that concatenate alike apart.
   */
  const pairKeyOf = (agentId: string, conversationId: string): string =>
    `${agentId}\u0000${conversationId}`;

  /**
   * The ceilings one pair has been given, in the contract's layer order.
   *
   * @param conversationId the conversation the row names
   * @param agentId the agent that owns the row
   * @returns the pair's layers, or the empty set when nothing was filed for it
   */
  const candidatesOf = (conversationId: string, agentId: string): ContextLimits => {
    const attributed = limits.get(pairKeyOf(agentId, conversationId));

    if (attributed !== undefined) {
      return attributed;
    }

    const legacy = unattributed.get(conversationId);

    if (legacy === undefined) {
      return NO_LIMITS;
    }

    // An id-only write names no owner, so it answers only for the one agent the
    // id has ever named. An id two agents share has no proof of whose ceiling
    // this number is, and reporting it as either one would put a number the
    // reader never stated next to somebody's share: unknown is the honest answer.
    return owners.get(conversationId) === agentId ? legacy : NO_LIMITS;
  };

  /**
   * Note the agent a conversation id names, keeping two agents apart.
   *
   * A row, an attributed ceiling and a report all name an agent for an id; the
   * first two distinct agents make the id shared, and no later evidence can make
   * it unique again - an id that named two agents once is exactly the case an
   * id-only answer may not serve.
   *
   * @param conversationId the conversation the fact names
   * @param agentId the agent the fact attributes it to
   */
  const noteOwner = (conversationId: string, agentId: string): void => {
    const held = owners.get(conversationId);

    if (held === undefined) {
      owners.set(conversationId, agentId);

      return;
    }

    if (held !== agentId) {
      owners.set(conversationId, null);
    }
  };

  return {
    contextOf(conversationId, agentId) {
      const key = pairKeyOf(agentId, conversationId);
      const report = reports.get(key) ?? null;
      const candidates = candidatesOf(conversationId, agentId);
      const named =
        candidates.conversationOverride !== null ||
        candidates.agentConfig !== null ||
        candidates.modelCatalog !== null;

      if (report === null && !named) {
        views.delete(key);

        return null;
      }

      const cached = views.get(key);

      if (cached !== undefined && cached.report === report && cached.limits === candidates) {
        return cached.view;
      }

      const view = deriveContextView(report, candidates);

      views.set(key, { report, limits: candidates, view });

      return view;
    },

    report(conversationId, usage, owner) {
      if (owner === null) {
        return;
      }

      reports.set(pairKeyOf(owner, conversationId), usage);
      // A report is evidence about the id as well: an id reported by two agents
      // is an id two agents share, and an id-only ceiling must not answer for it.
      noteOwner(conversationId, owner);
    },

    writeLimit(conversationId, limit, source, agentId) {
      // The owner the caller proved wins. An id-only call is attributed to the one
      // agent the id has named - the old id-only behaviour for a normal unique id,
      // and the same rule the usage path uses for a report that names no reporter.
      // An id that has named two agents has no such attribution, and the write is
      // kept aside so it can never answer as either agent's ceiling.
      const owner = readText(agentId) ?? owners.get(conversationId) ?? null;
      const value = typeof limit === "number" && Number.isFinite(limit) && limit > 0 ? limit : null;

      // A later call overwrites an earlier one: the three slots are three answers
      // to one question, and the newest answer for a layer wins. A source this
      // layer does not know clears all three rather than guessing.
      const current =
        owner === null
          ? (unattributed.get(conversationId) ?? NO_LIMITS)
          : (limits.get(pairKeyOf(owner, conversationId)) ?? NO_LIMITS);
      const next = limitsAfter(current, LIMIT_LAYER[source], value);

      if (owner === null) {
        unattributed.set(conversationId, next);

        return;
      }

      limits.set(pairKeyOf(owner, conversationId), next);
      // A ceiling filed for a pair is evidence about the id as well: two
      // attributed writes naming one id with two agents prove it shared.
      noteOwner(conversationId, owner);
    },

    noteOwners(rows) {
      for (const row of rows) {
        const record = asRecord(row);
        const id = record === null ? null : readText(record["id"]);
        const agentId = record === null ? null : readText(record["agent_id"]);

        if (id !== null && agentId !== null) {
          noteOwner(id, agentId);
        }
      }
    },
  };
}
