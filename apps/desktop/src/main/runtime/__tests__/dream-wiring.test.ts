/**
 * The desktop's dream composition.
 *
 * The facts pinned here are the six capability names it issues (taken from the
 * shared table, not spelled here), the body each operation sends, the runtime
 * scope built from the verified claim, the agent layer a settings write lands in,
 * the successful payloads it forwards, the engine's refusal sentence, the
 * command layer's timeout, the local refusals before a byte is sent, the
 * unreadable envelope, and the registration beside the memory and topic routes.
 * The command invoker is a fake, so no lifecycle, engine or Electron is involved.
 */

import { describe, expect, it } from "vitest";

import {
  DREAM_CAPABILITIES,
  DREAM_QUEUE_FULL_SENTENCE,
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
    const { handler } = harnessOf(() => answered({ status: STATUS }));

    await expect(ask(handler, { operation: "readStatus", claim: CLAIM })).resolves.toMatchObject({
      ok: false,
      code: "unreadable-answer",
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
