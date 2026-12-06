/**
 * The `/dream config` word: how a line is read, what a receipt says, and how the
 * read-back compares with what was written.
 *
 * The cases are written against the shared module and the shared tree, so a word
 * that stops being offered, or a receipt that printed the request instead of the
 * reading, turns this file red with the path or the value in the assertion
 * message. The validator's own sentences are not repeated here: this module hands
 * a draft patch to it, and the shell-side tests assert the refusals it produces.
 *
 * Every value here is synthetic; nothing reaches an engine.
 */

import { describe, expect, it } from "vitest";

import type { DreamSettings, DreamSettingsPatch } from "@haruyuki/core/dream";

import {
  DREAM_CONFIG_PATH,
  DREAM_CONFIG_USAGE,
  dreamConfigHeldValue,
  dreamConfigReadBackAgrees,
  dreamConfigReadReceipt,
  dreamConfigWriteReceipt,
  readDreamConfigArguments,
} from "./conversation-command-dream-config.js";
import { listConversationCommands, readConversationCommand } from "./conversation-command-tree.js";

/** A runtime with nothing to say about any path. */
const NOTHING = (): string | undefined => undefined;

/** One resolved snapshot in the shape the engine answers with. */
function settings(overrides: Partial<DreamSettings> = {}): DreamSettings {
  return {
    agentId: "agent-fixture",
    enabled: false,
    permissionMode: "acceptEdits",
    idleWindows: [{ start: "22:00", end: "07:00" }],
    silenceMinutes: 30,
    pressureThreshold: 75_000,
    budgetFactor: 0.8,
    maxPerRun: 100_000,
    maxPerDay: null,
    timeLimitMinutes: null,
    tiers: { tidy: true, think: true, task: true, wander: true },
    autoTrigger: true,
    overBudgetApprovals: 1,
    ...overrides,
  };
}

/* ------------------------------------------------------------------------- */
/* The tree                                                                  */
/* ------------------------------------------------------------------------- */

describe("the path in the command tree", () => {
  it("is offered as a runnable word with no barrier", () => {
    const row = listConversationCommands().find((entry) => entry.path === DREAM_CONFIG_PATH);

    expect(row).toBeDefined();
    expect(row?.unavailableReason).toBeUndefined();
  });

  it("forwards its words as free text for the action to judge", () => {
    expect(readConversationCommand(`/${DREAM_CONFIG_PATH} maxPerRun 50000`, NOTHING)).toEqual({
      kind: "command",
      path: DREAM_CONFIG_PATH,
      args: ["maxPerRun", "50000"],
      rawArgs: "maxPerRun 50000",
    });
  });
});

/* ------------------------------------------------------------------------- */
/* The line                                                                  */
/* ------------------------------------------------------------------------- */

describe("reading the words after the path", () => {
  it("reads a bare word as the record", () => {
    expect(readDreamConfigArguments("")).toEqual({ kind: "read" });
    expect(readDreamConfigArguments("   ")).toEqual({ kind: "read" });
  });

  it("shapes the values the validator compares", () => {
    const cases: readonly (readonly [string, string, unknown])[] = [
      ["enabled on", "enabled", true],
      ["enabled off", "enabled", false],
      ["autoTrigger true", "autoTrigger", true],
      ["permissionMode unrestricted", "permissionMode", "unrestricted"],
      ["silenceMinutes 45", "silenceMinutes", 45],
      ["pressureThreshold 90000", "pressureThreshold", 90_000],
      ["budgetFactor 0.75", "budgetFactor", 0.75],
      ["maxPerRun 20000", "maxPerRun", 20_000],
      ["overBudgetApprovals 0", "overBudgetApprovals", 0],
    ];

    for (const [raw, key, value] of cases) {
      const plan = readDreamConfigArguments(raw);

      expect(plan, raw).toMatchObject({ kind: "write", key, draft: { [key]: value } });
    }
  });

  it("reads `none` as the absent cap and a number as the cap", () => {
    expect(readDreamConfigArguments("maxPerDay none")).toMatchObject({
      kind: "write",
      draft: { maxPerDay: null },
    });
    expect(readDreamConfigArguments("timeLimitMinutes 30")).toMatchObject({
      kind: "write",
      draft: { timeLimitMinutes: 30 },
    });
  });

  it("reads an idle-window list, and hands an unreadable one to the validator", () => {
    expect(readDreamConfigArguments("idleWindows 22:00-07:00,05:00-06:00")).toMatchObject({
      kind: "write",
      draft: {
        idleWindows: [
          { start: "22:00", end: "07:00" },
          { start: "05:00", end: "06:00" },
        ],
      },
    });

    // A part this reader cannot split is passed through unchanged, so the
    // validator's own sentence is what the reader sees.
    expect(readDreamConfigArguments("idleWindows late")).toMatchObject({
      kind: "write",
      draft: { idleWindows: "late" },
    });
  });

  it("reads one tier switch", () => {
    expect(readDreamConfigArguments("tiers think off")).toMatchObject({
      kind: "write",
      key: "tiers",
      typedValue: "think=off",
      draft: { tiers: { think: false } },
    });
    expect(readDreamConfigArguments("tiers wander maybe")).toMatchObject({
      kind: "write",
      draft: { tiers: { wander: "maybe" } },
    });
  });

  it("hands an unknown knob to the validator rather than judging it here", () => {
    expect(readDreamConfigArguments("volume 3")).toMatchObject({
      kind: "write",
      key: "volume",
      draft: { volume: "3" },
    });
  });

  it("builds an empty patch for a knob with no value, so the validator refuses it", () => {
    expect(readDreamConfigArguments("enabled")).toMatchObject({ kind: "write", draft: {} });
  });

  it("refuses a line whose word count its knob does not take", () => {
    for (const raw of ["enabled on extra", "tiers think", "tiers think off please"]) {
      expect(readDreamConfigArguments(raw), raw).toEqual({
        kind: "refused",
        reason: DREAM_CONFIG_USAGE,
      });
    }
  });
});

/* ------------------------------------------------------------------------- */
/* The record                                                                */
/* ------------------------------------------------------------------------- */

describe("the read receipt", () => {
  it("prints every knob the engine answered with", () => {
    const text = dreamConfigReadReceipt(settings(), "agent-fixture/conversation-fixture");

    expect(text).toContain("dream settings for agent-fixture/conversation-fixture");
    expect(text).toContain("enabled: off");
    expect(text).toContain("permission mode: acceptEdits");
    expect(text).toContain("idle windows: 22:00-07:00");
    expect(text).toContain("silence required: 30 minutes");
    expect(text).toContain("pressure threshold: 75000 tokens");
    expect(text).toContain("budget factor: 0.8");
    expect(text).toContain("tokens per run: 100000");
    expect(text).toContain("tokens per day: none");
    expect(text).toContain("time limit: none");
    expect(text).toContain("tiers: task=on, think=on, tidy=on, wander=on");
    expect(text).toContain("automatic trigger: on");
    expect(text).toContain("over-budget approvals: 1");
  });
});

/* ------------------------------------------------------------------------- */
/* The read-back                                                             */
/* ------------------------------------------------------------------------- */

describe("comparing a reading with the write", () => {
  it("treats a reordered idle-window list as the same windows", () => {
    const patch: DreamSettingsPatch = {
      idleWindows: [
        { start: "22:00", end: "07:00" },
        { start: "05:00", end: "06:00" },
      ],
    };
    const read = settings({
      idleWindows: [
        { start: "05:00", end: "06:00" },
        { start: "22:00", end: "07:00" },
      ],
    });

    expect(dreamConfigReadBackAgrees(patch, read)).toBe(true);
    expect(dreamConfigHeldValue(patch, read).text).toBe("05:00-06:00, 22:00-07:00");
  });

  it("compares only the tier the patch named", () => {
    const patch: DreamSettingsPatch = { tiers: { think: false } };
    const read = settings({ tiers: { tidy: true, think: false, task: true, wander: true } });

    expect(dreamConfigReadBackAgrees(patch, read)).toBe(true);
    expect(dreamConfigHeldValue(patch, read).text).toBe("think=off");
  });

  it("answers a disagreeing reading as a disagreement", () => {
    const patch: DreamSettingsPatch = { maxPerRun: 50_000 };

    expect(dreamConfigReadBackAgrees(patch, settings())).toBe(false);
    expect(dreamConfigHeldValue(patch, settings()).text).toBe("100000");
  });
});

/* ------------------------------------------------------------------------- */
/* The write receipt                                                         */
/* ------------------------------------------------------------------------- */

describe("the write receipt", () => {
  const patch: DreamSettingsPatch = { maxPerRun: 50_000 };

  it("prints the value the read-back holds", () => {
    const text = dreamConfigWriteReceipt({
      key: "maxPerRun",
      typedValue: "50000",
      patch,
      scope: "agent-fixture/conversation-fixture",
      answered: settings({ maxPerRun: 50_000 }),
      readBack: { ok: true, settings: settings({ maxPerRun: 50_000 }) },
    });

    expect(text).toContain(
      "dream config for agent-fixture/conversation-fixture: wrote maxPerRun = 50000",
    );
    expect(text).toContain("maxPerRun: the engine now holds 50000");
    expect(text).not.toContain("not the 50000 that was written");
  });

  it("states a read-back that disagrees instead of claiming the write took", () => {
    const text = dreamConfigWriteReceipt({
      key: "maxPerRun",
      typedValue: "50000",
      patch,
      scope: "agent-fixture/conversation-fixture",
      answered: settings({ maxPerRun: 100_000 }),
      readBack: { ok: true, settings: settings({ maxPerRun: 100_000 }) },
    });

    expect(text).toContain(
      "maxPerRun: the engine now holds 100000, which is not the 50000 that was written",
    );
    expect(text).not.toContain("the engine now holds 50000");
  });

  it("says the write was not read back, and marks its own answer as unconfirmed", () => {
    const text = dreamConfigWriteReceipt({
      key: "maxPerRun",
      typedValue: "50000",
      patch,
      scope: "agent-fixture/conversation-fixture",
      answered: settings({ maxPerRun: 50_000 }),
      readBack: { ok: false, detail: "timeout after 10000 ms waiting for the read" },
    });

    expect(text).toContain("written, not read back");
    expect(text).toContain("timeout after 10000 ms waiting for the read");
    expect(text).toContain("tokens per run: 50000");
    expect(text).not.toContain("the engine now holds");
  });
});
