/**
 * The view selectors: the derived values a page renders, assembled from
 * the parts that already own each rule.
 *
 * A page never recomputes a derived value. It asks for one by name, this module
 * runs it against the current snapshot, and the answer travels back as a
 * selector result. There is deliberately no business rule in this file: the
 * navigation order belongs to the navigation builder, the badge arithmetic to
 * the badge reader, the subagent walk to the forest builder, the capability
 * verdicts to the capability table. What this module owns is the seam between
 * those parts and the request shape the contract declares - which selector takes
 * which keys, and what each one returns.
 *
 * Three properties hold for every selector here:
 *
 * - **Never throws.** The caller is a frame handler; a selector that throws
 *   would cost the session, and a page asked for a value it cannot have. A
 *   handler that fails internally reports no value instead.
 * - **A missing value is not an error.** A conversation that is not held, an
 *   agent nothing has been heard of, a context that never arrived: each answers
 *   with the empty form its own return type allows (`null`, `[]`, or zeroes),
 *   because "nothing yet" is a state a page draws, not a failure.
 * - **Three codes, and only those three.** A name outside the contract is
 *   `SESSION_UNKNOWN_SELECTOR`; a request whose parameters do not have the
 *   declared shape is `SESSION_BAD_PARAMS`; a snapshot that cannot be read at
 *   all is `SESSION_UNAVAILABLE`.
 */

import type { ConversationRowView, NavView, SessionSnapshot } from "@haruyuki/protocol";
import {
  SESSION_BAD_PARAMS,
  SESSION_UNAVAILABLE,
  SESSION_UNKNOWN_SELECTOR,
} from "@haruyuki/protocol";

import type { ReloadAvailability } from "../device.js";
import type { ModCatalogSnapshot, ModTarget } from "../mod-commands.js";
import type { SkillCatalogSnapshot } from "../skill-declarations.js";
import { buildNavView, type NavBadgeReading } from "../nav.js";
import type { UnreadBadge } from "../unread.js";
import type { SelectorOutcome } from "./entity.js";
import { agentBadgesOf, createBadgeReader } from "./view-badges.js";
import { capabilitiesOf } from "./view-capabilities.js";
import { createConversationFacts } from "./view-conversation.js";
import { pendingApprovalsOf } from "./view-approvals.js";
import { attempt, readId, readIdList, readParams } from "./view-reads.js";
import { subagentTreeOf } from "./view-subagent.js";

/**
 * The outcome shape is the entity selectors' declaration, imported rather than
 * restated: the assembly tries one table and then the other, so a field added
 * to one copy and not the other would show up as "half the selectors answer in
 * a shape the caller does not expect". Re-exported under this module's name
 * because a caller that only holds the view table should not have to reach
 * into its neighbour for the type of what it gets back.
 */
export type { SelectorOutcome };

/** The names, in contract order. The table is the contract; this is it. */
export const VIEW_SELECTOR_NAMES = [
  "view.nav",
  "view.conversationRow",
  "view.context",
  "view.tabActivity",
  "view.subagentTree",
  "view.agentBadges",
  "view.capabilities",
  "view.pendingApprovals",
  "view.queuedCount",
] as const;

/**
 * The names this table answers that the renderer contract does not declare.
 *
 * `view.reloadAvailability` is delivered to the shell's own composition, not to
 * the signed selector list: the command advertisement is a connection fact that
 * lives outside the session snapshot, and adding it to the contract would be a
 * wire change. Keeping it in its own list means the contract-parity assertion in
 * this module's test still compares the table with the contract rather than with
 * itself, and a reader can tell at a glance which names a page is allowed to ask
 * for.
 */
export const INTERNAL_VIEW_SELECTOR_NAMES = [
  "view.reloadAvailability",
  "view.supportedCommands",
  "view.modCommands",
  "view.availableSkills",
] as const;

/** Every name the table answers, contract names first. */
export const ALL_VIEW_SELECTOR_NAMES = [
  ...VIEW_SELECTOR_NAMES,
  ...INTERNAL_VIEW_SELECTOR_NAMES,
] as const;

/** One of the names above. */
export type ViewSelectorName = (typeof ALL_VIEW_SELECTOR_NAMES)[number];

/**
 * What the selectors need from the assembly.
 *
 * `snapshot` is the only required member: it is the one source every selector
 * reads. The rest are collaborator seams for values whose owner lives outside
 * the snapshot - the badge counter is a mutable table the store holds, the
 * conversation states live in the conversation table, and whether a
 * conversation is writing has no entity slot of its own. Each is optional:
 * with none of them injected the selectors still answer, using the snapshot and
 * documented defaults, so a test can run this module alone.
 */
export interface ViewSelectorDeps {
  /** The current snapshot; called once per run. */
  readonly snapshot: () => SessionSnapshot;
  /**
   * The merged badge for one agent's conversation, as the unread counter
   * reports it.
   *
   * When injected it is the authority for both the unread figure and the
   * pending-approval figure, because the two are counted by the same table. The
   * agent is part of the question: every agent names its primary conversation
   * `default`, so a reading asked by conversation alone merges two agents.
   */
  readonly badgeOf?: (
    agentId: string | null,
    conversationId: string,
  ) => Partial<UnreadBadge> | null | undefined;
  /** Whether one conversation is currently writing. Falls back to its open turns. */
  readonly streamingOf?: (conversationId: string) => boolean;
  /**
   * One conversation's table state (`ok` / `gone` / `unreadable`).
   *
   * Kept as a seam rather than a snapshot field because the state is the
   * conversation table's, not the entity's: an entity stays after its row left
   * the list, and only the table knows which of the two happened.
   */
  readonly conversationStateOf?: (
    conversationId: string,
  ) => ConversationRowView["state"] | null | undefined;
  /** The engine's reported version, for composing a capability table. */
  readonly engineVersion?: () => string | null;
  /**
   * Whether one agent's runtime currently advertises the reload command.
   *
   * This is the one view value whose owner lives outside the snapshot: the
   * advertisement belongs to the connection that sent it, not to a conversation
   * row, and the device entity has no slot for it. Given, the internal selector
   * answers with it; absent, the selector answers `unknown`, which is the honest
   * default for a table run with no device fold behind it.
   */
  readonly reloadAvailabilityOf?: (agentId: string) => ReloadAvailability;
  readonly supportedCommandsOf?: (agentId: string) => readonly string[] | null;
  readonly modCommandsOf?: (target: ModTarget) => ModCatalogSnapshot | null;
  readonly skillsOf?: (target: ModTarget) => SkillCatalogSnapshot | null;
}

/** The selector table. */
export interface ViewSelectors {
  /**
   * The names this table answers: contract names first, then the internal ones.
   *
   * A consumer that needs the renderer's vocabulary reads
   * {@link VIEW_SELECTOR_NAMES}; this list is the table's own surface, which is
   * what "does this name route here" is asked against.
   */
  readonly names: readonly string[];
  /** Whether this table answers for one name. */
  has(selector: string): boolean;
  /**
   * Run one selector.
   *
   * @param selector a name from the contract
   * @param params the parameters that name declares
   * @returns the value, or the one code that says why there is none
   */
  run(selector: string, params: Readonly<Record<string, unknown>>): SelectorOutcome;
}

/** One handler: it reads its own parameters and never throws outward. */
type ViewHandler = (params: unknown) => SelectorOutcome;

/** A refusal no handler needs to construct by hand. */
const BAD_PARAMS: SelectorOutcome = { ok: false, code: SESSION_BAD_PARAMS };
const UNAVAILABLE: SelectorOutcome = { ok: false, code: SESSION_UNAVAILABLE };

/**
 * Build the view selectors over one assembly.
 *
 * @param deps the snapshot source and the optional collaborator seams
 * @returns the table, with the names it answers for
 */
export function createViewSelectors(deps: ViewSelectorDeps): ViewSelectors {
  /** The snapshot, or `null` when the source itself cannot be read. */
  const snapshotOrNull = (): SessionSnapshot | null => attempt(() => deps.snapshot(), null);

  /** The command advertisement for one agent, or `unknown` with no owner wired. */
  const reloadAvailabilityOf = (agentId: string): ReloadAvailability => {
    const read = deps.reloadAvailabilityOf;

    if (read === undefined) {
      return "unknown";
    }

    const answer = attempt(() => read(agentId), "unknown");

    return answer === "supported" || answer === "unsupported" || answer === "unknown"
      ? answer
      : "unknown";
  };

  /** The conversation facts, over the seams whose owners live outside the snapshot. */
  const facts = createConversationFacts({
    streamingOf: deps.streamingOf,
    conversationStateOf: deps.conversationStateOf,
  });

  /** The badge reader, over the unread counter when one is wired. */
  const badgeOf = createBadgeReader(deps.badgeOf);

  /**
   * The only agent a snapshot holds, or `null` when there is none or more than
   * one.
   *
   * A legacy request may name no agent. Inside a one-agent session the owner is
   * not a guess: it is the only answer the snapshot contains, which is what the
   * single-agent boundary keeps working. With two agents the same reading would
   * be a guess, so it is refused and the figures read as unknown.
   */
  const soleAgentId = (snapshot: SessionSnapshot): string | null => {
    if (snapshot.agents.size !== 1) {
      return null;
    }

    const first = snapshot.agents.keys().next();

    return first.done === true ? null : first.value;
  };

  /**
   * The agent a read is scoped to.
   *
   * A request that names one wins. A legacy request falls back to the sole agent
   * of a one-agent snapshot; otherwise the reading is unattributed, which the
   * badge reader answers as zero rather than borrowing another agent's count.
   */
  const scopeAgentOf = (
    bag: Readonly<Record<string, unknown>> | null,
    snapshot: SessionSnapshot,
  ): string | null => (bag === null ? null : readId(bag["agentId"])) ?? soleAgentId(snapshot);

  /**
   * The agent owning one conversation, for a read that names the conversation
   * only.
   *
   * The conversation entity records its owner, so a named conversation is
   * answered exactly. A caller that names no agent and no owner is left
   * unattributed; the sole-agent fallback is the only inference made.
   */
  const ownerAgentOf = (
    bag: Readonly<Record<string, unknown>> | null,
    conversationId: string,
    snapshot: SessionSnapshot,
  ): string | null => {
    const named = bag === null ? null : readId(bag["agentId"]);

    if (named !== null) {
      return named;
    }

    const entity = snapshot.conversations.get(conversationId) ?? null;

    return (
      (entity === null ? null : readId(attempt(() => entity.agentId, null))) ??
      soleAgentId(snapshot)
    );
  };

  /** The engine's reported version, or the empty string with no owner wired. */
  const engineVersion = (): string =>
    deps.engineVersion === undefined ? "" : attempt(() => deps.engineVersion?.() ?? "", "");

  const handlers: Readonly<Record<string, ViewHandler>> = {
    "view.nav": (params): SelectorOutcome => {
      const snapshot = snapshotOrNull();

      if (snapshot === null) {
        return UNAVAILABLE;
      }

      const bag = readParams(params);
      const agentId = bag === null ? null : readId(bag["agentId"]);
      const pinned = bag === null ? null : readIdList(bag["pinned"]);
      const hasMore = bag === null ? undefined : bag["hasMore"];

      if (agentId === null || pinned === null || typeof hasMore !== "boolean") {
        return BAD_PARAMS;
      }

      const agent = snapshot.agents.get(agentId) ?? null;
      const rows = agent === null ? [] : facts.navRowsOf(agent, snapshot, badgeOf);
      const badge: (agentId: string | null, conversationId: string) => NavBadgeReading = (
        ownerId,
        conversationId,
      ) => badgeOf(ownerId, conversationId, snapshot);

      // The builder owns the order: pinned first, engine order inside each
      // half. It also carries each row's state alongside the protocol's row, so
      // a page can draw a departed conversation without a second lookup.
      const value: NavView = buildNavView({
        agentId,
        rows: rows.map((row) => ({ ...row })),
        pinned,
        hasMore,
        badgeOf: badge,
        streamingOf: (conversationId) => facts.streamingOf(conversationId, snapshot),
        // A conversation may be missing content; the turn table folded that
        // answer onto the entity, so it is read from there rather than inferred
        // from how many turns happen to be open.
        incompleteOf: (conversationId) =>
          // `.length` is a number whenever the entity exists, so this `?? 0` is
          // a missing-conversation case, not a missing count: no entity means no
          // incomplete turns to report, which is a determined zero.
          (snapshot.conversations.get(conversationId)?.incompleteTurnRefs.length ?? 0) > 0,
      });

      return { ok: true, value };
    },

    "view.conversationRow": (params): SelectorOutcome => {
      const snapshot = snapshotOrNull();

      if (snapshot === null) {
        return UNAVAILABLE;
      }

      const bag = readParams(params);
      const conversationId = bag === null ? null : readId(bag["conversationId"]);

      if (conversationId === null) {
        return BAD_PARAMS;
      }

      const conversation = snapshot.conversations.get(conversationId) ?? null;
      const ownerId = ownerAgentOf(bag, conversationId, snapshot);

      const value: ConversationRowView = Object.freeze({
        conversationId,
        title: facts.titleOf(conversation),
        state: facts.stateOf(conversationId, snapshot),
        streaming: facts.streamingOf(conversationId, snapshot),
        approvals: badgeOf(ownerId, conversationId, snapshot).approvals,
      });

      return { ok: true, value };
    },

    "view.context": (params): SelectorOutcome => {
      const snapshot = snapshotOrNull();

      if (snapshot === null) {
        return UNAVAILABLE;
      }

      const bag = readParams(params);
      const conversationId = bag === null ? null : readId(bag["conversationId"]);

      if (conversationId === null) {
        return BAD_PARAMS;
      }

      // A request may name the agent beside the conversation. A pair whose owner
      // half is present but cannot be an id is not the declared shape: answering
      // it as if nobody had been named would attribute a figure the caller never
      // proved.
      const namesAgent = bag !== null && Object.hasOwn(bag, "agentId");
      const namedAgentId = bag === null ? null : readId(bag["agentId"]);

      if (namesAgent && namedAgentId === null) {
        return BAD_PARAMS;
      }

      // Published, not recomputed: the denominator rule runs where the usage
      // report is folded in, and a second call to it here would let two
      // percentages disagree about one conversation.
      const conversation = snapshot.conversations.get(conversationId) ?? null;

      // The pair is answered only when the row proves it. The conversation map is
      // keyed by id alone, and every agent calls its primary conversation
      // `default`: one key then holds one row while two agents name it, so a
      // figure the row does not own is another agent's reading. The owner resolves
      // the way every other pair-scoped row resolves it - the named agent wins,
      // otherwise the row's own - and a mismatch answers "no reading" rather than
      // borrowing the value.
      const ownerId = ownerAgentOf(bag, conversationId, snapshot);

      if (conversation !== null && ownerId !== null && conversation.agentId !== ownerId) {
        return { ok: true, value: null };
      }

      return { ok: true, value: conversation?.context ?? null };
    },

    "view.tabActivity": (params): SelectorOutcome => {
      const snapshot = snapshotOrNull();

      if (snapshot === null) {
        return UNAVAILABLE;
      }

      const bag = readParams(params);
      const instanceId = bag === null ? null : readId(bag["instanceId"]);
      const conversationId = bag === null ? null : readId(bag["conversationId"]);

      if (instanceId === null || conversationId === null) {
        return BAD_PARAMS;
      }

      // The instance is what the subscription is keyed on; the figures are the
      // pair's, because a tab shows one agent's conversation and every agent
      // calls its primary conversation `default`.
      const ownerId = scopeAgentOf(bag, snapshot);
      const figures = badgeOf(ownerId, conversationId, snapshot);

      return {
        ok: true,
        value: Object.freeze({
          streaming: facts.streamingOf(conversationId, snapshot),
          approvals: figures.approvals,
          unread: figures.unread,
        }),
      };
    },

    "view.subagentTree": (params): SelectorOutcome => {
      const snapshot = snapshotOrNull();

      if (snapshot === null) {
        return UNAVAILABLE;
      }

      const bag = readParams(params);
      const conversationId = bag === null ? null : readId(bag["conversationId"]);

      if (conversationId === null) {
        return BAD_PARAMS;
      }

      return { ok: true, value: subagentTreeOf(conversationId, snapshot) };
    },

    "view.agentBadges": (params): SelectorOutcome => {
      // No parameters are declared for this row, so none are read: a caller
      // that sends some is not refused for it.
      void params;

      const snapshot = snapshotOrNull();

      if (snapshot === null) {
        return UNAVAILABLE;
      }

      return { ok: true, value: agentBadgesOf(snapshot, badgeOf) };
    },

    "view.capabilities": (params): SelectorOutcome => {
      const snapshot = snapshotOrNull();

      if (snapshot === null) {
        return UNAVAILABLE;
      }

      const bag = readParams(params);
      const agentId = bag === null ? null : readId(bag["agentId"]);

      if (agentId === null) {
        return BAD_PARAMS;
      }

      const agent = snapshot.agents.get(agentId) ?? null;

      return { ok: true, value: capabilitiesOf(agent, engineVersion) };
    },

    "view.pendingApprovals": (params): SelectorOutcome => {
      const snapshot = snapshotOrNull();

      if (snapshot === null) {
        return UNAVAILABLE;
      }

      const bag = readParams(params);
      const agentId = bag === null ? null : readId(bag["agentId"]);

      if (agentId === null) {
        return BAD_PARAMS;
      }

      // An agent nothing has been heard of is an ordinary empty answer, like a
      // conversation with no subagent runs: "nothing is waiting" is a state a
      // page draws, not a caller mistake.
      return {
        ok: true,
        value: pendingApprovalsOf(agentId, snapshot, readId(bag?.["conversationId"])),
      };
    },

    "view.queuedCount": (params): SelectorOutcome => {
      const snapshot = snapshotOrNull();

      if (snapshot === null) {
        return UNAVAILABLE;
      }

      const bag = readParams(params);
      const conversationId = bag === null ? null : readId(bag["conversationId"]);

      if (conversationId === null) {
        return BAD_PARAMS;
      }

      // The queue's own length, read off the entity the fold published. Nothing
      // is counted from frame text here, and nothing is summed across
      // conversations: a page asks about the conversation it is drawing, and a
      // count from somebody else's queue would be a figure about a page the
      // reader cannot see.
      //
      // A conversation with no queue row yet answers zero rather than refusing.
      // That is the difference from `entity.queue`, which keeps "no queue frame
      // has arrived" apart from "nothing is queued" by refusing the first; this
      // row exists for a line that may only appear when something is waiting, so
      // an absent row has to mean an empty queue and an empty queue has to draw
      // nothing. A refusal would make the page choose between inventing a zero
      // and showing an error for the ordinary state of a session that has just
      // started.
      const queue = snapshot.queues.get(conversationId) ?? null;

      return { ok: true, value: queue === null ? 0 : queue.count };
    },

    "view.reloadAvailability": (params): SelectorOutcome => {
      // Internal: not in the renderer contract, so a page never names it. The
      // answer is one of three words, and the generation it belongs to is the
      // envelope's - the table stamps that on every frame, this selector does
      // not invent one.
      //
      // No snapshot is read: the advertisement is a connection fact, and
      // refusing when the snapshot is unavailable would make one owner's
      // failure hide another owner's answer.
      const bag = readParams(params);
      const agentId = bag === null ? null : readId(bag["agentId"]);

      if (agentId === null) {
        return BAD_PARAMS;
      }

      return { ok: true, value: reloadAvailabilityOf(agentId) };
    },
    "view.supportedCommands": (params): SelectorOutcome => {
      const bag = readParams(params);
      const agentId = bag === null ? null : readId(bag["agentId"]);
      if (agentId === null) return BAD_PARAMS;
      return { ok: true, value: deps.supportedCommandsOf?.(agentId) ?? null };
    },
    "view.modCommands": (params): SelectorOutcome => {
      const bag = readParams(params);
      const agentId = bag === null ? null : readId(bag["agentId"]);
      const conversationId = bag === null ? null : readId(bag["conversationId"]);
      if (agentId === null || conversationId === null) return BAD_PARAMS;
      return { ok: true, value: deps.modCommandsOf?.({ agentId, conversationId }) ?? null };
    },
    "view.availableSkills": (params): SelectorOutcome => {
      const bag = readParams(params);
      const agentId = bag === null ? null : readId(bag["agentId"]);
      const conversationId = bag === null ? null : readId(bag["conversationId"]);
      if (agentId === null || conversationId === null) return BAD_PARAMS;
      return { ok: true, value: deps.skillsOf?.({ agentId, conversationId }) ?? null };
    },
  };

  return {
    names: ALL_VIEW_SELECTOR_NAMES,

    has(selector) {
      return typeof selector === "string" && Object.hasOwn(handlers, selector);
    },

    run(selector, params) {
      const handler =
        typeof selector === "string" && Object.hasOwn(handlers, selector)
          ? handlers[selector]
          : undefined;

      if (handler === undefined) {
        return { ok: false, code: SESSION_UNKNOWN_SELECTOR };
      }

      try {
        return handler(params);
      } catch {
        // A read path must not take the session down. A handler that fails this
        // way is a bug, and reporting "no value" is the smallest failure a page
        // can be shown.
        return UNAVAILABLE;
      }
    },
  };
}
