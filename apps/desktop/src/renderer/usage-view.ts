/**
 * The renderer's half of the usage section: read the held state, follow its
 * pushes, and ask for a refresh when the page offers a retry.
 *
 * ## Why the store keeps a snapshot and not a number
 *
 * The main process holds three states, and two of them are not numbers: nothing
 * has answered yet, or the read failed with the engine's own sentence. A store
 * that reduced the answer to "a total" would have to spell those two as zero or
 * as undefined, and either spelling is a lie the page would then draw. So the
 * snapshot keeps the arm, and the page's own arm is chosen from it in one place:
 * the shared `usage-presentation` module both shells consume, beside the
 * narrowing every shell applies to the payload it receives.
 *
 * ## Why a failed transport hides the section
 *
 * The section is allowed on the page only when the channel works and a reading
 * exists. A rejected `invoke`, a refusal from the main process, or a payload
 * this module cannot narrow is therefore `null` -- hidden -- rather than an
 * error sentence invented here. The engine's own failure is different: it does
 * travel as a `failed` snapshot, and the page draws that sentence with a retry.
 *
 * ## Why nothing is cached across agents
 *
 * The aggregate is per agent, and the window can move to another one. A reading
 * kept across that move would be one agent's total under another agent's name,
 * so `watch` clears the snapshot, and a late answer for the previous agent is
 * discarded by the generation counter.
 *
 * ## Why the store starts hidden
 *
 * A page that mounts before the first answer must not draw a skeleton in a
 * section whose capability may not exist at all. `hidden` until a reading
 * arrives is the page contract's own treatment for "not ready", and it means a
 * shell without this channel looks exactly as it did before.
 */

import {
  readUsageReply,
  readUsageSnapshot,
  usagePresentationOf,
  type UsageSnapshot,
  type UsageState,
} from "@haruyuki/ui";

import { USAGE_CHANNELS } from "../shared/bridge.js";

/** The slice of the preload surface this module uses. */
export interface UsageBridgeSurface {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
  on(channel: string, listener: (payload: unknown) => void): () => void;
}

/** What the host supplies; every field is already true before the store is built. */
export interface UsageViewStoreOptions {
  /** The preload's bridge, or `null` when it did not load. */
  readonly bridge: UsageBridgeSurface | null;
  /** Diagnostic sink; codes only. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The store the context page host reads and mounts. */
export interface UsageViewStore {
  /** The arm the page draws; `hidden` until a reading exists. */
  get(): UsageState;
  /** Subscribe to changes of that arm. */
  subscribe(listener: () => void): () => void;
  /** Follow one agent; `null` hides the section and releases the agent. */
  watch(agentId: string | null): void;
  /** Forget the current agent and hide the section. */
  unwatch(): void;
  /** Ask the main process to read the engine again, after a failure. */
  retry(): void;
  /** Release the push subscription; the store is inert afterwards. */
  dispose(): void;
}

/**
 * Build the section's store over one bridge.
 *
 * @param options the bridge and the diagnostic sink
 * @returns the store the page host subscribes to
 */
export function createUsageViewStore(options: UsageViewStoreOptions): UsageViewStore {
  const { bridge } = options;
  const log = options.log ?? ((): void => undefined);

  let presentation = usagePresentationOf(null);
  let agentId: string | null = null;
  let generation = 0;
  let disposed = false;

  const listeners = new Set<() => void>();

  /** Replace the snapshot and wake the page when its arm moved. */
  const set = (next: UsageSnapshot | null): void => {
    const wasHidden = presentation.usage.status === "hidden";

    presentation = usagePresentationOf(next);

    // Asking again for the state the section already hides changes nothing, and
    // a push of `never-read` before a read is not a reason to re-render.
    if (next === null && wasHidden) return;

    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // A listener that throws is one render's bug; the store still holds the
        // reading the next render will ask for.
      }
    }
  };

  /** Narrow one pushed state and apply it when it is about the watched agent. */
  const receive = (payload: unknown): void => {
    if (disposed) return;

    const snapshot = readUsageSnapshot(payload);

    // A push for another agent is normal: the main process forwards every state
    // change, and this store only watches one agent. Only a payload that is not
    // a reading at all is worth a diagnostic.
    if (snapshot === null) {
      log("usage.push.unreadable");
      return;
    }

    if (agentId === null || snapshot.agentId !== agentId) return;

    set(snapshot);
  };

  // The push and the read are the same channel name; the subscription itself is
  // the proof that this window may touch it. A preload without it, or an
  // allowlist that omits it, leaves the store hidden rather than half-wired.
  let offPush: (() => void) | null = null;

  if (bridge !== null) {
    try {
      offPush = bridge.on(USAGE_CHANNELS.state, receive);
    } catch (error: unknown) {
      log("usage.push.unavailable", {
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** The channel is usable only when the push subscription was installed. */
  const available = (): boolean => bridge !== null && offPush !== null;

  /** Ask for the held state; a generation guard drops an answer for another agent. */
  const load = async (target: string, attempt: number): Promise<void> => {
    if (bridge === null || !available()) return;

    try {
      const reply: unknown = await bridge.invoke(USAGE_CHANNELS.state, { agentId: target });

      if (disposed || generation !== attempt) return;

      const snapshot = readUsageReply(reply, target);

      if (snapshot === null) {
        log("usage.state.refused");
        set(null);
        return;
      }

      set(snapshot);
    } catch (error: unknown) {
      if (disposed || generation !== attempt) return;

      log("usage.state.failed", {
        detail: error instanceof Error ? error.message : String(error),
      });
      set(null);
    }
  };

  return {
    get: () => presentation.usage,

    subscribe(listener) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    watch(next) {
      if (disposed) return;

      if (next === agentId) return;

      agentId = next;
      generation += 1;

      // One agent's total under another agent's name is the one mistake this
      // store exists to prevent, so the old reading goes before the new ask.
      set(null);

      if (next === null) return;

      void load(next, generation);
    },

    unwatch() {
      if (disposed) return;

      agentId = null;
      generation += 1;
      set(null);
    },

    retry() {
      if (disposed || bridge === null || agentId === null || !available()) return;

      const target = agentId;
      const attempt = generation;

      void (async (): Promise<void> => {
        try {
          const reply: unknown = await bridge.invoke(USAGE_CHANNELS.refresh, { agentId: target });

          if (disposed || generation !== attempt) return;

          const snapshot = readUsageReply(reply, target);

          if (snapshot === null) {
            log("usage.refresh.refused");
            set(null);
            return;
          }

          set(snapshot);
        } catch (error: unknown) {
          if (disposed || generation !== attempt) return;

          log("usage.refresh.failed", {
            detail: error instanceof Error ? error.message : String(error),
          });
          set(null);
        }
      })();
    },

    dispose() {
      if (disposed) return;

      disposed = true;
      agentId = null;

      try {
        offPush?.();
      } catch {
        // A teardown that runs twice is normal; the store is inert either way.
      }

      offPush = null;
      listeners.clear();
    },
  };
}
