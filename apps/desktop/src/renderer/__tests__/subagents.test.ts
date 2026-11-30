/**
 * Reading `entity.subagents` across the IPC boundary.
 *
 * The value crossed a process boundary as JSON, so it is narrowed rather than
 * trusted. A figure the payload did not carry must stay absent here: turning it
 * into a zero would make the renderer the place that invented a measurement.
 */

import { describe, expect, it } from "vitest";

import { readSubagents } from "../subagents.js";

/** One run as the host publishes it, with every field a page does not read. */
function run(overrides: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    subagentId: "s-1",
    parentAgentId: null,
    conversationId: "conv-1",
    type: null,
    description: null,
    status: "running",
    totalTokens: 0,
    durationMs: 0,
    error: null,
    ...overrides,
  };
}

describe("readSubagents", () => {
  it("keeps a reported zero as a measurement", () => {
    const rows = readSubagents([run({ subagentId: "s-zero" })]);

    expect(rows?.[0]).toMatchObject({ totalTokens: 0, durationMs: 0 });
  });

  it("leaves a figure the payload did not carry absent instead of zero", () => {
    const rows = readSubagents([
      run({ subagentId: "s-absent", totalTokens: undefined, durationMs: undefined }),
    ]);

    expect(rows?.[0]).toMatchObject({ totalTokens: null, durationMs: null });
  });

  it("leaves a mistyped figure absent too", () => {
    const rows = readSubagents([run({ totalTokens: "9192", durationMs: Number.NaN })]);

    expect(rows?.[0]).toMatchObject({ totalTokens: null, durationMs: null });
  });
});
