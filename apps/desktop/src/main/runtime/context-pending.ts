/**
 * One conversation's pending-prefix report, read in the main process.
 *
 * Why the read lives here
 *   The engine answers nine top-level fields and a memory diff on request, and
 *   the page draws none of them yet. What the page must not draw, though, is a
 *   *guess*: the engine refuses a backend without a frozen prefix with
 *   `success: false` and `not_supported`, and a build that does not have the
 *   command at all may answer nothing at all. This module is the one place that
 *   hears which of the three happened, so the reply carries "refused, here is
 *   why", "nobody answered" or "the engine answered, here are the facts" -- never
 *   a report nobody produced.
 *
 * Why the reading itself is shared
 *   Both shells make the same call and classify the same answer, and a second
 *   copy of that classification in each shell would drift until the two shells
 *   worded one engine answer differently. The core module owns the call, the
 *   bounds and the three-way answer; this file owns only the route: the IPC
 *   channel, the untrusted body, and the reply the renderer's bridge carries.
 *
 * Why the pair is required
 *   The report mixes the conversation's frozen snapshot with the owning agent's
 *   memory repository, and the engine keys its implicit `default` conversation
 *   by agent: the same conversation id under the wrong agent answers a different
 *   report instead of failing. The pair therefore comes from the pane's binding,
 *   where it is known, and a request that names only half of it is refused here.
 */

import {
  CONTEXT_PENDING_BAD_REQUEST,
  CONTEXT_PENDING_NO_COMMAND,
  CONTEXT_PENDING_NO_REPORT,
  contextPendingScopeOf,
  readConversationContextPending,
  type ContextPendingScope,
} from "@haruyuki/core";

import {
  CONTEXT_PENDING_CHANNEL,
  type ContextPendingReply,
  type ContextPendingRequest,
} from "../../shared/channels/context-pending.js";
import type { ConversationCommandInvoker } from "./conversation.js";

export { CONTEXT_PENDING_BAD_REQUEST, CONTEXT_PENDING_NO_COMMAND, CONTEXT_PENDING_NO_REPORT };

/** The slice of `ipcMain` the registrar needs, so a test can pass a fake. */
export interface ContextPendingIpcMain {
  handle(
    channel: string,
    listener: (event: unknown, request?: unknown) => Promise<unknown> | unknown,
  ): void;
  removeHandler(channel: string): void;
}

/** What the registrar takes. */
export interface ContextPendingIpcDeps {
  readonly ipc: ContextPendingIpcMain;
  /** The one command client the shell has, or `undefined` before it exists. */
  readonly invoke: ConversationCommandInvoker | undefined;
}

/**
 * Read the two documented fields off an untrusted request.
 *
 * Both halves are required, and the reader is the shared one: a request body is
 * the same shape in every shell, and the rule that half a pair is not a pair is
 * a property of the engine's keying rather than of this process.
 *
 * @param raw the second IPC argument, untrusted
 * @returns the narrow request, or `null` when it is not one
 */
export function readContextPendingRequest(raw: unknown): ContextPendingRequest | null {
  const scope = contextPendingScopeOf(raw);

  return scope === null ? null : { agentId: scope.agentId, conversationId: scope.conversationId };
}

/**
 * Ask the engine for one conversation's pending-prefix report.
 *
 * The shared read classifies the answer; this function exists so the route keeps
 * its name and its injected invoker, and so the main process can hand the reply
 * to the renderer without translating it.
 *
 * @param invoke the command client, or `undefined` when none was injected
 * @param request the validated pair
 * @returns the facts the engine produced, or the reason it produced none
 */
export function readContextPending(
  invoke: ConversationCommandInvoker | undefined,
  request: ContextPendingRequest,
): Promise<ContextPendingReply> {
  const scope: ContextPendingScope = {
    agentId: request.agentId,
    conversationId: request.conversationId,
  };

  return readConversationContextPending(invoke, scope);
}

/**
 * Register the pending-report channel.
 *
 * Registered beside the history and topic routes because it answers from the same
 * provider -- the command client the runtime already holds -- which exists before
 * the engine does. A request that arrives while the engine is still starting
 * therefore comes back as a refusal the page can show, not as a missing handler.
 *
 * @param deps the IPC registry and the command client
 * @returns an idempotent disposer; a second call removes nothing
 */
export function registerContextPendingIpc(deps: ContextPendingIpcDeps): () => void {
  deps.ipc.handle(CONTEXT_PENDING_CHANNEL, async (_event, raw) => {
    const request = readContextPendingRequest(raw);

    if (request === null) return { kind: "no-answer", reason: CONTEXT_PENDING_BAD_REQUEST };

    return readContextPending(deps.invoke, request);
  });

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    deps.ipc.removeHandler(CONTEXT_PENDING_CHANNEL);
  };
}
