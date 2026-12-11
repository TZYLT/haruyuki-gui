/**
 * The dream run-to-transcript lookup.
 *
 * The cases pin the three answers the automation page depends on: an exact run id
 * is found wherever its page is, a run whose block is unreadable is found by its
 * origin and start, and a run no hidden record knows about is reported as such
 * instead of leaving the reader on a list with no explanation.
 */

import { describe, expect, it } from "vitest";

import {
  DREAM_RUN_TIME_WINDOW_MS,
  resolveDreamRunTranscript,
  type DreamRunLinkPorts,
} from "./dream-run-link.js";
import type { HiddenConversationView, HiddenListSettled } from "./hidden-transcript.js";

/** The agent every fixture belongs to. */
const AGENT = "agent-a";

/** The run the lookup is asked about. */
const RUN = {
  runId: "run-1",
  startedAt: 1_790_000_000_000,
  endedAt: 1_790_000_600_000,
} as const;

/** One hidden record with the fields a lookup reads. */
function row(overrides: Partial<HiddenConversationView> = {}): HiddenConversationView {
  return {
    id: "conv-1",
    agentId: AGENT,
    title: "dream run",
    updatedAt: null,
    lastMessageAt: null,
    contextMessageCount: 0,
    origin: "dream",
    runId: null,
    runStatus: "succeeded",
    // A fixture that states no start can only be found by its run id, which is
    // what most cases below are about.
    startedAt: null,
    endedAt: null,
    ...overrides,
  };
}

/** One answered page. */
function page(
  conversations: readonly HiddenConversationView[],
  nextCursor: string | null = null,
): HiddenListSettled {
  return { ok: true, agentId: AGENT, conversations, nextCursor };
}

/** A listing whose pages the test scripts. */
function scripted(pages: readonly HiddenListSettled[]): {
  readonly ports: DreamRunLinkPorts;
  readonly asked: readonly (readonly [string, string | null])[];
} {
  const asked: (readonly [string, string | null])[] = [];
  let index = 0;

  return {
    asked,
    ports: {
      list: (request) => {
        asked.push([request.agentId, request.after ?? null]);
        const answer = pages[index] ?? page([]);
        index += 1;

        return Promise.resolve(answer);
      },
    },
  };
}

describe("resolveDreamRunTranscript", () => {
  it("finds the run by its id on the first page", async () => {
    const listing = scripted([page([row({ id: "conv-7", runId: RUN.runId })])]);

    const result = await resolveDreamRunTranscript(listing.ports, { agentId: AGENT, run: RUN });

    expect(result).toMatchObject({
      ok: true,
      agentId: AGENT,
      conversationId: "conv-7",
      matchedBy: "run-id",
    });
    expect(listing.asked).toEqual([[AGENT, null]]);
  });

  it("follows the cursor until the page that holds the run", async () => {
    const listing = scripted([
      page([row({ id: "conv-new", runId: "other-run" })], "cursor-1"),
      page([row({ id: "conv-old", runId: RUN.runId })], "cursor-2"),
    ]);

    const result = await resolveDreamRunTranscript(listing.ports, { agentId: AGENT, run: RUN });

    expect(result.ok && result.conversationId).toBe("conv-old");
    expect(listing.asked).toEqual([
      [AGENT, null],
      [AGENT, "cursor-1"],
    ]);
  });

  it("falls back to origin and time when no record states a run id", async () => {
    const listing = scripted([
      page([
        row({
          id: "conv-far",
          runId: null,
          startedAt: RUN.startedAt + DREAM_RUN_TIME_WINDOW_MS * 2,
        }),
        row({ id: "conv-near", runId: null, startedAt: RUN.startedAt + 1_000 }),
        row({ id: "conv-reflection", origin: "reflection", runId: null, startedAt: RUN.startedAt }),
      ]),
    ]);

    const result = await resolveDreamRunTranscript(listing.ports, { agentId: AGENT, run: RUN });

    expect(result).toMatchObject({
      ok: true,
      conversationId: "conv-near",
      matchedBy: "origin-and-time",
    });
  });

  it("does not match a record whose start is outside the window", async () => {
    const listing = scripted([
      page([row({ id: "conv-old", startedAt: RUN.startedAt - 3_600_000 })]),
    ]);

    const result = await resolveDreamRunTranscript(listing.ports, { agentId: AGENT, run: RUN });

    expect(result).toMatchObject({ ok: false, failure: { code: "not-recorded" } });
  });

  it("does not match a same-id record the engine called a reflection run", async () => {
    const listing = scripted([
      page([row({ id: "conv-reflection", origin: "reflection", runId: RUN.runId })]),
    ]);

    const result = await resolveDreamRunTranscript(listing.ports, { agentId: AGENT, run: RUN });

    expect(result).toMatchObject({ ok: false, failure: { code: "not-recorded" } });
  });

  it("reports a run no page records, and names the reason", async () => {
    const listing = scripted([page([row({ id: "conv-new", runId: "other-run" })])]);

    const result = await resolveDreamRunTranscript(listing.ports, { agentId: AGENT, run: RUN });

    expect(result).toEqual({
      ok: false,
      failure: {
        code: "not-recorded",
        message:
          "No hidden conversation records that run; it may have been deleted or may no longer be hidden.",
      },
    });
  });

  it("carries the listing's own sentence when the hidden records cannot be read", async () => {
    const listing = scripted([
      { ok: false, failure: { code: "TIMEOUT", message: "no answer within 10000 ms" } },
    ]);

    const result = await resolveDreamRunTranscript(listing.ports, { agentId: AGENT, run: RUN });

    expect(result).toEqual({
      ok: false,
      failure: { code: "list-refused", message: "no answer within 10000 ms" },
    });
  });

  it("stops when the listing pages the cursor back to itself", async () => {
    const listing = scripted([
      page([row({ id: "conv-new", runId: "other-run" })], "cursor-1"),
      page([row({ id: "conv-old", runId: "other-run" })], "cursor-1"),
      page([row({ id: "conv-older", runId: RUN.runId })]),
    ]);

    const result = await resolveDreamRunTranscript(listing.ports, { agentId: AGENT, run: RUN });

    expect(result).toMatchObject({ ok: false, failure: { code: "not-recorded" } });
    expect(listing.asked).toHaveLength(2);
  });

  it("refuses an unusable request without reading anything", async () => {
    const listing = scripted([]);

    const noAgent = await resolveDreamRunTranscript(listing.ports, {
      agentId: "",
      run: RUN,
    });
    const noRun = await resolveDreamRunTranscript(listing.ports, {
      agentId: AGENT,
      run: { runId: "", startedAt: RUN.startedAt, endedAt: null },
    });

    expect(noAgent).toMatchObject({ ok: false, failure: { code: "invalid-request" } });
    expect(noRun).toMatchObject({ ok: false, failure: { code: "invalid-request" } });
    expect(listing.asked).toHaveLength(0);
  });
});
