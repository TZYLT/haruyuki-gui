/**
 * Writing one conversation's context window, the same way in both shells.
 *
 * Why this lives in the core
 *   The engine keeps a window on two entities. An agent's own conversation -- the
 *   one the engine calls `default` -- inherits the agent's window, so writing it
 *   means rewriting the agent; every other conversation carries its own. Which one
 *   applies is a fact about this engine's model of a conversation, and a rule a
 *   shell inferred for itself would be a second answer to the same question. The
 *   body each call takes, the reply that confirms it, and the layer the write
 *   belongs to are properties of the wire, so they live here and both shells issue
 *   the same call.
 *
 * Why the engine call and the store filing are separate
 *   The engine's answer proves the engine moved. The caller that owns a session
 *   store also files the number under the layer the reader wrote, so the page's
 *   denominator and the engine's own value move together; a shared function cannot
 *   do that for a store it does not own, so it returns the confirmed number and
 *   names the layer the caller must file.
 *
 * Why the reply carries the number rather than a reading
 *   The caller already knows the number it asked for. Answering with that number
 *   once the engine took it says both halves happened, and a caller that wanted to
 *   re-read the share would have to ask a second question about a value this
 *   module just confirmed.
 *
 * Why the pair is required and the entity is decided here
 *   A write names one conversation and the agent that owns it. The entity to write
 *   follows from the conversation id, never from the caller's guess, and a pair
 *   whose half is unusable is refused rather than repaired: a window filed under
 *   the wrong owner is a number the context page would then draw for a
 *   conversation nobody changed.
 */

import type { CommandCall, CommandReply } from "../command/types.js";
import type { CapabilityName } from "../engine/client/capability-names.js";
import { CONVERSATION_ACTION_CAPABILITIES } from "../engine/client/capability-names.js";

/**
 * The capability that owns an agent's own window.
 *
 * Named here rather than derived: the settings guard's list says which
 * capabilities are settings-only, not which one writes a window, and a route that
 * inferred the second from the first would write an agent for a conversation that
 * is not the agent's.
 */
const AGENT_UPDATE: CapabilityName = "agent.update";

/** The capability that owns a listed conversation's window. */
const CONVERSATION_UPDATE = CONVERSATION_ACTION_CAPABILITIES.update;

/**
 * The conversation id the engine gives the agent's own conversation.
 *
 * Not an id any listing returns: the default conversation is keyed per agent and
 * is never listed, which is why a write to it has to name the agent instead.
 */
export const DEFAULT_CONVERSATION_ID = "default";

/** The layer a reader's own write belongs to. */
export const CONTEXT_LIMIT_WRITE_SOURCE = "conversation-override" as const;

/** The agent and conversation one window write is scoped to. */
export interface ContextLimitScope {
  /** The engine's id for the agent that owns the conversation. */
  readonly agentId: string;
  /** The engine's conversation id. */
  readonly conversationId: string;
}

/**
 * One window change, as the page's policy produced it.
 *
 * `reset` separates "the model's own default" from "a number the reader typed",
 * because the receipt for the two is different. `override` is carried for the
 * receipt's wording; the policy already applied it when it judged the number.
 */
export interface ConversationContextLimitChange {
  /** The window the reader asked for, already judged against the floor. */
  readonly tokens: number;
  /** Whether the number is the model's own default rather than one they typed. */
  readonly reset: boolean;
  /** Whether the reader lifted the floor themselves with `--override`. */
  readonly override: boolean;
}

/**
 * What one window write produced.
 *
 * A refusal is a sentence, not a code: the engine's own words are the only thing
 * that can say why it refused, and a page has no engine vocabulary to translate a
 * code with.
 */
export type ConversationContextLimitWrite =
  { readonly ok: true; readonly tokens: number } | { readonly ok: false; readonly reason: string };

/**
 * One command, as a shell's host issues it.
 *
 * The narrow local alias rather than the package's `CommandCall`: a host that
 * binds a runtime cell hands in a function of its own, and this is the whole
 * shape the write needs from it.
 */
export type ContextLimitInvoker = (call: CommandCall) => Promise<CommandReply>;

/** One call this module builds, plus the entity it writes. */
export interface ContextWindowCall {
  /** Whether the write targets the agent rather than the conversation. */
  readonly agentOwned: boolean;
  /** The validated call a host sends. */
  readonly call: CommandCall;
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns it when it is a positive safe integer */
function windowOf(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

/**
 * Read the window-change fields off an untrusted body.
 *
 * The three fields are the whole change: a number the policy already judged, and
 * two booleans that only word the receipt. `reset` and `override` are read as
 * booleans so a dropped field cannot be mistaken for the reader having lifted the
 * floor.
 *
 * @param raw the untrusted request body
 * @returns the change, when every field it needs is the right kind
 */
export function contextLimitChangeOf(raw: unknown): ConversationContextLimitChange | null {
  if (!isRecord(raw)) return null;

  const tokens = windowOf(raw["tokens"]);
  const reset = raw["reset"];
  const override = raw["override"];

  if (tokens === null) return null;
  if (typeof reset !== "boolean" || typeof override !== "boolean") return null;

  return { tokens, reset, override };
}

/**
 * Build the one call that writes a window.
 *
 * The decision the whole module exists for: `default` means the agent's own
 * window, and everything else means the conversation's. The body nests the patch
 * under `body` because the capability forwards a patch rather than a bare field.
 *
 * @param scope the pair the write is scoped to
 * @param tokens the window to write
 * @returns the call and which entity it targets
 */
export function contextWindowCallOf(scope: ContextLimitScope, tokens: number): ContextWindowCall {
  const agentOwned = scope.conversationId === DEFAULT_CONVERSATION_ID;

  return {
    agentOwned,
    call: agentOwned
      ? {
          capability: AGENT_UPDATE,
          body: { agent_id: scope.agentId, body: { context_window_limit: tokens } },
        }
      : {
          capability: CONVERSATION_UPDATE,
          body: { conversation_id: scope.conversationId, body: { context_window_limit: tokens } },
        },
  };
}

/**
 * Read the window write one command call is, or `null` when it is another call.
 *
 * Used by a host that owns the session store: the number a write carried is the
 * one it has to file, and the entity it was written to decides the owner. A call
 * is recognised by its capability and by a patch whose only field is the window,
 * because a broader patch routed through the same capabilities (a settings write
 * that also changes a name) is not this write and has no number to file.
 *
 * The owner of a conversation write is not on the wire: it is the conversation's
 * own row in the session store, which is what the store is for. Only the agent's
 * own conversation names its owner in the call, because the engine never lists
 * that conversation and the write has to address the agent instead.
 *
 * @param call the validated command call
 * @returns the write and the entity it targets, or `null` when it carries none
 */
export function readContextWindowWrite(
  call: CommandCall,
):
  | { readonly agentOwned: false; readonly conversationId: string; readonly tokens: number }
  | { readonly agentOwned: true; readonly agentId: string; readonly tokens: number }
  | null {
  const agentOwned = call.capability === AGENT_UPDATE;

  if (!agentOwned && call.capability !== CONVERSATION_UPDATE) return null;

  const patch = call.body["body"];

  if (!isRecord(patch)) return null;

  const keys = Object.keys(patch);

  // The narrow route writes exactly one field. A patch that also carries a name
  // or a setting is a different write through the same capability, and its
  // number must not be filed as this conversation's override.
  if (keys.length !== 1 || keys[0] !== "context_window_limit") return null;

  const tokens = windowOf(patch["context_window_limit"]);

  if (tokens === null) return null;

  if (agentOwned) {
    const agentId = call.body["agent_id"];

    if (typeof agentId !== "string" || agentId === "") return null;

    return { agentOwned: true, agentId, tokens };
  }

  const conversationId = call.body["conversation_id"];

  if (typeof conversationId !== "string" || conversationId === "") return null;

  return { agentOwned: false, conversationId, tokens };
}

/**
 * Write one conversation's window at the engine.
 *
 * Every failure is a value: the engine's own sentence is the only text that can
 * say why a window was refused, and a rejection would lose it at the first
 * `catch`. A call the connection dropped is not an engine refusal either, and its
 * own message is what the caller shows.
 *
 * @param invoke the host's command path
 * @param scope the pair the write is scoped to
 * @param tokens the window to write
 * @param options the binding fence, when the host has one
 * @returns the window the engine took, or the sentence saying why not
 */
export async function writeConversationContextWindow(
  invoke: ContextLimitInvoker,
  scope: ContextLimitScope,
  tokens: number,
  options: { readonly stillCurrent?: () => boolean } = {},
): Promise<ConversationContextLimitWrite> {
  const lost = (): ConversationContextLimitWrite => ({
    ok: false,
    reason: "This conversation is no longer bound.",
  });

  const { call } = contextWindowCallOf(scope, tokens);

  let reply: CommandReply;

  try {
    reply = await invoke(call);
  } catch (thrown: unknown) {
    return {
      ok: false,
      reason: thrown instanceof Error && thrown.message !== "" ? thrown.message : String(thrown),
    };
  }

  if (options.stillCurrent !== undefined && !options.stillCurrent()) return lost();

  if (!reply.ok) {
    return {
      ok: false,
      reason: reply.engineText ?? reply.detail ?? `the engine refused the write (${reply.code})`,
    };
  }

  // A command written but never answered has not told this side what happened:
  // reporting the number as taken would be a claim about work nothing confirmed.
  if (reply.completion !== "answered") {
    return { ok: false, reason: "The engine did not confirm the context window." };
  }

  return { ok: true, tokens };
}
