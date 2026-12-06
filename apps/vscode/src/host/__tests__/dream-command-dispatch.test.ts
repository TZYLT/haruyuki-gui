/**
 * The panel's dream commands in the extension host.
 *
 * These cases pin what this dispatcher decides on its own:
 *
 * - the paths it carries: the seven wired words, and never the settings word the
 *   tree still bars;
 * - the calls it composes: the dream page's capability names, the panel's pair as
 *   the runtime scope, and the live home read at run time;
 * - the order of a write: the settings read, the write, then the read that is the
 *   receipt; and for a note, the queue read before and after the append;
 * - the reply it answers with: a receipt the input area draws, a refusal that
 *   proves nothing ran and carries the engine's sentence, and a lost answer that
 *   is neither.
 *
 * The payloads are synthetic, shaped like the recorded engine replies; no engine
 * is started and no editor is launched.
 */

import { describe, expect, it } from "vitest";

import { DREAM_CAPABILITIES, type CommandCall, type CommandReply } from "@haruyuki/core";

import type { PanelCommandScope } from "../../shared/panel-command-messages.js";
import type { AgentCommandSource } from "../agent-command-owner.js";
import {
  DREAM_COMMAND_ACTION_PATHS,
  DREAM_COMMAND_PATHS,
  createDreamCommandDispatch,
  readDreamCommandArguments,
} from "../dream-command-dispatch.js";

const HOME = "dh-0123456789abcdef";
const GENERATION = 3;

const SCOPE: PanelCommandScope = {
  agentId: "agent-ada",
  conversationId: "conv-1",
  origin: { homeId: HOME, connectionGeneration: String(GENERATION) },
};

const SCOPE_TEXT = `${SCOPE.agentId}/${SCOPE.conversationId}`;

/** One connected engine. */
const CONNECTED = { home: HOME, generation: GENERATION, phase: "connected" } as const;

/** One status payload. */
const STATUS = {
  enabled: true,
  running: null,
  nextEligibleAt: null,
  lastRun: null,
} as const;

/** One settings payload. */
const SETTINGS = { enabled: false, maxPerRun: 50_000, tiers: { tidy: true } } as const;

/** One queued note payload. */
const NOTE = {
  id: "note-1",
  text: "buy milk",
  author: "user",
  createdAt: 1_000,
  lastOutcome: null,
} as const;

/** A successful dream answer carrying an envelope. */
function envelope(record: Record<string, unknown>): CommandReply {
  return {
    ok: true,
    completion: "answered",
    data: { success: true, error: null, ...record },
  };
}

/**
 * A successful dream answer as the command layer forwards it.
 *
 * The transport removes the correlation id, the type and the verdict, so the
 * payload of a real answer carries the operation's members and no `success`.
 */
function forwarded(record: Record<string, unknown>): CommandReply {
  return { ok: true, completion: "answered", data: record };
}

/** A declined dream answer: the engine understood the request and said no. */
function declined(error: string): CommandReply {
  return { ok: true, completion: "answered", data: { success: false, error } };
}

/** One recorded call. */
interface Sent {
  readonly home: string;
  readonly call: CommandCall;
}

/**
 * Build a dispatcher over a fake source with the answers in call order.
 *
 * @param answers the replies the child sends, one per call
 * @param connection the connection the source reports
 * @returns the dispatcher and the recorded calls
 */
function dispatchOf(
  answers: readonly CommandReply[],
  connection: {
    readonly home: string;
    readonly generation: number;
    readonly phase: string;
  } = CONNECTED,
): { readonly dispatch: ReturnType<typeof createDreamCommandDispatch>; readonly sent: Sent[] } {
  const sent: Sent[] = [];
  const source: AgentCommandSource = {
    connection: () => connection,
    invoke: (home, call) => {
      sent.push({ home, call });

      const answer = answers[sent.length - 1];

      return answer === undefined
        ? Promise.reject(new Error("the dispatcher sent an unexpected request"))
        : Promise.resolve(answer);
    },
  };

  return { dispatch: createDreamCommandDispatch({ source }), sent };
}

/** Read the receipt text out of a completed reply. */
function outputOf(reply: CommandReply): string {
  if (!reply.ok || reply.completion !== "answered") {
    throw new Error("expected an answered reply");
  }

  const data = reply.data as { readonly output?: unknown };

  if (typeof data.output !== "string") throw new Error("the reply carried no output");

  return data.output;
}

describe("createDreamCommandDispatch", () => {
  it("carries the seven wired paths and nothing the tree bars", () => {
    const { dispatch } = dispatchOf([]);

    for (const path of Object.values(DREAM_COMMAND_PATHS)) {
      expect(dispatch.handles(path), path).toBe(true);
    }

    for (const path of ["dream", "dream config", "dream notes clear", "dream status"]) {
      const carried = DREAM_COMMAND_ACTION_PATHS.includes(path);

      expect(carried, path).toBe(path === "dream status");
    }

    expect(dispatch.handles("dream config")).toBe(false);
  });

  it("sends the status capability and prints what the engine reported", async () => {
    const { dispatch, sent } = dispatchOf([envelope({ status: STATUS })]);

    const reply = await dispatch.run(SCOPE, DREAM_COMMAND_PATHS.status, "");

    expect(sent[0]?.call.capability).toBe(DREAM_CAPABILITIES.status);
    expect(sent[0]?.call.runtime).toEqual({
      agent_id: SCOPE.agentId,
      conversation_id: SCOPE.conversationId,
    });
    expect(sent[0]?.home).toBe(HOME);
    expect(outputOf(reply)).toContain(`dream status for ${SCOPE_TEXT}`);
    expect(outputOf(reply)).toContain("enabled: on");
  });

  it("prints the status the command layer forwards, which carries no verdict", async () => {
    // Red when: the envelope reader requires a boolean `success` member. The
    // command layer forwards only the payload of a successful correlated reply,
    // so a real /dream status answer carries `status` and no `success`, and
    // requiring the member turned every real answer into an unknown outcome.
    const { dispatch } = dispatchOf([forwarded({ status: STATUS })]);

    const reply = await dispatch.run(SCOPE, DREAM_COMMAND_PATHS.status, "");

    expect(outputOf(reply)).toContain(`dream status for ${SCOPE_TEXT}`);
    expect(outputOf(reply)).toContain("enabled: on");
  });

  it("does not read an empty answer as a completed status or notes read", async () => {
    // The removed verdict is not evidence of anything: with no payload member the
    // answer proves nothing, so it stays an answer the host could not read.
    const { dispatch } = dispatchOf([forwarded({}), forwarded({})]);

    await expect(dispatch.run(SCOPE, DREAM_COMMAND_PATHS.status, "")).resolves.toMatchObject({
      ok: false,
      code: "TIMEOUT",
    });
    await expect(dispatch.run(SCOPE, DREAM_COMMAND_PATHS.notes, "")).resolves.toMatchObject({
      ok: false,
      code: "TIMEOUT",
    });
  });

  it("treats an answer that states an error as a refusal even without the flag", async () => {
    const { dispatch } = dispatchOf([forwarded({ error: "dream is disabled for this agent" })]);

    await expect(dispatch.run(SCOPE, DREAM_COMMAND_PATHS.status, "")).resolves.toMatchObject({
      ok: false,
      code: "REJECTED",
      detail: "dream is disabled for this agent",
    });
  });

  it("reports an explicit no-port answer as the engine's sentence, not as unreadable", async () => {
    // `status: null` is the capability's own "this scope has no dream port", which
    // is a different fact from a reply that carries no `status` member at all.
    const { dispatch } = dispatchOf([forwarded({ status: null })]);

    await expect(dispatch.run(SCOPE, DREAM_COMMAND_PATHS.status, "")).resolves.toMatchObject({
      ok: false,
      code: "REJECTED",
      detail: "the engine reports no dream status for this agent",
    });
  });

  it("reads the settings, writes the switch, then reads them back", async () => {
    const { dispatch, sent } = dispatchOf([
      envelope({ settings: SETTINGS }),
      envelope({ settings: SETTINGS }),
      envelope({ settings: { ...SETTINGS, enabled: true } }),
    ]);

    const reply = await dispatch.run(SCOPE, DREAM_COMMAND_PATHS.on, "");

    expect(sent.map((entry) => String(entry.call.capability))).toEqual([
      DREAM_CAPABILITIES.settings,
      DREAM_CAPABILITIES.setSettings,
      DREAM_CAPABILITIES.settings,
    ]);
    expect(sent[1]?.call.body).toMatchObject({
      settings: { enabled: true, maxPerRun: SETTINGS.maxPerRun, tiers: SETTINGS.tiers },
      scope: "agent",
    });
    expect(outputOf(reply)).toContain("settings after the write: enabled: on");
    expect(outputOf(reply)).toContain("does not create the dream schedule task");
  });

  it("states an unconfirmed switch instead of claiming it landed", async () => {
    const { dispatch } = dispatchOf([
      envelope({ settings: SETTINGS }),
      envelope({ settings: SETTINGS }),
      envelope({ settings: SETTINGS }),
    ]);

    const reply = await dispatch.run(SCOPE, DREAM_COMMAND_PATHS.on, "");

    expect(outputOf(reply)).toContain("do not carry the switch that was written");
  });

  it("starts one run with the reader's budget and prints the launch receipt", async () => {
    const { dispatch, sent } = dispatchOf([
      envelope({ started: true, runId: "run-2" }),
      envelope({ status: STATUS, notes: [] }),
      envelope({ notes: [NOTE] }),
    ]);

    const reply = await dispatch.run(SCOPE, DREAM_COMMAND_PATHS.run, "--budget 50000");

    expect(sent[0]?.call.capability).toBe(DREAM_CAPABILITIES.run);
    expect(sent[0]?.call.body).toEqual({ budget_tokens: 50_000 });
    expect(outputOf(reply)).toContain("started (run id run-2)");
    expect(outputOf(reply)).toContain("budget: a one-run override of 50000 tokens");
    expect(outputOf(reply)).toContain("notes after the run: 1 queued");
  });

  it("keeps the reader's line and the engine's sentence when a run is declined", async () => {
    const { dispatch } = dispatchOf([envelope({ started: false, reason: "Dream is off." })]);

    const reply = await dispatch.run(SCOPE, DREAM_COMMAND_PATHS.run, "");

    expect(reply).toEqual({
      ok: false,
      code: "REJECTED",
      detail: "Dream is off.",
    });
  });

  it("refuses a budget the data surface refuses, before naming a capability", async () => {
    const { dispatch, sent } = dispatchOf([]);

    const reply = await dispatch.run(SCOPE, DREAM_COMMAND_PATHS.run, "--budget 0");

    expect(reply.ok).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it("lists the queue and clears it once the read confirms an empty queue", async () => {
    const { dispatch, sent } = dispatchOf([
      envelope({ notes: [NOTE] }),
      envelope({ cleared: 1 }),
      envelope({ notes: [] }),
    ]);

    const listed = await dispatch.run(SCOPE, DREAM_COMMAND_PATHS.notes, "");

    expect(outputOf(listed)).toContain("- note-1");
    expect(outputOf(listed)).toContain("buy milk");

    const cleared = await dispatch.run(SCOPE, DREAM_COMMAND_PATHS.notes, "clear");

    expect(sent.map((entry) => String(entry.call.capability))).toEqual([
      DREAM_CAPABILITIES.notes,
      DREAM_CAPABILITIES.clearNotes,
      DREAM_CAPABILITIES.notes,
    ]);
    expect(outputOf(cleared)).toContain("the engine cleared 1 note(s)");
  });

  it("queues a note only after the queue says it has room", async () => {
    const { dispatch, sent } = dispatchOf([
      envelope({ notes: [] }),
      envelope({ note: NOTE }),
      envelope({ notes: [NOTE] }),
    ]);

    const reply = await dispatch.run(SCOPE, DREAM_COMMAND_PATHS.note, "buy milk");

    expect(sent.map((entry) => String(entry.call.capability))).toEqual([
      DREAM_CAPABILITIES.notes,
      DREAM_CAPABILITIES.appendNote,
      DREAM_CAPABILITIES.notes,
    ]);
    expect(sent[1]?.call.body).toEqual({ text: "buy milk" });
    expect(outputOf(reply)).toContain("queued note-1");
  });

  it("refuses a note when the queue is full, without appending", async () => {
    const full = Array.from({ length: 50 }, (_value, index) => ({
      ...NOTE,
      id: `note-${String(index)}`,
    }));
    const { dispatch, sent } = dispatchOf([envelope({ notes: full })]);

    const reply = await dispatch.run(SCOPE, DREAM_COMMAND_PATHS.note, "one more");

    expect(reply.ok).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it("removes a note and reports an id the queue no longer held", async () => {
    const { dispatch } = dispatchOf([envelope({ deleted: false }), envelope({ notes: [] })]);

    const reply = await dispatch.run(SCOPE, DREAM_COMMAND_PATHS.noteRemove, "note-1");

    expect(outputOf(reply)).toContain("the queue no longer held note-1");
  });

  it("answers a lost answer as a timeout rather than as a refusal", async () => {
    const source: AgentCommandSource = {
      connection: () => CONNECTED,
      invoke: () => Promise.reject(new Error("the child is gone")),
    };

    const reply = await createDreamCommandDispatch({ source }).run(
      SCOPE,
      DREAM_COMMAND_PATHS.status,
      "",
    );

    expect(reply.ok).toBe(false);
    if (!reply.ok) expect(reply.code).toBe("TIMEOUT");
  });

  it("refuses a switch or run when the engine is not connected", async () => {
    const { dispatch } = dispatchOf([], { home: "", generation: 0, phase: "disconnected" });

    const reply = await dispatch.run(SCOPE, DREAM_COMMAND_PATHS.on, "");

    expect(reply.ok).toBe(false);
    if (!reply.ok) expect(reply.detail).toContain("the engine is not connected");
  });

  it("refuses an answer after the connection moved", async () => {
    const { dispatch } = dispatchOf([envelope({ status: STATUS })], {
      home: HOME,
      generation: GENERATION + 1,
      phase: "connected",
    });

    const reply = await dispatch.run(SCOPE, DREAM_COMMAND_PATHS.status, "");

    expect(reply.ok).toBe(false);
    if (!reply.ok) expect(reply.detail).toContain("the connection moved");
  });

  it("reads the words in the catalogue's windows", () => {
    expect(readDreamCommandArguments(DREAM_COMMAND_PATHS.run, "--budget=75000")).toEqual({
      ok: true,
      plan: { kind: "run", budgetTokens: 75_000 },
    });
    expect(readDreamCommandArguments(DREAM_COMMAND_PATHS.note, "remove note-1")).toEqual({
      ok: true,
      plan: { kind: "note-remove", id: "note-1" },
    });
    expect(readDreamCommandArguments(DREAM_COMMAND_PATHS.off, " now")).toEqual({
      ok: false,
      reason: "usage: /dream off",
    });
  });
});
