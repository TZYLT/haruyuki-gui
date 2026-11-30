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
 * snapshot keeps the arm, and the page's own arm is chosen from it in one place
 * (`usage-presentation.ts`).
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

import type { UsageState } from "@haruyuki/ui";

import { USAGE_CHANNELS } from "../shared/bridge.js";
import {
  usagePresentationOf,
  type UsageCounterReading,
  type UsageSnapshot,
} from "./usage-presentation.js";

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

/** A plain record, or `null`. */
function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A reported counter, or `null`: zero is a measurement, a negative is not. */
function amountOf(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * The money estimate a reading carried, or `null`.
 *
 * Two shapes mean "no price": the engine omitted the split entirely, or it priced
 * the turn at zero. Both are flattened to `null` here because the page's only
 * decision is whether a cost row exists, and a zero it would have to explain is
 * worse than a row nobody draws. A malformed split is treated the same way rather
 * than failing the reading: the token figures are the reason the section exists,
 * and a cost object the transport mangled must not take them down with it.
 *
 * @param value the raw `totals.cost` member
 * @returns the total to draw, or `null`
 */
function costOf(value: unknown): number | null {
  const split = recordOf(value);

  if (split === null) return null;

  const total = amountOf(split["total"]);

  return total !== null && total > 0 ? total : null;
}

/**
 * Narrow one reading as the main process sent it.
 *
 * The main process already decoded the engine's receipt, so this is a shape
 * check at the process boundary rather than a second parse. A payload it cannot
 * narrow is `null`, never a zeroed reading: `read` is the only arm that carries
 * a number, and every number in it came across.
 *
 * @param value the untrusted state payload
 * @returns the snapshot, or `null` when the payload is not one
 */
export function readUsageSnapshot(value: unknown): UsageSnapshot | null {
  const state = recordOf(value);

  if (state === null) return null;

  const agentId = state["agentId"];

  if (typeof agentId !== "string" || agentId === "") return null;

  const status = state["status"];

  if (status === "never-read") return { status: "never-read", agentId };

  if (status === "failed") {
    const failure = recordOf(state["failure"]);
    const message = failure?.["message"];

    return typeof message === "string" && message !== ""
      ? { status: "failed", agentId, message }
      : null;
  }

  if (status !== "read") return null;

  const reading = recordOf(state["reading"]);
  const totals = reading === null ? null : recordOf(reading["totals"]);

  if (totals === null) return null;

  const prompt = amountOf(totals["prompt"]);
  const cachedInput = amountOf(totals["cachedInput"]);
  const cacheWrite = amountOf(totals["cacheWrite"]);
  const completion = amountOf(totals["completion"]);
  const reasoning = amountOf(totals["reasoning"]);

  if (
    prompt === null ||
    cachedInput === null ||
    cacheWrite === null ||
    completion === null ||
    reasoning === null
  ) {
    return null;
  }

  const counters: UsageCounterReading = {
    prompt,
    cachedInput,
    cacheWrite,
    completion,
    reasoning,
    // Cost is read but never required: the engine omits the split when it has no
    // price for the model, and a reading it priced at nothing arrives as zero.
    // Neither is a reason to throw the whole reading away -- the token figures
    // are still true -- so both become `null`, which the page draws as "no cost
    // row" rather than as a free turn.
    cost: costOf(totals["cost"]),
  };

  return { status: "read", agentId, totals: counters };
}

/**
 * Read one answer from either channel.
 *
 * @param value the untrusted reply
 * @param agentId the agent the caller asked about
 * @returns the snapshot, or `null` when the reply is a refusal or names another agent
 */
function snapshotOfReply(value: unknown, agentId: string): UsageSnapshot | null {
  const reply = recordOf(value);

  if (reply === null || reply["ok"] !== true) return null;

  const snapshot = readUsageSnapshot(reply["state"]);

  return snapshot !== null && snapshot.agentId === agentId ? snapshot : null;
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

      const snapshot = snapshotOfReply(reply, target);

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

          const snapshot = snapshotOfReply(reply, target);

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
