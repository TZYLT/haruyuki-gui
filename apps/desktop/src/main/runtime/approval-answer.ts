/**
 * The approval answer, from the page's press to the command route.
 *
 * Why this is a channel of its own rather than a reuse of the send channel
 *   The send channel carries a reader's text and the runtime decides which
 *   conversation it belongs to. An approval answer carries no text and cannot be
 *   addressed that way: it belongs to one waiting request, on one agent, and the
 *   engine matches it on a correlation id it issued. Folding it into the send
 *   channel would mean one handler whose request body is either a string or an
 *   envelope, and the two refusals would have to be told apart afterwards.
 *
 * Why the page names the pair
 *   The bar was drawn from an approval entity, and that entity carries the agent
 *   and conversation the request belongs to. A request from a subagent is
 *   answerable too, and the runtime's own "current conversation" is the reader's
 *   view, not necessarily the agent that asked. So the pair arrives with the
 *   answer and is used verbatim: a default here would answer a different agent's
 *   request with this one's decision.
 *
 * Why the refusal is a value
 *   A page that cannot deliver an answer has to say so, and the engine's own
 *   sentence is the only text that can explain why. A rejection would make the
 *   page catch it, and the sentence would be the first thing a `catch` loses.
 */

import {
  answerApproval,
  readBarApprovalAnswer,
  type BarApprovalAnswer,
  type BarApprovalAnswerResult,
} from "@haruyuki/core";

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import type { ConversationCommandInvoker } from "./conversation.js";

/**
 * The two IPC verbs this channel uses, named narrowly.
 *
 * Electron's own `IpcMain` is a large object and almost none of it is this
 * channel's business; narrowing it here is what lets a test register the real
 * handler without standing up a window.
 */
export interface ApprovalAnswerIpcRegistry {
  handle(
    channel: string,
    listener: (event: unknown, raw: unknown) => Promise<unknown> | unknown,
  ): void;
  removeHandler(channel: string): void;
}

/** What the approval channel needs from the runtime. */
export interface ApprovalAnswerIpcDeps {
  readonly ipc: ApprovalAnswerIpcRegistry;
  /**
   * The command path the runtime already holds.
   *
   * Absent while the composition root supplied none: a press is then answered
   * with the channel's own refusal rather than a promise nobody settles.
   */
  readonly invoke: ConversationCommandInvoker | undefined;
  /**
   * Told when an answer is delivered, so the waiting row can be marked resolved.
   *
   * The verdict travels with the request id because the two answers leave the
   * waiting tool call in different states, and only the answer says which was
   * given. Reading it back off the request afterwards cannot work: resolving moves
   * the row out of the waiting set, so a caller that resolved first would find the
   * entity already gone -- or, worse, find the state it was resolved *into*.
   *
   * Optional because a runtime may be assembled without a store. When it is
   * absent the answer is still sent; only the local bookkeeping is skipped, and
   * the bar then stays until the engine stops listing the request.
   */
  readonly onDelivered?: (requestId: string, approved: boolean) => void;
}

/** @param value any value @returns whether it is a non-empty string */
function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/**
 * Read one answer request off the boundary.
 *
 * The answer is narrowed by the shared reader, which is the one place that
 * decides what a bar answer is; this function adds only the pair, because the
 * scope is this process's business rather than the answer's shape.
 *
 * @param raw the second IPC argument, untrusted
 * @returns the request, or `null` when it is not one
 */
export function readApprovalAnswerRequest(raw: unknown): {
  readonly answer: BarApprovalAnswer;
  readonly agentId: string;
  readonly conversationId: string;
} | null {
  if (typeof raw !== "object" || raw === null) return null;

  const request = raw as Record<string, unknown>;
  const answer = readBarApprovalAnswer(request["answer"]);
  const agentId = request["agentId"];
  const conversationId = request["conversationId"];

  if (answer === null) return null;
  if (!isNonEmptyString(agentId) || !isNonEmptyString(conversationId)) return null;

  return { answer, agentId, conversationId };
}

/**
 * Turn one answer into the reply the page reads.
 *
 * Both success arms of the command layer are success here: an answer is
 * acknowledged, not answered with a payload, so a page that treated `accepted`
 * as a refusal would report a delivered answer as one that never left.
 *
 * @param invoke the command route
 * @param request the narrowed request
 * @returns the reply; never rejects
 */
async function deliver(
  invoke: ConversationCommandInvoker,
  request: {
    readonly answer: BarApprovalAnswer;
    readonly agentId: string;
    readonly conversationId: string;
  },
): Promise<BarApprovalAnswerResult> {
  try {
    return await answerApproval(invoke, {
      answer: request.answer,
      runtime: { agent_id: request.agentId, conversation_id: request.conversationId },
    });
  } catch (thrown: unknown) {
    // The shared sender throws only when an answer cannot be built honestly --
    // an id that would correlate to nothing. Reporting that as a refusal keeps
    // the page's one error path, and the detail names the actual fault.
    return {
      ok: false,
      code: "COMMAND_BAD_PAYLOAD",
      detail: thrown instanceof Error ? thrown.message : String(thrown),
      engineText: null,
    };
  }
}

/**
 * Register the approval-answer channel.
 *
 * Registered beside the send channel and for the same reason: the page mounts
 * before the engine is ready, so a press then has to come back as a refusal it
 * can show rather than as a missing handler.
 *
 * @param deps the IPC registry and the command path
 * @returns an idempotent disposer
 */
export function registerApprovalAnswerIpc(deps: ApprovalAnswerIpcDeps): () => void {
  deps.ipc.handle(BRIDGE_CHANNEL_NAMES.approvalAnswer, async (_event, raw) => {
    const request = readApprovalAnswerRequest(raw);

    if (request === null) {
      return {
        ok: false,
        code: "COMMAND_BAD_PAYLOAD",
        detail: "the approval answer is malformed",
        engineText: null,
      };
    }

    const invoke = deps.invoke;

    if (invoke === undefined) {
      return {
        ok: false,
        code: "COMMAND_CHANNEL_UNAVAILABLE",
        detail: "the runtime was assembled without a command path",
        engineText: null,
      };
    }

    const result = await deliver(invoke, request);

    // Only on success. A refused or failed send must leave the row waiting, or a
    // reader whose answer never left would see the bar vanish and believe the
    // engine had it.
    // Only on success. A refused or failed send must leave the row waiting, or a
    // reader whose answer never left would see the bar vanish and believe the
    // engine had it.
    //
    // The verdict is anything other than a refusal: `allow` and both suggestion
    // arms all permit the call, and only `deny` does not. Naming the denial rather
    // than the three permits means an answer kind added later is treated as a
    // permit, which is the safer mistake -- the call then shows as running and is
    // corrected by the engine's own status, instead of being closed as refused.
    if (result.ok) deps.onDelivered?.(request.answer.requestId, request.answer.kind !== "deny");

    return result;
  });

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    deps.ipc.removeHandler(BRIDGE_CHANNEL_NAMES.approvalAnswer);
  };
}
