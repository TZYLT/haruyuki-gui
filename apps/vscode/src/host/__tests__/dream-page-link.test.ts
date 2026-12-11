/**
 * The dream page's host half as this shell composes it.
 *
 * The cases below pin what this module adds to the shared dream surface: where
 * the scope comes from, what the page is told when there is no confirmed pair,
 * which capability each verb issues, what an answer becomes on the page, and
 * that a write is answered by a read of the same source rather than by its own
 * receipt. A test that drove only the decoders could pass while the panel never
 * supplied a binding, and a test that mocked the command route could pass while
 * the wrong capability was named.
 */

import { describe, expect, it, vi } from "vitest";

import { DREAM_CAPABILITIES, type CommandCall, type CommandReply } from "@haruyuki/core";

import { createDreamPageLink, type DreamPageLink } from "../dream-page-link.js";

/** The pair every case runs as, when the host has confirmed one. */
const PAIR = { agentId: "agent-a", conversationId: "default" };

/** One successful command reply. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** One status payload the engine could answer. */
function statusAnswer(overrides: Record<string, unknown> = {}): unknown {
  return {
    success: true,
    status: { enabled: true, running: null, nextEligibleAt: null, lastRun: null, ...overrides },
  };
}

/** One settings payload the engine could answer. */
function settingsAnswer(overrides: Record<string, unknown> = {}): unknown {
  return {
    success: true,
    settings: {
      agent_id: PAIR.agentId,
      enabled: true,
      permissionMode: "standard",
      idleWindows: [],
      silenceMinutes: 0,
      pressureThreshold: 1_000,
      budgetFactor: 1,
      maxPerRun: 20_000,
      maxPerDay: null,
      timeLimitMinutes: null,
      tiers: { tidy: true, think: false, task: false, wander: false },
      autoTrigger: true,
      overBudgetApprovals: 0,
      ...overrides,
    },
  };
}

/** One note the queue could hold. */
function note(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    id: "note-1",
    createdAt: 10,
    author: "user",
    text: "remember",
    source: {},
    ...overrides,
  };
}

/** The harness one case drives. */
interface Harness {
  readonly link: DreamPageLink;
  readonly posted: Record<string, unknown>[];
  readonly calls: CommandCall[];
  readonly invoke: ReturnType<typeof vi.fn>;
  readonly log: ReturnType<typeof vi.fn>;
  /** Every status the link handed to the notification half, with its scope. */
  readonly observed: { readonly status: unknown; readonly scope: unknown }[];
  /** Replace the binding the link reads on the next request. */
  bind(pair: typeof PAIR | null): void;
  /** Settle on a pair the way the conversation feed announces one. */
  settle(pair: typeof PAIR | null): void;
}

/**
 * Build one link over recording ports.
 *
 * @param options the reply to answer commands with
 * @returns the link and everything it was handed
 */
function harness(options: { readonly reply?: (call: CommandCall) => CommandReply } = {}): Harness {
  const posted: Record<string, unknown>[] = [];
  const calls: CommandCall[] = [];
  const observed: { readonly status: unknown; readonly scope: unknown }[] = [];
  const watchers = new Set<() => void>();
  let pair: typeof PAIR | null = PAIR;

  const invoke = vi.fn(async (call: CommandCall): Promise<CommandReply> => {
    calls.push(call);

    return options.reply?.(call) ?? answered(statusAnswer());
  });

  const log = vi.fn();

  const link = createDreamPageLink({
    post: (message) => {
      posted.push(message as Record<string, unknown>);
    },
    invoke,
    binding: () => pair,
    onBindingChange: (listener) => {
      watchers.add(listener);

      return () => {
        watchers.delete(listener);
      };
    },
    observeStatus: (status, scope) => {
      observed.push({ status, scope });
    },
    log,
  });

  return {
    link,
    posted,
    calls,
    invoke,
    log,
    observed,
    bind(next): void {
      pair = next;
    },
    settle(next): void {
      pair = next;

      for (const watcher of [...watchers]) watcher();
    },
  };
}

/** The last answer the link posted, or a failure when it posted none. */
function last(test: Harness): Record<string, unknown> {
  const answer = test.posted.at(-1);

  if (answer === undefined) throw new Error("the link posted no answer");

  return answer;
}

describe("the dream page's reads", () => {
  it("reads the status for the pair the host confirmed", async () => {
    const test = harness();

    test.link.receive({ kind: "dream.page.read", requestId: "read-1", reading: "status" });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    // The pair is the host's, never the frame's: the request named no agent.
    expect(test.calls[0]).toEqual({
      capability: DREAM_CAPABILITIES.status,
      body: {},
      runtime: { agent_id: PAIR.agentId, conversation_id: PAIR.conversationId },
    });

    expect(last(test)).toEqual({
      kind: "dream.page.reading",
      requestId: "read-1",
      scope: PAIR,
      result: {
        reading: "status",
        value: { enabled: true, running: null, nextEligibleAt: null, lastRun: null },
      },
    });
  });

  it("answers a missing binding without sending anything", async () => {
    const test = harness();

    test.bind(null);

    test.link.receive({ kind: "dream.page.read", requestId: "read-1", reading: "notes" });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.invoke).not.toHaveBeenCalled();
    expect(last(test)).toEqual({
      kind: "dream.page.failed",
      requestId: "read-1",
      scope: null,
      failure: {
        kind: "transport",
        message: "This dream page has no confirmed conversation, so nothing was read.",
        engineText: null,
      },
    });
  });

  it("keeps an empty queue distinct from a refused reading", async () => {
    const test = harness({ reply: () => answered({ success: true, notes: [] }) });

    test.link.receive({ kind: "dream.page.read", requestId: "read-1", reading: "notes" });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(last(test)).toEqual({
      kind: "dream.page.reading",
      requestId: "read-1",
      scope: PAIR,
      result: { reading: "notes", notes: [] },
    });
  });

  it("keeps the engine's own sentence for a refusal", async () => {
    const test = harness({
      reply: () => answered({ success: false, error: "dream is disabled for this agent" }),
    });

    test.link.receive({ kind: "dream.page.read", requestId: "read-1", reading: "settings" });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(last(test)).toEqual({
      kind: "dream.page.failed",
      requestId: "read-1",
      scope: PAIR,
      failure: {
        kind: "refused",
        message: "The engine declined the dream request.",
        engineText: "dream is disabled for this agent",
      },
    });
  });

  it("classifies a capability this build does not offer as a build problem", async () => {
    const test = harness({
      reply: () => ({
        ok: false,
        code: "COMMAND_CAPABILITY_UNAVAILABLE",
        detail: "the runtime does not offer this capability",
      }),
    });

    test.link.receive({ kind: "dream.page.read", requestId: "read-1", reading: "status" });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(last(test)).toMatchObject({
      kind: "dream.page.failed",
      failure: {
        kind: "engine",
        message: "the runtime does not offer this capability",
        engineText: null,
      },
    });
  });

  it("tells a malformed answer apart from a refusal", async () => {
    // A status member that is present but is not a status block: the answer
    // arrived, and what it says cannot be read. (An absent member is pinned
    // separately below.)
    const test = harness({ reply: () => answered({ status: 42 }) });

    test.link.receive({ kind: "dream.page.read", requestId: "read-1", reading: "status" });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(last(test)).toMatchObject({
      kind: "dream.page.failed",
      failure: { kind: "malformed", message: "The dream answer could not be read." },
    });
  });

  it("reports a scope with no dream port rather than an empty reading", async () => {
    const test = harness({ reply: () => answered({ success: true, status: null }) });

    test.link.receive({ kind: "dream.page.read", requestId: "read-1", reading: "status" });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(last(test)).toMatchObject({
      kind: "dream.page.failed",
      failure: { kind: "engine", message: "This agent has no dream status to read." },
    });
  });

  it("reports an answer with no reading in it as unreadable, not as a missing port", async () => {
    // `null` is the capability's own "no port"; an absent member is a reply that
    // said nothing about the reading, so it must not be drawn as the engine
    // stating there is nothing to show.
    const test = harness({ reply: () => answered({}) });

    test.link.receive({ kind: "dream.page.read", requestId: "read-1", reading: "status" });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(last(test)).toMatchObject({
      kind: "dream.page.failed",
      failure: { kind: "malformed", message: "The dream answer could not be read." },
    });
  });

  it("answers a frame it cannot read instead of dropping it", async () => {
    const test = harness();

    test.link.receive({ kind: "dream.page.read", requestId: "read-1", reading: "history" });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.invoke).not.toHaveBeenCalled();
    expect(last(test)).toMatchObject({
      kind: "dream.page.failed",
      failure: { kind: "invalid", message: "The dream request could not be read." },
    });
  });
});

describe("the dream page's settings write", () => {
  it("answers the fresh read that agrees with the patch", async () => {
    const test = harness({ reply: () => answered(settingsAnswer({ maxPerRun: 30_000 })) });

    test.link.receive({
      kind: "dream.page.write-settings",
      requestId: "write-1",
      patch: { enabled: true, maxPerRun: 30_000, tiers: { tidy: true, think: false } },
    });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    // One write, then one read of the same source: the receipt is never the value.
    expect(test.calls.map((call) => call.capability)).toEqual([
      DREAM_CAPABILITIES.setSettings,
      DREAM_CAPABILITIES.settings,
    ]);
    expect(test.calls[0]?.body).toEqual({
      settings: { enabled: true, maxPerRun: 30_000, tiers: { tidy: true, think: false } },
      scope: "agent",
    });
    expect(last(test)).toMatchObject({
      kind: "dream.page.written",
      result: { write: "settings", value: { enabled: true, maxPerRun: 30_000 } },
    });
  });

  it("refuses to report a write the fresh read does not carry", async () => {
    const test = harness({ reply: () => answered(settingsAnswer({ maxPerRun: 20_000 })) });

    test.link.receive({
      kind: "dream.page.write-settings",
      requestId: "write-1",
      patch: { enabled: true, maxPerRun: 30_000, tiers: { tidy: true } },
    });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(last(test)).toMatchObject({
      kind: "dream.page.failed",
      failure: {
        kind: "engine",
        message:
          "The engine answered the settings write, but the settings it now reports do not carry the values that were written.",
      },
    });
  });

  it("reports a read-back that did not land as an unconfirmed save", async () => {
    const test = harness({
      reply: (call) =>
        call.capability === DREAM_CAPABILITIES.setSettings
          ? answered(settingsAnswer())
          : { ok: false, code: "TIMEOUT", detail: "timed out reading settings" },
    });

    test.link.receive({
      kind: "dream.page.write-settings",
      requestId: "write-1",
      patch: { enabled: true, maxPerRun: 20_000, tiers: { tidy: true } },
    });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(last(test)).toMatchObject({
      kind: "dream.page.failed",
      failure: {
        kind: "transport",
        message: "The settings write was answered, but the settings could not be read back.",
        engineText: null,
      },
    });
  });

  it("refuses an out-of-bounds budget before sending anything", async () => {
    const test = harness();

    test.link.receive({
      kind: "dream.page.write-settings",
      requestId: "write-1",
      patch: { enabled: true, maxPerRun: 0, tiers: {} },
    });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.invoke).not.toHaveBeenCalled();
    expect(last(test)).toMatchObject({
      kind: "dream.page.failed",
      failure: { kind: "invalid" },
    });
  });
});

describe("the dream page's queue writes", () => {
  it("answers the note the follow-up read lists, not the write receipt", async () => {
    const test = harness({
      reply: (call) =>
        call.capability === DREAM_CAPABILITIES.appendNote
          ? answered({ success: true, note: note() })
          : answered({ success: true, notes: [note({ text: "read back" })] }),
    });

    test.link.receive({
      kind: "dream.page.add-note",
      requestId: "note-1",
      text: "remember",
      queuedNotes: 0,
    });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.calls.map((call) => call.capability)).toEqual([
      DREAM_CAPABILITIES.appendNote,
      DREAM_CAPABILITIES.notes,
    ]);
    expect(test.calls[0]?.body).toEqual({ text: "remember" });
    expect(last(test)).toMatchObject({
      kind: "dream.page.written",
      result: { write: "note-added", note: { id: "note-1", text: "read back" } },
    });
  });

  it("refuses to confirm an append the queue does not list", async () => {
    const test = harness({
      reply: (call) =>
        call.capability === DREAM_CAPABILITIES.appendNote
          ? answered({ success: true, note: note() })
          : answered({ success: true, notes: [] }),
    });

    test.link.receive({
      kind: "dream.page.add-note",
      requestId: "note-1",
      text: "remember",
      queuedNotes: 0,
    });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(last(test)).toMatchObject({
      kind: "dream.page.failed",
      failure: {
        kind: "engine",
        message: "The queue answered the append, but its own read does not list the note.",
      },
    });
  });

  it("confirms a removal the follow-up read shows gone", async () => {
    const test = harness({
      reply: (call) =>
        call.capability === DREAM_CAPABILITIES.removeNote
          ? answered({ success: true, deleted: true })
          : answered({ success: true, notes: [] }),
    });

    test.link.receive({ kind: "dream.page.remove-note", requestId: "note-1", noteId: "note-1" });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.calls[0]).toEqual({
      capability: DREAM_CAPABILITIES.removeNote,
      body: { note_id: "note-1" },
      runtime: { agent_id: PAIR.agentId, conversation_id: PAIR.conversationId },
    });
    expect(last(test)).toMatchObject({
      kind: "dream.page.written",
      result: { write: "note-removed", deleted: true },
    });
  });

  it("refuses to confirm a removal the queue still lists", async () => {
    const test = harness({
      reply: (call) =>
        call.capability === DREAM_CAPABILITIES.removeNote
          ? answered({ success: true, deleted: true })
          : answered({ success: true, notes: [note()] }),
    });

    test.link.receive({ kind: "dream.page.remove-note", requestId: "note-1", noteId: "note-1" });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(last(test)).toMatchObject({
      kind: "dream.page.failed",
      failure: {
        kind: "engine",
        message: "The queue answered the removal, but its own read still lists the note.",
      },
    });
  });

  it("refuses a note past the queue cap without sending it", async () => {
    const test = harness();

    test.link.receive({
      kind: "dream.page.add-note",
      requestId: "note-1",
      text: "remember",
      queuedNotes: 50,
    });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.invoke).not.toHaveBeenCalled();
    expect(last(test)).toMatchObject({
      kind: "dream.page.failed",
      failure: { kind: "invalid" },
    });
  });
});

describe("the dream page's manual run", () => {
  /** One engine answer for a run that started. */
  function startedRun(overrides: Record<string, unknown> = {}): unknown {
    return { success: true, started: true, runId: "run-1", ...overrides };
  }

  /** A reply function that answers the run, its status and its queue. */
  function runReply(): (call: CommandCall) => CommandReply {
    return (call) => {
      if (call.capability === DREAM_CAPABILITIES.run) return answered(startedRun());
      if (call.capability === DREAM_CAPABILITIES.status) return answered(statusAnswer());
      if (call.capability === DREAM_CAPABILITIES.notes)
        return answered({ success: true, notes: [] });

      throw new Error(`unexpected capability ${call.capability}`);
    };
  }

  it("starts a run with the engine's own budget and answers its readings", async () => {
    const test = harness({ reply: runReply() });

    test.link.receive({ kind: "dream.page.run", requestId: "run-1", budgetTokens: null });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.calls.map((call) => call.capability)).toEqual([
      DREAM_CAPABILITIES.run,
      DREAM_CAPABILITIES.status,
      DREAM_CAPABILITIES.notes,
    ]);
    // No budget asked for: the body says nothing and the engine uses its own.
    expect(test.calls[0]?.body).toEqual({});
    expect(last(test)).toMatchObject({
      kind: "dream.page.written",
      requestId: "run-1",
      scope: PAIR,
      result: {
        write: "run",
        value: {
          started: true,
          runId: "run-1",
          status: { enabled: true, running: null, nextEligibleAt: null, lastRun: null },
          notes: [],
          readBackFailures: [],
        },
      },
    });
  });

  it("carries a typed budget on the request instead of dropping it", async () => {
    const test = harness({ reply: runReply() });

    test.link.receive({ kind: "dream.page.run", requestId: "run-1", budgetTokens: 40_000 });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.calls[0]?.body).toEqual({ budget_tokens: 40_000 });
  });

  it("refuses an out-of-bounds budget before sending anything", async () => {
    const test = harness();

    test.link.receive({ kind: "dream.page.run", requestId: "run-1", budgetTokens: 100_001 });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.invoke).not.toHaveBeenCalled();
    expect(last(test)).toMatchObject({
      kind: "dream.page.failed",
      requestId: "run-1",
      scope: PAIR,
      failure: {
        kind: "invalid",
        message: "A dream run budget may be at most 100000 tokens.",
      },
    });
  });

  it("treats started:false as a refusal carrying the engine's sentence", async () => {
    const test = harness({
      reply: () =>
        answered({ success: true, started: false, reason: "dream is disabled for this agent" }),
    });

    test.link.receive({ kind: "dream.page.run", requestId: "run-1", budgetTokens: null });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    // The launch reply is a successful answer that started nothing: a refusal,
    // and the only request sent is the one the engine declined.
    expect(test.calls.map((call) => call.capability)).toEqual([DREAM_CAPABILITIES.run]);
    expect(last(test)).toEqual({
      kind: "dream.page.failed",
      requestId: "run-1",
      scope: PAIR,
      failure: {
        kind: "refused",
        message: "The engine declined the dream run.",
        engineText: "dream is disabled for this agent",
      },
    });
  });

  it("keeps a started run started when a read-back did not land", async () => {
    const test = harness({
      reply: (call) => {
        if (call.capability === DREAM_CAPABILITIES.run) return answered(startedRun());
        if (call.capability === DREAM_CAPABILITIES.status) {
          return { ok: false, code: "TIMEOUT", detail: "timed out reading status" };
        }

        return answered({ success: true, notes: [] });
      },
    });

    test.link.receive({ kind: "dream.page.run", requestId: "run-1", budgetTokens: null });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    // The launch really happened, so the receipt stays started; only the reading
    // that did not arrive is named.
    expect(last(test)).toMatchObject({
      kind: "dream.page.written",
      result: {
        write: "run",
        value: {
          started: true,
          status: null,
          readBackFailures: [
            {
              kind: "transport",
              message: "The run started, but its status could not be read back.",
            },
          ],
        },
      },
    });
  });

  it("stamps a run answer with the pair the request started under", async () => {
    let release: (reply: CommandReply) => void = () => undefined;
    const slow = new Promise<CommandReply>((resolve) => {
      release = resolve;
    });
    const test = harness();

    test.invoke.mockImplementation(async (call: CommandCall) => {
      test.calls.push(call);

      if (call.capability === DREAM_CAPABILITIES.run) return slow;
      if (call.capability === DREAM_CAPABILITIES.status) return answered(statusAnswer());

      return answered({ success: true, notes: [] });
    });

    test.link.receive({ kind: "dream.page.run", requestId: "run-1", budgetTokens: null });

    // A re-bind while the run is out does not move the answer to the new pair.
    test.bind({ agentId: "agent-b", conversationId: "other" });
    release(answered(startedRun()));

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(last(test)).toMatchObject({
      kind: "dream.page.written",
      requestId: "run-1",
      scope: PAIR,
      result: { write: "run", value: { started: true } },
    });
  });
});

describe("the dream page's whole-queue clear", () => {
  it("answers the clear only after the queue reads back empty", async () => {
    const test = harness({
      reply: (call) =>
        call.capability === DREAM_CAPABILITIES.clearNotes
          ? answered({ success: true, cleared: 2 })
          : answered({ success: true, notes: [] }),
    });

    test.link.receive({ kind: "dream.page.clear-notes", requestId: "clear-1" });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.calls.map((call) => call.capability)).toEqual([
      DREAM_CAPABILITIES.clearNotes,
      DREAM_CAPABILITIES.notes,
    ]);
    expect(test.calls[0]?.body).toEqual({});
    expect(last(test)).toMatchObject({
      kind: "dream.page.written",
      result: { write: "notes-cleared", cleared: 2 },
    });
  });

  it("refuses an engine-declined clear and sends no confirming read", async () => {
    const test = harness({
      reply: () => answered({ success: false, error: "the queue rewrite failed" }),
    });

    test.link.receive({ kind: "dream.page.clear-notes", requestId: "clear-1" });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.calls.map((call) => call.capability)).toEqual([DREAM_CAPABILITIES.clearNotes]);
    expect(last(test)).toMatchObject({
      kind: "dream.page.failed",
      failure: {
        kind: "refused",
        message: "The engine declined the dream request.",
        engineText: "the queue rewrite failed",
      },
    });
  });

  it("refuses to claim an empty queue the follow-up read still lists", async () => {
    const test = harness({
      reply: (call) =>
        call.capability === DREAM_CAPABILITIES.clearNotes
          ? answered({ success: true, cleared: 1 })
          : answered({ success: true, notes: [note()] }),
    });

    test.link.receive({ kind: "dream.page.clear-notes", requestId: "clear-1" });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(last(test)).toMatchObject({
      kind: "dream.page.failed",
      failure: {
        kind: "engine",
        message: "The queue answered the clear, but its own read still lists notes.",
      },
    });
  });

  it("reports a clear whose confirming read did not land", async () => {
    const test = harness({
      reply: (call) =>
        call.capability === DREAM_CAPABILITIES.clearNotes
          ? answered({ success: true, cleared: 1 })
          : { ok: false, code: "NOT_CONNECTED", detail: "link is down" },
    });

    test.link.receive({ kind: "dream.page.clear-notes", requestId: "clear-1" });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(last(test)).toMatchObject({
      kind: "dream.page.failed",
      failure: {
        kind: "transport",
        message: "The notes may have been cleared, but the queue could not be read back.",
      },
    });
  });

  it("answers a clear with no confirmed pair without sending", async () => {
    const test = harness();

    test.bind(null);
    test.link.receive({ kind: "dream.page.clear-notes", requestId: "clear-1" });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.invoke).not.toHaveBeenCalled();
    expect(last(test)).toMatchObject({ kind: "dream.page.failed", scope: null });
  });
});

describe("the dream page's binding announcements", () => {
  it("states the pair when the conversation settles", () => {
    const test = harness();

    test.settle(PAIR);

    expect(last(test)).toEqual({ kind: "dream.page.binding", scope: PAIR });
  });

  it("states that the panel has no pair when the host has none", () => {
    const test = harness();

    test.settle(null);

    expect(last(test)).toEqual({
      kind: "dream.page.binding",
      scope: null,
      reason: "This dream page has no confirmed conversation, so nothing was read.",
    });
  });

  it("stamps an answer with the pair the request started under", async () => {
    let release: (reply: CommandReply) => void = () => undefined;

    const test = harness({
      reply: () => {
        throw new Error("not used");
      },
    });
    const slow = new Promise<CommandReply>((resolve) => {
      release = resolve;
    });

    test.invoke.mockImplementation(async (call: CommandCall) => {
      test.calls.push(call);

      return slow;
    });

    test.link.receive({ kind: "dream.page.read", requestId: "read-1", reading: "status" });

    // A re-bind while the read is out does not move the answer to the new pair.
    test.bind({ agentId: "agent-b", conversationId: "other" });

    release(answered(statusAnswer()));

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(last(test)).toMatchObject({ kind: "dream.page.reading", scope: PAIR });
  });

  it("drops a request nobody can answer without posting", () => {
    const test = harness();

    test.link.receive({ kind: "dream.page.read", reading: "status" });

    expect(test.posted).toHaveLength(0);
    expect(test.log).toHaveBeenCalledWith("DREAM_PAGE_UNANSWERABLE", { kind: "dream.page.read" });
  });

  it("stops answering after disposal", async () => {
    const test = harness();

    test.link.dispose();
    test.link.receive({ kind: "dream.page.read", requestId: "read-1", reading: "status" });

    expect(test.posted).toHaveLength(0);
    expect(test.invoke).not.toHaveBeenCalled();
  });
});

describe("the dream page's notification feed", () => {
  it("hands a status reading to the notification half with the confirmed pair", async () => {
    const test = harness();

    test.link.receive({ kind: "dream.page.read", requestId: "read-1", reading: "status" });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.observed).toEqual([
      {
        status: { enabled: true, running: null, nextEligibleAt: null, lastRun: null },
        scope: { agentId: PAIR.agentId, conversationId: PAIR.conversationId },
      },
    ]);
  });

  it("hands nothing over for a settings or note read", async () => {
    const test = harness();

    test.link.receive({ kind: "dream.page.read", requestId: "read-1", reading: "settings" });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.observed).toEqual([]);
  });

  it("hands nothing over when the reading failed", async () => {
    const test = harness({
      reply: () => ({ ok: false, code: "REJECTED", detail: "no dream port" }),
    });

    test.link.receive({ kind: "dream.page.read", requestId: "read-1", reading: "status" });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.observed).toEqual([]);
  });
});
