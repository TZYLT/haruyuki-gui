/**
 * Binding the conversation runtime a message will be sent into.
 *
 * Why this call exists at all
 *   The engine refuses `input` until a runtime has been started for a pair, and a
 *   runtime is not something the shell may invent: it is the engine's own
 *   registration of "this connection is talking to this agent in this
 *   conversation". So the first send has to be preceded by one `conversation.switch`,
 *   and that single call is what this module owns.
 *
 * Why the switch is lazy rather than part of startup
 *   Starting a runtime with `create_agent` builds an agent on the engine's disk.
 *   Doing that while the window boots would make merely opening the app create an
 *   agent the user never asked for. The call is therefore made when a reader
 *   actually sends something -- the moment the engine needs the runtime -- and the
 *   result is remembered so the second message does not start a second runtime.
 *
 * Why the pair is remembered here and not only in the caller
 *   Two things must not happen twice: a second `runtime_start` for the pair
 *   already bound, and a second created agent when two sends race the first
 *   launch. Both are answered by one cell in this closure -- the settled result
 *   and the request in flight -- because a caller that had to remember them would
 *   have to remember them in every call site.
 *
 * Why a failure is a value
 *   The send path's caller is a renderer that draws one refusal line from a code.
 *   A rejected promise would be caught in every click handler instead, and the
 *   engine's own sentence -- the only text that can say why a runtime was refused
 *   -- would be the first thing lost. So every outcome is a {@link StartResult}.
 *
 * Why the reply is read from `runtime`
 *   The recorded engine answers `runtime_start` with its scope nested under
 *   `runtime` (`{ runtime: { agent_id, conversation_id }, agent, conversation,
 *   created }`); the top level carries no agent id of its own. The command layer
 *   forwards that object untouched, so the nested field is what this module reads,
 *   and the caller's already-known agent is the fallback for a build that leaves
 *   it out.
 */

import { mapRuntimeStart, type CommandReply } from "@haruyuki/core";
import type { PermissionMode, RuntimeStartResult } from "@haruyuki/core";
import {
  DEFAULT_PERMISSION_MODE,
  PERMISSION_MODE_FIELD,
  RECOVER_APPROVALS_ON_BIND,
} from "@haruyuki/core";

import type { RuntimeConversation } from "../../shared/runtime.js";
import type { ConversationCommandInvoker } from "./conversation.js";

/**
 * The capability this module is the one to name.
 *
 * A capability name may only appear in the module that issues the call, and this
 * file is that module for starting a runtime: the renderer knows a send button,
 * never a capability.
 */
const CONVERSATION_SWITCH = "conversation.switch";

/**
 * How long a bind keeps retrying a channel that is not up yet.
 *
 * The engine behind a cold launch takes seconds to become reachable, and binding
 * is the first call that meets it. The budget is bounded so a channel that never
 * comes up still fails inside one send rather than hanging the composer.
 */
const READY_RETRY_TOTAL_MS = 8_000;

/** The pause between those attempts: long enough for a local dial to land. */
const RETRY_AFTER_NOT_READY_MS = 250;

/** The engine's id for an agent's primary conversation (agent-direct mode). */
const DEFAULT_CONVERSATION_ID = "default";

/**
 * The agent a fresh home gets on its first send.
 *
 * Both fields are required by the engine's agent creation, and neither is
 * derivable from anything this shell knows: the name is a label a reader will see
 * in the engine's own listings, and the model decides what answers. They are
 * options rather than constants because the product choice belongs to a caller
 * that can state it, while the recorded default keeps an unconfigured shell
 * working.
 */
const DEFAULT_AGENT_NAME = "Haruyuki";
const DEFAULT_AGENT_MODEL = "deepseek/deepseek-flash";

/** One agent and its conversation, in the engine's own ids. */
export type ConversationPair = RuntimeConversation;

/**
 * How one bind attempt ended, and the reading that produces it.
 *
 * Both are the shared ones: `runtime_start` has one shape, and reading it is a
 * property of the wire rather than of this process, so it lives in
 * `@haruyuki/core` and this module keeps only the call. The alias keeps the
 * name this module's callers already import.
 */
export { mapRuntimeStart };

/** The shared result under the name this module's callers use for it. */
export type StartResult = RuntimeStartResult;

/** What a starter needs: the command path and the labels a new agent gets. */
export interface ConversationStarterOptions {
  readonly invoke: ConversationCommandInvoker;
  /** The name a bootstrapped agent carries; the default is the recorded one. */
  readonly agentName?: string;
  /** The model a bootstrapped agent uses; the default is the recorded one. */
  readonly model?: string;
  /**
   * The permission tier a newly created agent starts at.
   *
   * Defaults to the shared constant rather than to the engine's own default: an
   * omitted field means `unrestricted` when the engine creates the agent, and
   * reaching that state should take an explicit request rather than an omission.
   *
   * For an existing pair this option is used only when the caller names it. An
   * omitted mode on a rebind sends no mode field, which is what preserves the
   * tier already stored for the session. Sending the default on every rebind
   * would silently undo a reader's choice after a reconnect.
   */
  readonly permissionMode?: PermissionMode;
  /** The conversation to bind; the default is the engine's agent-direct one. */
  readonly conversationId?: string;
}

/** The handle the runtime keeps for the lifetime of one engine. */
export interface ConversationStarter {
  /**
   * Make sure a runtime is bound for this pair, starting one when it is not.
   *
   * @param known the pair the shell already resolved, or `null` when the engine
   *   named no agent and one has to be created
   * @returns the bound pair, or the refusal
   */
  ensure(known: ConversationPair | null): Promise<StartResult>;
}

/**
 * Build the starter for one command path.
 *
 * A fresh starter per engine, because the runtime it remembers belongs to the
 * engine that answered: a pair carried across a restart names a runtime that no
 * longer exists.
 *
 * @param options the command path and the labels a new agent gets
 * @returns the starter whose `ensure` is safe to call once per send
 */
export function createConversationStarter(
  options: ConversationStarterOptions,
): ConversationStarter {
  const conversationId = options.conversationId ?? DEFAULT_CONVERSATION_ID;
  const agentName = options.agentName ?? DEFAULT_AGENT_NAME;
  const model = options.model ?? DEFAULT_AGENT_MODEL;

  /** The settled bind for this engine, or `null` before the first send. */
  let bound: Extract<StartResult, { ok: true }> | null = null;
  /** The request in flight, shared by every send that arrives while it runs. */
  let pending: Promise<StartResult> | null = null;

  /**
   * Whether the remembered bind answers this request.
   *
   * A caller with no pair (`null`) is asking for "whatever this engine has", so a
   * bind this module made answers it. A caller naming a *different* agent is
   * asking for another runtime, and that is a new call rather than a lie.
   *
   * @param known the pair the caller stated, or `null`
   * @returns whether the settled bind can be reused
   */
  function answers(known: ConversationPair | null): boolean {
    if (bound === null) return false;
    if (bound.pair.conversationId !== conversationId) return false;

    return known === null || known.agentId === bound.pair.agentId;
  }

  async function start(known: ConversationPair | null): Promise<StartResult> {
    // No known agent is the only reason to create one: an engine that already
    // lists an agent has one, and creating a second would leave the first as a
    // listing row nothing shows.
    const body: Record<string, unknown> =
      known === null
        ? {
            create_agent: {
              // Not memfs: a conversation shell has no memory repository of its
              // own to initialise, and asking for one would make the first send
              // wait on a git checkout.
              memfs: false,
              body: { name: agentName, model },
            },
          }
        : {};

    // A newly created agent has no stored tier yet, so the safe starting value
    // has to be sent with the creation. The engine's own default is
    // `unrestricted`; leaving the field out there would let the agent act without
    // a prompt, which is not what a first run should inherit by omission.
    //
    // An existing pair already has a stored tier (the engine loads its persisted
    // map when the listener starts and applies `mode` only when the field is
    // present). It is therefore left off unless this caller explicitly names one:
    // re-sending the default on every rebind is exactly how a reader's chosen
    // tier would be reset after a reconnect or a reopen.
    if (known === null) {
      body[PERMISSION_MODE_FIELD] = options.permissionMode ?? DEFAULT_PERMISSION_MODE;
    } else if (options.permissionMode !== undefined) {
      body[PERMISSION_MODE_FIELD] = options.permissionMode;
    }

    // The engine holds a turn's pending approvals across a reconnect but answers a
    // bind that does not ask for them with an empty set, so a restarted shell drew
    // a waiting turn with nothing to answer. It is set on this same payload object
    // as the mode above, one line from it, and therefore inherits whatever position
    // that field takes on the wire: the command layer copies these keys onto the
    // frame, while `runtime` below carries only the ids. Deciding the position here
    // a second time is how the two fields would come to disagree.
    body["recover_approvals"] = RECOVER_APPROVALS_ON_BIND;

    // The scope travels as its own field, never inside the body: the command
    // layer builds the wire's top-level ids from it, and a body carrying them
    // would be a second spelling of the same decision.
    const runtime = { agent_id: known?.agentId ?? null, conversation_id: conversationId };

    let reply: CommandReply;

    try {
      reply = await options.invoke({ capability: CONVERSATION_SWITCH, body, runtime });

      // Binding is the first call of a launch, so it is the one that meets an
      // engine which is still starting. The channel is handed out before its
      // connection is up, so this can be refused as "not ready" while the engine
      // is in fact coming up -- and a refused bind fails the whole first send,
      // which is the failure a reader sees on every cold launch. Retry inside a
      // bounded budget; a channel that never comes up still fails.
      const deadline = Date.now() + READY_RETRY_TOTAL_MS;

      while (!reply.ok && reply.code === "NOT_CONNECTED" && Date.now() < deadline) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, RETRY_AFTER_NOT_READY_MS);
        });

        reply = await options.invoke({ capability: CONVERSATION_SWITCH, body, runtime });
      }
    } catch {
      // The command path answers refusal as a value; a throw here is a wiring
      // bug. It is still one more way the question went unanswered, and a send
      // button reports it like any other refusal instead of surfacing it.
      return {
        ok: false,
        code: "COMMAND_CHANNEL_UNAVAILABLE",
        engineText: null,
        detail: "the start request failed before the engine answered",
      };
    }

    return mapRuntimeStart(reply, { known, conversationId });
  }

  return {
    ensure(known: ConversationPair | null): Promise<StartResult> {
      if (answers(known)) return Promise.resolve(bound!);

      // Two sends racing the first launch must produce one agent, so the second
      // one waits on the first request rather than issuing its own.
      if (pending !== null) return pending;

      pending = start(known).then((result) => {
        pending = null;

        if (result.ok) bound = result;

        return result;
      });

      return pending;
    },
  };
}
