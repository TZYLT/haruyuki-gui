/**
 * What a local command does once the grammar has accepted it.
 *
 * The two context commands are the ones worth a table here: unlike a page that
 * opens, neither has a visible effect a test could read off the screen, so the
 * outcome value and the calls the host receives are the whole evidence. The rows
 * below therefore assert three things at once -- what the reader is told, whether
 * the host's write was reached, and whether the line was cleared -- because a
 * command that wrote nothing but cleared the box is exactly the silent success
 * this surface exists to prevent.
 */

import { describe, expect, it, vi } from "vitest";

import { MIN_CONTEXT_WINDOW_TOKENS } from "../conversation-commands.js";
import {
  askContextPending,
  classifyContextPending,
  runLocalAction,
  type ContextPendingAnswer,
  type ContextPendingFacts,
  type ContextPendingOutcome,
  type LocalActionSeams,
} from "./conversation-local-actions.js";

/** The seams a page can offer, with spies for the verbs this file watches. */
function seamsOf(overrides: Partial<LocalActionSeams> = {}): LocalActionSeams {
  return {
    conversationId: "conv-1",
    clearDraft: vi.fn(),
    openCommandMenu: vi.fn(),
    ...overrides,
  };
}

describe("runLocalAction: the context window write", () => {
  it("applies the window the reader typed and clears the line", () => {
    const apply = vi.fn();
    const seams = seamsOf({ commandWords: ["200k"], contextLimit: { apply } });

    expect(runLocalAction("context-limit", seams)).toEqual({
      kind: "context-limit-applied",
      tokens: 200_000,
      reset: false,
      override: false,
    });
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith({ tokens: 200_000, reset: false, override: false });
    expect(seams.clearDraft).toHaveBeenCalledTimes(1);
  });

  it("carries the override the reader asked for", () => {
    const apply = vi.fn();
    const seams = seamsOf({
      commandWords: ["20k", "--override"],
      contextLimit: { defaultWindow: 200_000, apply },
    });

    expect(runLocalAction("context-limit", seams)).toEqual({
      kind: "context-limit-applied",
      tokens: 20_000,
      reset: false,
      override: true,
    });
    expect(apply).toHaveBeenCalledWith({ tokens: 20_000, reset: false, override: true });
  });

  it("passes a reset through as the model's own default, not as a number it invented", () => {
    const apply = vi.fn();
    const seams = seamsOf({ commandWords: [], contextLimit: { defaultWindow: 128_000, apply } });

    expect(runLocalAction("context-limit", seams)).toEqual({
      kind: "context-limit-applied",
      tokens: 128_000,
      reset: true,
      override: false,
    });
    expect(apply).toHaveBeenCalledWith({ tokens: 128_000, reset: true, override: false });
  });

  it("refuses a window below the floor without reaching the host, and keeps the line", () => {
    const apply = vi.fn();
    const seams = seamsOf({ commandWords: ["20k"], contextLimit: { apply } });

    expect(runLocalAction("context-limit", seams)).toEqual({
      kind: "context-limit-refused",
      refusal: { kind: "below-minimum", tokens: 20_000 },
    });
    expect(apply).not.toHaveBeenCalled();
    // The sentence names a number the reader can change, so clearing the box
    // would make them retype the command to fix it.
    expect(seams.clearDraft).not.toHaveBeenCalled();
  });

  it("applies the floor itself", () => {
    const apply = vi.fn();
    const seams = seamsOf({
      commandWords: [String(MIN_CONTEXT_WINDOW_TOKENS)],
      contextLimit: { apply },
    });

    expect(runLocalAction("context-limit", seams).kind).toBe("context-limit-applied");
  });

  it("refuses a reset when the host knows no default window", () => {
    const apply = vi.fn();
    const seams = seamsOf({ commandWords: [], contextLimit: { apply } });

    expect(runLocalAction("context-limit", seams)).toEqual({
      kind: "context-limit-refused",
      refusal: { kind: "no-default-window" },
    });
    expect(apply).not.toHaveBeenCalled();
  });

  it("says it cannot apply anything when the host has no write", () => {
    const seams = seamsOf({ commandWords: ["200k"] });

    expect(runLocalAction("context-limit", seams)).toEqual({
      kind: "unsupported",
      reason: "context-limit-unwired",
    });
    expect(seams.clearDraft).not.toHaveBeenCalled();
  });

  it("does not read a host that passes no words as a reset", () => {
    // The difference between "the reader typed nothing" and "this host does not
    // carry the line" is the difference between a write and none at all.
    const apply = vi.fn();
    const seams = seamsOf({ contextLimit: { defaultWindow: 128_000, apply } });

    expect(runLocalAction("context-limit", seams)).toEqual({
      kind: "unsupported",
      reason: "context-limit-unwired",
    });
    expect(apply).not.toHaveBeenCalled();
    expect(seams.clearDraft).not.toHaveBeenCalled();
  });
});

describe("runLocalAction: the pending prefix report", () => {
  it("says this build has no report rather than an empty one", () => {
    // No reader on this page means nobody asked. The honest answer is a reason,
    // not "nothing is pending".
    const seams = seamsOf();

    expect(runLocalAction("context-pending", seams)).toEqual({
      kind: "unsupported",
      reason: "context-pending-unavailable",
    });
    expect(seams.clearDraft).not.toHaveBeenCalled();
  });

  it("asks the host once a reader exists, and hands back its answer", async () => {
    const ask = vi.fn().mockResolvedValue(answered({ hasPending: true, memoryReachable: true }));
    const seams = seamsOf({ contextPending: { ask } });

    const outcome = runLocalAction("context-pending", seams);

    expect(ask).toHaveBeenCalledTimes(1);
    expect(seams.clearDraft).toHaveBeenCalledTimes(1);

    if (outcome.kind !== "context-pending-requested") throw new Error("not requested");

    await expect(outcome.pending).resolves.toEqual({
      kind: "context-pending-found",
      facts: factsOf({ hasPending: true, memoryReachable: true }),
    });
  });

  it("reads no arguments of its own, so the words change nothing", () => {
    const ask = vi.fn().mockResolvedValue(answered());
    const seams = seamsOf({ commandWords: ["full"], contextPending: { ask } });

    expect(runLocalAction("context-pending", seams).kind).toBe("context-pending-requested");
  });
});

describe("classifyContextPending: no change versus no answer", () => {
  // The distinction this surface exists for. A refusal is never an empty list:
  // the engine answers a backend without a frozen prefix with `success: false`,
  // and reporting that as "nothing is pending" would claim the prefix is clean
  // when nobody looked at it.
  it("keeps a refused question unavailable instead of reading it as no change", () => {
    expect(
      classifyContextPending({
        kind: "refused",
        unsupported: true,
        reason:
          "the engine refused request r-1: not_supported: context_pending requires the local backend",
      }),
    ).toEqual({
      kind: "context-pending-unavailable",
      refusal: {
        kind: "unsupported",
        reason:
          "the engine refused request r-1: not_supported: context_pending requires the local backend",
      },
    });
  });

  it("keeps a refusal that is not 'unsupported' unavailable too", () => {
    // `not_found:` and `not_available:` are the engine answering "no", not a
    // missing capability, and neither is an empty list either.
    expect(
      classifyContextPending({
        kind: "refused",
        unsupported: false,
        reason: "not_found: conversation c-1 not found",
      }),
    ).toEqual({
      kind: "context-pending-unavailable",
      refusal: { kind: "refused", reason: "not_found: conversation c-1 not found" },
    });
  });

  it("keeps a silent question unavailable and never calls it unsupported", () => {
    // A timeout is not a measurement of what the engine offers.
    expect(classifyContextPending({ kind: "no-answer", reason: "TIMEOUT" })).toEqual({
      kind: "context-pending-unavailable",
      refusal: { kind: "no-answer", reason: "TIMEOUT" },
    });
  });

  it("reads a matching prefix as no change when the memory delta was read", async () => {
    await expect(askAnswered({ hasPending: false, memoryReachable: true })).resolves.toEqual({
      kind: "context-pending-none",
      facts: factsOf({ hasPending: false, memoryReachable: true }),
    });
  });

  it("reads a report with memory out of play as no change", async () => {
    // `memoryReachable` absent does not mean the memory matched; it means memory
    // takes no part in this comparison, and the rest matched.
    await expect(askAnswered({ hasPending: false })).resolves.toEqual({
      kind: "context-pending-none",
      facts: factsOf({ hasPending: false }),
    });
  });

  it("says a conversation has no frozen prefix instead of saying nothing is waiting", async () => {
    // The engine's own interface draws this line: a conversation without a frozen
    // prefix has nothing registered to compare, so `unapplied_commits: []` here
    // means nothing at all.
    await expect(askAnswered({ hasSnapshot: false, hasPending: false })).resolves.toEqual({
      kind: "context-pending-no-snapshot",
      facts: factsOf({ hasSnapshot: false, hasPending: false }),
    });
  });

  it("keeps an unreadable memory delta unavailable even though hasPending is false", async () => {
    // The engine reports `hasPending: false` here, because a delta it could not
    // read is not a change it can see. Saying "nothing is waiting" would answer
    // a question the report itself says it could not.
    await expect(askAnswered({ hasPending: false, memoryReachable: false })).resolves.toEqual({
      kind: "context-pending-unavailable",
      refusal: { kind: "unknown", reason: "the memory delta could not be read" },
    });
  });

  it("still reports a known pending change when the memory half was unreadable", async () => {
    await expect(askAnswered({ hasPending: true, memoryReachable: false })).resolves.toEqual({
      kind: "context-pending-found",
      facts: factsOf({ hasPending: true, memoryReachable: false }),
    });
  });

  it("carries uncommitted memory edits instead of drawing the report as clean", async () => {
    // `dirty` is not a registered change, so it does not make the report pending;
    // it travels so a renderer can say what it means rather than "nothing to do".
    await expect(askAnswered({ hasPending: false, dirty: true })).resolves.toEqual({
      kind: "context-pending-none",
      facts: factsOf({ hasPending: false, dirty: true }),
    });
  });

  it("carries a tool-declaration change whose name lists are both empty", async () => {
    // `hasPending` can be true with no added or removed names: the declarations
    // changed and every name stayed. The lists travel so a renderer cannot draw
    // the empty pair as "nothing changed".
    const tools = { changed: true, added: [], removed: [] };

    await expect(askAnswered({ hasPending: true, tools })).resolves.toEqual({
      kind: "context-pending-found",
      facts: factsOf({ hasPending: true, tools }),
    });
  });

  it("keeps a reader that throws unavailable rather than empty", async () => {
    const seam = {
      ask: (): Promise<ContextPendingAnswer> => {
        throw new Error("the command channel is not available");
      },
    };

    await expect(askContextPending(seam)).resolves.toEqual({
      kind: "context-pending-unavailable",
      refusal: { kind: "no-answer", reason: "the command channel is not available" },
    });
  });

  it("keeps a promise that rejects unavailable rather than empty", async () => {
    const seam = {
      ask: (): Promise<ContextPendingAnswer> => Promise.reject(new Error("socket closed")),
    };

    await expect(askContextPending(seam)).resolves.toEqual({
      kind: "context-pending-unavailable",
      refusal: { kind: "no-answer", reason: "socket closed" },
    });
  });
});

/** One report, with the flags and names a row cares about. */
function factsOf(overrides: Partial<ContextPendingFacts> = {}): ContextPendingFacts {
  return {
    hasSnapshot: true,
    hasPending: false,
    dirty: false,
    tools: { changed: false, added: [], removed: [] },
    ...overrides,
  };
}

/** One engine answer carrying the given report. */
function answered(overrides: Partial<ContextPendingFacts> = {}): ContextPendingAnswer {
  return { kind: "report", report: factsOf(overrides) };
}

/** The outcome of one answered question, for the classification rows. */
function askAnswered(overrides: Partial<ContextPendingFacts> = {}): Promise<ContextPendingOutcome> {
  return askContextPending({ ask: () => Promise.resolve(answered(overrides)) });
}

describe("runLocalAction: the rows that were already here", () => {
  it("opens the page a reading command names", () => {
    const openPage = vi.fn();
    const seams = seamsOf({ openPage });

    expect(runLocalAction("usage-section", seams)).toEqual({ kind: "done" });
    expect(openPage).toHaveBeenCalledWith("context", {
      conversationId: "conv-1",
      section: "usage",
    });
    expect(seams.clearDraft).toHaveBeenCalledTimes(1);
  });

  it("opens the command list and clears the line", () => {
    const seams = seamsOf();

    expect(runLocalAction("command-list", seams)).toEqual({ kind: "done" });
    expect(seams.openCommandMenu).toHaveBeenCalledTimes(1);
  });

  it("leaves a compaction alone when the host has no entry for it", () => {
    const seams = seamsOf();

    expect(runLocalAction("compaction", seams)).toEqual({ kind: "none" });
    expect(seams.clearDraft).not.toHaveBeenCalled();
  });
});

describe("runLocalAction: the pair the reading commands open with", () => {
  it("carries the page's own agent beside the conversation", () => {
    const openPage = vi.fn();
    const seams = seamsOf({ agentId: "agent-b", openPage });

    expect(runLocalAction("usage-section", seams)).toEqual({ kind: "done" });
    // Agent B's pane opened agent B's `default`; the page it opens must be
    // scoped by the pair, not by the window's agent.
    expect(openPage).toHaveBeenCalledWith("context", {
      agentId: "agent-b",
      conversationId: "conv-1",
      section: "usage",
    });
  });

  it("omits the agent when the page cannot name one", () => {
    const openPage = vi.fn();
    const seams = seamsOf({ agentId: null, openPage });

    runLocalAction("context-page", seams);

    // No agent is not "the window's agent": naming one here would bind the
    // opened page to a conversation that may belong to somebody else.
    expect(openPage).toHaveBeenCalledWith("context", { conversationId: "conv-1" });
  });
});
