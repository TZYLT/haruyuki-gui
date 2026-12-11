/**
 * The context bookkeeping the shared command lifecycle carries.
 *
 * A start answer states the conversation's context ceiling; a listing answer
 * states each row's own override. Neither is a change the merge stream carries,
 * and the session store is the one owner of the denominator the context view
 * divides by, so the answers are filed here rather than carried back to a page.
 *
 * The wrapper below is deliberately transparent: the caller's promise is the
 * one returned, and a rejection, a refusal or a malformed answer is left alone.
 * A throw from the bookkeeping is reduced to one log line, because a diagnostic
 * must never become the reason a send failed.
 */

import { mapRuntimeStart, startContextLimitWrites } from "@haruyuki/core";
import type { CommandReply } from "@haruyuki/core";
import type { SessionStore } from "@haruyuki/protocol";

import type { CommandLifecycle } from "../command/lifecycle.js";

/**
 * The diagnostic sink the bookkeeping writes through.
 *
 * @param code the diagnostic code
 * @param detail counters and ids, never message text
 */
export type LogSink = (code: string, detail?: Record<string, unknown>) => void;

/**
 * The conversation a start call named, as the caller stated it.
 *
 * A start carries its scope as top-level ids on the wire; the command call keeps
 * them in `runtime`. This is the fallback the core's own reply reader uses when
 * the answer itself echoes no conversation.
 *
 * @param call an untrusted command call
 * @returns the conversation id, or `null` when the call named none
 */
function requestedConversationOf(call: unknown): string | null {
  if (typeof call !== "object" || call === null) return null;

  const runtime = (call as Readonly<Record<string, unknown>>)["runtime"];

  if (typeof runtime !== "object" || runtime === null) return null;

  const conversationId = (runtime as Readonly<Record<string, unknown>>)["conversation_id"];

  return typeof conversationId === "string" && conversationId !== "" ? conversationId : null;
}

/**
 * File the context ceilings a successful start answer stated.
 *
 * A side effect only: the reply travels back to its caller untouched, a refusal
 * files nothing, and a write that throws is reported rather than allowed to
 * change the command's outcome. The ceiling is handed back unresolved by the
 * core -- highest-priority layer first -- and the store's own three-layer rule is
 * what decides which one the page divides by.
 *
 * No capability name is read here, deliberately. `startContextLimitWrites` is
 * empty for any answer that is not an `answered` start carrying a window, and the
 * core's reply reader refuses an answer that names no bound runtime -- so the
 * shape of the answer is what identifies it, and the shell does not have to name
 * a wire command it never sends.
 *
 * @param store the session store the page reads through
 * @param call the command call the reply answers
 * @param reply the command's answer
 */
function fileContextLimits(store: SessionStore, call: unknown, reply: CommandReply): void {
  const writes = startContextLimitWrites(reply);

  if (writes.length === 0) return;

  const bound = mapRuntimeStart(reply, {
    known: null,
    conversationId: requestedConversationOf(call) ?? "",
  });

  if (!bound.ok || bound.pair.conversationId === "") return;

  // The engine lists conversations, and the agent-direct one is addressable
  // without ever appearing in that listing. A start answer names the pair, so the
  // entity the context view reads is filed from the answer's own statement -- but
  // only when nothing is held yet: a listing row carries the activity time a pair
  // cannot supply, and replacing a listed row with this one would erase it.
  if (store.getSnapshot().conversations.get(bound.pair.conversationId) === undefined) {
    store.ingestConversations(
      [{ id: bound.pair.conversationId, agent_id: bound.pair.agentId }],
      // Not a listing page: there may be more behind it, so nothing absent from
      // this one row may be read as gone.
      { hasMore: true },
    );
  }

  for (const write of writes) {
    // The answer named the pair it bound. Filing the ceiling for the agent as well
    // as the conversation keeps it on that pair: two agents' `default` share one
    // conversation id, and an id-only write would let one start's ceiling answer
    // for the other agent's page.
    store.setContextLimit(bound.pair.conversationId, write.limit, write.source, bound.pair.agentId);
  }
}

/**
 * Take the context facts one command answer carries, without touching it.
 *
 * The caller's promise is the one returned; this only observes its settled
 * value. A rejection, a refusal and a malformed answer are all left alone, and a
 * throw from the bookkeeping is reduced to one log line: a diagnostic must never
 * become the reason a send failed.
 *
 * @param store the session store the page reads through
 * @param call the untrusted command call
 * @param answer the promise the lifecycle returned to its caller
 * @param log the diagnostic sink
 */
function observeContextAnswer(
  store: SessionStore,
  call: unknown,
  answer: Promise<CommandReply>,
  log: LogSink,
): void {
  void answer.then(
    (reply) => {
      try {
        fileContextLimits(store, call, reply);
      } catch (error: unknown) {
        log("context.limit.failed", {
          detail: error instanceof Error ? error.message : String(error),
        });
      }
    },
    () => {
      // The rejection belongs to the caller; nothing was filed because nothing
      // was answered.
    },
  );
}

/**
 * Wrap one command lifecycle with the context bookkeeping.
 *
 * Exported as the seam its test drives: the wrapper is deliberately transparent,
 * and a test that only exercised the helper underneath would not prove that the
 * answer a caller receives is the one the lifecycle produced.
 *
 * The observation deliberately does not compare a capability name. A shell may
 * not spell a wire command -- the capability gate rejects the literal, and the
 * core exports no per-name constant to compare against -- so the *shape* of the
 * answer is what identifies a start: `startContextLimitWrites` is empty unless
 * the answer is an answered start that states a window, and `mapRuntimeStart`
 * refuses an answer that names no bound runtime. Keep it that way; replacing the
 * shape check with a name would put a capability literal back in the shell.
 *
 * @param lifecycle the command lifecycle every caller in this process shares
 * @param store the session store the page reads through
 * @param log the diagnostic sink
 * @returns the same lifecycle, with one side effect beside `invoke`
 */
export function withContextWrites(
  lifecycle: CommandLifecycle,
  store: SessionStore,
  log: LogSink,
): CommandLifecycle {
  return {
    onHost: (host) => lifecycle.onHost(host),
    invoke: (call) => {
      const answer = lifecycle.invoke(call);

      observeContextAnswer(store, call, answer, log);

      return answer;
    },
    send: (request) => lifecycle.send(request),
    engineFacts: lifecycle.engineFacts,
    dispose: () => lifecycle.dispose(),
  };
}
