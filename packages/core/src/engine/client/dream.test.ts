/**
 * The dream surface: status decoding, refusal semantics, note rules, the
 * follow-up read and the budget parameter that has no wire field yet.
 *
 * The transport here is a recorder, so every case can assert both what the
 * surface answered and exactly which commands it put on the link. Nothing in
 * this file names a wire message: the port is the only place that would, and a
 * later wiring task supplies it.
 */

import { describe, expect, it } from "vitest";

import {
  DREAM_NOTE_MAX_QUEUE,
  DREAM_NOTE_MAX_TEXT_CHARS,
  DREAM_RUN_BUDGET_MAX_TOKENS,
  appendDreamNote,
  decodeDreamNoteAppendReply,
  decodeDreamNoteRemoveReply,
  decodeDreamNotesListReply,
  decodeDreamRunReply,
  decodeDreamSettingsReply,
  decodeDreamStatusReply,
  dreamRuntimeOf,
  readDreamNotes,
  readDreamSettings,
  readDreamStatus,
  removeDreamNote,
  startDreamRun,
  validateDreamRunBudget,
  validateDreamSettingsPatch,
  writeDreamSettings,
} from "./dream.js";
import type {
  DreamCommand,
  DreamFailure,
  DreamNote,
  DreamResult,
  DreamScope,
  DreamSettings,
  DreamSettingsPatch,
  DreamTransport,
} from "./dream.js";

/* ------------------------------------------------------------------------- */
/* Fixtures                                                                  */
/* ------------------------------------------------------------------------- */

const SCOPE: DreamScope = { agentId: "agent-a", conversationId: "conversation-a" };

/** Unwrap a value, so a failing assertion names the reason. */
function valueOf<T>(result: DreamResult<T>): T {
  if (!result.ok) throw new Error(`expected a value: ${result.error.message}`);
  return result.value;
}

/** Unwrap a failure. */
function failureOf<T>(result: DreamResult<T>): DreamFailure {
  if (result.ok) throw new Error("expected a failure, got a value");
  return result.error;
}

/** One command the surface put on the link. */
function sentCommand(sent: readonly DreamCommand[], index = 0): DreamCommand {
  const command = sent[index];
  if (command === undefined) throw new Error(`no command was sent at index ${index}`);
  return command;
}

/**
 * Hand the surface a patch its own type would refuse.
 *
 * The validator is the subject here, so a test has to be able to state a value
 * a well-typed caller could not: that is exactly the input a cast or a stale UI
 * can produce at run time.
 *
 * @param value a patch-shaped value the types reject
 * @returns the same value, typed as a patch
 */
function untypedPatch(value: unknown): DreamSettingsPatch {
  return value as DreamSettingsPatch;
}

/** A link that records what it was asked and answers from a fixed script. */
interface RecordingLink {
  readonly transport: DreamTransport;
  readonly sent: DreamCommand[];
}

/**
 * Build a recording link.
 *
 * @param replies the answers in send order; a missing answer resolves `undefined`
 * @param options `carriesRunBudget` makes the link budget-capable
 * @returns the link plus the commands it received
 */
function recordingLink(
  replies: readonly unknown[],
  options: { readonly carriesRunBudget?: boolean } = {},
): RecordingLink {
  const sent: DreamCommand[] = [];
  let index = 0;
  const transport: DreamTransport = {
    send: async (command) => {
      sent.push(command);
      const reply = replies[index];
      index += 1;
      return reply;
    },
    ...(options.carriesRunBudget === true ? { carriesRunBudget: true } : {}),
  };
  return { transport, sent };
}

/** A running status payload, overridable per field block. */
function statusPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    enabled: true,
    running: {
      runId: "run-1",
      startedAt: 1_700_000_000_000,
      spentTokens: 120,
      budgetTokens: 80_000,
      tier: "think",
    },
    nextEligibleAt: "2026-12-06T02:00:00.000Z",
    lastRun: {
      runId: "run-0",
      status: "succeeded",
      triggerSource: "scheduled",
      startedAt: 1_699_000_000_000,
      endedAt: 1_699_000_600_000,
    },
    ...overrides,
  };
}

/** A successful status reply. */
function statusReply(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { success: true, status: statusPayload(overrides) };
}

/** A resolved settings payload, overridable per field. */
function settingsPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    agent_id: "agent-a",
    enabled: true,
    permissionMode: "acceptEdits",
    idleWindows: [{ start: "22:00", end: "07:00" }],
    silenceMinutes: 30,
    pressureThreshold: 75_000,
    budgetFactor: 0.8,
    maxPerRun: 100_000,
    maxPerDay: null,
    timeLimitMinutes: null,
    tiers: { tidy: true, think: true, task: true, wander: false },
    autoTrigger: true,
    overBudgetApprovals: 1,
    ...overrides,
  };
}

/** A successful settings reply. */
function settingsReply(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { success: true, settings: settingsPayload(overrides) };
}

/** One stored note payload, overridable per field. */
function notePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    id: "note-1a2b3c4d",
    createdAt: 1_700_000_000_000,
    author: "user",
    text: "check the memory index before the next run",
    source: { conversationId: "conversation-a" },
    ...overrides,
  };
}

/** A successful notes-list reply. */
function notesReply(notes: readonly unknown[]): Record<string, unknown> {
  return { success: true, notes };
}

/* ------------------------------------------------------------------------- */
/* Status decoding                                                           */
/* ------------------------------------------------------------------------- */

describe("dream status decoding", () => {
  it("reads every field of a running status", () => {
    const status = valueOf(decodeDreamStatusReply(statusReply()));
    expect(status.enabled).toBe(true);
    expect(status.running).toEqual({
      runId: "run-1",
      startedAt: 1_700_000_000_000,
      spentTokens: 120,
      budgetTokens: 80_000,
      tier: "think",
    });
    expect(status.nextEligibleAt).toBe("2026-12-06T02:00:00.000Z");
    expect(status.lastRun).toEqual({
      runId: "run-0",
      status: "succeeded",
      triggerSource: "scheduled",
      startedAt: 1_699_000_000_000,
      endedAt: 1_699_000_600_000,
    });
  });

  it("keeps an idle status distinct from a failed read", () => {
    const reply = {
      success: true,
      status: {
        enabled: false,
        running: null,
        nextEligibleAt: null,
        lastRun: null,
      },
    };
    const status = valueOf(decodeDreamStatusReply(reply));
    expect(status).toEqual({
      enabled: false,
      running: null,
      nextEligibleAt: null,
      lastRun: null,
    });
  });

  it("reads a status reply the command layer forwarded, which carries no verdict", () => {
    // Red when: the envelope reader requires a boolean `success` member. A shell
    // reaches the engine through the command layer, which forwards only the
    // payload of a successful correlated reply and removes the verdict, so the
    // real answer has `status` in it and no `success` at all.
    const status = valueOf(
      decodeDreamStatusReply({
        status: { enabled: false, running: null, nextEligibleAt: null, lastRun: null },
      }),
    );
    expect(status).toEqual({
      enabled: false,
      running: null,
      nextEligibleAt: null,
      lastRun: null,
    });
  });

  it("reads an empty reply as contract drift, not as a completed status", () => {
    // The removed verdict says a reply arrived, nothing more: with no status block
    // there is no reading, and inventing an idle one would claim the engine said
    // so.
    expect(failureOf(decodeDreamStatusReply({})).reason).toBe("malformed-reply");
  });

  it("treats a reply that states an error as a failure even without the flag", () => {
    // A payload carrying the engine's sentence is not a success just because the
    // transport removed the verdict.
    const failure = failureOf(decodeDreamStatusReply({ error: "disk gone" }));
    expect(failure.reason).toBe("command-failed");
    expect(failure.engineText).toBe("disk gone");
  });

  it("treats a successful reply without a status as contract drift", () => {
    const failure = failureOf(decodeDreamStatusReply({ success: true, status: null }));
    expect(failure.reason).toBe("malformed-reply");
    expect(failure.engineText).toBeNull();
  });

  it("treats an unknown running tier as contract drift", () => {
    const reply = statusReply({
      running: {
        runId: "run-1",
        startedAt: 1,
        spentTokens: 0,
        budgetTokens: 0,
        tier: "daydream",
      },
    });
    expect(failureOf(decodeDreamStatusReply(reply)).reason).toBe("malformed-reply");
  });

  it("reports an engine failure rather than an empty reading", () => {
    const failure = failureOf(decodeDreamStatusReply({ success: false, error: "disk gone" }));
    expect(failure.reason).toBe("command-failed");
    expect(failure.engineText).toBe("disk gone");
  });

  it("sends one status command on the scope's runtime", async () => {
    const link = recordingLink([statusReply()]);
    const status = valueOf(await readDreamStatus({ scope: SCOPE, transport: link.transport }));
    expect(status.enabled).toBe(true);
    expect(link.sent).toEqual([
      {
        action: "status",
        runtime: { agent_id: "agent-a", conversation_id: "conversation-a" },
      },
    ]);
  });
});

/* ------------------------------------------------------------------------- */
/* Run refusals                                                              */
/* ------------------------------------------------------------------------- */

describe("dream run refusal semantics", () => {
  it("accepts a reply that reports a started run", () => {
    const receipt = valueOf(decodeDreamRunReply({ success: true, started: true, runId: "run-9" }));
    expect(receipt.runId).toBe("run-9");
  });

  it("reports a started run without an id as an unknown id, not a failure", () => {
    const receipt = valueOf(decodeDreamRunReply({ success: true, started: true }));
    expect(receipt.runId).toBeNull();
  });

  it("decodes a declined start as a refusal, never as a success", () => {
    const failure = failureOf(
      decodeDreamRunReply({
        success: true,
        started: false,
        reason: "dream is not enabled",
      }),
    );
    expect(failure.reason).toBe("refused");
    expect(failure.engineText).toBe("dream is not enabled");
  });

  it("keeps a declined start without a reason a refusal", () => {
    const failure = failureOf(decodeDreamRunReply({ success: true, started: false }));
    expect(failure.reason).toBe("refused");
    expect(failure.engineText).toBeNull();
  });

  it("keeps an engine failure apart from a refusal", () => {
    const failure = failureOf(
      decodeDreamRunReply({ success: false, started: false, error: "spawn failed" }),
    );
    expect(failure.reason).toBe("command-failed");
    expect(failure.engineText).toBe("spawn failed");
  });

  it("starts one manual run and reads back its state", async () => {
    const link = recordingLink([{ success: true, started: true, runId: "run-7" }], {});
    const readBack = {
      status: async () => decodeDreamStatusReply(statusReply()),
      notes: async () => decodeDreamNotesListReply(notesReply([notePayload()])),
    };
    const started = valueOf(
      await startDreamRun({ scope: SCOPE, transport: link.transport, readBack }),
    );

    expect(started.runId).toBe("run-7");
    expect(started.status?.running?.runId).toBe("run-1");
    expect(started.notes).toHaveLength(1);
    expect(started.readBackFailures).toEqual([]);
    expect(link.sent).toEqual([
      {
        action: "run",
        runtime: { agent_id: "agent-a", conversation_id: "conversation-a" },
        trigger: "manual",
      },
    ]);
  });

  it("issues no follow-up read after a declined start", async () => {
    const link = recordingLink([{ success: true, started: false, reason: "already running" }]);
    const failure = failureOf(await startDreamRun({ scope: SCOPE, transport: link.transport }));
    expect(failure.reason).toBe("refused");
    expect(failure.engineText).toBe("already running");
    expect(link.sent).toHaveLength(1);
  });
});

/* ------------------------------------------------------------------------- */
/* Run read-back                                                             */
/* ------------------------------------------------------------------------- */

describe("dream run read-back", () => {
  it("reads the status and the queue over the same link by default", async () => {
    const link = recordingLink([
      { success: true, started: true, runId: "run-3" },
      statusReply(),
      notesReply([]),
    ]);
    const started = valueOf(await startDreamRun({ scope: SCOPE, transport: link.transport }));

    expect(started.runId).toBe("run-3");
    expect(started.status?.enabled).toBe(true);
    expect(started.notes).toEqual([]);
    expect(started.readBackFailures).toEqual([]);
    expect(link.sent.map((command) => command.action)).toEqual(["run", "status", "notes-list"]);
  });

  it("reports a failed follow-up read beside the receipt instead of failing the run", async () => {
    const link = recordingLink([{ success: true, started: true, runId: "run-4" }]);
    const readBack = {
      status: async () => decodeDreamStatusReply({ success: false, error: "status store locked" }),
      notes: async () => decodeDreamNotesListReply({ success: false, error: "queue store locked" }),
    };
    const started = valueOf(
      await startDreamRun({ scope: SCOPE, transport: link.transport, readBack }),
    );

    expect(started.runId).toBe("run-4");
    expect(started.status).toBeNull();
    expect(started.notes).toBeNull();
    expect(started.readBackFailures.map((failure) => failure.reason)).toEqual([
      "command-failed",
      "command-failed",
    ]);
    expect(started.readBackFailures[0]?.engineText).toBe("status store locked");
  });

  it("reports a throwing follow-up hook rather than rejecting", async () => {
    const link = recordingLink([{ success: true, started: true, runId: "run-5" }, notesReply([])]);
    const readBack = {
      status: async () => {
        throw new Error("link closed");
      },
      notes: async (scope: DreamScope) => readDreamNotes({ scope, transport: link.transport }),
    };
    const started = valueOf(
      await startDreamRun({ scope: SCOPE, transport: link.transport, readBack }),
    );
    expect(started.status).toBeNull();
    expect(started.notes).toEqual([]);
    expect(started.readBackFailures.map((failure) => failure.reason)).toEqual([
      "transport-unavailable",
    ]);
    expect(started.readBackFailures[0]?.engineText).toBe("link closed");
  });
});

/* ------------------------------------------------------------------------- */
/* Notes                                                                     */
/* ------------------------------------------------------------------------- */

describe("dream note rules", () => {
  it("trims the text it sends and returns the queued note", async () => {
    const link = recordingLink([{ success: true, note: notePayload({ text: "remember this" }) }]);
    const note = valueOf(
      await appendDreamNote({ scope: SCOPE, transport: link.transport, text: "  remember this  " }),
    );

    expect(note.text).toBe("remember this");
    expect(sentCommand(link.sent)).toEqual({
      action: "note-append",
      runtime: { agent_id: "agent-a", conversation_id: "conversation-a" },
      text: "remember this",
    });
  });

  it("refuses an empty note before sending anything", async () => {
    const link = recordingLink([]);
    const failure = failureOf(
      await appendDreamNote({ scope: SCOPE, transport: link.transport, text: "   " }),
    );
    expect(failure.reason).toBe("invalid-input");
    expect(link.sent).toEqual([]);
  });

  it("refuses an over-long note without shortening it", async () => {
    const link = recordingLink([]);
    const failure = failureOf(
      await appendDreamNote({
        scope: SCOPE,
        transport: link.transport,
        text: "x".repeat(DREAM_NOTE_MAX_TEXT_CHARS + 1),
      }),
    );
    expect(failure.reason).toBe("invalid-input");
    expect(failure.message).toContain(String(DREAM_NOTE_MAX_TEXT_CHARS));
    expect(link.sent).toEqual([]);
  });

  it("accepts a note exactly at the limit", async () => {
    const link = recordingLink([{ success: true, note: notePayload() }]);
    const note = valueOf(
      await appendDreamNote({
        scope: SCOPE,
        transport: link.transport,
        text: "x".repeat(DREAM_NOTE_MAX_TEXT_CHARS),
      }),
    );
    expect(note.id).toBe("note-1a2b3c4d");
    expect(sentCommand(link.sent)).toMatchObject({
      text: "x".repeat(DREAM_NOTE_MAX_TEXT_CHARS),
    });
  });

  it("refuses an append when the known queue is full", async () => {
    const link = recordingLink([]);
    const failure = failureOf(
      await appendDreamNote({
        scope: SCOPE,
        transport: link.transport,
        text: "one more",
        queuedNotes: DREAM_NOTE_MAX_QUEUE,
      }),
    );
    expect(failure.reason).toBe("queue-full");
    expect(link.sent).toEqual([]);
  });

  it("still sends an append when the known queue has room", async () => {
    const link = recordingLink([{ success: true, note: notePayload() }]);
    valueOf(
      await appendDreamNote({
        scope: SCOPE,
        transport: link.transport,
        text: "one more",
        queuedNotes: DREAM_NOTE_MAX_QUEUE - 1,
      }),
    );
    expect(link.sent).toHaveLength(1);
  });

  it("reports the queue's own refusal as a refusal with its sentence", () => {
    const failure = failureOf(
      decodeDreamNoteAppendReply({
        success: false,
        note: null,
        error: "The dream note queue is full (50 notes), so nothing was added.",
      }),
    );
    expect(failure.reason).toBe("refused");
    expect(failure.engineText).toContain("queue is full");
  });

  it("treats a successful append without a note as contract drift", () => {
    expect(failureOf(decodeDreamNoteAppendReply({ success: true, note: null })).reason).toBe(
      "malformed-reply",
    );
  });

  it("decodes an empty queue and a note with claim bookkeeping", () => {
    expect(valueOf(decodeDreamNotesListReply(notesReply([])))).toEqual([]);

    const claimed = notePayload({
      claimedByRunId: "run-2",
      claimedAt: 1_700_000_100_000,
      lastAttemptRunId: "run-1",
      lastOutcome: "needs-authorization",
    });
    const notes = valueOf(decodeDreamNotesListReply(notesReply([claimed])));
    expect(notes[0]).toMatchObject({
      claimedByRunId: "run-2",
      claimedAt: 1_700_000_100_000,
      lastAttemptRunId: "run-1",
      lastOutcome: "needs-authorization",
    });
  });

  it("treats an undecodable note as contract drift, not an empty queue", () => {
    const broken = notePayload({ text: "" });
    expect(failureOf(decodeDreamNotesListReply(notesReply([broken]))).reason).toBe(
      "malformed-reply",
    );
  });

  it("reads a note the engine reports as not deleted as a value, not an error", async () => {
    expect(valueOf(decodeDreamNoteRemoveReply({ success: true, deleted: false }))).toEqual({
      deleted: false,
    });
    expect(failureOf(decodeDreamNoteRemoveReply({ success: true })).reason).toBe("malformed-reply");

    const link = recordingLink([{ success: true, deleted: false }]);
    const removed = valueOf(
      await removeDreamNote({
        scope: SCOPE,
        transport: link.transport,
        noteId: "note-9f9f9f9f",
      }),
    );
    expect(removed.deleted).toBe(false);
    expect(sentCommand(link.sent)).toEqual({
      action: "note-remove",
      runtime: { agent_id: "agent-a", conversation_id: "conversation-a" },
      noteId: "note-9f9f9f9f",
    });
  });
});

/* ------------------------------------------------------------------------- */
/* Settings                                                                  */
/* ------------------------------------------------------------------------- */

describe("dream settings", () => {
  it("decodes every resolved knob", () => {
    const settings = valueOf(decodeDreamSettingsReply(settingsReply()));
    expect(settings).toEqual<DreamSettings>({
      agentId: "agent-a",
      enabled: true,
      permissionMode: "acceptEdits",
      idleWindows: [{ start: "22:00", end: "07:00" }],
      silenceMinutes: 30,
      pressureThreshold: 75_000,
      budgetFactor: 0.8,
      maxPerRun: 100_000,
      maxPerDay: null,
      timeLimitMinutes: null,
      tiers: { tidy: true, think: true, task: true, wander: false },
      autoTrigger: true,
      overBudgetApprovals: 1,
    });
  });

  it("reads settings over the link", async () => {
    const link = recordingLink([settingsReply()]);
    const settings = valueOf(await readDreamSettings({ scope: SCOPE, transport: link.transport }));
    expect(settings.maxPerRun).toBe(100_000);
    expect(link.sent.map((command) => command.action)).toEqual(["settings-read"]);
  });

  it("writes a patch to the global layer by default and decodes the answer", async () => {
    const link = recordingLink([settingsReply({ enabled: false })]);
    const settings = valueOf(
      await writeDreamSettings({
        scope: SCOPE,
        transport: link.transport,
        patch: { enabled: false, tiers: { wander: true } },
      }),
    );
    expect(settings.enabled).toBe(false);
    expect(sentCommand(link.sent)).toEqual({
      action: "settings-write",
      runtime: { agent_id: "agent-a", conversation_id: "conversation-a" },
      settings: { enabled: false, tiers: { wander: true } },
      layer: "global",
    });
  });

  it("writes to the agent layer when it is named", async () => {
    const link = recordingLink([settingsReply()]);
    valueOf(
      await writeDreamSettings({
        scope: SCOPE,
        transport: link.transport,
        patch: { maxPerDay: null },
        layer: "agent",
      }),
    );
    expect(sentCommand(link.sent)).toMatchObject({
      settings: { maxPerDay: null },
      layer: "agent",
    });
  });

  it("reports a failed write rather than a snapshot", async () => {
    const link = recordingLink([{ success: false, error: "settings are read-only" }]);
    const failure = failureOf(
      await writeDreamSettings({
        scope: SCOPE,
        transport: link.transport,
        patch: { enabled: true },
      }),
    );
    expect(failure.reason).toBe("command-failed");
    expect(failure.engineText).toBe("settings are read-only");
  });
});

describe("dream settings validation", () => {
  const refusedPatches: ReadonlyArray<readonly [string, unknown]> = [
    ["a zero per-run cap", { maxPerRun: 0 }],
    ["a fractional per-run cap", { maxPerRun: 1_000.5 }],
    ["a negative daily cap", { maxPerDay: -1 }],
    ["a zero time limit", { timeLimitMinutes: 0 }],
    ["a negative time limit", { timeLimitMinutes: -5 }],
    ["a silence requirement longer than a day", { silenceMinutes: 1_441 }],
    ["a fractional silence requirement", { silenceMinutes: 1.5 }],
    ["too many over-budget allowances", { overBudgetApprovals: 101 }],
    ["a zero budget factor", { budgetFactor: 0 }],
    ["a negative budget factor", { budgetFactor: -0.5 }],
    ["a non-finite budget factor", { budgetFactor: Number.POSITIVE_INFINITY }],
    ["a zero pressure threshold", { pressureThreshold: 0 }],
    ["a fractional pressure threshold", { pressureThreshold: 1_000.5 }],
    ["an unknown permission tier", { permissionMode: "yolo" }],
    ["a misspelled knob", { maxPerrun: 1_000 }],
    ["an unknown tier", { tiers: { dreamy: true } }],
    ["a non-boolean tier switch", { tiers: { think: "on" } }],
    ["an empty tier patch", { tiers: {} }],
    ["a malformed idle window", { idleWindows: [{ start: "7:00", end: "09:00" }] }],
    ["an all-day idle window", { idleWindows: [{ start: "09:00", end: "09:00" }] }],
    ["an empty idle-window list", { idleWindows: [] }],
    ["an empty patch", {}],
  ];

  for (const [description, patch] of refusedPatches) {
    it(`refuses ${description} before sending`, async () => {
      const link = recordingLink([]);
      const failure = failureOf(
        await writeDreamSettings({
          scope: SCOPE,
          transport: link.transport,
          patch: untypedPatch(patch),
        }),
      );
      expect(failure.reason).toBe("invalid-input");
      expect(link.sent).toEqual([]);
    });
  }

  it("accepts a patch that clears both optional caps", () => {
    const patch = valueOf(validateDreamSettingsPatch({ maxPerDay: null, timeLimitMinutes: null }));
    expect(patch).toEqual({ maxPerDay: null, timeLimitMinutes: null });
  });

  it("accepts a fractional budget factor", () => {
    expect(valueOf(validateDreamSettingsPatch({ budgetFactor: 0.8 }))).toEqual({
      budgetFactor: 0.8,
    });
  });

  it("accepts a full valid patch as one write", async () => {
    const link = recordingLink([settingsReply()]);
    valueOf(
      await writeDreamSettings({
        scope: SCOPE,
        transport: link.transport,
        patch: {
          enabled: true,
          permissionMode: "unrestricted",
          idleWindows: [{ start: "22:00", end: "07:00" }],
          silenceMinutes: 0,
          pressureThreshold: 1,
          budgetFactor: 1.5,
          maxPerRun: 1,
          maxPerDay: 2,
          timeLimitMinutes: 3,
          tiers: { tidy: false },
          autoTrigger: false,
          overBudgetApprovals: 100,
        },
      }),
    );
    expect(link.sent).toHaveLength(1);
  });
});

/* ------------------------------------------------------------------------- */
/* Budget                                                                    */
/* ------------------------------------------------------------------------- */

describe("dream run budget", () => {
  const invalidBudgets: ReadonlyArray<readonly [string, number]> = [
    ["zero", 0],
    ["a negative value", -1],
    ["a fractional value", 1_000.5],
    ["not a number", Number.NaN],
    ["above the ceiling", DREAM_RUN_BUDGET_MAX_TOKENS + 1],
  ];

  for (const [description, budget] of invalidBudgets) {
    it(`refuses ${description} before sending`, async () => {
      const link = recordingLink([]);
      const failure = failureOf(
        await startDreamRun({
          scope: SCOPE,
          transport: link.transport,
          budgetTokens: budget,
        }),
      );
      expect(failure.reason).toBe("invalid-input");
      expect(link.sent).toEqual([]);
      expect(failureOf(validateDreamRunBudget(budget)).reason).toBe("invalid-input");
    });
  }

  it("refuses a valid budget on a link that cannot carry one", async () => {
    const link = recordingLink([]);
    const failure = failureOf(
      await startDreamRun({ scope: SCOPE, transport: link.transport, budgetTokens: 5_000 }),
    );
    expect(failure.reason).toBe("unsupported");
    expect(link.sent).toEqual([]);
  });

  it("forwards a valid budget on a link that declares it can carry one", async () => {
    const link = recordingLink([{ success: true, started: true, runId: "run-8" }], {
      carriesRunBudget: true,
    });
    const readBack = {
      status: async () => decodeDreamStatusReply(statusReply()),
      notes: async () => decodeDreamNotesListReply(notesReply([])),
    };
    valueOf(
      await startDreamRun({
        scope: SCOPE,
        transport: link.transport,
        budgetTokens: 5_000,
        readBack,
      }),
    );
    expect(sentCommand(link.sent)).toMatchObject({ action: "run", budgetTokens: 5_000 });
  });

  it("omits the budget key when no budget was asked for", async () => {
    const link = recordingLink([
      { success: true, started: true, runId: "run-6" },
      statusReply(),
      notesReply([]),
    ]);
    valueOf(await startDreamRun({ scope: SCOPE, transport: link.transport }));
    expect(sentCommand(link.sent)).not.toHaveProperty("budgetTokens");
  });
});

/* ------------------------------------------------------------------------- */
/* Scope and link failures                                                   */
/* ------------------------------------------------------------------------- */

describe("dream scope and link failures", () => {
  it("refuses an empty agent id before sending", async () => {
    const link = recordingLink([]);
    expect(failureOf(dreamRuntimeOf({ agentId: "", conversationId: "c" })).reason).toBe(
      "invalid-input",
    );
    const failure = failureOf(
      await readDreamStatus({
        scope: { agentId: "", conversationId: "conversation-a" },
        transport: link.transport,
      }),
    );
    expect(failure.reason).toBe("invalid-input");
    expect(link.sent).toEqual([]);
  });

  it("refuses an oversized conversation id", () => {
    expect(
      failureOf(dreamRuntimeOf({ agentId: "agent-a", conversationId: "c".repeat(257) })).reason,
    ).toBe("invalid-input");
  });

  it("reports a throwing link as unreachable, never as a success", async () => {
    const transport: DreamTransport = {
      send: async () => {
        throw new Error("socket closed");
      },
    };
    const failure = failureOf(await readDreamStatus({ scope: SCOPE, transport }));
    expect(failure.reason).toBe("transport-unavailable");
    expect(failure.engineText).toBe("socket closed");
  });

  it("reports an empty reply as a malformed reply", async () => {
    const link = recordingLink([undefined]);
    const failure = failureOf(await readDreamNotes({ scope: SCOPE, transport: link.transport }));
    expect(failure.reason).toBe("malformed-reply");
  });

  it("returns the note queue the engine lists", async () => {
    const link = recordingLink([notesReply([notePayload(), notePayload({ id: "note-2" })])]);
    const notes: readonly DreamNote[] = valueOf(
      await readDreamNotes({ scope: SCOPE, transport: link.transport }),
    );
    expect(notes.map((note) => note.id)).toEqual(["note-1a2b3c4d", "note-2"]);
  });
});
