/**
 * Block fixtures for the renderer tests.
 *
 * Every field is written out rather than spread from a shared base: the frame
 * gate reads `type` literals in object literals that forward part of themselves
 * from somewhere else as unresolvable, and a block's kind is the one thing a
 * fixture must state plainly. Overrides are applied afterwards, and they cannot
 * change the kind -- a test that needs another kind asks another builder.
 */

import type {
  Block,
  BlockBase,
  CodeBlock,
  ErrorBlock,
  ImageBlock,
  NoticeBlock,
  ReasoningBlock,
  TextBlock,
  ToolCallBlock,
  UnknownBlock,
} from "@haruyuki/protocol";

/** Fields every block shares; builders repeat them so each one reads on its own. */
export const BASE: BlockBase = {
  id: "block-1",
  messageId: "message-1",
  runId: null,
  role: "assistant",
};

/**
 * Build one prose block.
 *
 * @param overrides fields to replace
 * @returns the text block
 */
export function textBlock(overrides: Partial<TextBlock> = {}): TextBlock {
  const block: TextBlock = {
    id: "block-text",
    messageId: BASE.messageId,
    runId: BASE.runId,
    role: "assistant",
    type: "text",
    text: "Show me the open tasks.",
    flavor: "markdown",
    status: "complete",
  };

  return Object.assign(block, overrides);
}

/**
 * Build one fenced code block.
 *
 * @param overrides fields to replace
 * @returns the code block
 */
export function codeBlock(overrides: Partial<CodeBlock> = {}): CodeBlock {
  const block: CodeBlock = {
    id: "block-code",
    messageId: BASE.messageId,
    runId: BASE.runId,
    role: "assistant",
    type: "code",
    text: "const answer = 42;\nconsole.log(answer);",
    info: "ts",
    closed: true,
    status: "complete",
  };

  return Object.assign(block, overrides);
}

/**
 * Build one system notice.
 *
 * @param overrides fields to replace
 * @returns the notice block
 */
export function noticeBlock(overrides: Partial<NoticeBlock> = {}): NoticeBlock {
  const block: NoticeBlock = {
    id: "block-notice",
    messageId: BASE.messageId,
    runId: BASE.runId,
    role: "system",
    type: "notice",
    category: "system",
    title: null,
    text: "Context compacted",
  };

  return Object.assign(block, overrides);
}

/**
 * Build one collapsed tool call.
 *
 * @param overrides fields to replace
 * @returns the tool-call block
 */
export function toolCallBlock(overrides: Partial<ToolCallBlock> = {}): ToolCallBlock {
  const block: ToolCallBlock = {
    id: "block-tool",
    messageId: BASE.messageId,
    runId: BASE.runId,
    role: "tool",
    type: "tool_call",
    toolCallId: "call-1",
    name: "ReadFile",
    argumentsText: '{"path":"src/a.ts"}',
    result: null,
    status: "success",
    orphan: false,
  };

  return Object.assign(block, overrides);
}

/**
 * Build one reasoning segment.
 *
 * @param overrides fields to replace
 * @returns the reasoning block
 */
export function reasoningBlock(overrides: Partial<ReasoningBlock> = {}): ReasoningBlock {
  const block: ReasoningBlock = {
    id: "block-reasoning",
    messageId: BASE.messageId,
    runId: BASE.runId,
    role: "assistant",
    type: "reasoning",
    text: "The task list is the shortest source of the answer.",
  };

  return Object.assign(block, overrides);
}

/**
 * Build one error block.
 *
 * @param overrides fields to replace
 * @returns the error block
 */
export function errorBlock(overrides: Partial<ErrorBlock> = {}): ErrorBlock {
  const block: ErrorBlock = {
    id: "block-error",
    messageId: BASE.messageId,
    runId: BASE.runId,
    role: "assistant",
    type: "error",
    message: "Engine refused the request",
    errorType: "rate_limit",
    detail: "HTTP 429",
  };

  return Object.assign(block, overrides);
}

/**
 * Build one unknown block.
 *
 * @param overrides fields to replace
 * @returns the unknown block
 */
export function unknownBlock(overrides: Partial<UnknownBlock> = {}): UnknownBlock {
  const block: UnknownBlock = {
    id: "block-unknown",
    messageId: BASE.messageId,
    runId: BASE.runId,
    role: "system",
    type: "unknown",
    rawType: "hologram",
    raw: { shape: "cube", size: 3 },
  };

  return Object.assign(block, overrides);
}

/**
 * Build one image block.
 *
 * No renderer draws images in this increment; the fixture exists to prove the
 * dispatcher does not drop one.
 *
 * @param overrides fields to replace
 * @returns the image block
 */
export function imageBlock(overrides: Partial<ImageBlock> = {}): ImageBlock {
  const block: ImageBlock = {
    id: "block-image",
    messageId: BASE.messageId,
    runId: BASE.runId,
    role: "user",
    type: "image",
    source: { kind: "url", url: "https://example.test/a.png" },
    alt: "A diagram",
  };

  return Object.assign(block, overrides);
}

/** One block of every kind this increment can draw, in a stable order. */
export function mixedBlocks(): readonly Block[] {
  return [
    textBlock(),
    codeBlock(),
    noticeBlock(),
    toolCallBlock(),
    reasoningBlock(),
    errorBlock(),
    unknownBlock(),
  ];
}
