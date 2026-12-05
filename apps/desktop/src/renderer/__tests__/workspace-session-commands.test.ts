/**
 * The workspace session actions: one create, one resume, and their guards.
 *
 * The create half is the bookkeeping a surface must not own itself. One request
 * per agent may travel, the answer is attributed to the agent that asked even
 * when the window moved meanwhile, and the one answer that may have created a
 * conversation is remembered as a question the next request has to settle. These
 * cases pin each of those transitions on the action alone, with no DOM and no
 * bridge.
 *
 * The resume half is the listing read, narrowed. A bare request offers the page
 * back, a named one is found only by paging the listing the window already reads,
 * and a row that names another agent is never adopted as the target. The page's
 * own title and the test's cursor values are the only data; nothing here writes.
 */

import { describe, expect, it } from "vitest";

import type { ConversationListRequest } from "../workspace-conversation-list-state.js";
import {
  createWorkspaceSessionCommands,
  type WorkspaceCreateRequest,
} from "../workspace-session-commands.js";

/** A promise a case settles by hand, so a request can be held in flight. */
interface Deferred {
  readonly promise: Promise<unknown>;
  readonly resolve: (value: unknown) => void;
}

/**
 * @returns a promise and the resolver that settles it
 */
function deferred(): Deferred {
  let resolve: (value: unknown) => void = () => undefined;
  const promise = new Promise<unknown>((settle) => {
    resolve = settle;
  });

  return { promise, resolve };
}

/** One listing page, as the main process answers it. */
function page(rows: readonly unknown[], next: string | null = null): unknown {
  return { ok: true, rows, next };
}

/** The answers one case wires, and what the action did with them. */
interface Harness {
  readonly commands: ReturnType<typeof createWorkspaceSessionCommands>;
  readonly creates: WorkspaceCreateRequest[];
  readonly reads: ConversationListRequest[];
  readonly busy: boolean[];
  /** The generation the action reads; a case moves it to mean "the target changed". */
  readonly state: { generation: number };
}

/**
 * Build one action over recorded channels.
 *
 * @param answers per-case answers; a test that wires none gets a created answer
 *   and an empty listing
 * @returns the action and the calls it made
 */
function harness(
  answers: {
    readonly create?: (request: WorkspaceCreateRequest) => Promise<unknown>;
    readonly read?: (request: ConversationListRequest) => Promise<unknown>;
    readonly agent?: () => string | null;
    readonly available?: () => boolean;
  } = {},
): Harness {
  const creates: WorkspaceCreateRequest[] = [];
  const reads: ConversationListRequest[] = [];
  const busy: boolean[] = [];
  const state = { generation: 0 };

  const commands = createWorkspaceSessionCommands({
    available: answers.available ?? (() => true),
    createConversation: (request) => {
      creates.push(request);

      return answers.create?.(request) ?? Promise.resolve({ ok: true, conversationId: "made" });
    },
    readConversations: (request) => {
      reads.push(request);

      return answers.read?.(request) ?? Promise.resolve(page([]));
    },
    currentAgentId: answers.agent ?? (() => "agent-alpha"),
    generation: () => state.generation,
    onBusyChange: (value) => busy.push(value),
  });

  return { commands, creates, reads, busy, state };
}

describe("workspace session create", () => {
  it("names the conversation the creator made and reports the reused flag", async () => {
    const test = harness({
      create: () =>
        Promise.resolve({ ok: true, conversationId: "made", reused: true, zeroHistory: true }),
    });

    await expect(test.commands.create("agent-alpha")).resolves.toEqual({
      status: "created",
      agentId: "agent-alpha",
      conversationId: "made",
      reused: true,
    });
    expect(test.creates).toEqual([{ agentId: "agent-alpha", retry: false }]);
    expect(test.busy).toEqual([true, false]);
  });

  it("treats a reused answer without the flag as a create", async () => {
    const test = harness({ create: () => Promise.resolve({ ok: true, conversationId: "made" }) });

    await expect(test.commands.create("agent-alpha")).resolves.toMatchObject({
      status: "created",
      reused: false,
    });
  });

  it("asks once while one request travels and refuses the duplicate", async () => {
    const receipt = deferred();
    const test = harness({ create: () => receipt.promise });

    const first = test.commands.create("agent-alpha");
    await Promise.resolve();

    expect(test.commands.isCreating("agent-alpha")).toBe(true);

    await expect(test.commands.create("agent-alpha")).resolves.toEqual({
      status: "refused",
      agentId: "agent-alpha",
      code: "in-flight",
    });
    expect(test.creates).toHaveLength(1);

    receipt.resolve({ ok: true, conversationId: "made" });

    await expect(first).resolves.toMatchObject({ status: "created", conversationId: "made" });
    expect(test.commands.isCreating("agent-alpha")).toBe(false);
    expect(test.busy).toEqual([true, false]);
  });

  it("asks the main process to forget an unattributed create on the next request", async () => {
    const test = harness({
      create: () =>
        Promise.resolve({ ok: false, code: "uncertain", detail: "the write may have landed" }),
    });

    await expect(test.commands.create("agent-alpha")).resolves.toMatchObject({
      status: "unknown",
      code: "uncertain",
    });
    await expect(test.commands.create("agent-alpha")).resolves.toMatchObject({
      status: "unknown",
      code: "uncertain",
    });

    // The question is remembered by the same action, which is what lets the
    // second request carry the retry flag the main process needs to settle it.
    expect(test.creates.map((request) => request.retry)).toEqual([false, true]);
  });

  it("clears the retry question once a create is attributed", async () => {
    let answer: Promise<unknown> = Promise.resolve({
      ok: false,
      code: "uncertain",
      detail: "the write may have landed",
    });
    const test = harness({ create: () => answer });

    await test.commands.create("agent-alpha");
    answer = Promise.resolve({ ok: true, conversationId: "made" });
    await test.commands.create("agent-alpha");
    await test.commands.create("agent-alpha");

    expect(test.creates.map((request) => request.retry)).toEqual([false, true, false]);
  });

  it("maps the closed refusals and keeps an unrecognised code a refusal", async () => {
    const locked = harness({
      create: () => Promise.resolve({ ok: false, code: "locked", detail: "the creator is locked" }),
    });
    await expect(locked.commands.create("agent-alpha")).resolves.toEqual({
      status: "refused",
      agentId: "agent-alpha",
      code: "locked",
    });

    const failed = harness({
      create: () => Promise.resolve({ ok: false, code: "failed", detail: "the attempt failed" }),
    });
    await expect(failed.commands.create("agent-alpha")).resolves.toEqual({
      status: "refused",
      agentId: "agent-alpha",
      code: "failed",
    });

    const newer = harness({
      create: () => Promise.resolve({ ok: false, code: "a-code-from-a-newer-build" }),
    });
    await expect(newer.commands.create("agent-alpha")).resolves.toEqual({
      status: "refused",
      agentId: "agent-alpha",
      code: "failed",
    });
  });

  it("reports a channel failure and a malformed receipt as unknown outcomes", async () => {
    const rejected = harness({
      create: () => Promise.reject(new Error("the bridge could not carry the request")),
    });
    await expect(rejected.commands.create("agent-alpha")).resolves.toEqual({
      status: "unknown",
      agentId: "agent-alpha",
      code: "transport",
    });

    const noId = harness({ create: () => Promise.resolve({ ok: true }) });
    await expect(noId.commands.create("agent-alpha")).resolves.toEqual({
      status: "unknown",
      agentId: "agent-alpha",
      code: "malformed",
    });

    const notAnObject = harness({ create: () => Promise.resolve("no receipt") });
    await expect(notAnObject.commands.create("agent-alpha")).resolves.toEqual({
      status: "unknown",
      agentId: "agent-alpha",
      code: "malformed",
    });
  });

  it("drops an answer whose target moved, but still remembers its question", async () => {
    const receipt = deferred();
    const test = harness({ create: () => receipt.promise });

    const request = test.commands.create("agent-alpha");
    await Promise.resolve();

    test.state.generation += 1;
    receipt.resolve({ ok: false, code: "uncertain", detail: "the write may have landed" });

    await expect(request).resolves.toEqual({
      status: "unknown",
      agentId: "agent-alpha",
      code: "target-changed",
    });

    // The question belongs to the agent the request named, so the next request
    // for it still asks the main process to settle it.
    await test.commands.create("agent-alpha");

    expect(test.creates.map((entry) => entry.retry)).toEqual([false, true]);
  });

  it("refuses without an agent and without a bridge, sending nothing", async () => {
    const test = harness();

    await expect(test.commands.create(null)).resolves.toEqual({
      status: "refused",
      agentId: null,
      code: "no-agent",
    });
    await expect(test.commands.create("  ")).resolves.toEqual({
      status: "refused",
      agentId: null,
      code: "no-agent",
    });
    expect(test.creates).toEqual([]);

    const noBridge = harness({ available: () => false });
    await expect(noBridge.commands.create("agent-alpha")).resolves.toEqual({
      status: "refused",
      agentId: "agent-alpha",
      code: "unavailable",
    });
    expect(noBridge.creates).toEqual([]);
    expect(noBridge.busy).toEqual([]);
  });

  it("stops publishing and drops a late answer after disposal", async () => {
    const receipt = deferred();
    const test = harness({ create: () => receipt.promise });

    const request = test.commands.create("agent-alpha");
    await Promise.resolve();

    test.commands.dispose();
    receipt.resolve({ ok: true, conversationId: "made" });

    await expect(request).resolves.toEqual({
      status: "unknown",
      agentId: "agent-alpha",
      code: "target-changed",
    });
    expect(test.busy).toEqual([true]);
    expect(test.commands.isCreating("agent-alpha")).toBe(false);

    await expect(test.commands.create("agent-alpha")).resolves.toMatchObject({
      status: "unknown",
      code: "target-changed",
    });
  });
});

describe("workspace session resume", () => {
  const FIRST = [
    { conversationId: "conversation-1", title: "Release notes" },
    { conversationId: "conversation-2", title: "Weekly sync" },
  ];

  it("offers the first page back for a bare request", async () => {
    const test = harness({ read: () => Promise.resolve(page(FIRST, "cursor-1")) });

    await expect(test.commands.resolveResume()).resolves.toEqual({
      status: "choices",
      agentId: "agent-alpha",
      rows: [
        { agentId: "agent-alpha", conversationId: "conversation-1", title: "Release notes" },
        { agentId: "agent-alpha", conversationId: "conversation-2", title: "Weekly sync" },
      ],
      hasMore: true,
    });
    expect(test.reads).toEqual([{ agentId: "agent-alpha", after: null }]);
  });

  it("treats a blank argument as a bare request", async () => {
    const test = harness({ read: () => Promise.resolve(page(FIRST)) });

    await expect(test.commands.resolveResume("   ")).resolves.toMatchObject({
      status: "choices",
    });
  });

  it("resolves a named conversation to its owner and title", async () => {
    const test = harness({ read: () => Promise.resolve(page(FIRST)) });

    await expect(test.commands.resolveResume("conversation-2")).resolves.toEqual({
      status: "resolved",
      target: { agentId: "agent-alpha", conversationId: "conversation-2" },
      title: "Weekly sync",
    });
  });

  it("pages the listing until the named conversation is read", async () => {
    const test = harness({
      read: (request) =>
        request.after === null
          ? Promise.resolve(page(FIRST, "cursor-1"))
          : Promise.resolve(page([{ conversationId: "older", title: "Older" }])),
    });

    await expect(test.commands.resolveResume("older")).resolves.toEqual({
      status: "resolved",
      target: { agentId: "agent-alpha", conversationId: "older" },
      title: "Older",
    });
    expect(test.reads).toEqual([
      { agentId: "agent-alpha", after: null },
      { agentId: "agent-alpha", after: "cursor-1" },
    ]);
  });

  it("reports a conversation the listing does not carry as not found", async () => {
    const test = harness({ read: () => Promise.resolve(page(FIRST)) });

    await expect(test.commands.resolveResume("elsewhere")).resolves.toEqual({
      status: "not-found",
      agentId: "agent-alpha",
      conversationId: "elsewhere",
    });
  });

  it("never adopts a row that names another agent", async () => {
    const test = harness({
      read: () =>
        Promise.resolve(page([{ conversationId: "foreign", agentId: "agent-beta", title: "B" }])),
    });

    await expect(test.commands.resolveResume("foreign")).resolves.toEqual({
      status: "not-found",
      agentId: "agent-alpha",
      conversationId: "foreign",
    });
  });

  it("keeps the listing's refusal sentence", async () => {
    const test = harness({
      read: () => Promise.resolve({ ok: false, reason: "the engine is unavailable" }),
    });

    await expect(test.commands.resolveResume()).resolves.toEqual({
      status: "refused",
      agentId: "agent-alpha",
      code: "read-refused",
      reason: "the engine is unavailable",
    });
  });

  it("reports a channel failure and an unreadable answer as unknown", async () => {
    const rejected = harness({ read: () => Promise.reject(new Error("no channel")) });
    await expect(rejected.commands.resolveResume()).resolves.toEqual({
      status: "unknown",
      agentId: "agent-alpha",
      code: "transport",
    });

    const unreadable = harness({ read: () => Promise.resolve({ ok: true }) });
    await expect(unreadable.commands.resolveResume()).resolves.toEqual({
      status: "unknown",
      agentId: "agent-alpha",
      code: "malformed",
    });
  });

  it("drops a listing answer whose target moved", async () => {
    const receipt = deferred();
    const test = harness({ read: () => receipt.promise });

    const request = test.commands.resolveResume("conversation-1");
    await Promise.resolve();

    test.state.generation += 1;
    receipt.resolve(page(FIRST));

    await expect(request).resolves.toEqual({
      status: "unknown",
      agentId: "agent-alpha",
      code: "target-changed",
    });
  });

  it("refuses without an agent and without a bridge, reading nothing", async () => {
    const noAgent = harness({ agent: () => null });
    await expect(noAgent.commands.resolveResume()).resolves.toEqual({
      status: "refused",
      agentId: null,
      code: "no-agent",
      reason: null,
    });
    expect(noAgent.reads).toEqual([]);

    const noBridge = harness({ available: () => false });
    await expect(noBridge.commands.resolveResume()).resolves.toEqual({
      status: "refused",
      agentId: null,
      code: "unavailable",
      reason: null,
    });
    expect(noBridge.reads).toEqual([]);
  });
});

describe("workspace session resume on a pinned pane", () => {
  const WINDOW_AGENT = "agent-alpha";
  const PANE_AGENT = "agent-beta";
  const WINDOW_ROWS = [
    { conversationId: "alpha-1", title: "Alpha one" },
    { conversationId: "shared", title: "Window copy" },
  ];
  const PANE_ROWS = [
    { conversationId: "beta-1", title: "Beta one" },
    { conversationId: "shared", title: "Pane copy" },
  ];

  /**
   * Both agents' listings, each answered only for the agent that asked.
   *
   * @returns the action over a window that shows `agent-alpha`
   */
  function pinnedHarness(): Harness {
    return harness({
      agent: () => WINDOW_AGENT,
      read: (request) =>
        Promise.resolve(page(request.agentId === PANE_AGENT ? PANE_ROWS : WINDOW_ROWS)),
    });
  }

  it("lists the pinned agent's conversations for a bare request", async () => {
    const test = pinnedHarness();

    await expect(test.commands.resolveResume(null, PANE_AGENT)).resolves.toEqual({
      status: "choices",
      agentId: PANE_AGENT,
      rows: [
        { agentId: PANE_AGENT, conversationId: "beta-1", title: "Beta one" },
        { agentId: PANE_AGENT, conversationId: "shared", title: "Pane copy" },
      ],
      hasMore: false,
    });
    expect(test.reads).toEqual([{ agentId: PANE_AGENT, after: null }]);
  });

  it("resolves a named conversation inside the pinned agent's listing", async () => {
    const test = pinnedHarness();

    await expect(test.commands.resolveResume("shared", PANE_AGENT)).resolves.toEqual({
      status: "resolved",
      target: { agentId: PANE_AGENT, conversationId: "shared" },
      title: "Pane copy",
    });
    expect(test.reads.map((request) => request.agentId)).toEqual([PANE_AGENT]);
  });

  it("does not resolve a conversation only the window's agent lists", async () => {
    const test = pinnedHarness();

    await expect(test.commands.resolveResume("alpha-1", PANE_AGENT)).resolves.toEqual({
      status: "not-found",
      agentId: PANE_AGENT,
      conversationId: "alpha-1",
    });
    expect(test.reads.map((request) => request.agentId)).toEqual([PANE_AGENT]);
  });

  it("falls back to the window's agent when no pane owner is supplied", async () => {
    const test = pinnedHarness();

    await expect(test.commands.resolveResume("alpha-1")).resolves.toMatchObject({
      status: "resolved",
      target: { agentId: WINDOW_AGENT, conversationId: "alpha-1" },
    });
  });
});
