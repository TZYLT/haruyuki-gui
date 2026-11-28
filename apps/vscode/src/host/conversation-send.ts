/**
 * The panel's send path: bind a runtime, then send one message into it.
 *
 * Why this is a second copy of the desktop's two modules
 *   A panel module may not import the desktop shell (the boundary matrix forbids
 *   that direction), and the two host processes cannot share a runtime cell: each
 *   binds its own engine connection, and a bind in one process says nothing about
 *   the runtime the other is holding. What the two sides share is the *rule* --
 *   the two capability names, the shape of the two requests and the reading of
 *   both answers -- and this module states it once on its side, next to the note
 *   that records where it came from.
 *
 * Why the switch is lazy here too
 *   `conversation.switch` with `create_agent` writes an agent into the engine's
 *   home. A panel that starts a runtime when it opens would create an agent merely
 *   because somebody looked at a tab. The bind happens on the first send and its
 *   result is remembered, so the second message does not start a second runtime.
 *
 * Why the two names live in this file rather than beside `agent.list`
 *   A capability name may only appear in the module that issues the call. The
 *   names in `conversation-commands.ts` are the ones the feed *reads* with; these
 *   two are the ones this file *writes* with, and keeping them together here means
 *   the repository's capability allowlist gets one entry per calling module -- the
 *   property that makes each addition a one-line review.
 *
 * Why the wire shape is not the body shape
 *   The measured frames are `runtime_start` with `conversation_id` at the top
 *   level and `input` with a nested `runtime`. The command layer builds those two
 *   ids from the *call's* scope field and refuses a body that names `agent_id` or
 *   `conversation_id` at all, so both calls here pass the ids as `runtime` and keep
 *   the body to the fields the engine documents beside them. A request written to
 *   match the recordings field for field would look right next to the fixture and
 *   be refused as smuggled envelope state.
 *
 * Why every outcome is a value
 *   The panel draws one status line from what it is handed. A rejection would have
 *   to be caught at the call site, and the engine's own sentence -- the only text
 *   that can say why a runtime or a message was refused -- is the first thing a
 *   `catch` loses.
 */

import {
  DEFAULT_PERMISSION_MODE,
  dispositionOf,
  mapInputAccepted,
  PERMISSION_MODE_FIELD,
  RECOVER_APPROVALS_ON_BIND,
  mapRuntimeStart,
  type CommandReply,
  type RuntimeStartResult,
  type SendDisposition,
  type SendResult,
} from "@haruyuki/core";

/** Starts or binds the runtime a conversation is served by. */
const CONVERSATION_SWITCH = "conversation.switch";

/** Puts one reader turn into a bound runtime. */
const MESSAGE_SEND = "message.send";

/** The engine's id for an agent's primary conversation (agent-direct mode). */
const DEFAULT_CONVERSATION_ID = "default";

/**
 * The agent a fresh home gets on its first send.
 *
 * Same defaults as the desktop shell's starter: the name is what a reader sees in
 * the engine's own listings, and the model is the one the recorded engine was
 * measured with. They are options rather than constants for the same reason --
 * the product choice belongs to the caller that can state it.
 */
const DEFAULT_AGENT_NAME = "Haruyuki";
const DEFAULT_AGENT_MODEL = "deepseek/deepseek-flash";

/** One command, as this host issues it. */
export type PanelCommandInvoker = (call: {
  readonly capability: string;
  readonly body: Record<string, unknown>;
  readonly runtime?: { readonly agent_id: string | null; readonly conversation_id: string };
}) => Promise<CommandReply>;

/** One agent and its conversation, in the engine's own ids. */
export interface PanelConversation {
  /** The engine's id for the agent whose conversation is shown. */
  readonly agentId: string;
  /** The engine's id for that agent's conversation. */
  readonly conversationId: string;
}

/**
 * How one bind attempt ended, how an accepted message is read, and how one send
 * ended.
 *
 * All three are the shared ones: a `runtime_start` and an `input_accepted` have
 * one shape each, and reading either is a property of the wire rather than of
 * this process, so both live in `@haruyuki/core` and this module keeps only the
 * calls. Re-exported under the names this module's callers already import.
 */
export { dispositionOf, mapInputAccepted as mapAccepted, mapRuntimeStart as mapStart };

/** The shared result shapes under the names this module's callers use for them. */
export type PanelStartResult = RuntimeStartResult;
export type PanelSendDisposition = SendDisposition;
export type PanelSendResult = SendResult;

/** What the send path needs to run. */
export interface PanelSendOptions {
  readonly invoke: PanelCommandInvoker;
  /** Optional diagnostic sink, so a failure leaves a line like every other one. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The sender the composition root keeps for the lifetime of one child. */
export interface PanelSender {
  /**
   * Bind a runtime for this pair, starting one when the engine names no agent.
   *
   * @param known the pair the feed resolved, or `null` for a fresh home
   * @returns the bound pair, or the refusal
   */
  start(known: PanelConversation | null): Promise<PanelStartResult>;

  /**
   * Send one message, binding a runtime first when none is bound.
   *
   * @param text the reader's text, verbatim
   * @returns the acknowledgement, or the refusal
   */
  send(text: string): Promise<PanelSendResult>;
}

/**
 * Build the sender for one engine connection.
 *
 * @param options the command path and the optional diagnostic sink
 * @returns the sender; `send` is safe to call once per click
 */
export function createPanelSender(options: PanelSendOptions): PanelSender {
  const log = options.log ?? ((): void => undefined);

  /** The bind this connection settled, or `null` before the first send. */
  let bound: Extract<PanelStartResult, { ok: true }> | null = null;
  /** The bind in flight, shared by every send that arrives while it runs. */
  let pending: Promise<PanelStartResult> | null = null;

  async function start(known: PanelConversation | null): Promise<PanelStartResult> {
    const conversationId = known?.conversationId ?? DEFAULT_CONVERSATION_ID;

    // No known agent is the only reason to create one: an engine that listed an
    // agent has one, and creating a second would leave the first as a row nothing
    // shows.
    const body: Record<string, unknown> =
      known === null
        ? {
            create_agent: {
              // Not memfs: a conversation panel has no memory repository of its own
              // to initialise, and asking for one would make the first send wait on
              // a git checkout.
              memfs: false,
              body: { name: DEFAULT_AGENT_NAME, model: DEFAULT_AGENT_MODEL },
            },
          }
        : {};

    // The engine's default is `unrestricted`, in which it never asks before
    // acting; an omitted field is therefore a decision to let the agent do
    // anything unprompted. The mode is a top-level field beside the scope ids,
    // not part of the body - sent in the body the engine ignores it silently.
    body[PERMISSION_MODE_FIELD] = DEFAULT_PERMISSION_MODE;

    // The engine keeps a turn's pending approvals across a reconnect but answers a
    // bind that does not ask for them with an empty set, so a restored panel drew a
    // waiting turn with nothing to answer. It travels with the mode above, on the
    // same payload object, and the command layer decides where those keys land on
    // the frame; `runtime` below carries only the ids. Re-deciding that position
    // here is how this field and the mode would come to disagree.
    body["recover_approvals"] = RECOVER_APPROVALS_ON_BIND;

    let reply: CommandReply;

    try {
      reply = await options.invoke({
        capability: CONVERSATION_SWITCH,
        body,
        runtime: { agent_id: known?.agentId ?? null, conversation_id: conversationId },
      });
    } catch {
      // The command path answers refusal as a value; a throw is a wiring bug. It
      // is still one more way the question went unanswered.
      log("CONVERSATION_START_FAILED", { reason: "the call threw" });

      return {
        ok: false,
        code: "COMMAND_CHANNEL_UNAVAILABLE",
        engineText: null,
        detail: "the start request failed before the engine answered",
      };
    }

    return mapRuntimeStart(reply, { known, conversationId });
  }

  /**
   * Bind a runtime for this pair, or reuse the one this connection already bound.
   *
   * @param known the pair the feed resolved, or `null` for a fresh home
   * @returns the bound pair, or the refusal
   */
  function ensure(known: PanelConversation | null): Promise<PanelStartResult> {
    if (
      bound !== null &&
      (known === null ||
        (known.agentId === bound.pair.agentId &&
          known.conversationId === bound.pair.conversationId))
    ) {
      return Promise.resolve(bound);
    }

    // Two clicks racing the first launch must produce one agent, so the second
    // waits on the first request rather than issuing its own.
    if (pending === null) {
      pending = start(known).then((result) => {
        pending = null;

        if (result.ok) bound = result;
        else log("CONVERSATION_START_FAILED", { code: result.code });

        return result;
      });
    }

    return pending;
  }

  async function send(text: string): Promise<PanelSendResult> {
    if (text.trim() === "") {
      return {
        ok: false,
        code: "COMMAND_BAD_PAYLOAD",
        engineText: null,
        detail: "the message text is empty",
      };
    }

    const started = await ensure(bound?.pair ?? null);

    if (!started.ok) return started;

    let reply: CommandReply;

    try {
      reply = await options.invoke({
        capability: MESSAGE_SEND,
        // `payload` is the whole body: the ids travel as the call's scope, and a
        // body naming them is refused by the command layer as envelope work.
        body: {
          payload: { kind: "create_message", messages: [{ role: "user", content: text }] },
        },
        runtime: {
          agent_id: started.pair.agentId,
          conversation_id: started.pair.conversationId,
        },
      });
    } catch {
      log("MESSAGE_SEND_FAILED", { reason: "the call threw" });

      return {
        ok: false,
        code: "COMMAND_CHANNEL_UNAVAILABLE",
        engineText: null,
        detail: "the send failed before the engine answered",
      };
    }

    return mapInputAccepted(reply);
  }

  return { start: ensure, send };
}
