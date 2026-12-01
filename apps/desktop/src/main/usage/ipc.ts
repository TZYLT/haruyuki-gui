/**
 * The usage section's two IPC handlers, and the one subscription behind them.
 *
 * ## What crosses, and what does not
 *
 * The main process owns the reading (`UsageAggregateContact`), so it is the only
 * process that asks the engine. This module carries the held answer to the
 * renderer unchanged: the three-state union is kept, including the engine's own
 * sentence on a failure, because flattening a failed read into an empty one is
 * exactly the mistake the three-state shape exists to prevent.
 *
 * ## Why the read channel is also the push channel
 *
 * The held answer moves when a turn ends, and that refresh starts in this
 * process, not in the page. A page that only asked on mount would keep drawing
 * the previous turn's total. So every watched agent's state change is forwarded
 * on the read channel with the same shape the read answers with, and the
 * renderer narrows one payload rather than two.
 *
 * ## Why the agent is checked against the window
 *
 * The aggregate is per agent, and the renderer names the agent it wants to draw.
 * Answering any id would let one pane ask about an agent the window is not
 * showing. The request is therefore compared with the pair the shell currently
 * shows, and a mismatch is refused as `usage-not-bound` rather than answered
 * about a stranger.
 *
 * ## Why the sender is checked too
 *
 * The pair check answers "is this the window's agent", not "did this window ask".
 * A request from a `WebContents` this process does not track -- a devtools
 * surface, or a frame this shell never wrote -- is refused before any read, for
 * the reason every other page-facing channel refuses an untracked sender: the
 * identity a request is attributed to has to be a fact the main process holds.
 *
 * ## Why no timer and no second reader
 *
 * The contact never polls, and this module does not add a poll on top of it: a
 * read happens when a page asks or when the shell asks for a refresh, which is
 * the policy the store documents. The subscription is only a forwarder.
 */

import {
  USAGE_AGGREGATE_MAX_ID_CHARS,
  type UsageAggregateContact,
  type UsageAggregateState,
} from "@haruyuki/core";

import {
  USAGE_CHANNELS,
  type UsageRefusalCode,
  type UsageStateReply,
} from "../../shared/bridge.js";
import type { IpcMainLike } from "../bridge/register.js";

/**
 * Longest agent id this module forwards.
 *
 * Taken from the core's reader rather than restated: the two bounds answer the
 * same question, and a second spelling would let one side accept an id the other
 * refuses.
 */
const MAX_AGENT_CHARS = USAGE_AGGREGATE_MAX_ID_CHARS;

/** What the composition root supplies. */
export interface UsageIpcDeps {
  /** Electron's `ipcMain`, or a fake with the same `handle`/`removeHandler` pair. */
  readonly ipc: IpcMainLike;
  /** The contact the session store filled, or `null` before the store exists. */
  readonly contact: () => UsageAggregateContact | null;
  /** The agent the window currently shows, or `null` before one is bound. */
  readonly currentAgent: () => string | null;
  /** The sender ledger: a window this process does not track gets no reading. */
  readonly ledger: { keyOf(sender: unknown): string | null };
  /** Deliver one state change to every window that may be drawing this section. */
  readonly broadcast: (state: UsageAggregateState) => void;
  /** Diagnostic sink; codes only. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/**
 * The agent id a request names, or `null`.
 *
 * @param raw the untrusted payload
 * @returns the id, when it is a non-empty bounded string
 */
function agentIdOf(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null) return null;

  const agentId = (raw as Record<string, unknown>)["agentId"];

  return typeof agentId === "string" && agentId !== "" && agentId.length <= MAX_AGENT_CHARS
    ? agentId
    : null;
}

/** One refusal in the shape both handlers answer with. */
function refusal(code: UsageRefusalCode): UsageStateReply {
  return { ok: false, code };
}

/** A resolved request: the contact to ask and the agent to ask about. */
interface ResolvedRequest {
  readonly contact: UsageAggregateContact;
  readonly agentId: string;
}

/**
 * The tracked sender's key, or `null` when this process does not track it.
 *
 * Structurally the same read every other page-facing channel performs: the
 * sender comes from the IPC event, never from the payload, so a renderer cannot
 * name its own identity.
 *
 * @param deps the handlers' dependencies
 * @param event the IPC event
 * @returns the key, or `null`
 */
function senderKeyOf(deps: UsageIpcDeps, event: unknown): string | null {
  const sender =
    typeof event === "object" && event !== null
      ? (event as { readonly sender?: unknown }).sender
      : null;

  return deps.ledger.keyOf(sender);
}

/**
 * Check one request against the window and the contact.
 *
 * @param raw the untrusted payload
 * @param deps the handlers' dependencies
 * @returns the request, or the refusal to answer with
 */
function resolve(raw: unknown, deps: UsageIpcDeps): ResolvedRequest | UsageStateReply {
  const agentId = agentIdOf(raw);

  if (agentId === null) return refusal("usage-bad-payload");

  const current = deps.currentAgent();

  if (current === null || current !== agentId) return refusal("usage-not-bound");

  const contact = deps.contact();

  if (contact === null) return refusal("usage-unavailable");

  return { contact, agentId };
}

/**
 * Whether a value is a refusal rather than a resolved request.
 *
 * @param value the resolver's answer
 * @returns whether it is a refusal
 */
function isRefusal(value: ResolvedRequest | UsageStateReply): value is UsageStateReply {
  return "ok" in value;
}

/**
 * Register the read handler and the refresh handler.
 *
 * @param deps the contact, the window's agent and the push sink
 * @returns an idempotent disposer that also drops every watched agent
 */
export function registerUsageIpc(deps: UsageIpcDeps): () => void {
  const log = deps.log ?? ((): void => undefined);

  /** The contact the current subscriptions belong to. */
  let watched: UsageAggregateContact | null = null;

  /** One unsubscribe per watched agent. */
  const watchers = new Map<string, () => void>();

  /** Drop every subscription; a contact that changed owns none of them. */
  const unwatchAll = (): void => {
    for (const off of watchers.values()) {
      try {
        off();
      } catch {
        // An unsubscribe that fails is one watcher's problem, not the next
        // contact's: the map is cleared below either way.
      }
    }

    watchers.clear();
    watched = null;
  };

  /**
   * Follow one agent so its changes reach the page.
   *
   * The subscription replays the current state on its first call, so this also
   * fills a page that mounted between two changes.
   */
  const watch = (contact: UsageAggregateContact, agentId: string): void => {
    if (watched !== contact) {
      unwatchAll();
      watched = contact;
    }

    if (watchers.has(agentId)) return;

    const off = contact.subscribe(agentId, (state) => {
      try {
        deps.broadcast(state);
      } catch (error: unknown) {
        log("usage.push.failed", {
          detail: error instanceof Error ? error.message : String(error),
        });
      }
    });

    watchers.set(agentId, off);
  };

  deps.ipc.handle(USAGE_CHANNELS.state, (event, raw): UsageStateReply => {
    if (senderKeyOf(deps, event) === null) {
      log("usage.sender-refused");
      return refusal("usage-untrusted-sender");
    }

    const resolved = resolve(raw, deps);

    if (isRefusal(resolved)) return resolved;

    watch(resolved.contact, resolved.agentId);

    return { ok: true, state: resolved.contact.stateOf(resolved.agentId) };
  });

  deps.ipc.handle(USAGE_CHANNELS.refresh, async (event, raw): Promise<UsageStateReply> => {
    if (senderKeyOf(deps, event) === null) {
      log("usage.sender-refused");
      return refusal("usage-untrusted-sender");
    }

    const resolved = resolve(raw, deps);

    if (isRefusal(resolved)) return resolved;

    watch(resolved.contact, resolved.agentId);

    try {
      return { ok: true, state: await resolved.contact.refresh(resolved.agentId) };
    } catch (error: unknown) {
      // The store promises not to reject; a shell that passes another contact
      // still must not turn a broken read into an unhandled rejection in a page.
      log("usage.refresh.failed", {
        detail: error instanceof Error ? error.message : String(error),
      });

      return refusal("usage-unavailable");
    }
  });

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    unwatchAll();
    deps.ipc.removeHandler(USAGE_CHANNELS.state);
    deps.ipc.removeHandler(USAGE_CHANNELS.refresh);
  };
}
