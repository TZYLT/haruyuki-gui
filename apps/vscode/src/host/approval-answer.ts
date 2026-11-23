/**
 * Answering one waiting approval, from the panel.
 *
 * Why this is a file of its own
 *   The panel's chat half answers "send this text", "stop this turn" and "keep
 *   this draft". An approval answer is none of those: it carries no text, it is
 *   addressed to one request the engine issued, and it is scoped to the agent
 *   that asked rather than to the conversation the panel is showing. Folding it
 *   into the chat verbs would mean one handler whose body is either a string or
 *   an answer envelope.
 *
 * Why the answer is narrowed by the shared reader again
 *   The webview already narrowed it, and this side narrows it once more for the
 *   same reason every other message is: the extension host cannot tell a version
 *   skew from a bug, and a message assembled from a shape this build does not
 *   know would otherwise become a command sent with a guessed scope. The two
 *   ids are carried, never derived -- a bar answer names exactly one request.
 *
 * Why the refusal is a log line
 *   The reader pressed a button; there is no form to fill in again. A refusal
 *   means the engine has already decided that request (another window answered
 *   it, or it expired), which is the state the reader was moving towards anyway.
 *   The code is kept for a support report, and no notice is invented for it.
 */

import { answerApproval, readBarApprovalAnswer, type ApprovalAnswerInvoker } from "@haruyuki/core";
import type { BarApprovalAnswer } from "@haruyuki/core";

/** Webview to host: one answer to one waiting request. */
export interface ApprovalAnswerRequest {
  readonly kind: "approval.answer";
  /** The answer as the bar stated it, with the request id it answered. */
  readonly answer: unknown;
  /** The agent whose request it is, from the entity the bar was drawn from. */
  readonly agentId: string;
  /** That request's conversation; the engine scopes the payload to it. */
  readonly conversationId: string;
}

/** The message kind this module answers. */
export const APPROVAL_ANSWER_KIND = "approval.answer";

/** What one answered request needs: the command route, and a log sink. */
export interface ApprovalAnswerDeps {
  /** The panel's command route, already narrowed to one invoke. */
  readonly invoke: ApprovalAnswerInvoker;
  /** The shell's diagnostic sink; codes only. */
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns it when it is a non-empty string */
function readText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * Read one answer request off the panel.
 *
 * @param raw the untrusted message
 * @returns the narrowed request, or `null` when it is not one this build can send
 */
export function readApprovalAnswerRequest(raw: unknown): {
  readonly answer: BarApprovalAnswer;
  readonly agentId: string;
  readonly conversationId: string;
} | null {
  if (!isRecord(raw)) return null;

  if (raw["kind"] !== APPROVAL_ANSWER_KIND) return null;

  const answer = readBarApprovalAnswer(raw["answer"]);
  const agentId = readText(raw["agentId"]);
  const conversationId = readText(raw["conversationId"]);

  if (answer === null || agentId === null || conversationId === null) return null;

  return { answer, agentId, conversationId };
}

/**
 * Send one answer through the panel's command route.
 *
 * Resolves whether or not the engine accepted it: the caller is a message
 * handler with nothing to answer into, and the refusal is already a log line.
 *
 * @param deps the command route and the log
 * @param raw the untrusted message
 * @returns whether the message was one of ours and was sent
 */
export async function answerPanelApproval(
  deps: ApprovalAnswerDeps,
  raw: unknown,
): Promise<boolean> {
  const request = readApprovalAnswerRequest(raw);

  if (request === null) return false;

  try {
    const result = await answerApproval(deps.invoke, {
      answer: request.answer,
      runtime: { agent_id: request.agentId, conversation_id: request.conversationId },
    });

    if (!result.ok) {
      // The engine's own sentence first: it is the text its author wrote, and the
      // code alone would say nothing about a request that expired a second ago.
      deps.log("PANEL_APPROVAL_REFUSED", { code: result.code });
    }
  } catch (thrown: unknown) {
    // A closed panel or a stopped child: nothing the reader can act on.
    deps.log("PANEL_APPROVAL_THREW", {
      reason: thrown instanceof Error ? thrown.message : String(thrown),
    });
  }

  return true;
}
