/**
 * A desktop pane's dream command section.
 *
 * The cases pin what this adapter decides on its own:
 *
 * - the paths it advertises: the seven wired words, and never the settings word
 *   the tree still bars;
 * - the route it uses: the dream page's own operation vocabulary, with the pane's
 *   claim presented at press time;
 * - the order of a write: the settings read, the write, then the read that is the
 *   receipt, because the write's acknowledgement is not the resolved value;
 * - the words of a receipt: the engine's own reading, a refusal that keeps the
 *   reader's line and carries the engine's sentence, and an unknown answer that
 *   claims neither.
 *
 * The payloads are synthetic and shaped like the route's forwarded readings; no
 * engine is started and no window is created.
 */

import { describe, expect, it, vi } from "vitest";

import type { ReloadCommandResult } from "@haruyuki/ui";

import {
  DESKTOP_DREAM_COMMAND_CATALOG,
  buildDreamCommandSection,
  dreamNotesReceipt,
  dreamRunReceipt,
  dreamStatusReceipt,
} from "../dream-commands.js";
import { DREAM_COMMAND_PATHS } from "../dream-command-words.js";

const BINDING = { agentId: "agent-ada", conversationId: "conv-1" } as const;
const SCOPE = `${BINDING.agentId}/${BINDING.conversationId}`;

/** One live status reading, with a running run and a recorded last run. */
const STATUS = {
  enabled: true,
  running: {
    runId: "run-1",
    startedAt: 1_000,
    spentTokens: 120,
    budgetTokens: 500,
    tier: "light",
  },
  nextEligibleAt: "2026-12-06T00:00:00.000Z",
  lastRun: {
    runId: "run-0",
    status: "completed",
    triggerSource: "idle",
    startedAt: 500,
    endedAt: 900,
  },
} as const;

/** One status reading with nothing running and nothing recorded. */
const IDLE = {
  enabled: false,
  running: null,
  nextEligibleAt: null,
  lastRun: null,
} as const;

/** The resolved settings the write is built from. */
const SETTINGS = {
  enabled: false,
  maxPerRun: 50_000,
  tiers: { light: true, deep: false },
} as const;

/** The settings after the switch was written. */
const SETTINGS_ON = { ...SETTINGS, enabled: true } as const;

/** One queued note. */
const NOTE = {
  id: "note-1",
  text: "buy milk",
  author: "user",
  createdAt: 1_000,
  lastOutcome: null,
} as const;

/** One recorded request. */
interface Sent {
  readonly operation: string;
  readonly payload: Record<string, unknown>;
}

/** A section over a fake bridge, with one answer per operation in call order. */
function sectionOf(
  answers: Readonly<Record<string, readonly unknown[]>>,
  claim: string | null = "claim-1",
): {
  readonly run: (path: string, args?: string) => Promise<ReloadCommandResult>;
  readonly supports: (path: string) => boolean;
  readonly sent: Sent[];
} {
  const sent: Sent[] = [];
  const counts = new Map<string, number>();

  const invoke = vi.fn((_channel: string, payload?: unknown) => {
    const record = payload as { readonly operation: string } & Record<string, unknown>;
    const operation = record.operation;
    const index = counts.get(operation) ?? 0;

    counts.set(operation, index + 1);
    sent.push({ operation, payload: record });

    const queue = answers[operation];
    const answer = queue?.[index];

    if (answer === undefined) throw new Error(`the section sent an unexpected ${operation}`);

    return Promise.resolve(answer);
  });

  const section = buildDreamCommandSection({
    bridge: { invoke },
    binding: BINDING,
    claim: () => claim,
  });

  if (section === undefined) throw new Error("the section was not built");

  const run = section.run;
  const supports = section.supports;

  if (run === undefined || supports === undefined) {
    throw new Error("the section cannot run a path");
  }

  return {
    run: (path: string, args = "") => run(path, args),
    supports,
    sent,
  };
}

/** One successful reading answer. */
function reading(operation: string, value: unknown): unknown {
  return { ok: true, operation, reading: value };
}

/** One receipt answer. */
function receipt(operation: string, value: unknown): unknown {
  return { ok: true, operation, receipt: value };
}

/** One classified refusal. */
function refusal(code: string, detail: string, engineText: string | null = null): unknown {
  return { ok: false, code, detail, engineText };
}

/** Read the receipt text out of a completed run. */
function outputOf(result: ReloadCommandResult): string {
  if (result.kind !== "completed" || result.output === null) {
    throw new Error(`expected a receipt, got ${result.kind}`);
  }

  return result.output;
}

describe("buildDreamCommandSection", () => {
  it("advertises the seven wired words and nothing the tree bars", () => {
    const { supports } = sectionOf({});

    for (const path of Object.values(DREAM_COMMAND_PATHS)) {
      expect(supports(path), path).toBe(true);
      expect(DESKTOP_DREAM_COMMAND_CATALOG.get(path)?.path, path).toBe(path);
    }

    for (const path of ["dream", "dream config", "dream note clear", "dream runs"]) {
      expect(supports(path), path).toBe(false);
    }
  });

  it("prints the status the engine reported, and moves when the reading moves", async () => {
    const live = sectionOf({
      readStatus: [reading("readStatus", STATUS), reading("readStatus", IDLE)],
    });

    const first = await live.run("dream status");
    const second = await live.run("dream status");

    expect(outputOf(first)).toBe(
      dreamStatusReceipt(
        {
          enabled: true,
          running: STATUS.running,
          nextEligibleAt: STATUS.nextEligibleAt,
          lastRun: STATUS.lastRun,
        },
        SCOPE,
      ),
    );
    expect(outputOf(first)).toContain("enabled: on");
    expect(outputOf(first)).toContain("running: run-1");
    expect(outputOf(first)).toContain("last run: run-0 completed");

    // The mutation check: the same receipt built from the other reading is a
    // different sentence, so the assertions above cannot pass by accident.
    expect(outputOf(second)).toContain("enabled: off");
    expect(outputOf(second)).toContain("no run is running");
    expect(outputOf(second)).toContain("last run: none recorded");
  });

  it("reads the settings, writes the whole trio, then reads them back", async () => {
    const { run, sent } = sectionOf({
      readSettings: [reading("readSettings", SETTINGS), reading("readSettings", SETTINGS_ON)],
      writeSettings: [reading("writeSettings", SETTINGS_ON)],
    });

    const result = await run("dream on");

    expect(sent.map((entry) => entry.operation)).toEqual([
      "readSettings",
      "writeSettings",
      "readSettings",
    ]);
    expect(sent[1]?.payload["patch"]).toEqual({
      enabled: true,
      maxPerRun: SETTINGS.maxPerRun,
      tiers: SETTINGS.tiers,
    });
    expect(outputOf(result)).toContain("enabled: on");
    expect(outputOf(result)).toContain("budget 50000 tokens per run");
    expect(outputOf(result)).toContain("does not create the dream schedule task");
  });

  it("starts a run with the budget the reader typed", async () => {
    const { run, sent } = sectionOf({
      runNow: [
        receipt("runNow", {
          started: true,
          runId: "run-2",
          status: STATUS,
          notes: [],
          readBackFailures: [],
        }),
      ],
    });

    const result = await run("dream run", "--budget 50000");

    expect(sent[0]?.payload["budgetTokens"]).toBe(50_000);
    expect(outputOf(result)).toContain("started (run id run-2)");
    expect(outputOf(result)).toContain("budget: a one-run override of 50000 tokens");
    expect(outputOf(result)).toContain("the queue is empty");
  });

  it("keeps the reader's line and the engine's sentence when a run is declined", async () => {
    const { run } = sectionOf({
      runNow: [
        refusal("refused", "the engine declined the run", "Dream is off. Run /dream on first."),
      ],
    });

    await expect(run("dream run")).resolves.toEqual({
      kind: "refused",
      reason: "Dream is off. Run /dream on first.",
    });
  });

  it("refuses a malformed budget without sending anything", async () => {
    const { run, sent } = sectionOf({});

    const zero = await run("dream run", "--budget 0");
    const missing = await run("dream run", "--budget");
    const unknown = await run("dream run", "--force");

    for (const result of [zero, missing, unknown]) {
      expect(result).toEqual({
        kind: "refused",
        reason: "usage: /dream run [--budget <tokens>]",
      });
    }

    expect(sent).toHaveLength(0);
  });

  it("lists the queue verbatim and clears it with the engine's count", async () => {
    const { run } = sectionOf({
      readNotes: [reading("readNotes", [NOTE]), reading("readNotes", [])],
      clearNotes: [receipt("clearNotes", { cleared: 1 })],
    });

    const listed = await run("dream notes");

    expect(outputOf(listed)).toBe(dreamNotesReceipt([NOTE], SCOPE));
    expect(outputOf(listed)).toContain("- note-1 (by user");
    expect(outputOf(listed)).toContain("buy milk");

    const cleared = await run("dream notes", "clear");

    expect(outputOf(cleared)).toContain("the engine cleared 1 note(s)");
  });

  it("queues a note and reports a removal the queue did not need", async () => {
    const { run, sent } = sectionOf({
      addNote: [reading("addNote", NOTE)],
      removeNote: [receipt("removeNote", { deleted: false })],
    });

    const queued = await run("dream note", "buy milk");

    expect(sent[0]?.payload["text"]).toBe("buy milk");
    // The queue size is not read for an append: `null` asks the engine to decide.
    expect(sent[0]?.payload["queuedNotes"]).toBeUndefined();
    expect(outputOf(queued)).toContain("queued note-1");

    const removed = await run("dream note remove", "note-1");

    expect(outputOf(removed)).toContain("the queue no longer held note-1");
  });

  it("reserves the word remove only in front of a note", async () => {
    const { run, sent } = sectionOf({ addNote: [reading("addNote", NOTE)] });

    await run("dream note", "do not remove this");

    expect(sent[0]?.payload["text"]).toBe("do not remove this");
  });

  it("answers a lost answer as unknown rather than as a refusal", async () => {
    const { run } = sectionOf({ readStatus: [{ ok: true, operation: "readStatus", reading: {} }] });

    await expect(run("dream status")).resolves.toEqual({ kind: "unknown" });
  });

  it("refuses every word when the pane has no claim", async () => {
    const { run, sent } = sectionOf({}, null);
    const result = await run("dream status");

    expect(result).toEqual({
      kind: "refused",
      reason: "this pane has no verified claim yet, so the dream request was not sent.",
    });
    expect(sent).toHaveLength(0);
  });

  it("builds no section without a bridge or a binding", () => {
    expect(
      buildDreamCommandSection({ bridge: null, binding: BINDING, claim: () => "claim-1" }),
    ).toBeUndefined();
    expect(
      buildDreamCommandSection({ bridge: { invoke: vi.fn() }, binding: null, claim: () => null }),
    ).toBeUndefined();
  });

  it("builds the run receipt from the receipt's own facts", () => {
    const text = dreamRunReceipt(
      {
        started: true,
        runId: null,
        status: null,
        notes: null,
        readBackFailures: [
          { kind: "transport", message: "the status could not be read", engineText: null },
        ],
      },
      null,
      SCOPE,
    );

    expect(text).toContain("the engine reported no run id");
    expect(text).toContain("budget: the engine's own per-run budget");
    expect(text).toContain("the status could not be read");
  });
});
