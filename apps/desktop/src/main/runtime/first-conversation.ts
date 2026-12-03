/**
 * The one hand-off that initializes an agent's first conversation.
 *
 * ## Why one owner
 *
 * A created agent has no stored permission tier until a bind states one. The bind
 * that does so is the settings page's explicit hand-off: it switches the runtime
 * with `mode: "standard"`, reads the tier back, repairs an absent or unrecognised
 * value, and only then clears the marker that says the agent still needs this.
 * Every other bind deliberately omits `mode`, because re-stating the default on
 * each rebind would undo a tier the reader chose after the first bind.
 *
 * The ordinary entries -- the rail's new conversation, the empty state, the
 * setup guide's hand-off -- create a conversation through the create action
 * (`CONVERSATION_ACTION_CAPABILITIES.create`), and until this module existed
 * nothing initialized the agent behind it. The
 * first send then met the marker-based refusal in the runtime's send path, which
 * is correct for an uninitialized agent and wrong for a reader who never opened
 * Settings. So the hand-off has exactly one implementation and two callers: the
 * settings page's `bindAgent`, and the creation route's `initializeConversation`.
 *
 * ## Why `initializeConversation` can be a no-op
 *
 * A normal entry creates conversations for agents that are already initialized,
 * and those must not pay a bind and a tier read on every click. The marker (and
 * the in-process created-agent flag, and the zero-history evidence) answer
 * whether this agent still needs the first conversation; when none of them says
 * so, nothing is sent. A caller never has to know the marker rules.
 *
 * ## Why the connection generation is checked between every step
 *
 * The hand-off awaits between the marker read, the switch, the tier check and
 * the marker clear, so the connection is asked again at each boundary rather
 * than trusted from the start. A pair verified against a replaced connection
 * belongs to a host the caller never asked about: nothing is cleared, remembered
 * or marked initialized on the strength of that reading.
 *
 * ## Why a failure keeps the marker
 *
 * Clearing the marker is the statement "this agent's tier is verified". A bind
 * that failed, or whose connection moved, proves nothing, so the marker stays
 * and the next attempt (a retry from the rail, or the settings page) still
 * initializes. The caller reports the refusal; this module never retries a
 * switch that may already have been applied.
 */

import type { ProviderSettingsActions } from "@haruyuki/core";

import type { PendingAgents } from "./settings-pending.js";
import {
  ensureTier,
  handOffIfMoved,
  retryUnsentBind,
  type BindSessionDeps,
} from "./settings-readiness.js";

/** One agent and conversation, in the engine's own ids. */
export interface ConversationPair {
  /** The engine's id for the agent. */
  readonly agentId: string;
  /** The engine's id for the conversation the bind produced. */
  readonly conversationId: string;
}

/** Whether one hand-off produced a pair, or why it did not. */
export type FirstConversationResult =
  | { readonly ok: true; readonly pair: ConversationPair }
  | { readonly ok: false; readonly detail: string };

/** What one hand-off needs from the process that owns it. */
export interface FirstConversationDeps {
  /** The settings route's explicit bind: `CONVERSATION_ACTION_CAPABILITIES.bind` through the dispatcher. */
  readonly bind: ProviderSettingsActions["bindAgent"];
  /** The marker store the send path reads too; it must be the same instance. */
  readonly pending: PendingAgents;
  /** The connection generation this process is serving. */
  readonly generation: () => number;
  /** The shared session verbs the tier check needs, fenced to the connection. */
  readonly bindSession: BindSessionDeps;
  /** Remember the pair the ordinary Composer's next send must use. */
  readonly rememberConversation: (pair: ConversationPair) => void;
}

/** The handle the process keeps for one engine connection. */
export interface FirstConversation {
  /**
   * Record that this process created an agent whose tier is not verified yet.
   *
   * Called by the explicit create only, and only after the engine answered with
   * an id: an agent created elsewhere can still carry the durable marker, but
   * this process has no in-memory record of it either way.
   *
   * @param agentId the agent the engine just created
   */
  noteCreated(agentId: string): void;

  /**
   * The settings page's hand-off: bind the agent's direct conversation.
   *
   * @param agentId the agent the reader chose
   * @returns the bound pair, or the refusal
   */
  bind(agentId: string): Promise<FirstConversationResult>;

  /**
   * Initialize a conversation an ordinary entry just created.
   *
   * @param agentId the agent the conversation belongs to
   * @param conversationId the conversation the entry created or reused
   * @param zeroHistory whether the engine reported no history at all for this
   *   agent: an old home predates the marker, and that state needs the same
   *   safe starting tier as a created agent
   * @returns the pair, or the refusal; a no-op success when nothing is needed
   */
  initialize(
    agentId: string,
    conversationId: string,
    zeroHistory: boolean,
  ): Promise<FirstConversationResult>;
}

/**
 * Build the hand-off for one command path.
 *
 * @param deps the bind, the marker store and the connection facts
 * @returns the handle whose two entry points run the same steps
 */
export function createFirstConversation(deps: FirstConversationDeps): FirstConversation {
  /** Agents created in this process whose tier has not been verified yet. */
  const createdAgents = new Map<string, { initialized: boolean }>();
  /** Hand-offs in flight, keyed by the request so two clicks share one answer. */
  const inFlight = new Map<string, Promise<FirstConversationResult>>();
  /**
   * Different requests must not bind at the same time.
   *
   * Each hand-off ends with `rememberConversation`, and the settings page treats
   * that remembered pair as what it is showing. Two concurrent hand-offs would
   * each verify their own tier and then race the remembered pair, so one would
   * leave the page on a pair whose tier was never verified.
   */
  let tail: Promise<void> = Promise.resolve();

  /**
   * Run one hand-off after the previous one, deduping an identical request.
   *
   * @param key the request identity concurrent callers share
   * @param operation the hand-off to run
   * @returns the shared answer
   */
  function run(
    key: string,
    operation: () => Promise<FirstConversationResult>,
  ): Promise<FirstConversationResult> {
    const existing = inFlight.get(key);
    if (existing !== undefined) return existing;

    const result = tail.then(operation);
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    const tracked = result.finally(() => inFlight.delete(key));
    inFlight.set(key, tracked);
    return tracked;
  }

  /**
   * The steps every first bind shares.
   *
   * @param agentId the agent to initialize
   * @param conversationId the conversation to bind, or `undefined` for the
   *   agent's direct one
   * @param zeroHistory whether a zero-history agent needs the safe starting tier
   * @returns the verified pair, or the refusal
   */
  async function handOff(
    agentId: string,
    conversationId: string | undefined,
    zeroHistory: boolean,
  ): Promise<FirstConversationResult> {
    // The connection this hand-off belongs to, captured before the first request:
    // every step below must still be associating the pair with it.
    const generation = deps.generation();
    const created = createdAgents.get(agentId);
    const pendingState = await deps.pending.read(agentId);

    // A store that cannot be read cannot prove the agent is configured. The same
    // fail-closed rule the send path uses applies here: only a positive answer
    // lets the hand-off decide it has nothing to do.
    if (pendingState === "unreadable") {
      return { ok: false, detail: "the agent's starting tier marker could not be read" };
    }

    const createdWithoutTier = created !== undefined && !created.initialized;
    const needsTier = pendingState === "pending" || createdWithoutTier || zeroHistory;

    // The created-conversation route runs for every new chat. An agent whose tier
    // is already verified needs none of the requests below.
    if (conversationId !== undefined && !needsTier) {
      return { ok: true, pair: { agentId, conversationId } };
    }

    const wasCreated = created !== undefined || pendingState === "pending" || zeroHistory;
    const mustStateTier = needsTier;

    // The marker read awaits, so the connection may already be replaced.
    const movedBeforeSwitch = handOffIfMoved(generation, deps.generation);
    if (movedBeforeSwitch !== null) return movedBeforeSwitch;

    // On a fresh profile the agent's channel is published ahead of its socket, so
    // the first switch can overtake the dial and be refused before it is written.
    // That one refusal proves nothing was sent and is retried, bounded and fenced
    // to this connection; every other refusal is returned on the first answer,
    // because it may already have been applied.
    const result = await retryUnsentBind(
      () =>
        deps.bind({
          agentId,
          ...(conversationId === undefined ? {} : { conversationId }),
          // A created agent that has not been verified yet states the safe tier,
          // even after a reconnect or a full process restart. Once verified, an
          // existing pair is rebound without a mode field, which preserves the
          // tier already stored for its session.
          ...(mustStateTier ? { mode: "standard" as const } : {}),
        }),
      { generation, current: deps.generation },
    );

    if (!result.ok) {
      return { ok: false, detail: result.error.message };
    }

    // The switch answered for the connection this hand-off started under. If that
    // connection was replaced while it travelled, the pair now belongs to a host
    // this hand-off never asked, so nothing is verified, cleared or remembered
    // against it.
    const movedAfterSwitch = handOffIfMoved(generation, deps.generation);
    if (movedAfterSwitch !== null) return movedAfterSwitch;

    const pair: ConversationPair = {
      agentId: result.value.runtime.agent_id,
      conversationId: result.value.runtime.conversation_id,
    };

    // Re-read even after a reconnect: an empty preference must become the safe
    // tier, never the engine's own default. A created (or zero-history) agent is
    // strict: no confirmation means no Composer. An initialized agent whose
    // status cannot be read keeps the engine's stored choice.
    const tier = await ensureTier(pair, wasCreated, mustStateTier, deps.bindSession);

    if (!tier.ok) return tier;

    // Verified against this connection, so a replaced one must not have its
    // marker cleared on the strength of that reading.
    const movedAfterTier = handOffIfMoved(generation, deps.generation);
    if (movedAfterTier !== null) return movedAfterTier;

    if (pendingState === "pending" && !(await deps.pending.clear(agentId))) {
      return {
        ok: false,
        detail: "the agent's safe tier was verified but its pending marker could not be cleared",
      };
    }

    // The clear awaits too, and a remembered pair is what the page shows.
    const movedAfterMarker = handOffIfMoved(generation, deps.generation);
    if (movedAfterMarker !== null) return movedAfterMarker;

    if (created !== undefined) created.initialized = true;

    deps.rememberConversation(pair);

    return { ok: true, pair };
  }

  return {
    noteCreated(agentId: string): void {
      createdAgents.set(agentId, { initialized: false });
    },

    bind(agentId: string): Promise<FirstConversationResult> {
      return run(agentId, () => handOff(agentId, undefined, false));
    },

    initialize(
      agentId: string,
      conversationId: string,
      zeroHistory: boolean,
    ): Promise<FirstConversationResult> {
      return run(`${agentId}\u0000${conversationId}`, () =>
        handOff(agentId, conversationId, zeroHistory),
      );
    },
  };
}
