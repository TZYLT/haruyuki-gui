/**
 * @haruyuki/ui/testing
 *
 * Responsibility: the test-support surface for the shared UI. Today that is one
 * conversation fixture, so the desktop host and the editor panel grade the same
 * blocks instead of each writing its own -- two hand-written fixtures can pass
 * while describing different conversations, which is exactly the divergence a
 * single body is meant to end.
 *
 * Why a subpath instead of the package root: production code must not be able to
 * reach test data. The root entry stays the pages and components; only a test or
 * a comparison script imports this.
 *
 * Why this file is not a barrel: `scripts/check-module-ownership.mjs` rejects a
 * module whose every statement is a forwarding export. The version constant
 * below is this file's own declaration, which keeps it a module rather than an
 * alias for what it exports.
 */

import type { Block } from "@haruyuki/protocol";

/**
 * Shape version of the test-support surface.
 *
 * Bumped only when an exported shape here changes in a way a consumer notices.
 */
export const TESTING_SUPPORT_VERSION = 1;

/**
 * One conversation both shells render.
 *
 * The blocks carry the three shapes the body's assertions depend on: a user turn
 * (the end-aligned bubble), a successful tool call (the folded card) and an
 * assistant prose block (the reading measure). The ids are stable so a host test
 * can find the same regions the shared page's own tests do.
 */
export interface ConversationFixture {
  /** The conversation the fixture describes. */
  readonly conversationId: string;
  /** The agent that conversation belongs to. */
  readonly agentId: string;
  /** The history, oldest first, as the feed would hold it. */
  readonly blocks: readonly Block[];
}

/** The one conversation fixture the two shells share. */
export const CONVERSATION_FIXTURE: ConversationFixture = {
  conversationId: "conversation-fixture",
  agentId: "agent-fixture",
  blocks: [
    {
      id: "block-question",
      messageId: "message-question",
      runId: null,
      role: "user",
      type: "text",
      text: "What does the shared conversation body draw?",
      flavor: "markdown",
      status: "complete",
    },
    {
      id: "block-tool-call",
      messageId: "message-answer",
      runId: "run-fixture",
      role: "assistant",
      type: "tool_call",
      toolCallId: "call-fixture",
      name: "Bash",
      argumentsText: '{"command":"ls"}',
      result: "Exit code: 0\nsrc",
      status: "success",
      orphan: false,
    },
    {
      id: "block-answer",
      messageId: "message-answer",
      runId: "run-fixture",
      role: "assistant",
      type: "text",
      text: "One reading column, shared by the desktop dock and the editor panel.",
      flavor: "markdown",
      status: "complete",
    },
  ],
};
