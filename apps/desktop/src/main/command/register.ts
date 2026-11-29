/**
 * The `ipcMain` half of the command path.
 *
 * What this module is
 *   One handler on one channel: `bridge:control.command.invoke`. The renderer
 *   sends a {@link CommandCall}-shaped payload, the injected `invoke` (the
 *   command dispatcher, wired in the composition root) answers with a
 *   {@link CommandReply}, and the reply goes back untouched. This module parses
 *   nothing: the payload is untrusted data, and the single authority on whether
 *   it is a valid envelope is the dispatcher behind `invoke`. Validating here as
 *   well would create a second, drifting copy of the envelope rules.
 *
 * Why the handler never rejects
 *   A rejecting `ipcMain.handle` listener arrives in the renderer as a rejected
 *   `invoke()` promise - an exception where the contract promises three reply
 *   arms. Every foreseeable failure is already an `ok: false` reply, so a
 *   rejection here means a dispatcher bug or a wiring one. The envelope has a
 *   code for "there is no working channel to answer on", which is the honest
 *   summary of that situation, so it is used instead of an unhandled rejection.
 *   The composition root is where the cause gets logged; a user does not need
 *   the stack trace, and the renderer cannot use one.
 *
 * Why `ipc` is injected
 *   Importing `ipcMain` would make this only testable inside a real Electron
 *   process. Taking the two methods as an interface keeps the handler, the
 *   passthrough and the disposal unit-testable with a map, which is what the
 *   fake-pool tests rely on.
 */

import { createReloadCommand } from "@haruyuki/core";
import type { CommandReply } from "@haruyuki/core";

import { BRIDGE_CHANNEL_NAMES, RELOAD_ENVELOPE_FIELD } from "../../shared/bridge.js";

/**
 * The slice of `ipcMain` this module uses.
 *
 * Narrow on purpose: a handler registration and its removal are the whole
 * contract, so a test double is two methods and the real `ipcMain` satisfies it
 * without an adapter.
 */
export interface CommandIpcLike {
  handle(channel: string, listener: (event: unknown, payload: unknown) => unknown): void;
  removeHandler(channel: string): void;
}

/**
 * One inbound call, before anything has read it.
 *
 * `sender` is the `WebContents` the request arrived from, kept as `unknown`
 * because this module does not import Electron: whoever injected the
 * {@link CommandAuthorize} hook is the component that knows what a sender is.
 */
export interface CommandAuthorizeRequest {
  /** The `WebContents` behind the request, exactly as `ipcMain` reported it. */
  readonly sender: unknown;
  /** The unread call payload, with this desktop's envelope already removed. */
  readonly call: unknown;
  /**
   * The pane-binding token the caller presented, or `null` when it presented none.
   *
   * A token names one record this process wrote when a pane claimed a
   * conversation; it is not the pair itself, so a caller cannot restate the pair
   * and call it a claim.
   */
  readonly binding: unknown;
}

/**
 * The hook that decides whether one inbound call may proceed.
 *
 * A hook rather than a rule here because the rule is about *which conversation
 * this process is showing*, and that fact has exactly one owner: the runtime's
 * binding registry. Restating the comparison in this file would create a second
 * answer to "is this caller bound to that conversation", and the two would drift
 * the first time the binding moved for a new reason.
 *
 * @returns a refusal to answer instead, or `null` to let the call through
 */
export type CommandAuthorize = (request: CommandAuthorizeRequest) => CommandReply | null;

/**
 * What the composition root injects.
 *
 * `invoke` takes `unknown` rather than {@link CommandCall}: the value comes off
 * the IPC boundary and has not been validated yet. The dispatcher is the
 * component that narrows it, which is why the widest type is the right one
 * here - a narrower parameter would invite a cast at this call site instead.
 */
export interface CommandIpcOptions {
  readonly ipc: CommandIpcLike;
  readonly invoke: (call: unknown) => Promise<CommandReply>;
  /**
   * Consulted before the dispatcher sees the call; absent means no check.
   *
   * Absent is the shape every existing caller has, so the generic command path
   * keeps exactly the semantics it had. The composition root injects it when it
   * has a binding to defend, which is the reload command's case and no other's.
   */
  readonly authorize?: CommandAuthorize;
}

/** One inbound payload, split into the call and the desktop-private envelope. */
interface Unwrapped {
  readonly call: unknown;
  readonly binding: unknown;
}

/** What a reload envelope states: the claim it spends, and the pair it believes it holds. */
interface ReloadEnvelope {
  readonly token: string;
  readonly agentId: string;
  readonly conversationId: string;
}

/**
 * Read one reload envelope.
 *
 * @param value the envelope's untrusted body
 * @returns the three fields, when all of them are usable
 */
function reloadEnvelopeOf(value: unknown): ReloadEnvelope | null {
  if (typeof value !== "object" || value === null) return null;

  const record = value as Record<string, unknown>;
  const token = record["token"];
  const agentId = record["agentId"];
  const conversationId = record["conversationId"];

  if (typeof token !== "string" || token === "") return null;
  if (typeof agentId !== "string" || agentId === "") return null;
  if (typeof conversationId !== "string" || conversationId === "") return null;

  return { token, agentId, conversationId };
}

/**
 * Read one inbound payload.
 *
 * A payload carrying the private envelope key is a pane-bound reload: the call is
 * built here, from the command layer's own factory, and the envelope's pair is
 * what the caller believes it holds. Every other payload is returned untouched,
 * which is what keeps an ordinary `commandInvoke` caller byte-for-byte on its
 * previous path.
 *
 * Why the call is built on this side
 *   The renderer may not value-import the command layer, so the wire name and the
 *   command id can only be written here. The renderer therefore states an intent
 *   -- "reload the conversation this claim is for" -- and this side turns it into
 *   a call. The pair in the envelope is not believed either: the authorisation
 *   hook resolves the token and refuses a call whose scope is not the claim's.
 *
 * The test is `Object.hasOwn` on that one key at the payload's top level, so
 * nothing inside a capability `body` can make an ordinary call look like an
 * envelope.
 *
 * @param payload whatever arrived on the channel
 * @returns the call the dispatcher should see, and the binding it arrived with
 */
function unwrap(payload: unknown): Unwrapped {
  if (typeof payload !== "object" || payload === null) {
    return { call: payload, binding: null };
  }

  if (!Object.hasOwn(payload, RELOAD_ENVELOPE_FIELD)) {
    return { call: payload, binding: null };
  }

  const envelope = reloadEnvelopeOf((payload as Record<string, unknown>)[RELOAD_ENVELOPE_FIELD]);

  if (envelope === null) {
    // An unreadable envelope stays an unreadable call rather than becoming an
    // empty one: the dispatcher refuses it with the code it already uses for a
    // malformed payload, and the authorisation hook sees no binding.
    return { call: null, binding: null };
  }

  return {
    call: createReloadCommand({
      agent_id: envelope.agentId,
      conversation_id: envelope.conversationId,
    }),
    binding: envelope.token,
  };
}

/** @param event the first handler argument @returns the sender it names, if any */
function senderOf(event: unknown): unknown {
  if (typeof event !== "object" || event === null) return undefined;

  return (event as { readonly sender?: unknown }).sender;
}

/**
 * The reply used when the dispatcher itself failed.
 *
 * A fresh object each time rather than a shared frozen constant: the value is
 * serialized by Electron and handed to other code, and a shared instance would
 * make an accidental mutation visible in every later reply.
 */
function unavailableReply(): CommandReply {
  return { ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE" };
}

/**
 * Registers the command handler once.
 *
 * @param options the IPC surface and the dispatcher to delegate to
 * @returns an idempotent disposer; calling it twice removes nothing the second
 *   time, which is what a reload or a shutdown path needs
 */
export function registerCommandIpc(options: CommandIpcOptions): () => void {
  const { ipc, invoke, authorize } = options;

  ipc.handle(BRIDGE_CHANNEL_NAMES.commandInvoke, async (event, payload): Promise<CommandReply> => {
    try {
      const inbound = unwrap(payload);

      // The hook runs before the dispatcher, and its refusal is an ordinary
      // reply: a caller that may not make this call must learn that from the
      // same three arms as any other refusal, and it must not be able to tell
      // an authorisation refusal from a capability one by its *shape*.
      if (authorize !== undefined) {
        const refusal = authorize({
          sender: senderOf(event),
          call: inbound.call,
          binding: inbound.binding,
        });

        if (refusal !== null) return refusal;
      }

      // The dispatcher gets the call, never the envelope: the binding is this
      // desktop's fact, and a command layer that could see it would be a second
      // place that knows what a pane is.
      return await invoke(inbound.call);
    } catch {
      return unavailableReply();
    }
  });

  let disposed = false;

  return () => {
    if (disposed) {
      return;
    }

    disposed = true;

    ipc.removeHandler(BRIDGE_CHANNEL_NAMES.commandInvoke);
  };
}
