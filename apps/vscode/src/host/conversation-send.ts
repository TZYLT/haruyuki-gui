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
  attachmentReceipt,
  mapRuntimeStart,
  messagePayload,
  type CommandReply,
  type MessageAttachments,
  type PermissionMode,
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

/**
 * The refusal when the engine home, or the child generation serving it, changed
 * while this send was waiting.
 *
 * The panel's own home guard has already passed by the time the sender runs, and
 * the engine ids the pair carries are not unique across homes: another engine can
 * hold the same agent and conversation. A send that noticed the change therefore
 * stops before the engine call, and one that already left reports its receipt as
 * unconfirmed rather than reading the new home.
 */
const HOME_CHANGED = "The engine home changed; reopen this conversation.";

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
  /**
   * One explicit starting tier for this bind, when the caller knows the pair
   * was just created and has no saved tier to keep.
   *
   * An ordinary reopen leaves this out: `runtime_start` is also the rebind
   * path, and a tier sent there would overwrite the reader's saved choice.
   */
  readonly permissionMode?: PermissionMode;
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
/** The first-tier hand-off consulted at the actual bind, not at panel open. */
export interface PanelFirstTier {
  /** Record a newly created id whose tier the bind could not prove. */
  add(agentId: string): Promise<boolean>;
  begin(agentId: string): Promise<{
    readonly mode: PermissionMode | undefined;
    readonly refusal?: string;
    finish(verified: boolean): Promise<boolean>;
  }>;
}

export interface PanelSendOptions {
  readonly invoke: PanelCommandInvoker;
  /**
   * The created-agent marker.
   *
   * Consulted here rather than by the panel factory: a marker read before the
   * user clicks is stale, and two panels racing one created agent must queue
   * behind a single decision.
   */
  readonly firstTier?: PanelFirstTier;
  /**
   * Read the engine's stored tier for one bound pair.
   *
   * Used only when the start answer carries no explicit `mode_applied`; a
   * positive readback of `standard` is the proof that lets the marker clear.
   */
  readonly verifyMode?: (pair: {
    readonly agentId: string;
    readonly conversationId: string;
  }) => Promise<"standard" | "not-standard" | "unknown">;
  /**
   * The home and generation this bind belongs to.
   *
   * Captured before the claim and checked again before the engine call and
   * before the reply may clear a marker. A home adoption or child restart
   * between those points makes the target stale.
   */
  readonly fence?: {
    capture(): string;
    current(token: string): boolean;
  };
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
   * @param attachments the files the message carries, already validated above
   * @returns the acknowledgement, or the refusal; with files, whether the engine
   *   stored them as sent
   */
  send(
    text: string,
    attachments?: MessageAttachments,
  ): Promise<PanelSendResult & { readonly attachmentStored?: boolean }>;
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

    // A created agent is claimed only at this bind. The claim serializes panels
    // that open the same agent at once; the first verifies the safe tier, and a
    // second sees the cleared marker instead of overwriting a chosen tier.
    const fenceToken = options.fence?.capture();
    const claim =
      known !== null && options.firstTier !== undefined
        ? await options.firstTier.begin(known.agentId)
        : null;

    if (fenceToken !== undefined && options.fence?.current(fenceToken) !== true) {
      await claim?.finish(false);
      log("CONVERSATION_BIND_STALE", {});

      return {
        ok: false,
        code: "REJECTED",
        engineText: null,
        detail: "the home or connection changed before this conversation opened",
      };
    }

    if (claim?.refusal !== undefined) {
      log("CONVERSATION_SAFE_TIER_UNREADABLE", {});
      await claim.finish(false);

      return {
        ok: false,
        code: "REJECTED",
        engineText: null,
        detail: claim.refusal,
      };
    }

    const mode = claim?.mode ?? known?.permissionMode;
    const requestedMode = known === null ? DEFAULT_PERMISSION_MODE : mode;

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

    // A fresh agent gets one explicit starting tier. An existing conversation
    // must not: `runtime_start` is also the rebind path, and sending a tier there
    // overwrites the reader's saved choice with this build's default every time a
    // panel is reopened. The omission is the point - the engine keeps the stored
    // tier when the field is absent. The mode is a top-level field beside the
    // scope ids, not part of the body; sent in the body the engine ignores it
    // silently.
    if (known === null) {
      body[PERMISSION_MODE_FIELD] = DEFAULT_PERMISSION_MODE;
    } else if (mode !== undefined) {
      // A named pair may still be brand new: the settings page just created this
      // agent, so there is no stored tier to preserve and the first composer
      // must bind it explicitly. A pair restored from history has no marker and
      // keeps the engine's saved tier.
      body[PERMISSION_MODE_FIELD] = mode;
    }

    // The engine keeps a turn's pending approvals across a reconnect but answers a
    // bind that does not ask for them with an empty set, so a restored panel drew a
    // waiting turn with nothing to answer. Unlike the tier, this is about the
    // pending work rather than a saved setting, so it belongs on both the create
    // and the rebind payload. The command layer decides where those keys land on
    // the frame; `runtime` below carries only the ids.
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

      await claim?.finish(false);

      return {
        ok: false,
        code: "COMMAND_CHANNEL_UNAVAILABLE",
        engineText: null,
        detail: "the start request failed before the engine answered",
      };
    }

    // The engine reports a positive envelope with a negative mode write as a
    // top-level boolean. Read it here, beside the answer, rather than widening
    // the shared start result for one host-side safety check.
    const rawData = reply.ok && reply.completion === "answered" ? reply.data : undefined;
    const replyData =
      typeof rawData === "object" && rawData !== null ? (rawData as Record<string, unknown>) : null;
    const reportedMode = replyData?.["mode_applied"];
    const modeApplied = typeof reportedMode === "boolean" ? reportedMode : undefined;
    let started: PanelStartResult;

    try {
      started = mapRuntimeStart(reply, { known, conversationId });
    } catch {
      // The mapper is meant to be total; if it is not, the claim still has to
      // be released or every later panel for this agent would wait forever.
      log("CONVERSATION_START_MALFORMED", {});
      await claim?.finish(false);

      return {
        ok: false,
        code: "MALFORMED_RESPONSE",
        engineText: null,
        detail: "the start answer could not be read",
      };
    }

    if (fenceToken !== undefined && options.fence?.current(fenceToken) !== true) {
      // The engine may have bound in the old home. Keep its marker: clearing it
      // here would retire an initialization this page can no longer verify.
      await claim?.finish(false);
      log("CONVERSATION_BIND_STALE", { afterReply: true });

      return {
        ok: false,
        code: "REJECTED",
        engineText: null,
        detail: "the home or connection changed before the tier could be verified",
      };
    }

    // A positive envelope is not proof that the requested tier landed. When the
    // engine says it did not (`mode_applied:false`, e.g. a scheduled lock) or
    // does not report at all, keep the marker and refuse the pair. Clearing on
    // an unproven write would let a restart's marker overwrite a chosen tier.
    if (started.ok && requestedMode !== undefined) {
      // `true` is proof. `false` is an explicit refusal. An omitted flag is not
      // proof, so ask the scoped settings reader before letting the marker go.
      const verified =
        modeApplied === true
          ? "standard"
          : modeApplied === false
            ? "not-standard"
            : await options.verifyMode?.(started.pair);

      if (verified !== "standard") {
        if (started.createdAgent) {
          await options.firstTier?.add(started.pair.agentId);
        }

        await claim?.finish(false);
        log("CONVERSATION_SAFE_TIER_NOT_APPLIED", {
          reported: modeApplied === undefined ? (verified ?? "unverified") : "false",
        });

        return {
          ok: false,
          code: "REJECTED",
          engineText: null,
          detail:
            modeApplied === false
              ? "the engine did not apply the requested safe tier"
              : "the engine did not prove the requested safe tier",
        };
      }
    }

    // Only a bind the engine accepted clears the marker. A refusal leaves it
    // for the next attempt instead of letting the agent reopen unrestricted.
    const settled = await claim?.finish(started.ok);

    if (started.ok && settled === false) {
      // The runtime is bound but the marker could not be removed durably. Do
      // not expose the pair: a restart would otherwise reapply standard over a
      // tier the reader changed after this bind.
      log("CONVERSATION_SAFE_TIER_NOT_RECORDED", {});

      return {
        ok: false,
        code: "REJECTED",
        engineText: null,
        detail: "the safe tier was applied but its marker could not be cleared",
      };
    }

    return started;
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

  async function send(
    text: string,
    attachments?: MessageAttachments,
  ): Promise<PanelSendResult & { readonly attachmentStored?: boolean }> {
    // Whitespace-only is the same as empty unless the message carries files:
    // those are the content, and a reader may send a screenshot with no words.
    if (text.trim() === "" && attachments === undefined) {
      return {
        ok: false,
        code: "COMMAND_BAD_PAYLOAD",
        engineText: null,
        detail: "the message text is empty",
      };
    }

    // Captured before the bind, so a home that changes during it is caught too.
    // The bind path checks the fence itself; the checks below cover the waits
    // after the bind, which are what the panel's own guards cannot see.
    const fenceToken = options.fence?.capture();
    const fenceLost = (): boolean =>
      fenceToken !== undefined && options.fence?.current(fenceToken) !== true;
    const lost = (): PanelSendResult => ({
      ok: false,
      code: "REJECTED",
      engineText: null,
      detail: HOME_CHANGED,
    });

    if (fenceLost()) return lost();

    const started = await ensure(bound?.pair ?? null);

    if (!started.ok) return started;
    if (fenceLost()) return lost();

    const pair = started.pair;
    // The baseline is read before the send, because the confirmation has to tell
    // the new row from the rows that were already there. It is a command like any
    // other: the fence is checked after it, before the message may leave.
    const receipt =
      attachments === undefined
        ? null
        : await attachmentReceipt(
            options.invoke,
            { agentId: pair.agentId, conversationId: pair.conversationId, text },
            attachments,
            { stillCurrent: () => !fenceLost() },
          );

    if (fenceLost()) return lost();

    let reply: CommandReply;

    try {
      reply = await options.invoke({
        capability: MESSAGE_SEND,
        // `payload` is the whole body: the ids travel as the call's scope, and a
        // body naming them is refused by the command layer as envelope work.
        body: {
          payload:
            attachments === undefined
              ? { kind: "create_message", messages: [{ role: "user", content: text }] }
              : messagePayload(text, attachments),
        },
        runtime: {
          agent_id: pair.agentId,
          conversation_id: pair.conversationId,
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

    const result = mapInputAccepted(reply);

    if (!result.ok || receipt === null) return result;

    // The message left the old connection, but the confirmation would read the
    // new one. Saying "not stored" would be a claim nobody made, so the receipt is
    // reported as unconfirmed and the page keeps the files and the draft.
    if (fenceLost()) return { ...result, attachmentStored: false };

    const stored = await receipt();

    return { ...result, attachmentStored: fenceLost() ? false : stored };
  }

  return { start: ensure, send };
}
