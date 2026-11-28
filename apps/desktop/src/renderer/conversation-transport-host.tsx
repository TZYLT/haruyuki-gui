/**
 * The desktop shell's answer to "can this page talk?".
 *
 * Why the conversation id and its owner are props and not read here
 *   The identity the runtime settled on lives in the composition root's own
 *   external store, beside the one `ConversationFeedHost` already reads. Reading
 *   it here as well would mean two subscriptions to one fact, and the feed and the
 *   composer could then disagree about which conversation the page is showing:
 *   the reader would see one conversation and send into another.
 *
 * Why the four verbs are built here rather than passed down
 *   They are three IPC channels. Handing that shape down from the composition root
 *   would put channel names in the file this shell keeps small on purpose.
 */

import { useCallback, useMemo, type ReactElement, type ReactNode } from "react";

import type { CommandReply } from "@haruyuki/core";
import {
  parseCompactionCancelReply,
  parseCompactionCommitReply,
  parseCompactionPrepareReply,
  type CompactionPhase,
} from "@haruyuki/core/compaction";
import {
  ConversationTransportProvider,
  UNAVAILABLE_TRANSPORT,
  type CompactionTransport,
  type ConversationTransport,
  type SendOutcome,
} from "@haruyuki/ui";

import { BRIDGE_CHANNEL_NAMES } from "../shared/bridge.js";
import { abortTurn } from "./turn-abort.js";

/** The bridge surface this boundary needs. */
export interface TransportBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** Props of {@link ConversationTransportHost}. */
export interface ConversationTransportHostProps {
  /** The preload bridge, when this window has one. */
  readonly bridge: TransportBridge | null;
  /** The conversation the runtime settled on, or `null` before one exists. */
  readonly conversationId: string | null;
  /**
   * The agent that owns the conversation this window shows, or `null` before the
   * runtime resolved it.
   *
   * A prop for the same reason the conversation id is one: the page cannot know
   * which agent owns the conversation it draws, and the composition root is the
   * one subscriber to the pair. A compaction needs the owner, so this shell
   * supplies it rather than asking the page to learn it.
   */
  readonly agentId: string | null;
  /** An explicitly chosen conversation must carry its identity on writes. */
  readonly selected?: boolean;
  /** The page subtree. */
  readonly children: ReactNode;
}

/**
 * Read one reply's failure, in the engine's own words when it wrote any.
 *
 * @param reply an untrusted answer
 * @returns the sentence a reader can act on, or `null` when the reply was fine
 */
function failureOf(reply: unknown): string | null {
  if (typeof reply !== "object" || reply === null) return "the shell answered nothing";

  const record = reply as {
    readonly ok?: boolean;
    readonly code?: string;
    readonly detail?: string;
    readonly engineText?: string;
  };

  if (record.ok === true) return null;

  // The engine's sentence first, then this side's log line, then the code: the
  // reader can paste a code even when nobody wrote prose.
  return record.engineText ?? record.detail ?? record.code ?? "the shell refused the request";
}

/**
 * Read one draft reply.
 *
 * The channel answers `LayoutChannel.handleDraftGet`'s own shape -- `{ text }` at
 * the top level -- because the IPC handler passes it through untouched. A reader
 * that expected a command reply's `data` wrapper answered `null` for every
 * conversation, which looked exactly like "this conversation has no draft".
 *
 * @param reply an untrusted answer
 * @returns the stored text, or `null` when there is none
 */
export function readDraftReply(reply: unknown): string | null {
  if (typeof reply !== "object" || reply === null) return null;

  const text = (reply as { text?: unknown }).text;

  return typeof text === "string" ? text : null;
}

/**
 * Read one send reply.
 *
 * `SendResult` is `{ ok, disposition }` or `{ ok: false, code, engineText }`.
 * Looking for a `completion` field reported every successful send as "queued",
 * so a message that started answering told the reader to try again later.
 *
 * @param reply an untrusted answer
 * @returns what happened to the message
 */
export function readSendReply(reply: unknown): SendOutcome {
  const failure = failureOf(reply);

  if (failure !== null) return { kind: "failed", reason: failure };

  const disposition = (reply as { disposition?: unknown }).disposition;

  return disposition === "queued" ? { kind: "queued" } : { kind: "accepted" };
}

/**
 * Provide the conversation page's transport for this window.
 *
 * @param props the bridge, the conversation and the subtree
 * @returns the provider element
 */
/** The phase a step answers when this window cannot ask at all. */
function unavailableCompaction(thrown?: unknown): CompactionPhase {
  const reason =
    thrown instanceof Error
      ? thrown.message
      : typeof thrown === "string"
        ? thrown
        : "this window has no bridge to compact on";

  return { kind: "failed", failure: { kind: "unknown", commandCode: null, engineText: reason } };
}

/**
 * The reply an answer this layer cannot read becomes.
 *
 * A refusal code and a sentence saying so: the compaction parsers classify a
 * reply with no recognisable engine sentence as `unknown`, which is a state the
 * reader can retry from, and no `data` is invented to fill a preview with.
 *
 * @returns a reply the parsers read as a failure
 */
function unusableReply(): CommandReply {
  return { ok: false, code: "REJECTED", detail: "the compaction channel answered nothing usable" };
}

/**
 * Read a bridge reply as the command layer's own shape.
 *
 * The bridge hands back whatever crossed the pipe, so the verdict is a value and
 * not a fact. Only a real boolean counts: `"true"`, `1` and `{}` are what a
 * malformed answer looks like, and reading one of them as success would report a
 * failed command as a finished one with no data -- the reader would get a preview
 * built from nothing and no way to tell it from a real one. `"false"` is not a
 * refusal either; it is the same unreadable answer, and this layer has no verdict
 * to act on.
 *
 * The engine client already takes this position on the frames it reads
 * (`verdictOf` accepts a boolean and nothing else). The bridge is a second wire,
 * so its answer needs the same rule rather than a truthiness test.
 *
 * @param reply the value the bridge answered
 * @returns the reply as the command type, or a shape the parsers read as unknown
 */
function asCommandReply(reply: unknown): CommandReply {
  if (typeof reply !== "object" || reply === null) return unusableReply();

  const record = reply as Record<string, unknown>;

  if (typeof record["ok"] !== "boolean") return unusableReply();

  // A refusal without a code is the other shape this layer cannot branch on: the
  // parsers keep the code for the failure, and passing `undefined` where the type
  // promises a value would be a lie nothing downstream can correct.
  if (record["ok"] === false && typeof record["code"] !== "string") return unusableReply();

  return reply as CommandReply;
}

export function ConversationTransportHost(props: ConversationTransportHostProps): ReactElement {
  const { bridge, conversationId, agentId } = props;

  const send = useCallback(
    async (text: string): Promise<SendOutcome> => {
      if (bridge === null) {
        return { kind: "failed", reason: "this window has no bridge to send on" };
      }

      if (props.selected === true && (agentId === null || conversationId === null)) {
        return { kind: "failed", reason: "The selected conversation has no runtime identity." };
      }

      try {
        const target =
          props.selected === true && agentId !== null && conversationId !== null
            ? { agentId, conversationId }
            : undefined;
        const reply = await bridge.invoke(BRIDGE_CHANNEL_NAMES.conversationSend, {
          text,
          ...(target === undefined ? {} : { target }),
        });

        // The question is not drawn here. The engine echoes every user message
        // on the stream as a `user_message` frame, so a page that also drew what
        // it sent showed the reader their own sentence twice.
        return readSendReply(reply);
      } catch (thrown: unknown) {
        return {
          kind: "failed",
          reason: thrown instanceof Error ? thrown.message : String(thrown),
        };
      }
    },
    [agentId, bridge, conversationId, props.selected],
  );

  const stop = useCallback((): void => {
    if (bridge === null || conversationId === null || agentId === null) return;

    // Through the abort module rather than a channel of its own: stopping a turn
    // is a capability call, and that module is the one place allowed to name it.
    // Fire and forget, because the state changes when the turn ends.
    void abortTurn(
      {
        invoke: (capability, body) =>
          bridge.invoke(BRIDGE_CHANNEL_NAMES.commandInvoke, {
            capability,
            body: { run_id: body["run_id"] },
            runtime: { agent_id: agentId, conversation_id: conversationId },
          }),
      },
      conversationId,
    );
  }, [agentId, bridge, conversationId]);

  const readDraft = useCallback(
    async (id: string): Promise<string | null> => {
      if (bridge === null) return null;

      try {
        const reply = await bridge.invoke(BRIDGE_CHANNEL_NAMES.draftRead, { conversationId: id });

        return readDraftReply(reply);
      } catch {
        // No draft is the ordinary case for a new conversation; a failed read
        // must not stop the page from opening.
        return null;
      }
    },
    [bridge],
  );

  const writeDraft = useCallback(
    async (id: string, text: string): Promise<void> => {
      if (bridge === null) return;

      await bridge.invoke(BRIDGE_CHANNEL_NAMES.draftWrite, { conversationId: id, text });
    },
    [bridge],
  );

  // The three compaction steps. Each one posts the conversation the page draws
  // and the handle or row the step needs, then reads the reply into the phase the
  // store holds. The page cannot know the owner, so this shell resolves the
  // window's pair: an empty owner from the caller means "use the window's", and
  // this component's `agentId` prop is what that resolves to. A prepare is not
  // posted at all without an owner, because the main process refuses an ownerless
  // one and that refusal names a different cause than the real one.
  const compact = useMemo<CompactionTransport>(
    () => ({
      prepare: async (target) => {
        if (bridge === null) return unavailableCompaction();

        // The caller's id wins when it has one: a page is allowed to know its
        // owner, and it is plainly not wrong about a fact it stated. Otherwise
        // the window's own pair answers.
        const owner =
          target.agentId === undefined || target.agentId === "" ? agentId : target.agentId;

        if (owner === null || owner === "") {
          return unavailableCompaction(
            target.conversationId === ""
              ? "this window has no bound conversation to compact"
              : "this window has no resolved owner for the conversation it shows",
          );
        }

        try {
          const reply = await bridge.invoke(BRIDGE_CHANNEL_NAMES.compaction, {
            operation: "prepare",
            conversationId: target.conversationId,
            agentId: owner,
          });

          return parseCompactionPrepareReply(asCommandReply(reply));
        } catch (thrown: unknown) {
          return unavailableCompaction(thrown);
        }
      },
      commit: async (target) => {
        if (bridge === null) return unavailableCompaction();

        try {
          const reply = await bridge.invoke(BRIDGE_CHANNEL_NAMES.compaction, {
            operation: "commit",
            conversationId: target.conversationId,
            prepareId: target.prepareId,
            ...(target.blockIndex === undefined ? {} : { blockIndex: target.blockIndex }),
          });

          return parseCompactionCommitReply(asCommandReply(reply), target.blockIndex ?? null);
        } catch (thrown: unknown) {
          return unavailableCompaction(thrown);
        }
      },
      cancel: async (target) => {
        if (bridge === null) return unavailableCompaction();

        try {
          const reply = await bridge.invoke(BRIDGE_CHANNEL_NAMES.compaction, {
            operation: "cancel",
            conversationId: target.conversationId,
            prepareId: target.prepareId,
          });

          return parseCompactionCancelReply(asCommandReply(reply));
        } catch (thrown: unknown) {
          return unavailableCompaction(thrown);
        }
      },
    }),
    [bridge, agentId],
  );

  const value = useMemo<ConversationTransport>(
    () => ({ conversationId, send, stop, readDraft, writeDraft, compact }),
    [conversationId, send, stop, readDraft, writeDraft, compact, agentId],
  );

  // A window with no bridge is a page that can read and not write: the refusing
  // value already says so in the shape each verb owns, and it costs no provider.
  if (bridge === null) {
    return (
      <ConversationTransportProvider value={UNAVAILABLE_TRANSPORT}>
        {props.children}
      </ConversationTransportProvider>
    );
  }

  return (
    <ConversationTransportProvider value={value}>{props.children}</ConversationTransportProvider>
  );
}
