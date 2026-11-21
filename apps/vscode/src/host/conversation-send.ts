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

import type { CommandErrorCode, CommandReply } from "@haruyuki/core";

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

/** How one bind attempt ended. */
export type PanelStartResult =
  | {
      readonly ok: true;
      readonly pair: PanelConversation;
      /** Whether this call is what created the agent. */
      readonly createdAgent: boolean;
    }
  | {
      readonly ok: false;
      readonly code: CommandErrorCode;
      /** The engine's own words, or `null` when it said nothing. */
      readonly engineText: string | null;
      /** This side's one-line account, for a log rather than the page. */
      readonly detail: string | null;
    };

/**
 * How an accepted message was taken by the engine.
 *
 * - `started`  a turn began; the answer arrives as frames.
 * - `queued`   the engine put the message behind a running turn.
 * - `unknown`  accepted without a stated disposition; reported as itself so no
 *              page claims a state the engine did not state.
 */
export type PanelSendDisposition = "started" | "queued" | "unknown";

/** How one send ended. */
export type PanelSendResult =
  | { readonly ok: true; readonly disposition: PanelSendDisposition }
  | {
      readonly ok: false;
      readonly code: CommandErrorCode;
      readonly engineText: string | null;
      readonly detail: string | null;
    };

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

    return mapStart(reply, { known, conversationId });
  }

  /**
   * Bind a runtime for this pair, or reuse the one this connection already bound.
   *
   * @param known the pair the feed resolved, or `null` for a fresh home
   * @returns the bound pair, or the refusal
   */
  function ensure(known: PanelConversation | null): Promise<PanelStartResult> {
    if (bound !== null && (known === null || known.agentId === bound.pair.agentId)) {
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

    return mapAccepted(reply);
  }

  return { start: ensure, send };
}

/**
 * Read one `runtime_start` answer into the pair it bound.
 *
 * The nested scope is the authority: its `agent_id` is the only field naming the
 * agent a created runtime belongs to, so a reply without it falls back to the
 * caller's known agent -- the bind-only case, where the caller supplied the id. A
 * reply with neither leaves the pair unnamed, and that is a refusal rather than a
 * guessed id: sending into a conversation the engine did not confirm is the exact
 * mistake the runtime exists to prevent.
 *
 * @param reply the command's answer, untrusted
 * @param request the pair the caller asked about and the conversation it named
 * @returns the bound pair, or the refusal
 */
export function mapStart(
  reply: CommandReply,
  request: { readonly known: PanelConversation | null; readonly conversationId: string },
): PanelStartResult {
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

  return {
    ok: true,
    pair: {
      agentId,
      conversationId: nonEmptyString(runtime?.["conversation_id"]) ?? request.conversationId,
    },
    createdAgent: createdAgent(data),
  };
}

/**
 * Read one `input` answer into the send result.
 *
 * The frame reader has already dropped the verdict fields by the time a reply
 * reaches this side, so `accepted` is not re-checked: a reply that arrived with
 * `ok` is one the engine took. The only field left worth reading is what it says
 * it did with the message.
 *
 * @param reply the command's answer, untrusted
 * @returns the acknowledgement, or the refusal
 */
export function mapAccepted(reply: CommandReply): PanelSendResult {
  if (!reply.ok) {
    return {
      ok: false,
      code: reply.code,
      engineText: reply.engineText ?? null,
      detail: reply.detail ?? null,
    };
  }

  if (reply.completion !== "answered") {
    // A written-but-unacknowledged send is not a failed send: the frame may still
    // have reached the engine. "unknown" is the one claim the evidence supports.
    return { ok: true, disposition: "unknown" };
  }

  return { ok: true, disposition: dispositionOf(reply.data) };
}

/**
 * Read the disposition out of an acknowledgement payload.
 *
 * Exported so a caller holding the acknowledgement itself -- the frame path --
 * uses this reading rather than a second one that would drift.
 *
 * @param data the acknowledgement payload, untrusted
 * @returns the disposition it states, or `unknown`
 */
export function dispositionOf(data: unknown): PanelSendDisposition {
  if (!isRecord(data)) return "unknown";

  const disposition = data["disposition"];

  return disposition === "started" || disposition === "queued" ? disposition : "unknown";
}

/**
 * Whether the reply says this call created the agent.
 *
 * An absent `created` flag is a build that did not report, and claiming a creation
 * it did not state would make a status line wrong about what the engine holds.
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
