/**
 * The desktop's dream composition.
 *
 * The facts pinned here are the eight capability names it issues (taken from the
 * shared table, not spelled here), the body each operation sends, the runtime
 * scope built from the verified claim, the agent layer a settings write lands in,
 * the successful payloads it forwards, the engine's refusal sentence, the
 * command layer's timeout, the local refusals before a byte is sent, the
 * unreadable envelope, and the registration beside the memory and topic routes.
 * The two multi-round-trip writes are pinned separately: a run's launch receipt
 * and the reads behind it, its declined and over-budget arms, and a clear that is
 * only answered once the queue reads back empty. The command invoker is a fake, so
 * no lifecycle, engine or Electron is involved.
 */

import { describe, expect, it, vi } from "vitest";

// The memory route mounts the store-lifecycle verbs, whose backup root comes from
// the application profile, so composing it needs Electron to answer a path. No
// test in this file touches a file: the composition is what is under test.
vi.mock("electron", () => ({
  app: { getPath: (name: string) => `D:/user-data/${name}` },
}));

import {
  DREAM_CAPABILITIES,
  DREAM_QUEUE_FULL_SENTENCE,
  DREAM_RUN_BUDGET_MAX_TOKENS,
  type CommandCall,
  type CommandReply,
} from "@haruyuki/core";

import { DREAM_RUN_CHANNEL, type DreamRunClaim } from "../../../shared/channels/dream.js";
import { registerMemoryTopicWiring } from "../memory-topic-wiring.js";
import { registerDreamWiring } from "../dream-wiring.js";

/** The verified pair every claim in these tests resolves to. */
const BINDING = { agentId: "agent-a", conversationId: "conv-a" } as const;

/** The claim a pane presents. */
const CLAIM: DreamRunClaim = { token: "token-a", agentId: "agent-a", conversationId: "conv-a" };

/** One status reading, as the capability answers it. */
const STATUS = { enabled: true, running: null, nextEligibleAt: null, lastRun: null };

/** One resolved settings reading. */
const SETTINGS = { enabled: true, maxPerRun: 100_000, tiers: { tidy: true } };

/** One queued note. */
const NOTE = { id: "note-1", text: "remember", author: "user", createdAt: 1, lastOutcome: null };

/** The settings write the page states. */
const PATCH = { enabled: false, maxPerRun: 50_000, tiers: { tidy: true, think: false } };

/** One command call the composition made, in the shape the tests assert. */
interface RecordedCall {
  readonly capability: string;
  readonly body: Record<string, unknown>;
  readonly runtime: { readonly agent_id: string; readonly conversation_id: string };
}

/** A fake `ipcMain` holding one handler per channel. */
function createFakeIpc() {
  const handlers = new Map<string, (event: unknown, request?: unknown) => unknown>();

  return {
    ipc: {
      handle(channel: string, listener: (event: unknown, request?: unknown) => unknown): void {
        handlers.set(channel, listener);
      },
      removeHandler(channel: string): void {
        handlers.delete(channel);
      },
    },
    handlers,
  };
}

/** The claim registry: one pair, always. */
const BINDINGS = { resolve: () => BINDING };

/** The sender identity and generation. */
const LEDGER = { keyOf: () => "sender-a", generationOf: () => 0 };

/**
 * Compose the dream route over a fake command invoker.
 *
 * @param answer what each capability answers
 * @returns the recorded calls and the registered handler
 */
function harnessOf(answer: (call: RecordedCall) => CommandReply) {
  const calls: RecordedCall[] = [];
  const command = {
    invoke: async (call: CommandCall): Promise<CommandReply> => {
      const recorded = {
        capability: call.capability,
        body: call.body,
        runtime: call.runtime as RecordedCall["runtime"],
      };

      calls.push(recorded);

      return answer(recorded);
    },
  };
  const { ipc, handlers } = createFakeIpc();

  registerDreamWiring(ipc, command, BINDINGS, LEDGER);

  const handler = handlers.get(DREAM_RUN_CHANNEL);

  if (handler === undefined) throw new Error("the dream route did not register");

  return { calls, handler };
}

/** One answered capability reply. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** Ask one handler and return its reply. */
async function ask(handler: (event: unknown, request?: unknown) => unknown, request: unknown) {
  return handler({ sender: {} }, request);
}

describe("dream wiring", () => {
  it("reads the status through the capability the shared table names", async () => {
    const { calls, handler } = harnessOf(() => answered({ success: true, status: STATUS }));

    const reply = await ask(handler, { operation: "readStatus", claim: CLAIM });

    expect(calls).toEqual([
      {
        capability: DREAM_CAPABILITIES.status,
        body: {},
        runtime: { agent_id: "agent-a", conversation_id: "conv-a" },
      },
    ]);
    expect(reply).toEqual({ ok: true, operation: "readStatus", reading: STATUS });
  });

  it("reads the payload the command layer forwards, which carries no verdict", async () => {
    // Red when: the envelope reader requires a boolean `success` member. The
    // command layer forwards only the payload of a successful correlated reply -
    // the transport removes the correlation id, the type and the verdict - so the
    // real answer to /dream status has `status` in it and no `success` at all.
    const { handler } = harnessOf(() => answered({ status: STATUS }));

    await expect(ask(handler, { operation: "readStatus", claim: CLAIM })).resolves.toEqual({
      ok: true,
      operation: "readStatus",
      reading: STATUS,
    });
  });

  it("reads and writes the settings, writing the page's knobs into the agent layer", async () => {
    const { calls, handler } = harnessOf(() => answered({ success: true, settings: SETTINGS }));

    await ask(handler, { operation: "readSettings", claim: CLAIM });
    const reply = await ask(handler, { operation: "writeSettings", patch: PATCH, claim: CLAIM });

    expect(calls).toEqual([
      {
        capability: DREAM_CAPABILITIES.settings,
        body: {},
        runtime: { agent_id: "agent-a", conversation_id: "conv-a" },
      },
      {
        capability: DREAM_CAPABILITIES.setSettings,
        body: { settings: PATCH, scope: "agent" },
        runtime: { agent_id: "agent-a", conversation_id: "conv-a" },
      },
    ]);
    expect(reply).toEqual({ ok: true, operation: "writeSettings", reading: SETTINGS });
  });

  it("lists, queues and removes notes with the engine's body spellings", async () => {
    const { calls, handler } = harnessOf((call) => {
      switch (call.capability) {
        case DREAM_CAPABILITIES.notes:
          return answered({ success: true, notes: [NOTE] });
        case DREAM_CAPABILITIES.appendNote:
          return answered({ success: true, note: NOTE });
        default:
          return answered({ success: true, deleted: false });
      }
    });

    await expect(ask(handler, { operation: "readNotes", claim: CLAIM })).resolves.toMatchObject({
      ok: true,
      reading: [NOTE],
    });
    await expect(
      ask(handler, { operation: "addNote", text: "  remember  ", claim: CLAIM }),
    ).resolves.toEqual({ ok: true, operation: "addNote", reading: NOTE });
    await expect(
      ask(handler, { operation: "removeNote", noteId: "note-1", claim: CLAIM }),
    ).resolves.toEqual({ ok: true, operation: "removeNote", receipt: { deleted: false } });

    expect(calls.map((call) => call.capability)).toEqual([
      DREAM_CAPABILITIES.notes,
      DREAM_CAPABILITIES.appendNote,
      DREAM_CAPABILITIES.removeNote,
    ]);
    expect(calls[1]?.body).toEqual({ text: "remember" });
    expect(calls[2]?.body).toEqual({ note_id: "note-1" });
  });

  it("passes an engine refusal through with its sentence", async () => {
    const { handler } = harnessOf(() =>
      answered({ success: false, settings: null, error: "dream is disabled for this agent" }),
    );

    await expect(
      ask(handler, { operation: "writeSettings", patch: PATCH, claim: CLAIM }),
    ).resolves.toMatchObject({
      ok: false,
      code: "refused",
      engineText: "dream is disabled for this agent",
    });
  });

  it("classifies the command layer's timeout", async () => {
    const { handler } = harnessOf(() => ({
      ok: false,
      code: "TIMEOUT",
      detail: "the engine did not answer in time",
    }));

    await expect(ask(handler, { operation: "readStatus", claim: CLAIM })).resolves.toMatchObject({
      ok: false,
      code: "timeout",
    });
  });

  it("refuses a note it cannot validate and a full queue before sending", async () => {
    const { calls, handler } = harnessOf(() => answered({ success: true }));

    await expect(
      ask(handler, { operation: "addNote", text: "   ", claim: CLAIM }),
    ).resolves.toMatchObject({ ok: false, code: "invalid-request" });
    await expect(
      ask(handler, { operation: "addNote", text: "remember", queuedNotes: 50, claim: CLAIM }),
    ).resolves.toMatchObject({ ok: false, code: "refused", detail: DREAM_QUEUE_FULL_SENTENCE });
    await expect(
      ask(handler, {
        operation: "writeSettings",
        patch: { enabled: true, maxPerRun: 100, tiers: { bogus: true } },
        claim: CLAIM,
      }),
    ).resolves.toMatchObject({ ok: false, code: "invalid-request" });

    expect(calls).toEqual([]);
  });

  it("classifies an answer that is not the capability's envelope", async () => {
    // A verdict the wire cannot have written: the envelope read refuses it
    // instead of guessing which arm it meant. (An answer with no verdict at all
    // is the ordinary forwarded payload, pinned by the status read above.)
    const { handler } = harnessOf(() => answered({ success: "yes", status: STATUS }));

    await expect(ask(handler, { operation: "readStatus", claim: CLAIM })).resolves.toMatchObject({
      ok: false,
      code: "unreadable-answer",
    });
  });

  it("reads an empty answer as unreadable, never as a completed read or write", async () => {
    // The removed verdict keeps a real answer readable, but it is not evidence
    // that anything succeeded: each action still needs its own payload member,
    // so `{}` proves nothing about a read and even less about a write.
    const { handler } = harnessOf(() => answered({}));

    await expect(ask(handler, { operation: "readStatus", claim: CLAIM })).resolves.toMatchObject({
      ok: false,
      code: "unreadable-answer",
    });
    await expect(
      ask(handler, { operation: "writeSettings", patch: PATCH, claim: CLAIM }),
    ).resolves.toMatchObject({ ok: false });
    await expect(ask(handler, { operation: "clearNotes", claim: CLAIM })).resolves.toMatchObject({
      ok: false,
      code: "unreadable-answer",
    });
  });

  it("treats an answer that states an error as a refusal even without the flag", async () => {
    // A payload carrying the engine's sentence is not a success just because the
    // transport removed the verdict; its words are shown as the refusal.
    const { handler } = harnessOf(() => answered({ error: "dream is disabled for this agent" }));

    await expect(ask(handler, { operation: "readStatus", claim: CLAIM })).resolves.toMatchObject({
      ok: false,
      code: "refused",
      engineText: "dream is disabled for this agent",
    });
  });

  it("reports an explicit no-port answer as the engine's sentence, not as unreadable", async () => {
    // `status: null` is the capability's own "this scope has no dream port". It is
    // distinct from a missing member: the engine answered, and what it answered is
    // that there is nothing to read for this pair.
    const { handler } = harnessOf(() => answered({ status: null }));

    await expect(ask(handler, { operation: "readStatus", claim: CLAIM })).resolves.toMatchObject({
      ok: false,
      code: "refused",
      detail: "this agent has no dream status to read",
    });
  });

  it("registers beside the memory and topic routes", async () => {
    const { ipc, handlers } = createFakeIpc();

    registerMemoryTopicWiring(ipc, { invoke: async () => answered({}) }, BINDINGS, LEDGER);

    expect(handlers.has(DREAM_RUN_CHANNEL)).toBe(true);
  });

  it("answers a dream read through the shared composition", async () => {
    const { ipc, handlers } = createFakeIpc();
    const command = {
      invoke: async (call: CommandCall): Promise<CommandReply> =>
        call.capability === DREAM_CAPABILITIES.status
          ? answered({ success: true, status: STATUS })
          : answered({}),
    };

    registerMemoryTopicWiring(ipc, command, BINDINGS, LEDGER);

    const handler = handlers.get(DREAM_RUN_CHANNEL);

    await expect(
      ask(handler as (event: unknown, request?: unknown) => unknown, {
        operation: "readStatus",
        claim: CLAIM,
      }),
    ).resolves.toEqual({ ok: true, operation: "readStatus", reading: STATUS });
  });
});

describe("dream wiring's two multi-round-trip writes", () => {
  it("starts a run with the engine's own budget and reads the state back", async () => {
    const { calls, handler } = harnessOf((call) => {
      switch (call.capability) {
        case DREAM_CAPABILITIES.run:
          return answered({ success: true, started: true, runId: "run-2" });
        case DREAM_CAPABILITIES.status:
          return answered({ success: true, status: STATUS });
        default:
          return answered({ success: true, notes: [NOTE] });
      }
    });

    const reply = await ask(handler, { operation: "runNow", budgetTokens: null, claim: CLAIM });

    expect(calls.map((call) => call.capability)).toEqual([
      DREAM_CAPABILITIES.run,
      DREAM_CAPABILITIES.status,
      DREAM_CAPABILITIES.notes,
    ]);
    // No override is sent at all: the engine's own per-run budget is the answer.
    expect(calls[0]?.body).toEqual({});
    expect(reply).toEqual({
      ok: true,
      operation: "runNow",
      receipt: {
        started: true,
        runId: "run-2",
        status: STATUS,
        notes: [NOTE],
        readBackFailures: [],
      },
    });
  });

  it("sends a typed budget as the run's override", async () => {
    const { calls, handler } = harnessOf((call) =>
      call.capability === DREAM_CAPABILITIES.run
        ? answered({ success: true, started: true, runId: "run-2" })
        : answered({ success: true, status: STATUS, notes: [] }),
    );

    await ask(handler, { operation: "runNow", budgetTokens: 40_000, claim: CLAIM });

    expect(calls[0]).toMatchObject({
      capability: DREAM_CAPABILITIES.run,
      body: { budget_tokens: 40_000 },
    });
  });

  it("refuses a declined run with the engine's sentence and reads nothing back", async () => {
    const { calls, handler } = harnessOf(() =>
      answered({ success: true, started: false, reason: "a dream run already holds the lock" }),
    );

    const reply = await ask(handler, { operation: "runNow", budgetTokens: null, claim: CLAIM });

    expect(reply).toMatchObject({
      ok: false,
      code: "refused",
      engineText: "a dream run already holds the lock",
    });
    // Nothing started, so nothing changed: the follow-up reads would be reading
    // the state a declined run never touched.
    expect(calls).toHaveLength(1);
    expect(calls[0]?.capability).toBe(DREAM_CAPABILITIES.run);
  });

  it("refuses a budget the data plane would refuse before sending anything", async () => {
    for (const budgetTokens of [0, -1, 1.5, DREAM_RUN_BUDGET_MAX_TOKENS + 1]) {
      const { calls, handler } = harnessOf(() => answered({ success: true }));

      await expect(
        ask(handler, { operation: "runNow", budgetTokens, claim: CLAIM }),
      ).resolves.toMatchObject({ ok: false, code: "invalid-request" });
      expect(calls).toEqual([]);
    }
  });

  it("reports a started run whose read-back failed as started, not as failed", async () => {
    const { handler } = harnessOf((call) => {
      switch (call.capability) {
        case DREAM_CAPABILITIES.run:
          return answered({ success: true, started: true, runId: null });
        case DREAM_CAPABILITIES.status:
          return { ok: false, code: "TIMEOUT", detail: "the engine did not answer in time" };
        default:
          return answered({ success: true, notes: [NOTE] });
      }
    });

    const reply = await ask(handler, { operation: "runNow", budgetTokens: null, claim: CLAIM });

    expect(reply).toEqual({
      ok: true,
      operation: "runNow",
      receipt: {
        started: true,
        runId: null,
        status: null,
        notes: [NOTE],
        readBackFailures: [
          {
            kind: "transport",
            message: "the run started, but its status could not be read back",
            engineText: null,
          },
        ],
      },
    });
  });

  it("clears the queue and answers the count only after the queue reads back empty", async () => {
    const { calls, handler } = harnessOf((call) =>
      call.capability === DREAM_CAPABILITIES.clearNotes
        ? answered({ success: true, cleared: 2 })
        : answered({ success: true, notes: [] }),
    );

    const reply = await ask(handler, { operation: "clearNotes", claim: CLAIM });

    expect(calls.map((call) => call.capability)).toEqual([
      DREAM_CAPABILITIES.clearNotes,
      DREAM_CAPABILITIES.notes,
    ]);
    expect(reply).toEqual({ ok: true, operation: "clearNotes", receipt: { cleared: 2 } });
  });

  it("refuses a clear the engine declined without reading the queue", async () => {
    const { calls, handler } = harnessOf(() =>
      answered({ success: false, error: "the queue is read-only for this agent" }),
    );

    const reply = await ask(handler, { operation: "clearNotes", claim: CLAIM });

    expect(reply).toMatchObject({
      ok: false,
      code: "refused",
      engineText: "the queue is read-only for this agent",
    });
    expect(calls).toHaveLength(1);
  });

  it("keeps a clear a failure when the queue still lists notes or cannot be read", async () => {
    const stillListed = harnessOf((call) =>
      call.capability === DREAM_CAPABILITIES.clearNotes
        ? answered({ success: true, cleared: 1 })
        : answered({ success: true, notes: [NOTE] }),
    );

    await expect(
      ask(stillListed.handler, { operation: "clearNotes", claim: CLAIM }),
    ).resolves.toMatchObject({ ok: false, code: "engine-failed" });

    const readFailed = harnessOf((call) =>
      call.capability === DREAM_CAPABILITIES.clearNotes
        ? answered({ success: true, cleared: 1 })
        : { ok: false, code: "NOT_CONNECTED", detail: "there is no live link" },
    );

    await expect(
      ask(readFailed.handler, { operation: "clearNotes", claim: CLAIM }),
    ).resolves.toMatchObject({
      ok: false,
      code: "disconnected",
      detail: "the notes may have been cleared, but the queue could not be read back",
    });
  });
});
