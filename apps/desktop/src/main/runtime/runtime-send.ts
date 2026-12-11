/**
 * The send path: binding a runtime, then handing the turn to the command client.
 *
 * Binding happens before dispatch, so opening the window alone creates no agent.
 * Refusals remain values the composer can show, which is why every branch here
 * returns rather than throws.
 *
 * The two starter books live here because they are per engine: the remembered
 * bind belongs to the runtime that produced it, and a restart has to forget it or
 * the next send would skip the switch the new process needs. That reset is the one
 * thing the controller still asks for, at the two edges where the engine changes.
 */

import type { MessageAttachments } from "@haruyuki/core";

import {
  createConversationStarter,
  type ConversationPair,
  type ConversationStarter,
} from "./conversation-start.js";
import { currentShellConversation, type ConversationCommandInvoker } from "./conversation.js";
import { sendMessage, type SendResult } from "./conversation-send.js";

/** What the send path needs from the runtime that owns it. */
export interface ConversationSendDeps {
  /** The command client, when the composition root assembled one. */
  readonly invoke?: ConversationCommandInvoker;
  /** Whether an agent still needs its first verified settings bind. */
  readonly isAgentPending?: (agentId: string) => Promise<boolean>;
  /** Told the moment a default-target send bound a pair the shell should publish. */
  readonly onBound: (pair: ConversationPair) => void;
}

/**
 * The send path for one engine.
 *
 * One instance per controller, because the starter books it holds describe the
 * engine that produced them.
 */
export class ConversationSender {
  private starter: ConversationStarter | null = null;
  private readonly selectedStarters = new Map<string, ConversationStarter>();

  constructor(private readonly deps: ConversationSendDeps) {}

  /**
   * Forget every remembered bind.
   *
   * Called when the engine behind them changes: a starter carried across a
   * restart would skip the switch the new process needs.
   */
  reset(): void {
    this.starter = null;
    this.selectedStarters.clear();
  }

  /**
   * Send one reader turn into the conversation this runtime shows.
   *
   * @param text the message body
   * @param target the pair the composer is addressing, when it names one
   * @param files attachments to send beside the text
   * @returns the send result, refusals included
   */
  async send(
    text: string,
    target?: ConversationPair,
    files?: MessageAttachments,
  ): Promise<SendResult> {
    const invoke = this.deps.invoke;

    if (invoke === undefined) {
      return {
        ok: false,
        code: "COMMAND_CHANNEL_UNAVAILABLE",
        engineText: null,
        detail: "the runtime was assembled without a command path",
      };
    }

    const primary = currentShellConversation();
    const known = target ?? primary;

    // Binding a pending agent here would omit `mode` and adopt the engine
    // default; only the settings handoff initializes it.
    if (known !== null && (await this.deps.isAgentPending?.(known.agentId)) === true) {
      return {
        ok: false,
        code: "COMMAND_CAPABILITY_UNAVAILABLE",
        engineText: null,
        detail: "this agent's first conversation must be opened from Settings before sending",
      };
    }

    let starter: ConversationStarter;
    const isDefaultTarget =
      known === null ||
      (known.conversationId === "default" &&
        (target === undefined ||
          (target.agentId === primary?.agentId &&
            target.conversationId === primary.conversationId)));

    if (isDefaultTarget) {
      this.starter ??= createConversationStarter({ invoke });
      starter = this.starter;
    } else {
      const key = JSON.stringify([known.agentId, known.conversationId]);
      starter =
        this.selectedStarters.get(key) ??
        createConversationStarter({ invoke, conversationId: known.conversationId });
      this.selectedStarters.set(key, starter);
    }

    let started = await starter.ensure(known);

    // The command channel dials a freshly published host asynchronously, so the
    // first send of a session can arrive before it opens. One more attempt is what
    // separates "the engine is starting" from "there is no engine"; a second
    // refusal is reported, since a retry loop here would turn a broken engine into
    // a busy button.
    if (!started.ok && started.code === "NOT_CONNECTED") {
      started = await starter.ensure(known);
    }

    if (!started.ok) return started;

    if (target === undefined) this.deps.onBound(started.pair);

    return sendMessage(invoke, {
      agentId: started.pair.agentId,
      conversationId: started.pair.conversationId,
      text,
      ...(files === undefined ? {} : { files }),
    });
  }
}
