/**
 * Fixtures for the recall settings tests.
 *
 * Every value is synthetic. The shapes mirror what the probe observed on the
 * wire, minus the wire spelling: a host decodes before it reaches this module,
 * and the tests should exercise the decode's output, not a second decoder.
 */

import type { TextBlock } from "@haruyuki/protocol";

import type {
  HiddenConversationRecord,
  HiddenConversationSummary,
  RecallBuildView,
  RecallCalibrationView,
  RecallDeviceView,
  RecallScope,
  RecallSpaceView,
  RecallStatusView,
} from "./types.js";

/**
 * One scope.
 *
 * @param overrides fields to replace
 * @returns the scope
 */
export function scope(overrides: Partial<RecallScope> = {}): RecallScope {
  return { agentId: "agent-a", conversationId: "conversation-1", ...overrides };
}

/**
 * One index space.
 *
 * @param overrides fields to replace
 * @returns the space
 */
export function space(overrides: Partial<RecallSpaceView> = {}): RecallSpaceView {
  return {
    model: "mock-embedding-v1",
    dimensions: 8,
    chunks: 10,
    conversations: 2,
    memoryFiles: 1,
    coverage: 1,
    builtAt: "2026-11-29T05:47:39.740Z",
    ...overrides,
  };
}

/**
 * One build snapshot.
 *
 * @param overrides fields to replace
 * @returns the build
 */
export function build(overrides: Partial<RecallBuildView> = {}): RecallBuildView {
  return {
    phase: "completed",
    processedChunks: 10,
    totalChunks: 10,
    progress: 1,
    etaMs: null,
    failure: null,
    ...overrides,
  };
}

/**
 * One calibration pass.
 *
 * @param overrides fields to replace
 * @returns the calibration view
 */
export function calibration(overrides: Partial<RecallCalibrationView> = {}): RecallCalibrationView {
  return {
    fingerprint: "cpu:fixture",
    measuredAt: "2026-11-29T05:40:00.000Z",
    queryLatencyP50Ms: 12,
    queryLatencyP90Ms: 30,
    batchThroughputPerS: 240,
    gpuRole: "auto",
    threads: 8,
    quantization: "int8",
    gpuReason: null,
    ...overrides,
  };
}

/**
 * One configured device block.
 *
 * @param overrides fields to replace
 * @returns the device view
 */
export function device(overrides: Partial<RecallDeviceView> = {}): RecallDeviceView {
  return { gpu: "auto", threads: 8, quantization: "int8", ...overrides };
}

/**
 * One status read.
 *
 * @param overrides fields to replace
 * @returns the status
 */
export function status(overrides: Partial<RecallStatusView> = {}): RecallStatusView {
  return {
    enabled: true,
    ready: true,
    backend: "builtin",
    model: "bge-small-zh-v1.5",
    egress: false,
    calibration: calibration(),
    device: device(),
    space: space(),
    build: build(),
    failure: null,
    ...overrides,
  };
}

/**
 * One hidden-conversation summary.
 *
 * @param overrides fields to replace
 * @returns the summary
 */
export function hiddenSummary(
  overrides: Partial<HiddenConversationSummary> = {},
): HiddenConversationSummary {
  return {
    id: "conversation-hidden-1",
    agentId: "agent-a",
    title: "A hidden conversation",
    updatedAt: "2026-11-29T05:00:00.000Z",
    messageCount: 2,
    ...overrides,
  };
}

/**
 * One hidden conversation with its blocks.
 *
 * @param overrides fields to replace
 * @returns the record
 */
export function hiddenRecord(
  overrides: Partial<HiddenConversationRecord> = {},
): HiddenConversationRecord {
  return {
    ...hiddenSummary(),
    blocks: [textBlock()],
    ...overrides,
  };
}

/**
 * One prose block.
 *
 * The literal names every field and applies the overrides afterwards, rather
 * than spreading them into the same object. The frame gate treats a literal
 * `type` beside a spread as a frame candidate it cannot resolve, and a block
 * fixture is not a frame: applying overrides to the value after construction is
 * the same result with a visible literal the gate can read. The 2-arity
 * `Object.assign` keeps the declared `TextBlock` type while allowing a caller
 * to replace any field a test cares about.
 *
 * @param overrides fields to replace
 * @returns the block
 */
export function textBlock(overrides: Partial<TextBlock> = {}): TextBlock {
  const block: TextBlock = {
    id: "block-1",
    messageId: "message-1",
    runId: null,
    role: "assistant",
    type: "text",
    text: "A hidden record, read-only.",
    flavor: "markdown",
    status: "complete",
  };

  return Object.assign(block, overrides);
}
