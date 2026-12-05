/**
 * The main process's dream route.
 *
 * The facts pinned here are the channel it answers on, the verified scope it
 * builds (never the page's), the eight operations' payloads, the run and clear
 * receipts it forwards, the refusal sentence the engine wrote, the classified
 * timeout and lost-link arms, the payloads it refuses before sending, the claim
 * states (missing, mismatched, moved), the unreadable answer and the port that
 * throws. Every dependency is a fake, so no Electron, command layer or engine is
 * involved.
 */

import { describe, expect, it } from "vitest";

import {
  DREAM_RUN_CHANNEL,
  DREAM_RUN_FAILURE_CODES,
  type DreamRunClaim,
} from "../../../shared/channels/dream.js";
import {
  DREAM_IPC_CHANNEL,
  DREAM_IPC_OPERATIONS,
  createDreamRoute,
  readDreamIpcRequest,
  registerDreamIpc,
  type DreamActionOutcome,
  type DreamActionPorts,
} from "../dream-ipc.js";

/** The verified pair every claim in these tests resolves to. */
const BINDING = { agentId: "agent-a", conversationId: "conv-a" } as const;

/** Another pair, for the moved-claim test. */
const OTHER_BINDING = { agentId: "agent-b", conversationId: "conv-b" } as const;

/** The claim a pane presents; its token is opaque to the route. */
const CLAIM: DreamRunClaim = { token: "token-a", agentId: "agent-a", conversationId: "conv-a" };

/** One status reading, as the data plane forwards it. */
const STATUS = { enabled: true, running: null, nextEligibleAt: null, lastRun: null };

/** One resolved settings reading. */
const SETTINGS = { enabled: true, maxPerRun: 100_000, tiers: { tidy: true } };

/** One queued note. */
const NOTE = { id: "note-1", text: "remember", author: "user", createdAt: 1, lastOutcome: null };

/** The settings write the page states. */
const PATCH = { enabled: false, maxPerRun: 50_000, tiers: { tidy: true, think: false } };

/** One started run's receipt, as the data plane answers it. */
const RUN_RECEIPT = {
  started: true,
  runId: "run-2",
  status: STATUS,
  notes: [NOTE],
  readBackFailures: [],
};

/** A fake `ipcMain` holding one handler per channel, so registration is observable. */
function createFakeIpc() {
  const handlers = new Map<string, (event: unknown, request?: unknown) => unknown>();

  const ipc = {
    handle(channel: string, listener: (event: unknown, request?: unknown) => unknown): void {
      handlers.set(channel, listener);
    },
    removeHandler(channel: string): void {
      handlers.delete(channel);
    },
  };

  return { ipc, handlers };
}

/**
 * A claim registry answering each resolve from a queue, then repeating the last.
 *
 * The route resolves twice: once to verify, once after the operation settles.
 * A queue is what lets one test prove the second answer is the one that drops the
 * reply.
 *
 * @param answers the pairs to answer with, in order
 * @returns the registry
 */
function createBindings(
  ...answers: Array<{ readonly agentId: string; readonly conversationId: string } | null>
) {
  let index = 0;

  return {
    resolve: () => answers[Math.min(index++, answers.length - 1)] ?? null,
  };
}

/** The sender identity and document generation; one window in one document. */
const LEDGER = { keyOf: () => "sender-a", generationOf: () => 0 };

/** The eight fake ports and the calls each received. */
function createPorts(overrides: Partial<DreamActionPorts> = {}): {
  ports: DreamActionPorts;
  calls: Array<{ operation: string; args: unknown[] }>;
} {
  const calls: Array<{ operation: string; args: unknown[] }> = [];

  /**
   * Record one call and answer the fixed outcome.
   *
   * @param operation the operation name
   * @param outcome what the port answers
   * @returns the fake port function
   */
  function record(operation: string, outcome: DreamActionOutcome | Error) {
    return async (...args: unknown[]): Promise<DreamActionOutcome> => {
      calls.push({ operation, args });

      if (outcome instanceof Error) throw outcome;

      return outcome;
    };
  }

  const ports: DreamActionPorts = {
    readStatus: overrides.readStatus ?? record("readStatus", { ok: true, value: STATUS }),
    readSettings: overrides.readSettings ?? record("readSettings", { ok: true, value: SETTINGS }),
    writeSettings:
      overrides.writeSettings ?? record("writeSettings", { ok: true, value: SETTINGS }),
    readNotes: overrides.readNotes ?? record("readNotes", { ok: true, value: [NOTE] }),
    addNote: overrides.addNote ?? record("addNote", { ok: true, value: NOTE }),
    removeNote:
      overrides.removeNote ?? record("removeNote", { ok: true, value: { deleted: false } }),
    runNow: overrides.runNow ?? record("runNow", { ok: true, value: RUN_RECEIPT }),
    clearNotes: overrides.clearNotes ?? record("clearNotes", { ok: true, value: { cleared: 2 } }),
  };

  return { ports, calls };
}

/** Build a route over the fakes. */
function routeOf(ports: DreamActionPorts, bindings = createBindings(BINDING)) {
  return createDreamRoute({ ipc: createFakeIpc().ipc, bindings, ledger: LEDGER, dream: ports });
}

describe("dream route", () => {
  it("pins its channel and operation vocabulary to the shared declaration", () => {
    expect(DREAM_IPC_CHANNEL).toBe(DREAM_RUN_CHANNEL);
    expect(DREAM_RUN_CHANNEL).toBe("bridge:control.dream.run");
    expect(DREAM_IPC_OPERATIONS).toEqual([
      "readStatus",
      "readSettings",
      "writeSettings",
      "readNotes",
      "addNote",
      "removeNote",
      "runNow",
      "clearNotes",
    ]);
  });

  it("registers one channel and removes it on disposal", () => {
    const { ipc, handlers } = createFakeIpc();
    const { ports } = createPorts();
    const dispose = registerDreamIpc({
      ipc,
      bindings: createBindings(BINDING),
      ledger: LEDGER,
      dream: ports,
    });

    expect([...handlers.keys()]).toEqual([DREAM_IPC_CHANNEL]);

    dispose();
    expect(handlers.size).toBe(0);

    dispose();
    expect(handlers.size).toBe(0);
  });

  it("reads the status with the verified pair, never the page's", async () => {
    const { ports, calls } = createPorts();
    const route = routeOf(ports);

    const reply = await route({ sender: {} }, { operation: "readStatus", claim: CLAIM });

    expect(calls).toEqual([{ operation: "readStatus", args: [BINDING] }]);
    expect(reply).toEqual({ ok: true, operation: "readStatus", reading: STATUS });
  });

  it("reads the settings and the queue through the same route", async () => {
    const { ports, calls } = createPorts();
    const route = routeOf(ports);

    await expect(
      route({ sender: {} }, { operation: "readSettings", claim: CLAIM }),
    ).resolves.toEqual({ ok: true, operation: "readSettings", reading: SETTINGS });
    await expect(route({ sender: {} }, { operation: "readNotes", claim: CLAIM })).resolves.toEqual({
      ok: true,
      operation: "readNotes",
      reading: [NOTE],
    });

    expect(calls.map((call) => call.operation)).toEqual(["readSettings", "readNotes"]);
  });

  it("writes the page's settings patch and forwards the resolved snapshot", async () => {
    const { ports, calls } = createPorts();
    const route = routeOf(ports);

    const reply = await route(
      { sender: {} },
      { operation: "writeSettings", patch: PATCH, claim: CLAIM },
    );

    expect(calls).toEqual([{ operation: "writeSettings", args: [BINDING, PATCH] }]);
    expect(reply).toEqual({ ok: true, operation: "writeSettings", reading: SETTINGS });
  });

  it("adds a note with the known queue size and passes null when it is absent", async () => {
    const { ports, calls } = createPorts();
    const route = routeOf(ports);

    await route(
      { sender: {} },
      { operation: "addNote", text: "remember", queuedNotes: 3, claim: CLAIM },
    );
    await route({ sender: {} }, { operation: "addNote", text: "remember", claim: CLAIM });

    expect(calls).toEqual([
      { operation: "addNote", args: [BINDING, "remember", 3] },
      { operation: "addNote", args: [BINDING, "remember", null] },
    ]);
  });

  it("removes a note and forwards the deletion receipt, including false", async () => {
    const { ports, calls } = createPorts();
    const route = routeOf(ports);

    const reply = await route(
      { sender: {} },
      { operation: "removeNote", noteId: "note-1", claim: CLAIM },
    );

    expect(calls).toEqual([{ operation: "removeNote", args: [BINDING, "note-1"] }]);
    expect(reply).toEqual({ ok: true, operation: "removeNote", receipt: { deleted: false } });
  });

  it("starts a run with the budget it was given and forwards the receipt", async () => {
    const { ports, calls } = createPorts();
    const route = routeOf(ports);

    const reply = await route(
      { sender: {} },
      { operation: "runNow", budgetTokens: 40_000, claim: CLAIM },
    );

    expect(calls).toEqual([{ operation: "runNow", args: [BINDING, 40_000] }]);
    expect(reply).toEqual({ ok: true, operation: "runNow", receipt: RUN_RECEIPT });

    // A null budget is a member the port receives, not an absent one: the
    // composition needs it to know the run asked for the engine's own cap.
    await route({ sender: {} }, { operation: "runNow", budgetTokens: null, claim: CLAIM });

    expect(calls[1]).toEqual({ operation: "runNow", args: [BINDING, null] });
  });

  it("forwards a started run's read-back failure beside its receipt", async () => {
    const readBackFailures = [
      {
        kind: "transport" as const,
        message: "The run started, but its status could not be read back.",
        engineText: null,
      },
    ];
    const value = { ...RUN_RECEIPT, status: null, readBackFailures };
    const { ports } = createPorts({ runNow: async () => ({ ok: true, value }) });

    await expect(
      routeOf(ports)({ sender: {} }, { operation: "runNow", budgetTokens: null, claim: CLAIM }),
    ).resolves.toEqual({
      ok: true,
      operation: "runNow",
      receipt: value,
    });
  });

  it("clears the queue and forwards the count it removed", async () => {
    const { ports, calls } = createPorts();
    const route = routeOf(ports);

    const reply = await route({ sender: {} }, { operation: "clearNotes", claim: CLAIM });

    expect(calls).toEqual([{ operation: "clearNotes", args: [BINDING] }]);
    expect(reply).toEqual({ ok: true, operation: "clearNotes", receipt: { cleared: 2 } });
  });

  it("refuses a run or clear receipt that is not the operation's own shape", async () => {
    for (const value of [
      null,
      { started: false, reason: "declined" },
      { ...RUN_RECEIPT, runId: 7 },
      { ...RUN_RECEIPT, readBackFailures: [{ kind: "unknown", message: "x", engineText: null }] },
      { ...RUN_RECEIPT, notes: "none" },
    ]) {
      const { ports } = createPorts({ runNow: async () => ({ ok: true, value }) });

      await expect(
        routeOf(ports)({ sender: {} }, { operation: "runNow", budgetTokens: null, claim: CLAIM }),
      ).resolves.toMatchObject({ ok: false, code: "unreadable-answer" });
    }

    for (const value of [null, { cleared: -1 }, { cleared: 1.5 }, { count: 2 }]) {
      const { ports } = createPorts({ clearNotes: async () => ({ ok: true, value }) });

      await expect(
        routeOf(ports)({ sender: {} }, { operation: "clearNotes", claim: CLAIM }),
      ).resolves.toMatchObject({ ok: false, code: "unreadable-answer" });
    }
  });

  it("drops a late run answer as stale", async () => {
    const { ports, calls } = createPorts();
    const route = routeOf(ports, createBindings(BINDING, OTHER_BINDING));

    const reply = await route(
      { sender: {} },
      { operation: "runNow", budgetTokens: 40_000, claim: CLAIM },
    );

    expect(calls).toEqual([{ operation: "runNow", args: [BINDING, 40_000] }]);
    expect(reply).toMatchObject({ ok: false, code: "stale" });
  });

  it("passes the engine's refusal and its sentence through untouched", async () => {
    const failure = {
      ok: false as const,
      failure: {
        code: "refused" as const,
        message: "the engine declined the dream request",
        engineText: "dream is disabled for this agent",
      },
    };
    const { ports } = createPorts({
      writeSettings: async () => failure,
    });
    const route = routeOf(ports);

    await expect(
      route({ sender: {} }, { operation: "writeSettings", patch: PATCH, claim: CLAIM }),
    ).resolves.toEqual({
      ok: false,
      code: "refused",
      detail: failure.failure.message,
      engineText: "dream is disabled for this agent",
    });
  });

  it("classifies a timeout and a dropped link as their own codes", async () => {
    const { ports: timeoutPorts } = createPorts({
      readStatus: async () => ({
        ok: false,
        failure: {
          code: "TIMEOUT",
          message: "the engine did not answer in time",
          engineText: null,
        },
      }),
    });
    const { ports: linkPorts } = createPorts({
      readNotes: async () => ({
        ok: false,
        failure: { code: "NOT_CONNECTED", message: "there is no live link", engineText: null },
      }),
    });

    await expect(
      routeOf(timeoutPorts)({ sender: {} }, { operation: "readStatus", claim: CLAIM }),
    ).resolves.toMatchObject({ ok: false, code: "timeout" });
    await expect(
      routeOf(linkPorts)({ sender: {} }, { operation: "readNotes", claim: CLAIM }),
    ).resolves.toMatchObject({ ok: false, code: "disconnected" });
  });

  it("refuses a malformed payload before it claims anything or sends", async () => {
    const { ports, calls } = createPorts();
    const route = routeOf(ports);
    const badPayloads = [
      undefined,
      {},
      { operation: "runNow", claim: CLAIM },
      { operation: "runNow", claim: CLAIM, budgetTokens: 0 },
      { operation: "runNow", claim: CLAIM, budgetTokens: -1 },
      { operation: "runNow", claim: CLAIM, budgetTokens: 1.5 },
      { operation: "runNow", claim: CLAIM, budgetTokens: "40000" },
      { operation: "readStatus" },
      { operation: "readStatus", claim: { ...CLAIM, token: "" } },
      { operation: "writeSettings", claim: CLAIM, patch: { ...PATCH, maxPerRun: 0 } },
      { operation: "writeSettings", claim: CLAIM, patch: { ...PATCH, permissionMode: "standard" } },
      { operation: "addNote", claim: CLAIM, text: "hi", queuedNotes: -1 },
      { operation: "removeNote", claim: CLAIM, noteId: "" },
    ];

    for (const payload of badPayloads) {
      await expect(route({ sender: {} }, payload)).resolves.toMatchObject({
        ok: false,
        code: "invalid-request",
      });
    }

    expect(calls).toEqual([]);
  });

  it("refuses an unclaimed or mismatched request without sending", async () => {
    const { ports, calls } = createPorts();
    const unclaimed = routeOf(ports, createBindings(null));
    const mismatched = routeOf(
      ports,
      createBindings({ agentId: "agent-b", conversationId: "conv-b" }),
    );

    await expect(
      unclaimed({ sender: {} }, { operation: "readStatus", claim: CLAIM }),
    ).resolves.toMatchObject({ ok: false, code: "not-claimed" });
    await expect(
      mismatched({ sender: {} }, { operation: "readStatus", claim: CLAIM }),
    ).resolves.toMatchObject({ ok: false, code: "claim-mismatch" });
    expect(calls).toEqual([]);
  });

  it("drops a late answer as stale instead of handing it to the current pane", async () => {
    const { ports, calls } = createPorts();
    const route = routeOf(ports, createBindings(BINDING, OTHER_BINDING));

    const reply = await route({ sender: {} }, { operation: "readStatus", claim: CLAIM });

    expect(calls).toHaveLength(1);
    expect(reply).toMatchObject({ ok: false, code: "stale" });
  });

  it("classifies a throwing port and an unreadable answer without inventing a reading", async () => {
    const { ports: throwing } = createPorts({
      readStatus: async () => {
        throw new Error("the action went away");
      },
    });
    const { ports: nullReading } = createPorts({
      readSettings: async () => ({ ok: true, value: null }),
    });
    const { ports: badReceipt } = createPorts({
      removeNote: async () => ({ ok: true, value: { removed: true } }),
    });

    await expect(
      routeOf(throwing)({ sender: {} }, { operation: "readStatus", claim: CLAIM }),
    ).resolves.toMatchObject({ ok: false, code: "transport-failed" });
    await expect(
      routeOf(nullReading)({ sender: {} }, { operation: "readSettings", claim: CLAIM }),
    ).resolves.toMatchObject({ ok: false, code: "unreadable-answer" });
    await expect(
      routeOf(badReceipt)(
        { sender: {} },
        { operation: "removeNote", noteId: "note-1", claim: CLAIM },
      ),
    ).resolves.toMatchObject({ ok: false, code: "unreadable-answer" });
  });

  it("answers only the shared failure codes", async () => {
    const { ports } = createPorts({
      readStatus: async () => ({
        ok: false,
        failure: { code: "some-unclassified-code", message: "unexpected", engineText: null },
      }),
    });

    const reply = await routeOf(ports)({ sender: {} }, { operation: "readStatus", claim: CLAIM });

    expect(reply.ok).toBe(false);
    expect(DREAM_RUN_FAILURE_CODES).toContain((reply as { code: string }).code);
  });

  it("decodes the eight requests and nothing else", () => {
    expect(readDreamIpcRequest({ operation: "readStatus", claim: CLAIM })).not.toBeNull();
    expect(
      readDreamIpcRequest({ operation: "writeSettings", patch: PATCH, claim: CLAIM }),
    ).not.toBeNull();
    expect(
      readDreamIpcRequest({ operation: "readStatus", claim: CLAIM, extra: true }),
    ).not.toBeNull();
    expect(readDreamIpcRequest({ operation: "clearNotes", claim: CLAIM })).toEqual({
      operation: "clearNotes",
      claim: CLAIM,
    });
    expect(readDreamIpcRequest({ operation: "runNow", budgetTokens: null, claim: CLAIM })).toEqual({
      operation: "runNow",
      budgetTokens: null,
      claim: CLAIM,
    });
    expect(
      readDreamIpcRequest({ operation: "runNow", budgetTokens: 40_000, claim: CLAIM }),
    ).toEqual({ operation: "runNow", budgetTokens: 40_000, claim: CLAIM });
    // A run payload that never stated a budget is not "the engine's budget": it
    // forgot the member, and the route refuses it rather than guessing.
    expect(readDreamIpcRequest({ operation: "runNow", claim: CLAIM })).toBeNull();
    expect(readDreamIpcRequest({ operation: "runAway", claim: CLAIM })).toBeNull();
  });

  it("never lets the page name its own scope", async () => {
    const { ports, calls } = createPorts();

    await routeOf(ports)(
      { sender: {} },
      {
        operation: "readStatus",
        claim: CLAIM,
        agentId: "agent-b",
        conversationId: "conv-b",
      },
    );

    expect(calls).toEqual([{ operation: "readStatus", args: [BINDING] }]);
  });
});
