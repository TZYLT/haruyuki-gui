/**
 * Which agent the workspace header shows, and how the list behind it is read.
 *
 * Why the list and the choice are one seam
 *   The header has to answer two questions at once -- which agents exist, and
 *   which one the reader is pointing at -- and the two answers are only
 *   meaningful together. A list read without a choice draws rows nobody picked;
 *   a choice without the list has nothing to point at. Keeping them in one store
 *   also keeps the ordering rule (a choice that is still listed survives a
 *   re-read) in a single place instead of on every surface.
 *
 * Why the read is injected rather than imported
 *   The read is `SettingsMainActions["readAgents"]` in production: one narrow
 *   verb across the settings bridge, answered with the engine's own rows. This
 *   module never names a bridge channel and never builds one, so the same seam
 *   serves a test that answers with a literal reply and a host that answers over
 *   IPC -- and a page that has no bridge at all still types.
 *
 * Why every read carries a generation
 *   The answer to a read is a network hop and therefore arrives late. Two reads
 *   can be in flight at once (a retry clicked twice, a mount read overtaken by
 *   one the reader asked for), the engine answers them in whatever order it
 *   finishes, and only the newest read describes the list the reader is looking
 *   at. A reply whose generation is not the current one is dropped, not merged
 *   and not painted: applying it would put a stale list under a fresh choice,
 *   and the wrong list would look exactly like the right one. The same guard
 *   covers a reply that lands after the store was disposed.
 *
 * Why switching emits a signal and does nothing else
 *   `select` records one agent id and announces it. It opens no conversation,
 *   binds nothing, and touches no open tab: the settings page's `openComposer`
 *   binds the agent in the main process, and that is a different decision from
 *   "the reader pointed at this row". The pane that eventually opens a session
 *   uses the pair the *binding* produced, so the announcement here is a seam for
 *   it to listen to, not a binding in disguise.
 *
 * Why the wording is not here
 *   Every visible string the header draws is injected, and this module holds no
 *   strings at all: the same state has to be drawable in whichever language the
 *   shell is running, and a label that travelled inside a store would be a second
 *   copy of the catalogue with no way to switch it.
 */

import { useSyncExternalStore } from "react";

import type { AgentRow, Settled } from "@haruyuki/ui";

/** The fields a row must carry before it can be drawn or chosen. */
export interface AgentRowFields {
  /** The engine's agent id. */
  readonly id: string;
  /** The name the engine reported, or `null` when it reported none. */
  readonly name: string | null;
}

/**
 * Why a read ended with no rows.
 *
 * `detail` is the engine's own words, already redacted by the caller: a surface
 * shows it rather than a sentence this module composed, because the reason a
 * read failed is the engine's to state. `retryable` is derived from the phase the
 * read reported rather than assumed: a failed read can be asked again, while a
 * request the engine refused or an effect it never confirmed cannot. It travels
 * as a flag so a surface that may not offer a second attempt does not have to know
 * which failures those are.
 */
export interface AgentReadFailure {
  /** The engine's own explanation, or `null` when it sent none. */
  readonly detail: string | null;
  /** Whether asking again can plausibly answer. */
  readonly retryable: boolean;
}

/**
 * One read outcome: what to draw, and never a mixture of two reads.
 *
 * `empty` is a status of its own rather than `ready` with no rows, because a
 * surface has to say something different for "this engine has no agents yet"
 * than for "here is the list".
 */
export type AgentSelectionState<TRow extends AgentRowFields = AgentRow> =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly agents: readonly TRow[] }
  | { readonly status: "empty" }
  | { readonly status: "failed"; readonly failure: AgentReadFailure };

/** Everything a surface draws, as one value so a render cannot mix two reads. */
export interface AgentSelectionSnapshot<TRow extends AgentRowFields = AgentRow> {
  /** The state of the newest read. */
  readonly state: AgentSelectionState<TRow>;
  /** The chosen agent id, or `null` when nothing is chosen. */
  readonly currentAgentId: string | null;
}

/**
 * The read this seam needs.
 *
 * Structurally the settings page's `readAgents`, so the desktop adapter is
 * passed straight in -- and a test can pass one that never touches a bridge.
 */
export type AgentDirectoryRead = () => Promise<Settled<readonly AgentRow[]>>;

/**
 * One id, or `null`.
 *
 * An empty or blank id is not a choice: it would name no row in the list and no
 * agent to the engine, so it is normalised here once instead of at every call
 * site, where one forgotten trim would show a selected row that is not selected.
 *
 * @param value the candidate id, from a caller or from the store's own state
 * @returns the trimmed id, or `null` when there is none
 */
export function normalizeAgentId(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;

  const trimmed = value.trim();

  return trimmed === "" ? null : trimmed;
}

/** What a store is built from; every field is already true before it is built. */
export interface AgentSelectionOptions {
  /** The read to ask; called once per `refresh`, never on construction. */
  readonly readAgents: AgentDirectoryRead;
  /** The choice this store starts with, as the surface already knew it. */
  readonly currentAgentId?: string | null;
  /**
   * Called after a reader's `select` changes the choice.
   *
   * Not called for a default, for a re-read that preserves the choice, or for a
   * read that clears it: those are not switches the reader made, and a binding
   * triggered by one would open a conversation nobody asked for.
   */
  readonly onSwitch?: (agentId: string) => void;
}

/**
 * The seam's handle: read, choose, observe, dispose.
 *
 * Held by the container rather than built inside the header, so a reply that
 * arrives while the header is unmounted still has somewhere to land and the
 * surface can re-mount onto a state that is already settled.
 */
export interface AgentSelectionStore {
  /** The current value; the same object until something is published. */
  snapshot(): AgentSelectionSnapshot;
  /** Observe publications; the returned function stops observing. */
  subscribe(listener: () => void): () => void;
  /**
   * Start one read, superseding any read already travelling.
   *
   * Safe to call twice: a second call is a second generation, and the first
   * answer becomes a late reply that is dropped when it lands.
   */
  refresh(): void;
  /**
   * Point at one agent and announce the switch.
   *
   * The id is recorded as given (after {@link normalizeAgentId}); a blank id or
   * the id already chosen is not a switch and announces nothing.
   */
  select(agentId: string): void;
  /**
   * Adopt a choice made somewhere else, without announcing a switch.
   *
   * The shell can point the window at an agent from a surface this header does
   * not own -- an explicit bind on the settings page, a tab restored from a
   * saved layout, a command -- and the header has to draw that choice rather
   * than the one from before it. Adopting is not the reader choosing here, so
   * nothing is announced: a signal for every external change would ask a pane to
   * bind an agent that is already bound.
   *
   * @param agentId the chosen id, or `null` when nothing is chosen
   */
  setCurrentAgentId(agentId: string | null): void;
  /**
   * Invalidate a read still travelling and forget every observer.
   *
   * After this the store publishes nothing and reads nothing, so a late reply
   * from a container that has gone cannot paint into it.
   */
  dispose(): void;
}

/**
 * Build one store over one read.
 *
 * Nothing is read here: the caller decides when the first read happens, which is
 * what keeps the header a drawing of state rather than an owner of I/O.
 *
 * @param options the read, the starting choice and the switch sink
 * @returns the store the surface observes
 */
export function createAgentSelectionStore(options: AgentSelectionOptions): AgentSelectionStore {
  const { readAgents, onSwitch } = options;

  /** The newest generation; a reply is applied only when it matches this. */
  let generation = 0;
  let disposed = false;
  let snapshot: AgentSelectionSnapshot = {
    state: { status: "loading" },
    currentAgentId: normalizeAgentId(options.currentAgentId),
  };
  const listeners = new Set<() => void>();

  /**
   * Publish one value and tell the observers.
   *
   * @param next the value the surface will draw from now on
   */
  const publish = (next: AgentSelectionSnapshot): void => {
    snapshot = next;

    for (const listener of listeners) listener();
  };

  /**
   * Fold one read outcome into state.
   *
   * A choice that is still listed survives; one that is not is replaced by the
   * first row the engine listed. Neither is a switch, so neither announces:
   * defaulting a choice is not the reader choosing.
   *
   * @param result the read's answer, in the page's own shape
   */
  const settle = (result: Settled<readonly AgentRow[]>): void => {
    if (!result.ok) {
      // A read can be asked again; a request the engine refused, or an effect it
      // accepted and never confirmed, cannot be answered by repeating the same
      // read. The phase is the only evidence the outcome carries, so it is what
      // decides whether the surface may offer a second attempt.
      publish({
        state: {
          status: "failed",
          failure: {
            detail: result.failure.detail,
            retryable: result.failure.phase === "read",
          },
        },
        currentAgentId: snapshot.currentAgentId,
      });

      return;
    }

    const agents: readonly AgentRow[] = result.value;

    if (agents.length === 0) {
      // A choice that names no row cannot be drawn or handed on, and keeping it
      // would show "nothing selected" while a stale id travelled onwards.
      publish({ state: { status: "empty" }, currentAgentId: null });

      return;
    }

    const listed = agents.some((row) => row.id === snapshot.currentAgentId);
    const currentAgentId = listed ? snapshot.currentAgentId : (agents[0]?.id ?? null);

    publish({ state: { status: "ready", agents }, currentAgentId });
  };

  return {
    snapshot: () => snapshot,

    subscribe(listener: () => void): () => void {
      if (disposed) return () => undefined;

      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    refresh(): void {
      if (disposed) return;

      generation += 1;
      const mine = generation;

      // Drop back to loading first: rows from the read being replaced are not
      // this read's answer, and leaving them drawn would show a list that is
      // about to be contradicted.
      if (snapshot.state.status !== "loading") {
        publish({ state: { status: "loading" }, currentAgentId: snapshot.currentAgentId });
      }

      void (async () => {
        let result: Settled<readonly AgentRow[]>;

        try {
          result = await readAgents();
        } catch (error: unknown) {
          // The production read already folds a rejection into the failure arm;
          // an injected one need not, and a seam that threw across the wire
          // would turn an ordinary outcome into an unhandled rejection.
          result = {
            ok: false,
            failure: {
              phase: "read",
              detail: error instanceof Error ? error.message : String(error),
            },
          };
        }

        // The late and the disposed cases: this reply is about a question the
        // current generation no longer asks, so it is dropped rather than
        // merged. This is the guard a test removes to make the stale-read case
        // fail.
        if (disposed || mine !== generation) return;

        settle(result);
      })();
    },

    select(agentId: string): void {
      const next = normalizeAgentId(agentId);

      if (disposed || next === null || next === snapshot.currentAgentId) return;

      publish({ state: snapshot.state, currentAgentId: next });
      onSwitch?.(next);
    },

    setCurrentAgentId(agentId: string | null): void {
      if (disposed) return;

      const next = normalizeAgentId(agentId);

      if (next === snapshot.currentAgentId) return;

      publish({ state: snapshot.state, currentAgentId: next });
    },

    dispose(): void {
      if (disposed) return;

      disposed = true;
      generation += 1;
      listeners.clear();
    },
  };
}

/**
 * Observe one store from a component.
 *
 * The subscription is the documented one-way bridge between the store and a
 * render: the store publishes, React re-reads `snapshot`, and unmounting simply
 * stops observing. A reply that lands after the component is gone therefore
 * reaches the store and no setState, which is the whole of the "unmounted read"
 * requirement; a container that also wants the reply discarded disposes the
 * store instead of relying on the component to exist.
 *
 * @param store the seam's store, stable for the life of the surface
 * @returns the newest snapshot
 */
export function useAgentSelection(store: AgentSelectionStore): AgentSelectionSnapshot {
  return useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
}
