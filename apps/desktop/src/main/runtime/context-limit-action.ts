/**
 * Writing one conversation's context window.
 *
 * Why this is a narrow action and not a command call from the renderer
 *   The engine keeps a window on two entities. An agent's own conversation -- the
 *   one the engine calls `default` -- inherits the agent's window, so writing it
 *   means rewriting the agent; every other conversation carries its own. Which one
 *   applies is a fact about this engine's model of a conversation, and the
 *   agent-update capability is on the settings-only list: the command channel
 *   refuses it by
 *   design, because that capability rewrites an agent rather than one window. So
 *   the decision and the call both live here, behind one route that names the two
 *   capabilities in exactly one place.
 *
 * Why the store is written here and not by the caller
 *   The engine's answer proves the engine moved. The context page divides by the
 *   window the store holds, so a write that stopped at the engine would leave the
 *   page reporting a ceiling this conversation no longer has -- the one
 *   inconsistency a reader notices immediately, because the number is printed next
 *   to the share of it. Writing both here is what makes "the engine took it" and
 *   "the page shows it" the same event: the store's publication is the frame the
 *   page redraws from, and it happens before this route answers.
 *
 * Why the reply carries the number rather than a reading
 *   The caller already knows the number it asked for. Answering with that number
 *   once the engine took it says both halves happened, and a caller that wanted to
 *   re-read the share would have to ask a second question about a value this route
 *   just filed.
 *
 * Why the request presents a pane claim
 *   This route writes an entity the engine keys by agent or by conversation, and
 *   the pair in the body comes from the renderer. The pair alone is an assertion:
 *   every tab and split leaf of one window arrives over the same sender, so nothing
 *   in a body distinguishes the pane that is showing a conversation from a pane
 *   that is not. The binder's token does, because it names a record the main
 *   process wrote after verifying that pair against this engine. The token is
 *   resolved against the sending window's current generation, and a token that
 *   does not name this request's pair, or was issued to another window, is refused
 *   before any capability is called.
 */

import type { IpcMain, IpcMainInvokeEvent } from "electron";
import type { CommandCall, CommandReply } from "@haruyuki/core";
import type { SessionStore } from "@haruyuki/protocol";

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import type {
  ContextLimitWriteReply,
  ContextLimitWriteRequest,
} from "../../shared/channels/conversation.js";
import type { PaneBindingRegistry } from "./conversation.js";

/**
 * The capability that owns an agent's own window.
 *
 * Named here rather than derived: the settings guard's list says which
 * capabilities are settings-only, not which one writes a window, and a route that
 * inferred the second from the first would write an agent for a conversation that
 * is not the agent's.
 */
const AGENT_UPDATE = "agent.update";

/** The capability that owns a listed conversation's window. */
const CONVERSATION_UPDATE = "conversation.update";

/**
 * The conversation id the engine gives the agent's own conversation.
 *
 * Not an id any listing returns: the default conversation is keyed per agent and
 * is never listed, which is why a write to it has to name the agent instead.
 */
const DEFAULT_CONVERSATION_ID = "default";

/** The layer a reader's own write belongs to. */
const OVERRIDE_SOURCE = "conversation-override";

/** What the action needs from the process that owns it. */
export interface ContextLimitActionDeps {
  /** The live command dispatcher, as the settings verbs receive it. */
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
  /** The session store the context page reads the window from. */
  readonly store: SessionStore;
  /** Diagnostic sink; codes and ids only, never a request body. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The IPC half: the same dependencies plus the registry and the claims. */
export interface ContextLimitIpcDeps extends ContextLimitActionDeps {
  readonly ipc: IpcMain;
  /** The claims a pane's token has to name. */
  readonly bindings: PaneBindingRegistry;
  /** The sender ledger: a window this process does not track gets no write. */
  readonly ledger: {
    keyOf(sender: unknown): string | null;
    generationOf(sender: unknown): number;
  };
}

/**
 * Read one write request, or `null` when it is not one.
 *
 * The renderer is a boundary like any other: a body that names no conversation, no
 * owner, no pane claim, or a window that is not a positive whole number is refused
 * rather than repaired. `reset` and `override` are read as booleans so a dropped
 * field cannot be mistaken for the reader having lifted the floor.
 *
 * @param raw the untrusted request body
 * @returns the request, when every field it needs is the right kind
 */
export function readContextLimitRequest(raw: unknown): ContextLimitWriteRequest | null {
  if (typeof raw !== "object" || raw === null) return null;

  const record = raw as Record<string, unknown>;
  const conversationId = record["conversationId"];
  const agentId = record["agentId"];
  const token = record["token"];
  const tokens = record["tokens"];
  const reset = record["reset"];
  const override = record["override"];

  if (typeof conversationId !== "string" || conversationId === "") return null;
  if (typeof agentId !== "string" || agentId === "") return null;
  if (typeof token !== "string" || token === "") return null;
  if (typeof tokens !== "number" || !Number.isSafeInteger(tokens) || tokens <= 0) return null;
  if (typeof reset !== "boolean" || typeof override !== "boolean") return null;

  return { conversationId, agentId, token, tokens, reset, override };
}

/**
 * Write one window at the engine, then file it in the store.
 *
 * A refusal is a sentence, not a code, for the reason every other reply on this
 * route is: the engine's own words are the only thing that can say why it refused,
 * and the renderer has no engine vocabulary to translate a code with. A write the
 * engine took but the store could not file is not possible to observe from here --
 * `setContextLimit` keeps its own failure -- so this route does not invent one.
 *
 * @param deps the dispatcher, the store and the log sink
 * @param request the validated write
 * @returns the window written, or why none was
 */
export async function writeContextWindow(
  deps: ContextLimitActionDeps,
  request: ContextLimitWriteRequest,
): Promise<ContextLimitWriteReply> {
  const agentOwned = request.conversationId === DEFAULT_CONVERSATION_ID;
  const body = agentOwned
    ? { agent_id: request.agentId, body: { context_window_limit: request.tokens } }
    : { conversation_id: request.conversationId, body: { context_window_limit: request.tokens } };

  let reply: CommandReply;

  try {
    reply = await deps.invoke({
      capability: agentOwned ? AGENT_UPDATE : CONVERSATION_UPDATE,
      body,
    });
  } catch (thrown: unknown) {
    return {
      ok: false,
      reason: thrown instanceof Error ? thrown.message : String(thrown),
    };
  }

  if (!reply.ok) {
    return {
      ok: false,
      reason: reply.engineText ?? reply.detail ?? `the engine refused the write (${reply.code})`,
    };
  }

  // The engine lists conversations, and the agent-direct one is addressable
  // without ever appearing in that listing. The context page reads a conversation
  // entity's context, so a write to a conversation nothing has listed has to file
  // the row as well -- otherwise the store holds the new ceiling where no selector
  // can find it and the page keeps printing the old one, which is the failure this
  // route exists to prevent. Only when nothing is held: a listed row carries the
  // activity time a pair cannot supply, and replacing it would erase that.
  if (deps.store.getSnapshot().conversations.get(request.conversationId) === undefined) {
    deps.store.ingestConversations(
      [{ id: request.conversationId, agent_id: request.agentId }],
      // Not a listing page: there may be more behind it, so nothing absent from
      // this one row may be read as gone.
      { hasMore: true },
    );
  }

  // The engine moved, so the page's denominator has to move with it. The store's
  // publication is the frame the context page redraws from, which is why the page
  // shows the new window without a restart or a reopen. The request names its
  // owner - the claimed pane vouched for it above - so the ceiling stays on that
  // pair: two agents' `default` share one conversation id, and an id-only write
  // would let one agent's window answer for the other's page.
  deps.store.setContextLimit(
    request.conversationId,
    request.tokens,
    OVERRIDE_SOURCE,
    request.agentId,
  );

  deps.log?.("context-limit.written", {
    conversationId: request.conversationId,
    tokens: request.tokens,
    agentOwned,
    reset: request.reset,
    override: request.override,
  });

  return { ok: true, tokens: request.tokens };
}

/**
 * Register the one channel that writes a context window.
 *
 * The claim is resolved before the request is acted on. The token names a record
 * this process wrote when a pane proved the pair against the live engine, and
 * `resolve` checks the three things that make that proof still this pane's: the
 * token exists, it was issued to this sender, and it belongs to this window's
 * current document generation. A body that states a different pair than the claim
 * is refused rather than retargeted, because retargeting would make the claim and
 * the request disagree without either of them being wrong.
 *
 * @param deps the IPC registry, the dispatcher, the store, the claims and the log sink
 * @returns an idempotent disposer
 */
export function registerContextLimitIpc(deps: ContextLimitIpcDeps): () => void {
  deps.ipc.handle(BRIDGE_CHANNEL_NAMES.contextLimit, async (event: IpcMainInvokeEvent, raw) => {
    const request = readContextLimitRequest(raw);

    if (request === null) {
      return {
        ok: false,
        reason: "the request did not name a conversation, its owner, a pane claim and a window",
      };
    }

    const sender = event.sender;
    const senderKey = deps.ledger.keyOf(sender);

    if (senderKey === null) {
      deps.log?.("context-limit.sender-refused");
      return {
        ok: false,
        reason: "the request did not come from a window this process tracks",
      };
    }

    const binding = deps.bindings.resolve(
      senderKey,
      deps.ledger.generationOf(sender),
      request.token,
    );

    if (binding === null) {
      deps.log?.("context-limit.claim-refused", {
        agentId: request.agentId,
        conversationId: request.conversationId,
      });
      return {
        ok: false,
        reason: "the pane's claim is no longer current, so there is no conversation to write",
      };
    }

    if (binding.agentId !== request.agentId || binding.conversationId !== request.conversationId) {
      deps.log?.("context-limit.claim-mismatch", {
        agentId: request.agentId,
        conversationId: request.conversationId,
      });
      return {
        ok: false,
        reason: "the request names a conversation this pane has not claimed",
      };
    }

    return writeContextWindow(deps, request);
  });

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    deps.ipc.removeHandler(BRIDGE_CHANNEL_NAMES.contextLimit);
  };
}
