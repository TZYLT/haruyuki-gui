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
 * ## Which refusals hide the section, and which become a stated error
 *
 * A shell with no usage channel -- a preload without it, an allowlist that omits
 * it, or a window that has not watched an agent -- is `null`, hidden, and the
 * page looks exactly as it did before the section landed. Nothing is asked and
 * nothing is claimed, which is also why this is the only hide left: the section
 * never advertises a capability the window cannot reach.
 *
 * A refusal from a channel that does exist is stated instead. A request this
 * window could not bind, a payload the main process judged malformed, a
 * transport that threw and a failed send are verdicts about one attempt, not
 * statements about the capability -- and hiding on them would remove the section
 * with no way back, because the store re-asks only when the agent changes, which
 * is not something the reader can do. They are mapped to the page's error arm,
 * which the shared presentation already draws with a retry, and they carry the
 * engine's or the transport's own sentence where one was given.
 *
 * A `usage-unavailable` refusal is the runtime saying it has no usage capability
 * to answer with. It is not a zero reading and not a reason to hide: the reader
 * reached an authorized page and asked, so the page states that the engine did
 * not answer this read because the build has no such capability. The sentence
 * names the reason, and no figure is drawn beside it.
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
 * section whose capability may not exist at all. `hidden` until the first ask is
 * answered is the page contract's own treatment for "not ready", and it means a
 * shell without this channel looks exactly as it did before. The first answer
 * then decides: a reading, a stated refusal, or -- for the capability itself --
 * the sentence below.
 */

import {
  readUsageReply,
  readUsageSnapshot,
  usagePresentationOf,
  type UsageSnapshot,
  type UsageState,
} from "@haruyuki/ui";

import { USAGE_CHANNELS } from "../shared/bridge.js";
import { claimPane, releasePane } from "./reload-command.js";

/**
 * The refusal code one reply carries, or `null` when it is not a refusal.
 *
 * @param reply the untrusted answer
 * @returns the code, when the main process refused the request
 */
function refusalCodeOf(reply: unknown): string | null {
  if (typeof reply !== "object" || reply === null) return null;

  const record = reply as { readonly ok?: unknown; readonly code?: unknown };

  return record.ok === false && typeof record.code === "string" && record.code !== ""
    ? record.code
    : null;
}

/**
 * The sentence for an answer that was neither a reading nor a coded refusal.
 *
 * Also the fallback for a transport that threw without a message: the page needs
 * one sentence it can draw beside the retry, and inventing "no usage" here would
 * be the zero this store exists to avoid.
 */
const UNREADABLE_USAGE = "The shell answered the usage read without a reading.";

/**
 * The sentence for a building without the usage capability at runtime.
 *
 * `usage-unavailable` is the main process saying it has no contact to answer
 * with -- not that this agent used nothing. The page must state that the read
 * went unanswered and why, so the sentence names the missing capability; a zero
 * here would be the one claim the section exists to avoid. The editor panel
 * states the same sentence for the same refusal, so a reader of either shell
 * reads one fact in one wording.
 */
const USAGE_CAPABILITY_UNAVAILABLE =
  "The engine did not answer this usage read: this build has no usage capability.";

/**
 * The sentence the page draws for a refusal that carried none of its own.
 *
 * A refusal reply is a code, unlike a failed reading: the engine's sentence
 * travels in the held state, and a request the channel itself refused has no
 * engine text to pass on. The page still offers a retry, so the sentence says
 * what the attempt was, not what the capability is.
 *
 * @param code the refusal code
 * @returns the sentence for the page's error arm
 */
function refusalDetailOf(code: string): string {
  if (code === "usage-not-bound") {
    return "This window is no longer showing the agent whose usage was asked for.";
  }

  if (code === "usage-bad-payload") {
    return "The shell refused the usage request as malformed.";
  }

  if (code === "usage-untrusted-sender") {
    return "The shell did not recognize the window that asked for this usage.";
  }

  return UNREADABLE_USAGE;
}

/**
 * The message a caught value carries, or the fallback when it carries none.
 *
 * @param error the thrown value
 * @returns the sentence to draw
 */
function messageOf(error: unknown): string {
  return error instanceof Error && error.message !== "" ? error.message : UNREADABLE_USAGE;
}

/**
 * A reading the page draws as a failure with a retry.
 *
 * The shared presentation maps `failed` to the error arm and carries the
 * message through unchanged, so this is the one shape a store-side refusal has
 * to wear to become a retryable page state rather than a hidden section.
 *
 * @param agentId the agent the attempt was about
 * @param message the sentence to draw
 * @returns the snapshot to hand to the presentation
 */
function failedSnapshot(agentId: string, message: string): UsageSnapshot {
  return { status: "failed", agentId, message };
}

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

interface UsagePane {
  readonly tabId: string;
  readonly conversationId: string;
}

/** The store the context page host reads and mounts. */
export interface UsageViewStore {
  /** The arm the page draws; `hidden` only before the first ask and with no channel. */
  get(): UsageState;
  /** Subscribe to changes of that arm. */
  subscribe(listener: () => void): () => void;
  /** Follow one agent; `null` hides the section and releases the agent. */
  watch(agentId: string | null, pane?: UsagePane): void;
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
  let pane: UsagePane | undefined;
  let claim: string | null = null;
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

  const release = (): void => {
    if (claim !== null && bridge !== null) releasePane(bridge, claim);
    claim = null;
  };

  // A pinned tab may outlive the conversation pane that opened it. Prove its
  // pair independently on a scope mismatch, without changing the boot pair.
  const request = async (channel: string, target: string, attempt: number): Promise<unknown> => {
    if (bridge === null) return null;
    const payload = claim === null ? { agentId: target } : { agentId: target, claim };
    const reply = await bridge.invoke(channel, payload);
    if (
      disposed ||
      generation !== attempt ||
      pane === undefined ||
      refusalCodeOf(reply) !== "usage-not-bound"
    )
      return reply;

    release();
    const outcome = await claimPane(bridge, { ...pane, agentId: target });
    if (outcome.kind !== "claimed") return reply;
    if (disposed || generation !== attempt) {
      releasePane(bridge, outcome.token);
      return reply;
    }
    claim = outcome.token;
    // Claiming primes a fresh read in main. Subscribe to that reading instead
    // of scheduling another refresh that would supersede the first.
    return bridge.invoke(USAGE_CHANNELS.state, { agentId: target, claim });
  };

  /** Ask for the held state; a generation guard drops an answer for another agent. */
  const load = async (target: string, attempt: number): Promise<void> => {
    if (bridge === null || !available()) return;

    try {
      const reply = await request(USAGE_CHANNELS.state, target, attempt);

      if (disposed || generation !== attempt) return;

      const snapshot = readUsageReply(reply, target);

      if (snapshot !== null) {
        set(snapshot);
        return;
      }

      const code = refusalCodeOf(reply);

      // The runtime's own absence is stated, not hidden: the page was reached
      // through the normal entry and the read was asked, so the honest answer is
      // "the engine did not answer this read", with the missing capability named.
      if (code === "usage-unavailable") {
        log("usage.state.unavailable");
        set(failedSnapshot(target, USAGE_CAPABILITY_UNAVAILABLE));
        return;
      }

      log("usage.state.refused", { code: code ?? "unreadable" });
      set(failedSnapshot(target, code === null ? UNREADABLE_USAGE : refusalDetailOf(code)));
    } catch (error: unknown) {
      if (disposed || generation !== attempt) return;

      const detail = messageOf(error);

      log("usage.state.failed", { detail });
      // A transport that threw is one attempt failing, not the capability going
      // away: the page draws it with a retry rather than losing the section.
      set(failedSnapshot(target, detail));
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

    watch(next, nextPane) {
      if (disposed) return;

      if (
        next === agentId &&
        pane?.tabId === nextPane?.tabId &&
        pane?.conversationId === nextPane?.conversationId
      )
        return;

      release();
      pane = nextPane;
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

      release();
      pane = undefined;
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
          const reply = await request(USAGE_CHANNELS.refresh, target, attempt);

          if (disposed || generation !== attempt) return;

          const snapshot = readUsageReply(reply, target);

          if (snapshot !== null) {
            set(snapshot);
            return;
          }

          const code = refusalCodeOf(reply);

          // The same rule as the read: the capability's absence is a stated
          // sentence, not a hidden section and never a zero.
          if (code === "usage-unavailable") {
            log("usage.refresh.unavailable");
            set(failedSnapshot(target, USAGE_CAPABILITY_UNAVAILABLE));
            return;
          }

          log("usage.refresh.refused", { code: code ?? "unreadable" });
          set(failedSnapshot(target, code === null ? UNREADABLE_USAGE : refusalDetailOf(code)));
        } catch (error: unknown) {
          if (disposed || generation !== attempt) return;

          const detail = messageOf(error);

          log("usage.refresh.failed", { detail });
          // A throw keeps the section and the retry: the reader can ask again,
          // and hiding would take away the only control that exists.
          set(failedSnapshot(target, detail));
        }
      })();
    },

    dispose() {
      if (disposed) return;

      disposed = true;
      release();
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
