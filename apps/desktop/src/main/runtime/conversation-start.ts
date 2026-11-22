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

import type { CommandErrorCode, CommandReply } from "@haruyuki/core";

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
 * How one bind attempt ended.
 *
 * The failure arm carries the engine's sentence next to the code because a page
 * has to be able to show why it could not send, and only the engine knows.
 */
export type StartResult =
  | {
      readonly ok: true;
      /** The pair the engine bound, which for a fresh home names a new agent. */
      readonly pair: ConversationPair;
      /** Whether this call is what created the agent. */
      readonly createdAgent: boolean;
    }
  | {
      readonly ok: false;
      readonly code: CommandErrorCode;
      /** The engine's own words, or `null` when it said nothing. */
      readonly engineText: string | null;
      /** This side's one-line account, for a log rather than a page. */
      readonly detail: string | null;
    };

/** What a starter needs: the command path and the labels a new agent gets. */
export interface ConversationStarterOptions {
  readonly invoke: ConversationCommandInvoker;
  /** The name a bootstrapped agent carries; the default is the recorded one. */
  readonly agentName?: string;
  /** The model a bootstrapped agent uses; the default is the recorded one. */
  readonly model?: string;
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

/**
 * Read one `conversation.switch` answer into the pair it bound.
 *
 * The nested scope is the authority. Its `agent_id` is the only field naming the
 * agent a created runtime belongs to, so a reply without it falls back to the
 * caller's known agent -- the case of a bind-only call, where the caller is the
 * one that supplied the id. A reply with neither leaves the pair unnamed, and
 * that is a failure rather than a guessed id: sending into a conversation the
 * engine did not confirm is exactly what the runtime exists to prevent.
 *
 * @param reply the command's answer, untrusted
 * @param request the pair the caller asked about and the conversation it named
 * @returns the bound pair, or the refusal
 */
export function mapRuntimeStart(
  reply: CommandReply,
  request: { readonly known: ConversationPair | null; readonly conversationId: string },
): StartResult {
  if (!reply.ok) {
    return {
      ok: false,
      code: reply.code,
      engineText: reply.engineText ?? null,
      detail: reply.detail ?? null,
    };
  }

  if (reply.completion !== "answered") {
    return {
      ok: false,
      code: "MALFORMED_RESPONSE",
      engineText: null,
      detail: "the start request was written but never answered",
    };
  }

  const data = isRecord(reply.data) ? reply.data : null;
  const runtime = data === null ? null : asRecord(data["runtime"]);

  const agentId = nonEmptyString(runtime?.["agent_id"]) ?? request.known?.agentId ?? null;

  if (agentId === null) {
    return {
      ok: false,
      code: "MALFORMED_RESPONSE",
      engineText: null,
      detail: "the runtime reply named no agent",
    };
  }

  const conversationId = nonEmptyString(runtime?.["conversation_id"]) ?? request.conversationId;

  return {
    ok: true,
    pair: { agentId, conversationId },
    createdAgent: createdAgent(data),
  };
}

/**
 * Whether the reply says this call created the agent.
 *
 * Read as "not false" is deliberately avoided: an absent `created` flag is a
 * build that did not report, and claiming a creation it did not state would make
 * a status line lie about what the engine now holds.
 *
 * @param data the reply payload, or `null` when it carried none
 * @returns whether the engine reported creating the agent
 */
function createdAgent(data: Record<string, unknown> | null): boolean {
  const created = data === null ? null : asRecord(data["created"]);

  return created !== null && created["agent"] === true;
}

/**
 * @param value any value
 * @returns the value when it is a non-empty string
 */
function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * @param value any value
 * @returns the value when it is a non-array object
 */
function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

/**
 * @param value any value
 * @returns whether it is a non-array object
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
