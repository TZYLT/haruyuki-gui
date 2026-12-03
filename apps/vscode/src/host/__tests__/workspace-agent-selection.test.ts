/**
 * The agent every workspace surface scopes to, and the generation that names it.
 *
 * What is under test is the fact the sidebar and any navigation share: which
 * agent is current, which generation of that scope is current, and what happens
 * to an answer that arrives after either has moved.
 *
 * The engine is the shared fixture world, asked through a fake runtime slice, so
 * the happy paths are real listing answers with the engine's own fields rather
 * than literals this suite invented. The cases the world cannot express -- an
 * empty home, a refusal, an answer held back to land late -- override one
 * capability at a time and leave the rest of the engine real.
 *
 * One suite reads the module the way a surface does -- it captures the published
 * stamp before a read, awaits the engine, and checks the stamp afterwards -- so
 * the guard is exercised across the seam between the owner and its reader rather
 * than through a second copy of the rule inside the test.
 */

import { describe, expect, it, vi } from "vitest";

import { firstListedAgent, type CommandCall, type CommandReply } from "@haruyuki/core";

import {
  agentPickItems,
  createWorkspaceAgentSelection,
  type AgentScopeSnapshot,
  type AgentPicker,
  type WorkspaceAgentSource,
  type WorkspaceConnectionLike,
} from "../workspace-agent-selection.js";
import {
  AGENT_A_ID,
  AGENT_B_ID,
  agentListReply,
  createEngine,
  createGenerationClock,
  createWorld,
  disconnectedReply,
  type FixtureAgentRow,
  type FixtureWorld,
  type Invoke,
} from "./support/workspace-fixtures.js";

/** The two agents the shared fixture world names, in the order the engine lists them. */
const WORLD = createWorld(2);
const AGENT_ROWS = WORLD.agents;
const AGENT_A_ROW: FixtureAgentRow = { id: AGENT_A_ID, name: "Agent A" };
const AGENT_B_ROW: FixtureAgentRow = { id: AGENT_B_ID, name: "Agent B" };

/** One recorded call, with the home it was issued for. */
interface RecordedCall {
  readonly home: string;
  readonly call: CommandCall;
}

/** One logged code. */
interface RecordedLog {
  readonly code: string;
  readonly detail: Record<string, unknown> | undefined;
}

/** A value a test settles after the code under test has begun waiting. */
interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

/**
 * A promise a test settles by hand.
 *
 * @returns the promise and its settle function
 */
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

/** One answer per capability; a capability with no handler is answered by the world. */
type Handlers = Record<string, (call: CommandCall) => CommandReply | Promise<CommandReply>>;

/** A selection plus the runtime it was given and what it saw. */
interface Rig {
  readonly selection: ReturnType<typeof createWorkspaceAgentSelection>;
  readonly world: FixtureWorld;
  readonly calls: readonly RecordedCall[];
  readonly logs: readonly RecordedLog[];
  readonly published: readonly AgentScopeSnapshot[];
  /** Override some capabilities; an empty record returns every one to the world. */
  readonly answer: (handlers: Handlers) => void;
  /** Change the connection without announcing it. */
  readonly connection: (patch: Partial<WorkspaceConnectionLike>) => void;
  /** Announce the connection as it is now. */
  readonly announce: () => void;
}

/**
 * Build the owner over a fake runtime slice whose engine is the shared world.
 *
 * @param options the world, the answers that override it, and the connection
 * @returns the selection and the recording the case asserts on
 */
function createRig(
  options: {
    readonly world?: FixtureWorld;
    readonly handlers?: Handlers;
    readonly connection?: Partial<WorkspaceConnectionLike>;
    readonly initialAgentId?: string | null;
  } = {},
): Rig {
  const world = options.world ?? WORLD;
  const engine = createEngine(world);
  const calls: RecordedCall[] = [];
  const logs: RecordedLog[] = [];
  const published: AgentScopeSnapshot[] = [];
  const connectionListeners = new Set<() => void>();
  const connection: WorkspaceConnectionLike = {
    home: "/engine-home",
    generation: 1,
    phase: "connected",
    ...options.connection,
  };
  let handlers: Handlers = options.handlers ?? {};

  const invoke: Invoke = async (call) => {
    const handler = handlers[call.capability];

    return handler === undefined ? engine.invoke(call) : handler(call);
  };

  const source: WorkspaceAgentSource = {
    // A copy, so a test that changes the connection later cannot rewrite the
    // facts an earlier read was issued with.
    connection: () => ({ ...connection }),
    async invoke(calledHome: string, call: CommandCall): Promise<CommandReply> {
      calls.push({ home: calledHome, call });

      return invoke(call);
    },
    onConnectionChanged(listener: () => void): () => void {
      connectionListeners.add(listener);

      return () => {
        connectionListeners.delete(listener);
      };
    },
  };

  const selection = createWorkspaceAgentSelection({
    source,
    log: (code, detail) => {
      logs.push({ code, detail });
    },
    ...(options.initialAgentId === undefined ? {} : { initialAgentId: options.initialAgentId }),
  });

  selection.subscribe((snapshot) => {
    published.push(snapshot);
  });

  return {
    selection,
    world,
    calls,
    logs,
    published,
    answer: (next) => {
      handlers = next;
    },
    connection: (patch) => {
      Object.assign(connection, patch);
    },
    announce: () => {
      for (const listener of [...connectionListeners]) listener();
    },
  };
}

/** The log codes this suite has seen. */
function codes(rig: Rig): string[] {
  return rig.logs.map((entry) => entry.code);
}

/** The capability of the n-th recorded call, for the call-order assertions. */
function capabilities(calls: readonly RecordedCall[]): string[] {
  return calls.map((entry) => entry.call.capability);
}

describe("the agent the workspace scopes to", () => {
  it("adopts the first listed agent and asks the engine through the runtime", async () => {
    const rig = createRig();

    await rig.selection.refresh();

    // One read, for the one fact this owner holds. The conversation listing and
    // its failures belong to the module that pages them.
    expect(capabilities(rig.calls)).toEqual(["agent.list"]);
    expect(rig.calls[0]?.home).toBe("/engine-home");
    expect(rig.calls[0]?.call.body).toEqual({});
    expect(rig.selection.snapshot()).toEqual({
      scope: { agentId: AGENT_A_ID, generation: 1 },
      state: { status: "ready", agents: AGENT_ROWS },
    });
  });

  it("keeps the choice across a re-read and moves the generation", async () => {
    const rig = createRig();

    await rig.selection.refresh();
    await rig.selection.refresh();

    expect(rig.selection.snapshot()).toEqual({
      scope: { agentId: AGENT_A_ID, generation: 2 },
      state: { status: "ready", agents: AGENT_ROWS },
    });
  });

  it("reports an engine that lists no agent as empty, with a create action", async () => {
    const rig = createRig({ handlers: { "agent.list": () => agentListReply([]) } });

    await rig.selection.refresh();

    expect(capabilities(rig.calls)).toEqual(["agent.list"]);
    expect(rig.selection.snapshot()).toMatchObject({
      scope: { agentId: null, generation: 1 },
      state: {
        status: "empty",
        recovery: "create-agent",
        detail: expect.stringContaining("no agent"),
      },
    });
  });

  it("reports a chosen agent that left the listing as a lost target, not as empty", async () => {
    const rig = createRig();

    await rig.selection.refresh();
    rig.answer({ "agent.list": () => agentListReply([AGENT_B_ROW]) });
    await rig.selection.refresh();

    const { scope, state } = rig.selection.snapshot();

    // The choice is kept so the reader can see which target was lost.
    expect(scope).toEqual({ agentId: AGENT_A_ID, generation: 2 });
    expect(state).toMatchObject({
      status: "lost",
      recovery: "reselect",
      agents: [AGENT_B_ROW],
    });
    expect(state).toHaveProperty("detail", expect.stringContaining(AGENT_A_ID));
    expect(codes(rig)).toContain("AGENT_SCOPE_LOST");
  });

  it("retries a failed listing read and settles when a later answer arrives", async () => {
    const rig = createRig({
      handlers: {
        "agent.list": () => disconnectedReply("the engine channel closed before the answer"),
      },
    });

    await rig.selection.refresh();

    expect(rig.selection.snapshot().state).toMatchObject({
      status: "failed",
      recovery: "retry",
    });

    rig.answer({});
    await rig.selection.refresh();

    expect(rig.selection.snapshot()).toMatchObject({
      scope: { agentId: AGENT_A_ID, generation: 2 },
      state: { status: "ready" },
    });
  });

  it("settles a thrown call as a failed read instead of rejecting", async () => {
    const rig = createRig({
      handlers: {
        "agent.list": () => {
          throw new Error("the pipe closed");
        },
      },
    });

    await expect(rig.selection.refresh()).resolves.toBeUndefined();

    expect(rig.selection.snapshot().state).toMatchObject({
      status: "failed",
      recovery: "retry",
    });
  });

  it("moves the generation at the click, before the read-back answers", async () => {
    const rig = createRig();

    await rig.selection.refresh();

    const gate = deferred<CommandReply>();
    rig.answer({ "agent.list": () => gate.promise });

    const switching = rig.selection.choose(AGENT_B_ID);

    // The scope has moved before the engine has said anything about it.
    expect(rig.selection.snapshot()).toEqual({
      scope: { agentId: AGENT_B_ID, generation: 2 },
      state: { status: "resolving" },
    });

    gate.resolve(agentListReply(AGENT_ROWS));
    await switching;

    expect(rig.selection.snapshot()).toMatchObject({
      scope: { agentId: AGENT_B_ID, generation: 2 },
      state: { status: "ready" },
    });
  });

  it("drops a listing answer that lands after the scope moved", async () => {
    const rig = createRig();

    await rig.selection.refresh();

    const gate = deferred<CommandReply>();
    rig.answer({ "agent.list": () => gate.promise });

    const staleRefresh = rig.selection.refresh();
    rig.answer({});
    await rig.selection.choose(AGENT_B_ID);

    // The refresh asked about the scope before the switch. Its answer names only
    // the old agent, and applying it would report the new choice as lost.
    gate.resolve(agentListReply([AGENT_A_ROW]));
    await staleRefresh;

    expect(rig.selection.snapshot()).toMatchObject({
      scope: { agentId: AGENT_B_ID, generation: 3 },
      state: { status: "ready" },
    });
    expect(codes(rig)).toContain("AGENT_SCOPE_ANSWER_DROPPED");
  });
});

describe("the picker", () => {
  it("projects the listed agents the way the host's other picker does", () => {
    expect(agentPickItems(AGENT_ROWS, AGENT_A_ID)).toEqual([
      { agentId: AGENT_A_ID, label: "Agent A", description: AGENT_A_ID, picked: true },
      { agentId: AGENT_B_ID, label: "Agent B", description: AGENT_B_ID },
    ]);
  });

  it("switches to the row the reader picked", async () => {
    const rig = createRig();

    await rig.selection.refresh();

    const picker = vi.fn<AgentPicker>(async (items) =>
      items.find((item) => item.agentId === AGENT_B_ID),
    );

    await rig.selection.pick(picker);

    expect(picker).toHaveBeenCalledTimes(1);
    expect(rig.selection.snapshot()).toMatchObject({
      scope: { agentId: AGENT_B_ID },
      state: { status: "ready" },
    });
  });

  it("leaves the scope and the generation alone when the picker is cancelled", async () => {
    const rig = createRig();

    await rig.selection.refresh();

    const before = rig.selection.snapshot();
    const settled = rig.published.length;

    await rig.selection.pick(async () => undefined);

    expect(rig.selection.snapshot()).toBe(before);
    expect(rig.selection.snapshot().scope).toEqual({ agentId: AGENT_A_ID, generation: 1 });
    expect(rig.published).toHaveLength(settled);
  });

  it("does not open a picker when the engine lists no agent", async () => {
    const rig = createRig({ handlers: { "agent.list": () => agentListReply([]) } });

    await rig.selection.refresh();

    const picker = vi.fn<AgentPicker>(async () => undefined);

    await rig.selection.pick(picker);

    expect(picker).not.toHaveBeenCalled();
    expect(rig.selection.snapshot().state).toMatchObject({ status: "empty" });
  });

  it("treats a row the listing no longer carries as a lost target", async () => {
    const rig = createRig();

    await rig.selection.refresh();
    rig.answer({ "agent.list": () => agentListReply([AGENT_A_ROW]) });

    await rig.selection.pick(async () => ({
      agentId: AGENT_B_ID,
      label: "Agent B",
    }));

    expect(rig.selection.snapshot()).toMatchObject({
      scope: { agentId: AGENT_B_ID },
      state: { status: "lost", recovery: "reselect" },
    });
  });
});

describe("losing the connection", () => {
  it("keeps the chosen agent and marks the scope unknown when the connection drops", async () => {
    const rig = createRig();

    await rig.selection.refresh();

    rig.connection({ phase: "disconnected", detail: "the core stopped" });
    rig.announce();

    expect(rig.selection.snapshot()).toEqual({
      scope: { agentId: AGENT_A_ID, generation: 2 },
      state: {
        status: "unknown",
        detail: "the core stopped",
        recovery: "reconnect",
      },
    });
  });

  it("asks again on reconnect and never revives the request issued before the drop", async () => {
    const rig = createRig();

    await rig.selection.refresh();

    const gate = deferred<CommandReply>();
    rig.answer({ "agent.list": () => gate.promise });

    const beforeTheDrop = rig.selection.refresh();

    rig.connection({ phase: "disconnected", detail: "the core stopped" });
    rig.announce();

    rig.answer({});
    rig.connection({ phase: "connected", generation: 2 });
    rig.announce();

    await vi.waitFor(() => {
      expect(rig.selection.snapshot().state).toMatchObject({ status: "ready" });
    });

    expect(rig.selection.snapshot().scope).toEqual({ agentId: AGENT_A_ID, generation: 4 });

    // The answer asked for before the drop lands afterwards; it belongs to a
    // scope that no longer exists and must be dropped, not revived.
    gate.resolve(agentListReply([AGENT_B_ROW]));
    await beforeTheDrop;

    expect(rig.selection.snapshot()).toMatchObject({
      scope: { agentId: AGENT_A_ID, generation: 4 },
      state: { status: "ready" },
    });
    expect(codes(rig)).toContain("AGENT_SCOPE_ANSWER_DROPPED");
  });
});

describe("the seam between the scope owner and its readers", () => {
  it("drops a reader's answer stamped for the agent it was reading", async () => {
    const rig = createRig();
    const clock = createGenerationClock();

    await rig.selection.refresh();

    // The reader a sidebar is: capture the stamp, ask, apply only if current.
    // Its own read order is a fact of its own, so it counts with the fixture
    // clock rather than borrowing the scope generation for it.
    const answer = deferred<string>();
    const applied: string[] = [];
    const dropped: { readonly read: number; readonly page: string }[] = [];

    async function sidebarRead(): Promise<void> {
      const stamp = rig.selection.stamp();
      const read = clock.next();
      const page = await answer.promise;

      if (stamp === null || !rig.selection.isCurrent(stamp)) {
        dropped.push({ read, page });

        return;
      }

      applied.push(page);
    }

    const reader = sidebarRead();

    rig.answer({});
    await rig.selection.choose(AGENT_B_ID);

    answer.resolve("a page of the first agent's history");
    await reader;

    expect(applied).toEqual([]);
    expect(dropped).toEqual([{ read: 1, page: "a page of the first agent's history" }]);
    expect(clock.issued()).toEqual([1]);
    expect(rig.selection.snapshot().scope).toEqual({ agentId: AGENT_B_ID, generation: 2 });
  });

  it("agrees with the shared listing rule and asks nothing else", async () => {
    const reply = agentListReply(AGENT_ROWS);
    const rig = createRig({ handlers: { "agent.list": () => reply } });

    await rig.selection.refresh();

    // The choice is the shared rule's answer, not a second reading of the rows.
    expect(firstListedAgent(reply)).toBe(AGENT_A_ID);
    expect(rig.selection.stamp()).toEqual({ agentId: AGENT_A_ID, generation: 1 });
    // The selection asks one question. Conversations, their paging and their
    // failures belong to the listing owner; a second read here would let one
    // selection report two failure states.
    expect(capabilities(rig.calls)).toEqual(["agent.list"]);
  });
});

describe("subscriptions", () => {
  it("hands every subscriber the same snapshot and stops after a removal", async () => {
    const rig = createRig();

    const first: AgentScopeSnapshot[] = [];
    const second: AgentScopeSnapshot[] = [];

    const stopFirst = rig.selection.subscribe((snapshot) => first.push(snapshot));
    const stopSecond = rig.selection.subscribe((snapshot) => second.push(snapshot));

    await rig.selection.refresh();

    expect(first.at(-1)).toBe(second.at(-1));
    expect(second.at(-1)).toBe(rig.selection.snapshot());

    stopFirst();
    await rig.selection.refresh();

    const stoppedAt = first.length;

    expect(second.length).toBeGreaterThan(stoppedAt);

    stopSecond();
    rig.selection.dispose();

    expect(rig.selection.isCurrent({ agentId: AGENT_A_ID, generation: 99 })).toBe(false);
    expect(rig.selection.stamp()).toEqual({ agentId: AGENT_A_ID, generation: 2 });

    await rig.selection.refresh();

    expect(rig.selection.snapshot().scope.generation).toBe(2);
  });
});

/**
 * A home switch is a different engine, not a reconnect.
 *
 * Conversation ids and agent ids only mean something inside one engine home, and
 * a new home may list different agents -- or reuse an id for another agent. The
 * old home's choice therefore cannot survive the move, while a same-home
 * reconnect must still keep it.
 */
describe("switching to another engine home", () => {
  const HOME_A = "/engine-home-a";
  const HOME_B = "/engine-home-b";

  it("isolates the previous home's agent and adopts the new home's first agent", async () => {
    let listing = agentListReply([AGENT_A_ROW]);
    const rig = createRig({
      connection: { home: HOME_A },
      handlers: { "agent.list": () => listing },
    });

    await rig.selection.refresh();

    expect(rig.selection.snapshot()).toMatchObject({
      scope: { agentId: AGENT_A_ID },
      state: { status: "ready" },
    });

    // The engine the window now serves lists another agent, and not the row the
    // previous home had selected.
    listing = agentListReply([AGENT_B_ROW]);

    rig.connection({ home: HOME_B, generation: 2, phase: "starting" });
    rig.announce();
    rig.connection({ phase: "connected" });
    rig.announce();

    await vi.waitFor(() => {
      expect(rig.selection.snapshot().state).toMatchObject({ status: "ready" });
    });

    expect(rig.selection.snapshot()).toMatchObject({
      scope: { agentId: AGENT_B_ID },
      state: { status: "ready", agents: [{ id: AGENT_B_ID }] },
    });
    expect(rig.calls.at(-1)?.home).toBe(HOME_B);
  });

  it("drops a listing issued for the previous home when it lands after the switch", async () => {
    const rig = createRig({
      connection: { home: HOME_A },
      handlers: { "agent.list": () => agentListReply([AGENT_A_ROW]) },
    });

    await rig.selection.refresh();

    const gate = deferred<CommandReply>();
    rig.answer({ "agent.list": () => gate.promise });

    const issuedAtTheOldHome = rig.selection.refresh();

    rig.connection({ home: HOME_B, generation: 2, phase: "starting" });
    rig.announce();

    rig.answer({ "agent.list": () => agentListReply([AGENT_B_ROW]) });
    rig.connection({ phase: "connected" });
    rig.announce();

    await vi.waitFor(() => {
      expect(rig.selection.snapshot().state).toMatchObject({ status: "ready" });
    });

    gate.resolve(agentListReply([AGENT_A_ROW]));
    await issuedAtTheOldHome;

    expect(rig.selection.snapshot()).toMatchObject({
      scope: { agentId: AGENT_B_ID },
      state: { status: "ready", agents: [{ id: AGENT_B_ID }] },
    });
    expect(codes(rig)).toContain("AGENT_SCOPE_ANSWER_DROPPED");
  });
});
