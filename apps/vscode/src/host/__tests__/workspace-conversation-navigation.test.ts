/**
 * The workspace conversation pages: scope, generation, cursor and the search
 * threshold.
 *
 * The engine is the shared workspace fixture, and the listing mapping under the
 * state is the real `listConversationPage`, so every case here crosses the seam
 * between the host and the core rather than asserting a mock of it.
 *
 * The claims, in the order they appear:
 *
 * - a scope's first page is shown in the engine's order and its last displayed
 *   row becomes the real cursor;
 * - a page is appended in engine order, a repeated boundary row is kept once,
 *   and rows with the same activity across a boundary lose nothing;
 * - the ordering field is the engine's rule, so a conversation renamed after an
 *   old message keeps the place its last message gives it, and a row with no
 *   usable timestamp stays in place with the field empty;
 * - changing the home or the agent clears immediately, and an answer tagged
 *   with an older generation is dropped rather than merged;
 * - a cursor the engine no longer accepts recovers from the first page, and a
 *   page that adds no row and leaves no next cursor recovers the same way, once
 *   per pagination; a disconnected channel reports the failure instead;
 * - at the row limit the list stops paging, says search is required, and
 *   carries only the injected reason key;
 * - a refresh replaces the list and drops a page that was in flight.
 */

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import {
  AGENT_A_ID,
  AGENT_B_ID,
  answered,
  createEngine,
  disconnectedReply,
  engineInstant,
  generatedConversationId,
  overflowWorld,
  refused,
  smallWorld,
  timeVariantRows,
  type FixtureEngine,
  type FixtureWorld,
} from "./support/workspace-fixtures.js";

import {
  WORKSPACE_CONVERSATION_ROW_LIMIT,
  createWorkspaceConversationNavigation,
  type WorkspaceConversationScope,
  type WorkspaceNavigationRuntime,
} from "../workspace-conversation-navigation.js";

/** One connection as the fake runtime states it. */
interface FakeConnection {
  readonly home: string;
  readonly generation: number;
  readonly phase: string;
}

/** A runtime over a fixture engine, with the connection a test can move. */
interface RuntimeRig {
  readonly runtime: WorkspaceNavigationRuntime;
  readonly invocations: { readonly home: string; readonly call: CommandCall }[];
  connection(): FakeConnection;
  setConnection(patch: Partial<FakeConnection>): void;
}

/**
 * Build a runtime whose answers are the fixture engine's, unless a case needs
 * to intercept one.
 *
 * @param options the engine, an optional answer override and the first connection
 * @returns the runtime, its recorded calls and a connection setter
 */
function createRuntime(options: {
  readonly engine?: FixtureEngine;
  readonly answer?: (call: CommandCall) => CommandReply | Promise<CommandReply>;
  readonly connection?: Partial<FakeConnection>;
}): RuntimeRig {
  let connection: FakeConnection = {
    home: "/tmp/engine-home",
    generation: 1,
    phase: "connected",
    ...options.connection,
  };
  const listeners = new Set<() => void>();
  const invocations: { home: string; call: CommandCall }[] = [];

  return {
    runtime: {
      connection: () => connection,
      async invoke(home: string, call: CommandCall): Promise<CommandReply> {
        invocations.push({ home, call });

        if (options.answer !== undefined) return options.answer(call);

        if (options.engine !== undefined) return options.engine.invoke(call);

        throw new Error(`no fixture answer for ${call.capability}`);
      },
      onConnectionChanged(listener: () => void): () => void {
        listeners.add(listener);

        return () => {
          listeners.delete(listener);
        };
      },
    },
    invocations,
    connection: () => connection,
    setConnection(patch: Partial<FakeConnection>): void {
      connection = { ...connection, ...patch };

      for (const listener of listeners) listener();
    },
  };
}

/** One promise a case resolves when it chooses. */
interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

/** @returns a promise plus its resolver */
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });

  return { promise, resolve };
}

/** @param call a listing call @returns its query as a record, or an empty record */
function queryOf(call: CommandCall): Record<string, unknown> {
  const query = call.body["query"];

  return typeof query === "object" && query !== null ? (query as Record<string, unknown>) : {};
}

/** @param row any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A world of rows that all carry the same activity instant.
 *
 * The listing's tie-break is the id, so the order is knowable and the page
 * boundary falls between two rows the test can name.
 *
 * @param count how many rows
 * @returns the world
 */
function equalTimeWorld(count: number): FixtureWorld {
  const at = engineInstant(0);
  const conversations = Array.from({ length: count }, (_, index) => ({
    id: `equal-${String(index + 1).padStart(3, "0")}`,
    agent_id: AGENT_A_ID,
    summary: `Equal ${String(index + 1).padStart(3, "0")}`,
    created_at: at,
    updated_at: at,
    last_message_at: at,
  }));

  return { agents: [{ id: AGENT_A_ID, name: "Agent A" }], conversations, deleted: [] };
}

/**
 * The same listing call with its cursor dropped: the answer an engine gives
 * when the cursor names a row it no longer knows, which is to start at the top
 * rather than refuse the read.
 *
 * @param call a listing call carrying a cursor
 * @returns the call that asks the engine for its first page
 */
function withoutCursor(call: CommandCall): CommandCall {
  return { ...call, body: { ...call.body, query: { ...queryOf(call), after: null } } };
}

/**
 * An engine that can lose the cursors it minted: after `restart()`, a cursor
 * from the run before it is answered with the first page rather than an error,
 * until the listing is read from the top again -- a read that mints a cursor
 * the restarted engine knows.
 *
 * @param engine the real fixture engine
 * @returns the answer function a runtime can be built over, and the restart
 */
function engineThatCanLoseItsCursors(engine: FixtureEngine): {
  readonly answer: (call: CommandCall) => Promise<CommandReply>;
  restart(): void;
} {
  let lost = false;

  return {
    answer: (call) => {
      if (call.capability !== "conversation.list") return engine.invoke(call);

      if (queryOf(call)["after"] === undefined) {
        lost = false;

        return engine.invoke(call);
      }

      return engine.invoke(lost ? withoutCursor(call) : call);
    },
    restart(): void {
      lost = true;
    },
  };
}

/**
 * An engine that answers every cursor with its first page, forever: it never
 * adopts the cursor a re-read mints, so no walk can get past the stall.
 *
 * @param engine the real fixture engine
 * @returns the answer function a runtime can be built over
 */
function engineThatKeepsStalling(
  engine: FixtureEngine,
): (call: CommandCall) => Promise<CommandReply> {
  return (call) =>
    call.capability === "conversation.list" && queryOf(call)["after"] !== undefined
      ? engine.invoke(withoutCursor(call))
      : engine.invoke(call);
}

describe("the first page", () => {
  it("shows the engine's order and names its last displayed row as the cursor", async () => {
    const engine = createEngine(smallWorld());
    const rig = createRuntime({ engine });
    const nav = createWorkspaceConversationNavigation({ runtime: rig.runtime });
    const scope: WorkspaceConversationScope = { home: rig.connection().home, agentId: AGENT_A_ID };

    const result = await nav.enter(scope);

    expect(result).toEqual({ kind: "loaded", added: 50 });

    const state = nav.state();

    expect(state.scope).toEqual(scope);
    expect(state.status).toBe("ready");
    expect(state.rows).toHaveLength(50);
    expect(state.rows[0]?.conversationId).toBe(generatedConversationId(199));
    expect(state.rows[49]?.conversationId).toBe(generatedConversationId(150));
    expect(state.rows[0]?.activityAt).toBe(engineInstant(199));
    expect(state.next).toBe(generatedConversationId(150));
    expect(state.hasMore).toBe(true);
    expect(state.error).toBeNull();

    expect(rig.invocations[0]?.home).toBe(scope.home);
    expect(engine.calls[0]?.capability).toBe("conversation.list");
    expect(queryOf(engine.calls[0] as CommandCall)).toMatchObject({
      agent_id: AGENT_A_ID,
      include_hidden: false,
      order: "desc",
    });
  });

  it("reports a failed first page and recovers on refresh", async () => {
    const engine = createEngine(smallWorld());
    let offline = true;
    const rig = createRuntime({
      answer: (call) =>
        offline ? refused("NOT_CONNECTED", "the channel is not connected") : engine.invoke(call),
    });
    const nav = createWorkspaceConversationNavigation({ runtime: rig.runtime });
    const scope = { home: rig.connection().home, agentId: AGENT_A_ID };

    expect(await nav.enter(scope)).toEqual({
      kind: "failed",
      reason: "the channel is not connected",
    });
    expect(nav.state().status).toBe("failed");
    expect(nav.state().rows).toEqual([]);

    offline = false;

    expect(await nav.refresh()).toEqual({ kind: "loaded", added: 50 });
    expect(nav.state().status).toBe("ready");
    expect(nav.state().error).toBeNull();
  });

  it("refuses an incomplete scope without clearing a loaded list", async () => {
    const engine = createEngine(smallWorld());
    const rig = createRuntime({ engine });
    const nav = createWorkspaceConversationNavigation({ runtime: rig.runtime });

    await nav.enter({ home: rig.connection().home, agentId: AGENT_A_ID });
    const generation = nav.state().generation;

    expect(nav.setScope({ home: "", agentId: AGENT_A_ID })).toBe(false);
    expect(nav.state().generation).toBe(generation);
    expect(nav.state().rows).toHaveLength(50);
  });
});

describe("paging", () => {
  it("appends by the real cursor and keeps a repeated boundary row once", async () => {
    const engine = createEngine(smallWorld());
    const anchor = generatedConversationId(150);
    const rig = createRuntime({
      answer: async (call) => {
        const reply = await engine.invoke(call);

        if (queryOf(call)["after"] === undefined) return reply;
        if (!reply.ok || reply.completion !== "answered") return reply;

        // An engine that hands back the anchor row with the next page. The
        // state under test must not show it twice.
        const data = isRecord(reply.data) ? reply.data : {};
        const conversations = Array.isArray(data["conversations"]) ? data["conversations"] : [];
        const repeated = engine.world().conversations.find((row) => row.id === anchor);

        return answered({ conversations: [repeated, ...conversations] });
      },
    });
    const nav = createWorkspaceConversationNavigation({ runtime: rig.runtime });
    const scope = { home: rig.connection().home, agentId: AGENT_A_ID };

    await nav.enter(scope);
    expect(await nav.loadMore()).toMatchObject({ kind: "loaded" });

    const rows = nav.state().rows;
    const ids = rows.map((row) => row.conversationId);

    expect(new Set(ids).size).toBe(ids.length);
    expect(ids[0]).toBe(generatedConversationId(199));
    expect(ids.filter((id) => id === anchor)).toHaveLength(1);
    expect(rows.length).toBeGreaterThan(50);
  });

  it("keeps every row of a tie across a page boundary, once", async () => {
    const engine = createEngine(equalTimeWorld(200));
    const rig = createRuntime({ engine });
    const nav = createWorkspaceConversationNavigation({ runtime: rig.runtime });
    const scope = { home: rig.connection().home, agentId: AGENT_A_ID };

    await nav.enter(scope);

    while (nav.state().hasMore) {
      expect((await nav.loadMore()).kind).toBe("loaded");
    }

    const rows = nav.state().rows;
    const ids = rows.map((row) => row.conversationId);

    expect(rows).toHaveLength(200);
    expect(new Set(ids).size).toBe(200);
    expect(ids[0]).toBe("equal-200");
    expect(ids[199]).toBe("equal-001");
    expect(nav.state().next).toBeNull();
    expect(nav.state().hasMore).toBe(false);
  });

  it("recovers when the engine answers an old cursor with the first page again", async () => {
    const engine = createEngine(smallWorld());
    const restarted = engineThatCanLoseItsCursors(engine);
    const rig = createRuntime({ answer: restarted.answer });
    const nav = createWorkspaceConversationNavigation({ runtime: rig.runtime });
    const scope = { home: rig.connection().home, agentId: AGENT_A_ID };

    await nav.enter(scope);

    const cursor = nav.state().next;

    expect(nav.state().rows).toHaveLength(50);
    expect(cursor).toBe(generatedConversationId(150));

    // The engine restarts between the pages. The second page is the first one
    // over again: the cursor is not honoured, the answer starts at the top, and
    // its last displayed row is that same cursor -- no row is added and none is
    // left to spend, so the list would look finished with 150 rows unread.
    restarted.restart();

    const result = await nav.loadMore();

    expect(result.kind).toBe("recovered");
    expect(rig.invocations.map((entry) => queryOf(entry.call)["after"] ?? null)).toEqual([
      null,
      cursor,
      null,
    ]);

    // The reset leaves the fresh first page and the cursor it mints, so the
    // walk continues instead of ending on a page that showed nothing new.
    const recovered = nav.state();

    expect(recovered.status).toBe("ready");
    expect(recovered.rows).toHaveLength(50);
    expect(recovered.next).toBe(cursor);

    expect(await nav.loadMore()).toEqual({ kind: "loaded", added: 50 });
    expect(nav.state().rows).toHaveLength(100);
    expect(nav.state().rows[50]?.conversationId).toBe(generatedConversationId(149));
  });

  it("does not reset a second time when a cursor stalls again", async () => {
    const engine = createEngine(smallWorld());
    const rig = createRuntime({ answer: engineThatKeepsStalling(engine) });
    const nav = createWorkspaceConversationNavigation({ runtime: rig.runtime });
    const scope = { home: rig.connection().home, agentId: AGENT_A_ID };

    await nav.enter(scope);

    const cursor = nav.state().next;

    expect((await nav.loadMore()).kind).toBe("recovered");
    expect(nav.state().next).toBe(cursor);

    // The second stall is not answered with a third read of the first page: one
    // reset per pagination is the bound, so the list ends here instead of
    // looping between the top and a cursor the engine will not take.
    expect(await nav.loadMore()).toEqual({ kind: "exhausted" });
    expect(rig.invocations.map((entry) => queryOf(entry.call)["after"] ?? null)).toEqual([
      null,
      cursor,
      null,
      cursor,
    ]);
    expect(nav.state().rows).toHaveLength(50);
    expect(nav.state().next).toBeNull();
  });

  it("reports exhaustion without another engine call", async () => {
    const engine = createEngine({
      agents: [{ id: AGENT_A_ID, name: "Agent A" }],
      conversations: [],
      deleted: [],
    });
    const rig = createRuntime({ engine });
    const nav = createWorkspaceConversationNavigation({ runtime: rig.runtime });

    await nav.enter({ home: rig.connection().home, agentId: AGENT_A_ID });
    expect(nav.state().next).toBeNull();
    expect(await nav.loadMore()).toEqual({ kind: "exhausted" });
    expect(rig.invocations).toHaveLength(1);
  });
});

describe("the activity order", () => {
  it("keeps a renamed conversation where its last message puts it", async () => {
    const world: FixtureWorld = {
      agents: [{ id: AGENT_A_ID, name: "Agent A" }],
      conversations: [
        {
          id: "renamed",
          agent_id: AGENT_A_ID,
          title: "Renamed conversation",
          summary: "The old summary",
          created_at: engineInstant(0),
          updated_at: engineInstant(10),
          last_message_at: engineInstant(1),
        },
        {
          id: "middle",
          agent_id: AGENT_A_ID,
          summary: "Middle",
          created_at: engineInstant(1),
          updated_at: engineInstant(2),
          last_message_at: engineInstant(2),
        },
        {
          id: "newest",
          agent_id: AGENT_A_ID,
          summary: "Newest",
          created_at: engineInstant(2),
          updated_at: engineInstant(3),
          last_message_at: engineInstant(3),
        },
      ],
      deleted: [],
    };
    const engine = createEngine(world);
    const rig = createRuntime({ engine });
    const nav = createWorkspaceConversationNavigation({ runtime: rig.runtime });

    await nav.enter({ home: rig.connection().home, agentId: AGENT_A_ID });

    const rows = nav.state().rows;

    expect(rows.map((row) => row.conversationId)).toEqual(["newest", "middle", "renamed"]);
    expect(rows[2]?.title).toBe("Renamed conversation");
    expect(rows[2]?.activityAt).toBe(engineInstant(1));
  });

  it("leaves the time empty when the engine states no usable instant", async () => {
    const world: FixtureWorld = {
      agents: [{ id: AGENT_A_ID, name: "Agent A" }],
      conversations: timeVariantRows(),
      deleted: [],
    };
    const engine = createEngine(world);
    const rig = createRuntime({ engine });
    const nav = createWorkspaceConversationNavigation({ runtime: rig.runtime });

    await nav.enter({ home: rig.connection().home, agentId: AGENT_A_ID });

    const rows = nav.state().rows;

    expect(rows).toHaveLength(5);
    expect(rows[0]?.conversationId).toBe("time-updated");
    expect(rows[0]?.activityAt).toBe(engineInstant(5));
    expect(rows[1]?.activityAt).toBe(engineInstant(4));
    expect(rows[2]?.activityAt).toBe(engineInstant(2));

    for (const row of rows.slice(3)) expect("activityAt" in row).toBe(false);
  });
});

describe("the scope and its generation", () => {
  it("clears immediately on an agent change and drops a page from the old scope", async () => {
    const engine = createEngine(smallWorld());
    const gate = deferred<CommandReply>();
    let held = false;
    const rig = createRuntime({
      answer: (call) => {
        if (queryOf(call)["after"] !== undefined && !held) {
          held = true;
          return gate.promise;
        }

        return engine.invoke(call);
      },
    });
    const nav = createWorkspaceConversationNavigation({ runtime: rig.runtime });
    const scope = { home: rig.connection().home, agentId: AGENT_A_ID };

    await nav.enter(scope);

    const generation = nav.state().generation;
    const pending = nav.loadMore();

    expect(nav.state().status).toBe("loading");

    expect(nav.setScope({ home: rig.connection().home, agentId: AGENT_B_ID })).toBe(true);
    expect(nav.state().scope?.agentId).toBe(AGENT_B_ID);
    expect(nav.state().rows).toEqual([]);
    expect(nav.state().next).toBeNull();
    expect(nav.state().generation).toBeGreaterThan(generation);

    gate.resolve(answered({ conversations: [] }));

    expect(await pending).toEqual({ kind: "stale" });
    expect(nav.state().scope?.agentId).toBe(AGENT_B_ID);
    expect(nav.state().rows).toEqual([]);
  });

  it("clears when the home moves and drops the page read against the old home", async () => {
    const engine = createEngine(smallWorld());
    const gate = deferred<CommandReply>();
    let held = false;
    const rig = createRuntime({
      answer: (call) => {
        if (queryOf(call)["after"] !== undefined && !held) {
          held = true;
          return gate.promise;
        }

        return engine.invoke(call);
      },
    });
    const nav = createWorkspaceConversationNavigation({ runtime: rig.runtime });

    await nav.enter({ home: rig.connection().home, agentId: AGENT_A_ID });

    const pending = nav.loadMore();

    rig.setConnection({ home: "/tmp/other-home", generation: 2 });

    expect(nav.state().scope).toBeNull();
    expect(nav.state().rows).toEqual([]);

    gate.resolve(answered({ conversations: [] }));

    expect(await pending).toEqual({ kind: "stale" });
    expect(nav.state().rows).toEqual([]);
  });

  it("keeps the rows across a same-home reconnect but drops the older page", async () => {
    const engine = createEngine(smallWorld());
    const gate = deferred<CommandReply>();
    let held = false;
    const rig = createRuntime({
      answer: (call) => {
        if (queryOf(call)["after"] !== undefined && !held) {
          held = true;
          return gate.promise;
        }

        return engine.invoke(call);
      },
    });
    const nav = createWorkspaceConversationNavigation({ runtime: rig.runtime });

    await nav.enter({ home: rig.connection().home, agentId: AGENT_A_ID });

    const loaded = nav.state().rows;
    const generation = nav.state().generation;
    const pending = nav.loadMore();

    rig.setConnection({ generation: 2 });

    expect(nav.state().rows).toBe(loaded);
    expect(nav.state().status).toBe("ready");
    expect(nav.state().generation).toBeGreaterThan(generation);

    gate.resolve(answered({ conversations: [] }));

    expect(await pending).toEqual({ kind: "stale" });
    expect(nav.state().rows).toBe(loaded);
  });

  it("disposes without notifying later listeners or applying a late answer", async () => {
    const engine = createEngine(smallWorld());
    const gate = deferred<CommandReply>();
    const rig = createRuntime({
      answer: (call) => (queryOf(call)["after"] !== undefined ? gate.promise : engine.invoke(call)),
    });
    const nav = createWorkspaceConversationNavigation({ runtime: rig.runtime });
    let notifications = 0;

    nav.subscribe(() => {
      notifications += 1;
    });
    await nav.enter({ home: rig.connection().home, agentId: AGENT_A_ID });

    const pending = nav.loadMore();
    const before = notifications;

    nav.dispose();
    gate.resolve(answered({ conversations: [] }));

    expect(await pending).toEqual({ kind: "stale" });
    expect(notifications).toBe(before);
  });
});

describe("a cursor the engine no longer accepts", () => {
  it("re-reads the first page when the channel is connected", async () => {
    const engine = createEngine(smallWorld());
    let refusedCursor = false;
    const rig = createRuntime({
      answer: (call) => {
        if (queryOf(call)["after"] !== undefined && !refusedCursor) {
          refusedCursor = true;
          return refused("REJECTED", "the cursor is no longer valid");
        }

        return engine.invoke(call);
      },
    });
    const nav = createWorkspaceConversationNavigation({ runtime: rig.runtime });
    const scope = { home: rig.connection().home, agentId: AGENT_A_ID };

    await nav.enter(scope);

    const result = await nav.loadMore();

    expect(result).toEqual({ kind: "recovered", reason: "the cursor is no longer valid" });

    const state = nav.state();

    expect(state.status).toBe("ready");
    expect(state.rows).toHaveLength(50);
    expect(state.rows[0]?.conversationId).toBe(generatedConversationId(199));
    expect(state.next).toBe(generatedConversationId(150));
    expect(rig.invocations.map((entry) => queryOf(entry.call)["after"] ?? null)).toEqual([
      null,
      generatedConversationId(150),
      null,
    ]);
  });

  it("does not retry the first page when the channel is disconnected", async () => {
    const engine = createEngine(smallWorld());
    const rig = createRuntime({
      answer: (call) =>
        queryOf(call)["after"] !== undefined
          ? disconnectedReply("the engine channel closed while listing conversations")
          : engine.invoke(call),
    });
    const nav = createWorkspaceConversationNavigation({ runtime: rig.runtime });

    await nav.enter({ home: rig.connection().home, agentId: AGENT_A_ID });
    rig.setConnection({ generation: 2, phase: "disconnected" });

    const result = await nav.loadMore();

    expect(result.kind).toBe("failed");
    expect(nav.state().status).toBe("failed");
    expect(rig.invocations).toHaveLength(2);
  });

  it("reports a failed recovery and leaves the rows that were loaded", async () => {
    const engine = createEngine(smallWorld());
    let listCalls = 0;
    const rig = createRuntime({
      answer: (call) => {
        if (call.capability !== "conversation.list") return engine.invoke(call);

        listCalls += 1;
        if (listCalls === 1) return engine.invoke(call);

        return refused("REJECTED", "listing refused");
      },
    });
    const nav = createWorkspaceConversationNavigation({ runtime: rig.runtime });

    await nav.enter({ home: rig.connection().home, agentId: AGENT_A_ID });

    const result = await nav.loadMore();

    expect(result).toEqual({ kind: "failed", reason: "listing refused" });
    expect(nav.state().status).toBe("failed");
    expect(nav.state().rows).toHaveLength(50);
  });
});

describe("refreshing", () => {
  it("replaces the list and drops a page that was in flight", async () => {
    const engine = createEngine(smallWorld());
    const gate = deferred<CommandReply>();
    let held = false;
    const rig = createRuntime({
      answer: (call) => {
        if (queryOf(call)["after"] !== undefined && !held) {
          held = true;
          return gate.promise;
        }

        return engine.invoke(call);
      },
    });
    const nav = createWorkspaceConversationNavigation({ runtime: rig.runtime });

    await nav.enter({ home: rig.connection().home, agentId: AGENT_A_ID });

    const pending = nav.loadMore();

    expect(await nav.refresh()).toEqual({ kind: "loaded", added: 50 });
    expect(nav.state().rows).toHaveLength(50);

    gate.resolve(answered({ conversations: [] }));

    expect(await pending).toEqual({ kind: "stale" });
    expect(nav.state().rows).toHaveLength(50);
    expect(nav.state().status).toBe("ready");
  });
});

describe("the row limit", () => {
  it("stops at 500 and asks for search with the injected reason key", async () => {
    const engine = createEngine(overflowWorld());
    const rig = createRuntime({ engine });
    const nav = createWorkspaceConversationNavigation({
      runtime: rig.runtime,
      searchReasonKey: "page.search.unavailable",
    });
    const scope = { home: rig.connection().home, agentId: AGENT_A_ID };

    await nav.enter(scope);

    let pages = 1;

    while (nav.state().hasMore) {
      expect((await nav.loadMore()).kind).toBe("loaded");
      pages += 1;
    }

    const state = nav.state();

    expect(state.rows).toHaveLength(WORKSPACE_CONVERSATION_ROW_LIMIT);
    expect(state.searchRequired).toBe(true);
    expect(state.searchReasonKey).toBe("page.search.unavailable");
    expect(state.next).toBeNull();
    expect(state.hasMore).toBe(false);
    expect(pages).toBe(WORKSPACE_CONVERSATION_ROW_LIMIT / 50);

    const callsAtLimit = rig.invocations.length;

    expect(await nav.loadMore()).toEqual({ kind: "search-required" });
    expect(rig.invocations).toHaveLength(callsAtLimit);
  });

  it("clears the search fact when a refresh goes back below the limit", async () => {
    const engine = createEngine(overflowWorld());
    const rig = createRuntime({ engine });
    const nav = createWorkspaceConversationNavigation({ runtime: rig.runtime });

    await nav.enter({ home: rig.connection().home, agentId: AGENT_A_ID });

    while (nav.state().hasMore) await nav.loadMore();

    expect(nav.state().searchRequired).toBe(true);
    expect(nav.state().searchReasonKey).toBeNull();

    expect(await nav.refresh()).toEqual({ kind: "loaded", added: 50 });
    expect(nav.state().searchRequired).toBe(false);
    expect(nav.state().searchReasonKey).toBeNull();
  });
});
