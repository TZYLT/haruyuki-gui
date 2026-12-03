/**
 * The four facts a workspace surface shows about the session it is looking at:
 * the permission tier the engine reports, the context pressure of the selected
 * conversation, the requests waiting for a decision, and how much that
 * conversation has in flight.
 *
 * Why this is its own module
 *   Each fact has a source of its own, a scope of its own and its own answer to
 *   "we cannot know". Left to the surfaces, the status bar and the sidebar would
 *   each decide whether a reading still describes the selection on screen, and
 *   two surfaces would disagree in exactly the state a reader stares at longest:
 *   a child that just went away. The rules are stated once, here.
 *
 * Where each fact comes from
 *
 *   permission   The engine's own device view for the selected agent
 *                (`entity.device`, `view.permissionMode`). It is a reported fact,
 *                not a readback of a write, so nothing here asks the engine to
 *                confirm a tier: the mode is shown verbatim, and a mode the
 *                engine never reported is unknown rather than "standard".
 *
 *   context      The store's derived context pressure for one conversation
 *                (`view.context`, folded from the conversation row and the usage
 *                report). The protocol's own `ContextView` is reused rather than
 *                re-described.
 *
 *   approvals    The store's approval set: `view.pendingApprovals`, scoped by the
 *                subscription to the selected agent (and to the selected
 *                conversation when there is one, including the runs that
 *                conversation delegated). Rows that already have a decision are
 *                not waiting and never count.
 *
 *   concurrency  The selected conversation's running work, read on demand from two
 *                scoped selectors: the turns still open (`entity.turns`, counted
 *                where `open` is true) and the subagent runs the engine reports as
 *                running (`entity.subagents`). A queued message is not running, so
 *                the queue is not part of this fact; a figure the store has not
 *                answered stays unknown instead of becoming a zero. The counts are
 *                this conversation's, not a home-wide total: a home-wide number
 *                would mean reading every conversation the agent owns.
 *
 * Scope: canonical home, then the selected agent, then an optional conversation
 *
 *   - Home is the outermost key. The reading states the home whose child folded
 *     it; a reading for another home is refused rather than painted, so a child
 *     switch cannot leave the previous workspace's numbers on screen.
 *   - The agent is the selection. A fact about another agent is not a fact about
 *     this one; the reading's agent-scoped rows are filtered to the selection,
 *     and a conversation the session files under a different agent is refused as
 *     out of scope instead of being shown as this agent's.
 *   - The conversation narrows the two per-conversation facts when the surface
 *     has one. With no conversation selected, approvals still answer for the
 *     whole agent while permission, context and concurrency say why they cannot:
 *     permission and context are about one session, and the live activity the
 *     store can keep small is the selected conversation's, not a home-wide sum.
 *
 * Read generations
 *   Every snapshot states the connection generation it describes. The source
 *   behind {@link SessionFactSource} owns the frame discipline that makes a
 *   generation real: it names each subscription with an instanceId built from the
 *   home and the generation, matches pushes on instance, selector, epoch and
 *   revision, and matches on-demand answers on the newest request id with the same
 *   epoch/revision rule; anything older is dropped. A snapshot therefore never
 *   mixes an answer read under an older connection with the current scope; this
 *   module only has to refuse a reading whose home disagrees with the connection.
 *
 * Unknown, and what is kept when the child goes away
 *   "Unknown" is a reason, never a zero: a count of zero requests or zero running
 *   turns is a fact, and a store that has not answered yet is not the same
 *   statement.
 *
 *   None of the four facts is retained. Each describes a running session, so a
 *   snapshot taken while the child is gone says `disconnected` instead of
 *   freezing the last numbers and letting them age into a lie. Nothing here keeps
 *   a copy of a previous connection's facts.
 *
 * The write side is deliberately absent
 *   This module can only read. Changing a tier belongs to the settings path the
 *   controller already exposes for one conversation
 *   (`openConversationSettings(home, agentId, conversationId)`), which drives the
 *   existing permission action and reads the result back. Calling it from a
 *   background surface would rebind the settings scope, so the sidebar's button
 *   is an injected callback that the surface owns, and this module stays a
 *   read-only fact owner.
 *
 * All inputs are injected, so the module runs in a plain node process and its
 * tests drive it with synthetic readings and a real source.
 */

import type { ApprovalEntity, ContextView } from "@haruyuki/protocol";

import type { StatusState } from "./status.js";

/** What one snapshot describes: the canonical home and the surface's selection. */
export interface FactScope {
  readonly home: string;
  readonly agentId: string | null;
  readonly conversationId: string | null;
}

/**
 * Why one fact cannot be stated.
 *
 * Codes only: the surface maps them to its own wording, so this module never
 * needs a translation key.
 */
export type FactUnknownReason =
  /** No agent is selected, so no fact below home has a subject. */
  | "no-selection"
  /** The fact is per conversation and the selection names none. */
  | "no-conversation"
  /** A child is starting, or none was ever started: nothing has reported yet. */
  | "not-connected"
  /** The child was connected and is not any more. */
  | "disconnected"
  /** The store holds no reading for this exact subject yet. */
  | "unreported"
  /** The reading describes another home, or a conversation filed under another agent. */
  | "stale-scope";

/** One fact: a value, or the reason there is none. */
export type Fact<T> =
  | { readonly state: "known"; readonly value: T }
  | { readonly state: "unknown"; readonly reason: FactUnknownReason };

/** The tier the engine reports for one agent, in the engine's own word. */
export interface PermissionFactValue {
  /**
   * The mode exactly as the engine spelled it; never normalised here.
   *
   * A surface draws this string through its own catalogue rather than comparing
   * it, because the engine owns the set of modes it accepts.
   */
  readonly mode: string;
}

/** The context pressure of one conversation, in the protocol's own shape. */
export type ContextFactValue = ContextView;

/** The requests waiting for a decision, in the store's own order. */
export interface ApprovalsFactValue {
  readonly count: number;
  readonly requests: readonly ApprovalEntity[];
}

/** How much one conversation has running at once. */
export interface ConcurrencyFactValue {
  /**
   * Turns with no terminal signal yet, or `null` when the store has not answered.
   *
   * The store pushes no turn frames to a subscriber -- its turn selector is
   * answered on demand only -- so this figure is re-read when the conversation's
   * streaming state moves, and it is unknown until that answer lands.
   */
  readonly runningTurns: number | null;
  /** Subagent runs the engine reports as running, or `null` when unanswered. */
  readonly runningSubagents: number | null;
}

/** The four facts, read under one scope and one connection. */
export interface WorkspaceFactsSnapshot {
  readonly scope: FactScope;
  /** The connection generation these facts describe. */
  readonly generation: number;
  /** The connection state the snapshot was taken in. */
  readonly connection: StatusState;
  readonly permission: Fact<PermissionFactValue>;
  readonly context: Fact<ContextFactValue>;
  readonly approvals: Fact<ApprovalsFactValue>;
  readonly concurrency: Fact<ConcurrencyFactValue>;
}

/** Which of the four facts a reading can answer for. */
export type FactGroup = "permission" | "context" | "approvals" | "concurrency";

/** One agent's device reading, as the narrow part of the store's view. */
export interface DeviceReading {
  /** The mode the engine reported, or `null` when it reported none. */
  readonly permissionMode: string | null;
}

/**
 * What the session source holds right now, as one reading.
 *
 * One value rather than seven callbacks: the four facts are read from one fold,
 * and a reading that mixed two moments would let the approvals and the activity
 * of the same snapshot describe different instants.
 */
export interface SessionFactReading {
  /** The canonical home whose child folded this reading. */
  readonly home: string;
  /** Which agent the session files each conversation under (`entity.conversation`). */
  readonly ownerOf: ReadonlyMap<string, string>;
  /** The device reading per agent (`entity.device`). */
  readonly devices: ReadonlyMap<string, DeviceReading>;
  /** Context pressure by conversation (`view.context`). */
  readonly context: ReadonlyMap<string, ContextView>;
  /** The pending rows the scoped approval view returned (`view.pendingApprovals`). */
  readonly approvals: readonly ApprovalEntity[];
  /** Open turns of the selected conversation, or `null` when unanswered. */
  readonly runningTurns: number | null;
  /** Running subagent runs of the selected conversation, or `null` when unanswered. */
  readonly runningSubagents: number | null;
  /** Which facts this reading can answer for; a group missing here is unreported. */
  readonly available: ReadonlySet<FactGroup>;
}

/** What the source is asked for: one scope, at one generation. */
export interface FactRequest {
  readonly scope: FactScope;
  readonly generation: number;
}

/** The session frames a surface reads through, injected so both stay testable. */
export interface SessionFactSource {
  /**
   * Point the source at one scope and generation and read what it holds.
   *
   * The source re-subscribes only when the scope or generation moved; calling
   * this repeatedly with the same values is how a surface refreshes.
   */
  read(request: FactRequest): SessionFactReading | null;
  /** Release every subscription and every held frame. Idempotent. */
  reset(): void;
  /** Observe new readings; returns an idempotent unsubscribe. */
  subscribe(listener: () => void): () => void;
}

/** The connection facts the snapshot is stamped with. */
export interface ConnectionFact {
  /** The canonical home the child serves. */
  readonly home: string;
  /** The monotonic generation a new child start issues. */
  readonly generation: number;
  readonly phase: StatusState;
}

/** What one assembly supplies. */
export interface WorkspaceStatusFactsOptions {
  /** The workspace runtime's `connection()`. */
  readonly connection: () => ConnectionFact;
  /** The workspace runtime's `onConnectionChanged`. */
  readonly onConnectionChanged: (listener: () => void) => () => void;
  /**
   * The selected agent, and the conversation the surface targets when it has one.
   *
   * `null` means nothing is selected. A conversation without an agent is not a
   * selection this module can scope, and is read as no selection.
   */
  readonly selection: () => {
    readonly agentId: string | null;
    readonly conversationId: string | null;
  } | null;
  /** The live session source, already scoped to the home it belongs to. */
  readonly session: SessionFactSource;
  /** Diagnostic sink: codes and counts, never a payload. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The handle a surface keeps. */
export interface WorkspaceStatusFacts {
  /** The four facts for the current scope and connection. */
  facts(): WorkspaceFactsSnapshot;
  /**
   * Re-point the source at the current connection and selection, then tell every
   * surface the facts may have moved.
   *
   * Called by the surface when the selection moves; the connection subscription
   * covers the other half.
   */
  refresh(): void;
  /** Observe fact changes; returns an idempotent unsubscribe. */
  onFactsChanged(listener: () => void): () => void;
  /** Release the subscriptions and the source's frames. Idempotent. */
  dispose(): void;
}

/** A known fact. */
function known<T>(value: T): Fact<T> {
  return { state: "known", value };
}

/** An unknown fact, with the reason it has no value. */
function unknown<T>(reason: FactUnknownReason): Fact<T> {
  return { state: "unknown", reason };
}

/** One attempt to read the live facts: the shared reading, or why there is none. */
type LiveRead =
  | { readonly ok: true; readonly reading: SessionFactReading }
  | { readonly ok: false; readonly reason: FactUnknownReason };

/** Build the four facts for one controller assembly. */
export function createWorkspaceStatusFacts(
  options: WorkspaceStatusFactsOptions,
): WorkspaceStatusFacts {
  const listeners = new Set<() => void>();
  let disposed = false;

  const log = options.log ?? ((): void => undefined);

  /** The current scope: the connection's canonical home plus the selection. */
  function scopeOf(connection: ConnectionFact): FactScope {
    const selection = options.selection();

    return {
      home: connection.home,
      agentId: selection === undefined || selection === null ? null : selection.agentId,
      conversationId:
        selection === undefined || selection === null ? null : selection.conversationId,
    };
  }

  /** Tell every surface that one of the four facts may have moved. */
  function notify(): void {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // One surface's listener must not stop the others; the next reading is
        // still a fresh chance to correct it.
      }
    }
  }

  /**
   * Whether the live facts can be read at all, and the one reading they share.
   *
   * `null` from this function would be indistinguishable from "no fact", hence
   * the two-arm result: the caller needs the reason, not just an absence.
   */
  function liveRead(scope: FactScope, generation: number, phase: StatusState): LiveRead {
    if (phase === "disconnected" || phase === "failed") {
      return { ok: false, reason: "disconnected" };
    }

    if (phase !== "connected") {
      return { ok: false, reason: "not-connected" };
    }

    if (scope.agentId === null) {
      return { ok: false, reason: "no-selection" };
    }

    let reading: SessionFactReading | null;

    try {
      reading = options.session.read({ scope, generation });
    } catch (error) {
      log("WORKSPACE_FACT_READ_FAILED", {
        name: error instanceof Error ? error.name : "unknown",
      });
      reading = null;
    }

    if (reading === null) {
      return { ok: false, reason: "unreported" };
    }

    // A reading is folded by one child for one home. A reading from another home
    // is the previous workspace's state, not this one's.
    if (reading.home !== scope.home) {
      return { ok: false, reason: "stale-scope" };
    }

    return { ok: true, reading };
  }

  /**
   * Whether the selected conversation is filed under the selected agent.
   *
   * A conversation the session has not learned yet is not a mismatch: the store
   * answers nothing for "unknown owner", and refusing that would hide a
   * conversation the session simply has not seen.
   *
   * @returns the reason when the pair is out of scope, or `null` when it is in
   *   scope (or when no conversation is selected)
   */
  function ownershipMismatch(
    reading: SessionFactReading,
    scope: FactScope,
  ): FactUnknownReason | null {
    if (scope.conversationId === null || scope.agentId === null) {
      return null;
    }

    const owner = reading.ownerOf.get(scope.conversationId);

    return owner === undefined || owner === scope.agentId ? null : "stale-scope";
  }

  /**
   * The tier the engine reports for the selected agent.
   *
   * The conversation is not part of this fact: a device reports one mode for the
   * agent, so a conversation filed under another agent does not make the agent's
   * own tier unknown. The write path checks the pair itself.
   */
  function permissionFact(scope: FactScope, live: LiveRead): Fact<PermissionFactValue> {
    if (!live.ok) {
      return unknown(live.reason);
    }

    if (scope.agentId === null) {
      return unknown("no-selection");
    }

    if (!live.reading.available.has("permission")) {
      return unknown("unreported");
    }

    const device = live.reading.devices.get(scope.agentId);

    if (device === undefined || device.permissionMode === null) {
      return unknown("unreported");
    }

    return known({ mode: device.permissionMode });
  }

  /** The context pressure of the selected conversation. */
  function contextFact(
    scope: FactScope,
    live: LiveRead,
    mismatch: FactUnknownReason | null,
  ): Fact<ContextFactValue> {
    if (!live.ok) {
      return unknown(live.reason);
    }

    if (scope.agentId === null) {
      return unknown("no-selection");
    }

    if (scope.conversationId === null) {
      return unknown("no-conversation");
    }

    if (mismatch !== null) {
      return unknown(mismatch);
    }

    if (!live.reading.available.has("context")) {
      return unknown("unreported");
    }

    const view = live.reading.context.get(scope.conversationId);

    return view === undefined ? unknown("unreported") : known(view);
  }

  /**
   * The requests waiting for a decision.
   *
   * The scoped view already applies the store's rule: the agent's own bucket, and
   * for a selected conversation also the requests its delegated runs raised. This
   * module only drops rows that are not waiting any more, and it never re-sorts
   * them: the store's order is first appearance, which is the order a page draws.
   */
  function approvalsFact(
    scope: FactScope,
    live: LiveRead,
    mismatch: FactUnknownReason | null,
  ): Fact<ApprovalsFactValue> {
    if (!live.ok) {
      return unknown(live.reason);
    }

    if (scope.agentId === null) {
      return unknown("no-selection");
    }

    if (mismatch !== null) {
      return unknown(mismatch);
    }

    if (!live.reading.available.has("approvals")) {
      return unknown("unreported");
    }

    const agentId = scope.agentId;
    // With no conversation the reading is the agent's own bucket, so the filter
    // is a guard against a miswired source rather than a second rule. With a
    // conversation the view is already the store's scoped answer, delegated rows
    // included, and filtering those rows by agent would drop them.
    const requests =
      scope.conversationId === null
        ? live.reading.approvals.filter((row) => row.state === "pending" && row.agentId === agentId)
        : live.reading.approvals.filter((row) => row.state === "pending");

    return known({ count: requests.length, requests: Object.freeze(requests) });
  }

  /** The work in flight for the selected conversation. */
  function concurrencyFact(
    scope: FactScope,
    live: LiveRead,
    mismatch: FactUnknownReason | null,
  ): Fact<ConcurrencyFactValue> {
    if (!live.ok) {
      return unknown(live.reason);
    }

    if (scope.agentId === null) {
      return unknown("no-selection");
    }

    if (scope.conversationId === null) {
      return unknown("no-conversation");
    }

    if (mismatch !== null) {
      return unknown(mismatch);
    }

    if (!live.reading.available.has("concurrency")) {
      return unknown("unreported");
    }

    return known({
      runningTurns: live.reading.runningTurns,
      runningSubagents: live.reading.runningSubagents,
    });
  }

  /** Read the four facts for the scope the runtime and the selection describe. */
  function facts(): WorkspaceFactsSnapshot {
    const connection = options.connection();
    const scope = scopeOf(connection);
    // One reading for all four facts: two of them describing the same fold at two
    // different instants would let a snapshot contradict itself.
    const live = liveRead(scope, connection.generation, connection.phase);
    const mismatch = live.ok ? ownershipMismatch(live.reading, scope) : null;

    return {
      scope,
      generation: connection.generation,
      connection: connection.phase,
      permission: permissionFact(scope, live),
      context: contextFact(scope, live, mismatch),
      approvals: approvalsFact(scope, live, mismatch),
      concurrency: concurrencyFact(scope, live, mismatch),
    };
  }

  /** Re-point the source at the current scope and tell every surface. */
  function refresh(): void {
    if (disposed) {
      return;
    }

    const connection = options.connection();
    const scope = scopeOf(connection);

    if (connection.phase === "connected" && scope.agentId !== null) {
      // Re-scoping subscriptions is the source's job; asking for one reading here
      // is what makes a selection change start the new subscriptions even before
      // a surface draws.
      try {
        options.session.read({ scope, generation: connection.generation });
      } catch (error) {
        log("WORKSPACE_FACT_READ_FAILED", {
          name: error instanceof Error ? error.name : "unknown",
        });
      }
    }

    notify();
  }

  const stopConnection = options.onConnectionChanged(() => {
    if (disposed) {
      return;
    }

    // A phase change ends the lifetime of every subscription made for the previous
    // connection: the frames are released, and the next reading subscribes again
    // with the new home and generation.
    options.session.reset();
    notify();
  });

  const stopSession = options.session.subscribe(() => {
    if (disposed) {
      return;
    }

    notify();
  });

  return {
    facts,
    refresh,
    onFactsChanged: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    dispose: () => {
      if (disposed) {
        return;
      }

      disposed = true;
      stopConnection();
      stopSession();
      options.session.reset();
      listeners.clear();
    },
  };
}
