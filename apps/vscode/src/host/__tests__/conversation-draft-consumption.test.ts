import { describe, expect, it, vi } from "vitest";

import type { ConversationTarget } from "@haruyuki/core";

import {
  createConversationDraftConsumption,
  draftConsumptionOutcomeOf,
  isDraftConsumingCommand,
  type DraftConsumptionBinding,
  type DraftConsumptionFocus,
  type DraftConsumptionMirror,
  type DraftConsumptionOptions,
} from "../conversation-draft-consumption.js";

/** The conversation every case starts on: one agent, one named conversation. */
const OLD: DraftConsumptionBinding = {
  home: "C:/engines/one",
  generation: 4,
  agentId: "agent-a",
  conversationId: "conversation-old",
};

/** The conversation a navigating command moves the window to. */
const NEW: DraftConsumptionBinding = {
  ...OLD,
  conversationId: "conversation-new",
};

/** One in-memory draft entry: exactly the version and text the mirror holds. */
interface HeldDraft {
  version: number;
  text: string;
}

/** A recording draft mirror with the two verbs the consumption reads. */
function createMirror() {
  const entries = new Map<string, HeldDraft>();
  const clears: string[] = [];
  let nextVersion = 0;

  const keyOf = (target: ConversationTarget): string =>
    `${target.agentId}\u0000${target.conversationId}`;

  const mirror: DraftConsumptionMirror & {
    readonly entries: Map<string, HeldDraft>;
    readonly clears: string[];
    write(target: ConversationTarget, text: string): number;
  } = {
    entries,
    clears,
    write(target, text) {
      nextVersion += 1;
      entries.set(keyOf(target), { version: nextVersion, text });

      return nextVersion;
    },
    snapshot(target) {
      const held = entries.get(keyOf(target));

      return held === undefined ? null : { ...held };
    },
    clearIfUnchanged(target, version, text) {
      const held = entries.get(keyOf(target));

      if (held === undefined || held.version !== version || held.text !== text) return false;

      nextVersion += 1;
      entries.set(keyOf(target), { version: nextVersion, text: "" });
      clears.push(keyOf(target));

      return true;
    },
  };

  return mirror;
}

/** The conversation part of a target, for the mirror's own keys. */
function targetOf(binding: DraftConsumptionBinding): ConversationTarget {
  return { agentId: binding.agentId, conversationId: binding.conversationId };
}

/** Everything one case needs around the module, so each test states only its twist. */
function harness(overrides: Partial<DraftConsumptionOptions> = {}) {
  const mirror = createMirror();
  const log = vi.fn();
  const state = {
    binding: OLD as DraftConsumptionBinding | null,
    epoch: { home: OLD.home, generation: OLD.generation } as {
      home: string;
      generation: number;
    } | null,
    focused: null as DraftConsumptionFocus | null,
  };

  const consumption = createConversationDraftConsumption({
    instance: "panel-instance-1",
    mirror,
    binding: () => state.binding,
    epoch: () => state.epoch,
    focused: () => state.focused,
    log,
    ...overrides,
  });

  /** Log reasons the module recorded, in order. */
  const logged = (code: string): string[] =>
    log.mock.calls
      .filter(([recorded]) => recorded === code)
      .map(([, detail]) =>
        String((detail as Record<string, unknown> | undefined)?.["reason"] ?? ""),
      );

  return { consumption, mirror, log, state, logged };
}

/** The draft `/new` leaves in the old conversation before the command finishes. */
function typeCommand(mirror: ReturnType<typeof createMirror>, text = "/new"): number {
  return mirror.write(targetOf(OLD), text);
}

describe("the command paths that consume a draft", () => {
  it("names navigation only, so a command that keeps its document is the page's own", () => {
    expect(isDraftConsumingCommand("new")).toBe(true);
    expect(isDraftConsumingCommand("resume")).toBe(true);
    expect(isDraftConsumingCommand("fork")).toBe(true);
    expect(isDraftConsumingCommand("session rename")).toBe(false);
    expect(isDraftConsumingCommand("agent rename")).toBe(false);
    expect(isDraftConsumingCommand(undefined)).toBe(false);
  });
});

describe("reading a command reply", () => {
  it("consumes only an answered command", () => {
    expect(
      draftConsumptionOutcomeOf({ ok: true, completion: "answered", data: { output: null } }),
    ).toBe("succeeded");
  });

  it("does not read a written-only or unanswered reply as a success", () => {
    expect(draftConsumptionOutcomeOf({ ok: true, completion: "accepted" })).toBe("unknown");
    expect(draftConsumptionOutcomeOf({ ok: false, code: "TIMEOUT" })).toBe("unknown");
    expect(draftConsumptionOutcomeOf(null)).toBe("unknown");
  });

  it("reads a proven refusal as a refusal", () => {
    expect(draftConsumptionOutcomeOf({ ok: false, code: "REJECTED", detail: "no" })).toBe(
      "refused",
    );
  });
});

describe("consuming a successful navigation command", () => {
  it("clears exactly the draft the command carried when the panel is disposed", async () => {
    const { consumption, mirror, log } = harness();
    const version = typeCommand(mirror);
    const draft = mirror.snapshot(targetOf(OLD));

    consumption.begin({ nonce: "ask-1", path: "new" });
    consumption.settle("ask-1", "succeeded");
    const report = await consumption.dispose();

    expect(report).toEqual({ consumed: 1, kept: [] });
    expect(mirror.clears).toEqual([`${OLD.agentId}\u0000${OLD.conversationId}`]);
    expect(mirror.snapshot(targetOf(OLD))?.text).toBe("");
    expect(mirror.snapshot(targetOf(OLD))?.version).toBeGreaterThan(version);
    expect(draft?.text).toBe("/new");
    expect(log).toHaveBeenCalledWith("PANEL_DRAFT_CONSUMED", { path: "new" });
  });

  it("clears the captured conversation even after the window rebound to the new one", async () => {
    const { consumption, mirror, state } = harness();
    typeCommand(mirror);
    consumption.begin({ nonce: "ask-1", path: "resume" });

    // The navigation itself rebinds the window before the answer lands: the
    // captured key is still the one to consume.
    state.binding = NEW;
    mirror.write(targetOf(NEW), "typed in the new conversation");
    consumption.settle("ask-1", "succeeded");
    const report = await consumption.dispose();

    expect(report.consumed).toBe(1);
    expect(mirror.snapshot(targetOf(OLD))?.text).toBe("");
    expect(mirror.snapshot(targetOf(NEW))?.text).toBe("typed in the new conversation");
  });

  it("clears only when the answer arrived before the disposal", async () => {
    const before = harness();
    typeCommand(before.mirror);
    before.consumption.begin({ nonce: "ask-1", path: "fork" });
    before.consumption.settle("ask-1", "succeeded");
    expect((await before.consumption.dispose()).consumed).toBe(1);

    const after = harness();
    typeCommand(after.mirror, "/fork");
    after.consumption.begin({ nonce: "ask-2", path: "fork" });
    const pending = after.consumption.dispose();
    after.consumption.settle("ask-2", "succeeded");
    expect((await pending).consumed).toBe(0);
    expect(after.mirror.snapshot(targetOf(OLD))?.text).toBe("/fork");
  });
});

describe("keeping a draft the command did not consume", () => {
  it("keeps a draft whose success arrives after the panel was disposed (late)", async () => {
    const { consumption, mirror, logged } = harness();
    typeCommand(mirror);
    consumption.begin({ nonce: "ask-1", path: "new" });

    const pending = consumption.dispose();
    consumption.settle("ask-1", "succeeded");
    const report = await pending;

    expect(report).toEqual({ consumed: 0, kept: [] });
    expect(mirror.snapshot(targetOf(OLD))?.text).toBe("/new");
    expect(logged("PANEL_DRAFT_CONSUME_KEPT")).toEqual(["late"]);
  });

  it("keeps the draft when nothing answered (unknown)", async () => {
    const { consumption, mirror } = harness();
    typeCommand(mirror);
    consumption.begin({ nonce: "ask-1", path: "new" });
    consumption.settle("ask-1", "unknown");

    const report = await consumption.dispose();

    expect(report).toEqual({ consumed: 0, kept: [{ nonce: "ask-1", reason: "unknown" }] });
    expect(mirror.snapshot(targetOf(OLD))?.text).toBe("/new");
  });

  it("keeps the draft when the command refused", async () => {
    const { consumption, mirror } = harness();
    typeCommand(mirror, "/resume");
    consumption.begin({ nonce: "ask-1", path: "resume" });
    consumption.settle("ask-1", "refused");

    const report = await consumption.dispose();

    expect(report.kept).toEqual([{ nonce: "ask-1", reason: "refused" }]);
    expect(mirror.snapshot(targetOf(OLD))?.text).toBe("/resume");
  });

  it("keeps the draft when the run never settled before disposal", async () => {
    const { consumption, mirror } = harness();
    typeCommand(mirror);
    consumption.begin({ nonce: "ask-1", path: "new" });

    const report = await consumption.dispose();

    expect(report.kept).toEqual([{ nonce: "ask-1", reason: "unsettled" }]);
    expect(mirror.snapshot(targetOf(OLD))?.text).toBe("/new");
  });

  it("keeps the draft when the home or child generation moved (binding changed)", async () => {
    const home = harness();
    typeCommand(home.mirror);
    home.consumption.begin({ nonce: "ask-1", path: "new" });
    home.consumption.settle("ask-1", "succeeded");
    home.state.epoch = { home: home.state.epoch?.home ?? OLD.home, generation: OLD.generation + 1 };

    expect((await home.consumption.dispose()).kept).toEqual([
      { nonce: "ask-1", reason: "binding-changed" },
    ]);
    expect(home.mirror.snapshot(targetOf(OLD))?.text).toBe("/new");

    const gone = harness();
    typeCommand(gone.mirror);
    gone.consumption.begin({ nonce: "ask-2", path: "new" });
    gone.consumption.settle("ask-2", "succeeded");
    gone.state.epoch = null;

    expect((await gone.consumption.dispose()).kept).toEqual([
      { nonce: "ask-2", reason: "binding-changed" },
    ]);
    expect(gone.mirror.snapshot(targetOf(OLD))?.text).toBe("/new");
  });

  it("keeps the draft when the reader typed again (draft changed)", async () => {
    const { consumption, mirror } = harness();
    typeCommand(mirror);
    consumption.begin({ nonce: "ask-1", path: "new" });
    mirror.write(targetOf(OLD), "/new and then some more");
    consumption.settle("ask-1", "succeeded");

    const report = await consumption.dispose();

    expect(report.kept).toEqual([{ nonce: "ask-1", reason: "draft-changed" }]);
    expect(mirror.snapshot(targetOf(OLD))?.text).toBe("/new and then some more");
  });

  it("keeps the draft when the page cleared it first, instead of clearing twice", async () => {
    const { consumption, mirror } = harness();
    typeCommand(mirror);
    consumption.begin({ nonce: "ask-1", path: "new" });
    mirror.write(targetOf(OLD), "");
    consumption.settle("ask-1", "succeeded");

    const report = await consumption.dispose();

    expect(report.consumed).toBe(0);
    expect(report.kept).toEqual([{ nonce: "ask-1", reason: "draft-changed" }]);
    expect(mirror.clears).toEqual([]);
  });
});

describe("reading focus back before a clear", () => {
  it("keeps the draft when a focused successor document shows the same conversation", async () => {
    const { consumption, mirror, state } = harness();
    typeCommand(mirror, "/resume");
    consumption.begin({ nonce: "ask-1", path: "resume" });
    consumption.settle("ask-1", "succeeded");
    state.focused = { instance: "panel-instance-2", binding: OLD };

    const report = await consumption.dispose();

    expect(report.kept).toEqual([{ nonce: "ask-1", reason: "focus-holds" }]);
    expect(mirror.snapshot(targetOf(OLD))?.text).toBe("/resume");
  });

  it("does not let a focused panel on another conversation block the clear", async () => {
    const { consumption, mirror, state } = harness();
    typeCommand(mirror);
    consumption.begin({ nonce: "ask-1", path: "new" });
    consumption.settle("ask-1", "succeeded");
    state.focused = { instance: "panel-instance-2", binding: NEW };

    const report = await consumption.dispose();

    expect(report.consumed).toBe(1);
    expect(mirror.snapshot(targetOf(OLD))?.text).toBe("");
  });

  it("does not treat this document's own focus as a successor", async () => {
    const { consumption, mirror, state } = harness();
    typeCommand(mirror);
    consumption.begin({ nonce: "ask-1", path: "new" });
    consumption.settle("ask-1", "succeeded");
    state.focused = { instance: "panel-instance-1", binding: OLD };

    const report = await consumption.dispose();

    expect(report.consumed).toBe(1);
  });
});

describe("the rest of the bookkeeping", () => {
  it("keeps a capture the host could not name", async () => {
    const { consumption, mirror, state } = harness();
    typeCommand(mirror);
    state.binding = null;
    consumption.begin({ nonce: "ask-1", path: "new" });
    state.binding = OLD;
    consumption.settle("ask-1", "succeeded");

    const report = await consumption.dispose();

    expect(report.kept).toEqual([{ nonce: "ask-1", reason: "no-binding" }]);
    expect(mirror.clears).toEqual([]);
  });

  it("keeps a command sent before any draft was typed", async () => {
    const { consumption, mirror } = harness();
    consumption.begin({ nonce: "ask-1", path: "new" });
    consumption.settle("ask-1", "succeeded");

    const report = await consumption.dispose();

    expect(report.kept).toEqual([{ nonce: "ask-1", reason: "no-draft" }]);
    expect(mirror.clears).toEqual([]);
  });

  it("keeps the draft when the mirror refuses the conditional clear", async () => {
    const mirror = createMirror();
    mirror.write(targetOf(OLD), "/new");
    const { consumption } = harness({ mirror: { ...mirror, clearIfUnchanged: () => false } });
    typeCommand(mirror);
    consumption.begin({ nonce: "ask-1", path: "new" });
    consumption.settle("ask-1", "succeeded");

    const report = await consumption.dispose();

    expect(report.kept).toEqual([{ nonce: "ask-1", reason: "clear-refused" }]);
    expect(mirror.clears).toEqual([]);
  });

  it("ignores a path whose answer does not replace the document", async () => {
    const { consumption, mirror } = harness();
    typeCommand(mirror);
    consumption.begin({ nonce: "ask-1", path: "agent rename" });
    consumption.settle("ask-1", "succeeded");

    const report = await consumption.dispose();

    expect(report).toEqual({ consumed: 0, kept: [] });
    expect(mirror.snapshot(targetOf(OLD))?.text).toBe("/new");
  });

  it("answers one run once, and disposes once", async () => {
    const { consumption, mirror } = harness();
    typeCommand(mirror);
    consumption.begin({ nonce: "ask-1", path: "new" });
    consumption.settle("ask-1", "refused");
    consumption.settle("ask-1", "succeeded");

    const first = await consumption.dispose();
    const second = await consumption.dispose();

    expect(first.kept).toEqual([{ nonce: "ask-1", reason: "refused" }]);
    expect(second).toBe(first);
    expect(mirror.clears).toEqual([]);
  });

  it("does not capture a command begun after the document is gone", async () => {
    const { consumption, mirror } = harness();
    typeCommand(mirror);
    await consumption.dispose();
    consumption.begin({ nonce: "late-begin", path: "new" });
    consumption.settle("late-begin", "succeeded");

    // The begin was refused, so the settle has nothing to record and the draft
    // is not this module's to clear.
    expect(mirror.snapshot(targetOf(OLD))?.text).toBe("/new");
  });
});
