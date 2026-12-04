/**
 * The settings page's host-side state: the verified pair, its generation and
 * the persisted allow-everything acknowledgements.
 *
 * Why this is its own module
 *   The controller has one job per collaborator; the settings page needs three
 *   facts that all move on a child restart and all have to reach an open
 *   document immediately. Keeping them beside the panel assembly made that file
 *   the place where a scope bug and a preference bug looked alike. Here the
 *   invariants are stated once:
 *
 *   - the child is told only the pair this host verified, never one inferred
 *     from a background merger frame;
 *   - the generation is monotonic across children: every actual start gets a
 *     new host-issued number, and the child never invents one;
 *   - a notice dismissal is keyed by the bound agent and survives the child.
 */

import type { CoreHost } from "./core-host.js";
import type { PanelPrefsStore } from "./prefs.js";
import type { SettingsNoticeStore } from "./settings-panel.js";

/** One verified conversation, in the engine's ids. */
export interface SettingsScope {
  readonly agentId: string;
  readonly conversationId: string;
}

/** What the settings page is told it is bound to. */
export interface SettingsContext {
  readonly scope: SettingsScope | null;
  readonly generation: number;
}

/** The part of the conversation feed this coordinator reads. */
export interface SettingsIdentitySource {
  readonly identity: SettingsScope | null;
}

/**
 * Read one explicitly selected conversation out of panel params.
 *
 * A pair needs both ids; anything less is the page's default conversation, not
 * a selection settings should follow.
 *
 * @param params the panel's params, unvalidated
 * @returns the pair, or `null` for a default open
 */
export function selectedConversation(
  params: Readonly<Record<string, unknown>>,
): SettingsScope | null {
  const agentId = params["agentId"];
  const conversationId = params["conversationId"];

  return typeof agentId === "string" &&
    agentId !== "" &&
    typeof conversationId === "string" &&
    conversationId !== ""
    ? { agentId, conversationId }
    : null;
}

/**
 * Build the home/generation token a bind captures and re-checks.
 *
 * @param home the active engine home
 * @param generation the current settings generation
 * @returns a token plus the current-value check
 */
export function createBindFence(
  home: () => string,
  generation: () => number,
): { capture(): string; current(token: string): boolean } {
  const token = (): string => JSON.stringify([home(), generation()]);

  return {
    capture: token,
    current: (candidate) => candidate === token(),
  };
}

/** The prefs operations a notice store needs; the full store satisfies it. */
type NoticePrefs = Pick<PanelPrefsStore, "ready" | "get" | "set">;

/** The engine binding, when this build has one. */
type ScopeBinder = Pick<CoreHost, "bindScope">;

/** One coordinator per controller assembly. */
export interface SettingsCoordinator {
  /** The pair and generation an open settings document draws. */
  context(): SettingsContext;
  /**
   * The connection generation alone, without resolving the pair.
   *
   * The host's connection token is read beside the pair it stamps, and reading
   * the pair there would ask the connection for the generation that answers it.
   * This is the half that can be read without the identity, so the two readings
   * cannot re-enter each other.
   */
  generation(): number;
  /** Tell the child and every open document that the pair may have moved. */
  notify(): void;
  /** Issue the next monotonic generation for one actual child start. */
  nextGeneration(): number;
  /** Observe context pushes; returns an idempotent unsubscribe. */
  onContextChange(listener: () => void): () => void;
  /** Dismissals by bound agent, persisted in the panel preference file. */
  readonly notices: SettingsNoticeStore;
}

/** The prefs key holding dismissed agent ids; not a secret, only a set. */
const ALLOW_ALL_NOTICE_KEY = "settings.allowAll.dismissed";
const ALLOW_ALL_NOTICE_LIMIT = 128;

/**
 * Build the coordinator.
 *
 * @param options the child binder, the verified identity source and the store
 */
export function createSettingsCoordinator(options: {
  readonly core: ScopeBinder;
  readonly identity: () => SettingsScope | null;
  readonly prefs: NoticePrefs;
}): SettingsCoordinator {
  let generation = 0;
  const listeners = new Set<() => void>();

  const notices: SettingsNoticeStore = {
    async read(agentId) {
      await options.prefs.ready;

      const stored = options.prefs.get<unknown>(ALLOW_ALL_NOTICE_KEY);
      return Array.isArray(stored) && stored.includes(agentId) ? "dismissed" : "open";
    },
    async dismiss(agentId) {
      await options.prefs.ready;

      const stored = options.prefs.get<unknown>(ALLOW_ALL_NOTICE_KEY);
      const dismissed = Array.isArray(stored)
        ? stored.filter((value): value is string => typeof value === "string" && value !== agentId)
        : [];

      if (dismissed.length >= ALLOW_ALL_NOTICE_LIMIT) dismissed.shift();
      options.prefs.set(ALLOW_ALL_NOTICE_KEY, [...dismissed, agentId]);

      return "dismissed";
    },
  };

  function notify(): void {
    const pair = options.identity();

    // The child checks settings writes against this verdict, never against the
    // agent that happened to emit the latest merger frame.
    options.core.bindScope?.(pair?.agentId ?? null, pair?.conversationId ?? null);

    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // One document's listener must not stop the others; the next event is
        // still a fresh chance to correct its context.
      }
    }
  }

  return {
    context: () => ({ scope: options.identity(), generation }),
    generation: () => generation,
    notify,
    nextGeneration: () => {
      generation += 1;
      return generation;
    },
    onContextChange: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    notices,
  };
}
