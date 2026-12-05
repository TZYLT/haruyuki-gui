/**
 * The renderer's dream transport.
 *
 * The facts pinned here are the eight payloads the route decodes (operation
 * included, the pane's claim read from its provider, camel-case members spelled
 * as the route reads them, the queue size omitted when the caller has no reading
 * of it, and a null run budget sent as null rather than dropped); the answer names
 * the operation that was asked and is forwarded only when its reading is that
 * operation's kind; the route's classified refusals passed back with the engine's
 * own sentence; the pane with no usable claim answered locally and never sent; and
 * the two failures that exist only on this side of the bridge. The invoke is a
 * fake, so no Electron and no preload are involved.
 */

import { describe, expect, it, vi } from "vitest";

import {
  DREAM_RUN_CHANNEL,
  DREAM_RUN_FAILURE_CODES,
  DREAM_RUN_OPERATIONS,
  type DreamRunClaim,
} from "../../shared/channels/dream.js";
import {
  DREAM_PAGE_NO_CLAIM_SENTENCE,
  DREAM_TRANSPORT_FAILURE_CODES,
  type DreamPageTransport,
} from "../dream-page-state.js";
import { createDreamTransport } from "../dream-transport.js";

/** The pane claim the host's provider answers. */
const CLAIM: DreamRunClaim = {
  token: "claim-1",
  agentId: "agent-a",
  conversationId: "conv-1",
};

/** One status reading, as the main process forwards it. */
const STATUS_READING = { enabled: true, running: null, nextEligibleAt: null, lastRun: null };

/** One settings reading, as the main process forwards it. */
const SETTINGS_READING = { enabled: true, maxPerRun: 100_000, tiers: { tidy: true } };

/** One queued note, as the main process forwards it. */
const NOTE = {
  id: "note-1",
  text: "remember the queue",
  author: "user",
  createdAt: 1,
  lastOutcome: null,
};

/** The settings write the page states. */
const PATCH = { enabled: false, maxPerRun: 50_000, tiers: { tidy: true, think: false } };

/** @param reply the answer the fake invoke resolves @returns the fake and the transport */
function harnessOf(
  reply: unknown,
  claim: DreamRunClaim | null = CLAIM,
): { invoke: ReturnType<typeof vi.fn>; transport: DreamPageTransport } {
  const invoke = vi.fn(async (_channel: string, _payload?: unknown) => {
    if (reply instanceof Error) throw reply;

    return reply;
  });

  return { invoke, transport: createDreamTransport({ invoke, claimOf: () => claim }) };
}

describe("createDreamTransport", () => {
  it("pins its channel, operation vocabulary and failure table to the shared declaration", () => {
    expect(DREAM_RUN_CHANNEL).toBe("bridge:control.dream.run");
    expect(DREAM_RUN_OPERATIONS).toEqual([
      "readStatus",
      "readSettings",
      "writeSettings",
      "readNotes",
      "addNote",
      "removeNote",
      "runNow",
      "clearNotes",
    ]);
    expect(DREAM_RUN_FAILURE_CODES).toEqual(DREAM_TRANSPORT_FAILURE_CODES);
  });

  it("reads the status with the pane's claim and forwards the reading", async () => {
    const { invoke, transport } = harnessOf({
      ok: true,
      operation: "readStatus",
      reading: STATUS_READING,
    });

    await expect(transport.readStatus()).resolves.toEqual({
      ok: true,
      reading: STATUS_READING,
    });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith(DREAM_RUN_CHANNEL, {
      operation: "readStatus",
      claim: CLAIM,
    });
  });

  it("reads the settings and the queue through the same channel", async () => {
    const settings = harnessOf({
      ok: true,
      operation: "readSettings",
      reading: SETTINGS_READING,
    });

    await settings.transport.readSettings();

    expect(settings.invoke.mock.calls[0]?.[1]).toEqual({
      operation: "readSettings",
      claim: CLAIM,
    });

    const notes = harnessOf({ ok: true, operation: "readNotes", reading: [NOTE] });

    await expect(notes.transport.readNotes()).resolves.toEqual({ ok: true, reading: [NOTE] });
    expect(notes.invoke.mock.calls[0]?.[1]).toEqual({ operation: "readNotes", claim: CLAIM });
  });

  it("writes the settings with the page's own patch", async () => {
    const { invoke, transport } = harnessOf({
      ok: true,
      operation: "writeSettings",
      reading: SETTINGS_READING,
    });

    await transport.writeSettings(PATCH);

    expect(invoke.mock.calls[0]?.[1]).toEqual({
      operation: "writeSettings",
      patch: PATCH,
      claim: CLAIM,
    });
  });

  it("adds a note with the known queue size and omits an unknown one", async () => {
    const known = harnessOf({ ok: true, operation: "addNote", reading: NOTE });

    await known.transport.addNote("remember the queue", 3);

    expect(known.invoke.mock.calls[0]?.[1]).toEqual({
      operation: "addNote",
      text: "remember the queue",
      queuedNotes: 3,
      claim: CLAIM,
    });

    const unknown = harnessOf({ ok: true, operation: "addNote", reading: NOTE });

    await unknown.transport.addNote("remember the queue", null);

    expect(unknown.invoke.mock.calls[0]?.[1]).toEqual({
      operation: "addNote",
      text: "remember the queue",
      claim: CLAIM,
    });
    expect(unknown.invoke.mock.calls[0]?.[1]).not.toHaveProperty("queuedNotes");
  });

  it("removes a note and forwards the deletion receipt as a reading", async () => {
    const { invoke, transport } = harnessOf({
      ok: true,
      operation: "removeNote",
      receipt: { deleted: false },
    });

    await expect(transport.removeNote("note-1")).resolves.toEqual({
      ok: true,
      reading: { deleted: false },
    });
    expect(invoke.mock.calls[0]?.[1]).toEqual({
      operation: "removeNote",
      noteId: "note-1",
      claim: CLAIM,
    });
  });

  it("starts a run with the typed budget or an explicit null, and forwards the receipt", async () => {
    const receipt = {
      started: true,
      runId: "run-2",
      status: STATUS_READING,
      notes: [NOTE],
      readBackFailures: [],
    };
    const withBudget = harnessOf({ ok: true, operation: "runNow", receipt });

    await expect(withBudget.transport.runNow(40_000)).resolves.toEqual({
      ok: true,
      reading: receipt,
    });
    expect(withBudget.invoke.mock.calls[0]?.[1]).toEqual({
      operation: "runNow",
      budgetTokens: 40_000,
      claim: CLAIM,
    });

    const engineBudget = harnessOf({ ok: true, operation: "runNow", receipt });

    await expect(engineBudget.transport.runNow(null)).resolves.toEqual({
      ok: true,
      reading: receipt,
    });
    // A null budget is a member, not an omission: the route reads it as "the
    // engine's own budget" and refuses a payload that never asked the question.
    expect(engineBudget.invoke.mock.calls[0]?.[1]).toEqual({
      operation: "runNow",
      budgetTokens: null,
      claim: CLAIM,
    });
  });

  it("clears the queue and forwards the count as a reading", async () => {
    const { invoke, transport } = harnessOf({
      ok: true,
      operation: "clearNotes",
      receipt: { cleared: 3 },
    });

    await expect(transport.clearNotes()).resolves.toEqual({
      ok: true,
      reading: { cleared: 3 },
    });
    expect(invoke.mock.calls[0]?.[1]).toEqual({ operation: "clearNotes", claim: CLAIM });
  });

  it("refuses an answer whose run or clear receipt is not a record", async () => {
    for (const [operation, call] of [
      ["runNow", (transport: DreamPageTransport) => transport.runNow(null)],
      ["clearNotes", (transport: DreamPageTransport) => transport.clearNotes()],
    ] as const) {
      const { transport } = harnessOf({ ok: true, operation, receipt: "not a receipt" });

      await expect(call(transport)).resolves.toEqual({
        ok: false,
        code: "unreadable-answer",
        detail: "the dream answer could not be read",
        engineText: null,
      });
    }

    // An answer for another operation is not this operation's receipt either.
    const crossed = harnessOf({ ok: true, operation: "clearNotes", receipt: { cleared: 1 } });

    await expect(crossed.transport.runNow(null)).resolves.toMatchObject({
      ok: false,
      code: "unreadable-answer",
    });
  });

  it("passes the engine's refusal and its sentence through untouched", async () => {
    const refusal = {
      ok: false,
      code: "refused",
      detail: "the engine refused the dream note",
      engineText: "the note queue is full",
    };

    const { transport } = harnessOf(refusal);

    await expect(transport.addNote("one more", 50)).resolves.toEqual(refusal);
  });

  it("classifies a timeout and a dropped link as the route answered", async () => {
    const timeout = {
      ok: false,
      code: "timeout",
      detail: "the engine did not answer in time",
      engineText: null,
    };
    const disconnected = {
      ok: false,
      code: "disconnected",
      detail: "there is no live link",
      engineText: null,
    };

    await expect(harnessOf(timeout).transport.readStatus()).resolves.toEqual(timeout);
    await expect(harnessOf(disconnected).transport.readNotes()).resolves.toEqual(disconnected);
  });

  it("answers a pane with no usable claim locally and sends nothing", async () => {
    for (const claim of [null, { ...CLAIM, token: "  " }, { ...CLAIM, agentId: "" }]) {
      const { invoke, transport } = harnessOf({ ok: true, operation: "readStatus" }, claim);

      await expect(transport.readStatus()).resolves.toEqual({
        ok: false,
        code: "not-claimed",
        detail: DREAM_PAGE_NO_CLAIM_SENTENCE,
        engineText: null,
      });
      expect(invoke).not.toHaveBeenCalled();
    }
  });

  it("classifies a bad answer and a rejected invoke without inventing a reading", async () => {
    // The answer names another operation: a status request must not draw settings.
    const wrongOperation = harnessOf({
      ok: true,
      operation: "readSettings",
      reading: SETTINGS_READING,
    });

    await expect(wrongOperation.transport.readStatus()).resolves.toEqual({
      ok: false,
      code: "unreadable-answer",
      detail: "the dream answer could not be read",
      engineText: null,
    });

    // The answer is not a record at all.
    await expect(harnessOf("not a reply").transport.readStatus()).resolves.toMatchObject({
      ok: false,
      code: "unreadable-answer",
    });

    // The queue answer is not a list.
    await expect(
      harnessOf({
        ok: true,
        operation: "readNotes",
        reading: SETTINGS_READING,
      }).transport.readNotes(),
    ).resolves.toMatchObject({ ok: false, code: "unreadable-answer" });

    // The invoke itself rejected: the channel or the preload is the fault.
    await expect(harnessOf(new Error("bridge refused")).transport.readStatus()).resolves.toEqual({
      ok: false,
      code: "transport-failed",
      detail: "the dream channel is not reachable from this window",
      engineText: null,
    });
  });

  it("treats a claim provider that throws as no claim at all", async () => {
    const invoke = vi.fn(async () => ({
      ok: true,
      operation: "readStatus",
      reading: STATUS_READING,
    }));
    const transport = createDreamTransport({
      invoke,
      claimOf: () => {
        throw new Error("the host went away");
      },
    });

    await expect(transport.readStatus()).resolves.toMatchObject({ ok: false, code: "not-claimed" });
    expect(invoke).not.toHaveBeenCalled();
  });
});
