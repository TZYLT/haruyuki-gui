/**
 * The first-run entry: adopt the current agent and resolve the conversation a
 * new chat writes into.
 *
 * What is under test
 *   The one result the new-conversation command opens: a real conversation id in
 *   the current agent, stamped with the connection that produced it. The engine
 *   is the shared fixture world asked through a fake runtime, and the agent
 *   selection is the real owner over the same connection, so the happy paths are
 *   real listing answers rather than literals this suite invented. Only the facts
 *   the world cannot express -- a lost answer, a refusal, a generation move, an
 *   empty conversation -- override one capability at a time and leave the rest of
 *   the engine real.
 *
 * What the production entry test proves
 *   One case drives the exported factory exactly as the command layer will: real
 *   selection, real runtime slice, fixture engine, no mock of the module under
 *   test. It asserts the wire calls that produced the answer, which is the seam
 *   the assembly wires.
 *
 * What this suite deliberately does not do
 *   It binds no runtime and sends no message: the created agent's safe tier and
 *   the first sentence belong to the Composer's existing path, so the assertions
 *   below only require that this entry issues neither.
 */

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import {
  createWorkspaceAgentSelection,
  type WorkspaceAgentSource,
} from "../workspace-agent-selection.js";
import {
  createWorkspaceFirstConversation,
  type FirstConversationResult,
  type FirstConversationTarget,
} from "../workspace-first-conversation.js";
import {
  AGENT_A_ID,
  AGENT_B_ID,
  answered,
  conversationListReply,
  createEngine,
  createWorld,
  engineInstant,
  messageListReply,
  messagesFor,
  refused,
  type FixtureAgentRow,
  type FixtureConversationRow,
  type FixtureWorld,
} from "./support/workspace-fixtures.js";

/** A fixture row carrying the count the reuse prefilter reads. */
type CountedRow = FixtureConversationRow & { readonly context_message_count?: number };

/** The two agents the shared world names, in the order the engine lists them. */
const AGENTS: readonly FixtureAgentRow[] = createWorld(0).agents;

/** The home every fake connection serves. */
const HOME = "/engine-home";

/** One recorded call, with the home it was issued for. */
interface RecordedCall {
  readonly home: string;
  readonly call: CommandCall;
}

/** One answer per capability; a capability with no handler is answered by the world. */
type Handlers = Record<string, (call: CommandCall) => CommandReply | Promise<CommandReply>>;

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

/**
 * One fixture world with exactly the rows a case states.
 *
 * @param agents the agents the engine lists
 * @param conversations every conversation row the engine knows
 * @returns the world
 */
function worldOf(
  agents: readonly FixtureAgentRow[],
  conversations: readonly CountedRow[],
): FixtureWorld {
  return { agents, conversations, deleted: [] };
}

/**
 * One empty conversation row, with the count the reuse prefilter reads.
 *
 * @param agentId the owning agent
 * @param id the engine's conversation id
 * @param count the engine's `context_message_count`, or `undefined` for absent
 * @returns the row
 */
function row(agentId: string, id: string, count: number | undefined = 0): CountedRow {
  const at = engineInstant(500);

  return {
    id,
    agent_id: agentId,
    summary: `Conversation ${id}`,
    created_at: at,
    updated_at: at,
    last_message_at: at,
    ...(count === undefined ? {} : { context_message_count: count }),
  };
}

/** @param call one command @returns its conversation id, when it names one */
function conversationIdOf(call: CommandCall): string | null {
  const value = call.body["conversation_id"];

  return typeof value === "string" && value !== "" ? value : null;
}

/** @param call one command @returns the agent id its nested body names */
function createdAgentOf(call: CommandCall): string | null {
  const body = call.body["body"];

  if (typeof body !== "object" || body === null) return null;

  const agentId = (body as Record<string, unknown>)["agent_id"];

  return typeof agentId === "string" && agentId !== "" ? agentId : null;
}

/** A first-conversation entry plus the engine and connection it was given. */
interface Rig {
  readonly entry: ReturnType<typeof createWorkspaceFirstConversation>;
  readonly selection: ReturnType<typeof createWorkspaceAgentSelection>;
  /** Every call, in the order the fixture received it. */
  readonly calls: readonly RecordedCall[];
  /** The shared engine connection, as the entry reads it. */
  readonly connection: {
    readonly home: string;
    readonly generation: number;
    readonly phase: string;
  };
  /** The world as it stands now. */
  readonly world: () => FixtureWorld;
  /** Replace the world, as a settings-page create would after it answered. */
  readonly setWorld: (next: FixtureWorld) => void;
  /** Append one conversation row, as an engine-side write would. */
  readonly append: (added: CountedRow) => void;
  /** Replace the per-capability overrides. */
  readonly setHandlers: (handlers: Handlers) => void;
  /** Replace one conversation's message page, as a turn would after it is sent. */
  readonly setMessagePage: (conversationId: string, page: CommandReply) => void;
  /** Change the connection without announcing it. */
  readonly setConnection: (patch: Partial<Rig["connection"]>) => void;
  /** Answer the entry under test. */
  readonly prepare: () => Promise<FirstConversationResult>;
}

/** What a case may state about the rig before the entry runs. */
interface RigOptions {
  readonly world?: FixtureWorld;
  readonly handlers?: Handlers;
  readonly connection?: Partial<Rig["connection"]>;
  readonly initialAgentId?: string;
  /** Page answers keyed by conversation id; a `created-` id defaults to empty. */
  readonly messagePages?: Readonly<Record<string, CommandReply>>;
}

/**
 * Build the entry over the real selection and a fake runtime over the fixture.
 *
 * @param options the world, the overrides and the connection
 * @returns the entry and the recording the case asserts on
 */
function createRig(options: RigOptions = {}): Rig {
  let world = options.world ?? worldOf(AGENTS, []);
  let handlers: Handlers = options.handlers ?? {};
  let creates = 0;
  const calls: RecordedCall[] = [];
  const connection = {
    home: HOME,
    generation: 1,
    phase: "connected",
    ...options.connection,
  };
  const connectionListeners = new Set<() => void>();
  const pages = new Map<string, CommandReply>(Object.entries(options.messagePages ?? {}));

  /** The engine's answer for a call no override claims. */
  const answerFromWorld = async (call: CommandCall): Promise<CommandReply> => {
    if (call.capability === "conversation.create") {
      const agentId = createdAgentOf(call);

      if (agentId === null) return refused("REJECTED", "conversation.create carried no agent id");

      const id = `created-${String(++creates)}`;
      const created = row(agentId, id);

      world = { ...world, conversations: [...world.conversations, created] };

      return answered({ conversation: created });
    }

    if (call.capability === "message.list") {
      const id = conversationIdOf(call);
      const page = id === null ? undefined : pages.get(id);

      if (page !== undefined) return page;
      if (id !== null && id.startsWith("created-")) return messageListReply([]);
    }

    return createEngine(world).invoke(call);
  };

  const invoke = async (home: string, call: CommandCall): Promise<CommandReply> => {
    calls.push({ home, call });

    if (connection.phase !== "connected" || home !== connection.home) {
      return { ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE" };
    }

    const handler = handlers[call.capability];

    return handler === undefined ? answerFromWorld(call) : handler(call);
  };

  const source: WorkspaceAgentSource = {
    connection: () => ({ ...connection }),
    invoke,
    onConnectionChanged(listener: () => void): () => void {
      connectionListeners.add(listener);

      return () => {
        connectionListeners.delete(listener);
      };
    },
  };

  const selection = createWorkspaceAgentSelection({
    source,
    ...(options.initialAgentId === undefined ? {} : { initialAgentId: options.initialAgentId }),
  });

  const entry = createWorkspaceFirstConversation({
    selection,
    runtime: {
      connection: () => ({ ...connection }),
      invoke,
    },
  });

  return {
    entry,
    selection,
    calls,
    connection,
    world: () => world,
    setWorld: (next) => {
      world = next;
    },
    append: (added) => {
      world = { ...world, conversations: [...world.conversations, added] };
    },
    setHandlers: (next) => {
      handlers = next;
    },
    setMessagePage: (conversationId, page) => {
      pages.set(conversationId, page);
    },
    setConnection: (patch) => {
      Object.assign(connection, patch);

      for (const listener of [...connectionListeners]) listener();
    },
    prepare: () => entry.prepare(),
  };
}

/**
 * Read one result as the ready arm.
 *
 * @param result the result under test
 * @returns the conversation the entry resolved
 * @throws when the result is not ready
 */
function readyOf(result: FirstConversationResult): FirstConversationTarget {
  if (result.status !== "ready") {
    throw new Error(`expected ready, got ${result.status} (${JSON.stringify(result)})`);
  }

  return result.conversation;
}

/**
 * Read one result as the failure arm.
 *
 * @param result the result under test
 * @returns the failure's code and recovery
 * @throws when the result is not a failure
 */
function failureOf(result: FirstConversationResult): {
  readonly code: string;
  readonly recovery: string;
} {
  if (result.status !== "failed") {
    throw new Error(`expected failed, got ${result.status} (${JSON.stringify(result)})`);
  }

  return { code: result.code, recovery: result.recovery };
}

/** @param rig the recording @returns every capability the entry asked for */
function capabilitiesOf(rig: Rig): readonly string[] {
  return rig.calls.map((record) => record.call.capability);
}

describe("createWorkspaceFirstConversation", () => {
  it("resolves a new conversation for the current agent from the production entry", async () => {
    const rig = createRig();
    const result = await rig.prepare();
    const conversation = readyOf(result);

    expect(conversation.agentId).toBe(AGENT_A_ID);
    expect(conversation.reused).toBe(false);
    expect(conversation.conversationId).toMatch(/^created-/);
    expect(conversation.target.scope).toEqual({ home: HOME, generation: 1 });
    expect(capabilitiesOf(rig)).toContain("agent.list");
    expect(capabilitiesOf(rig)).toContain("conversation.list");
    expect(capabilitiesOf(rig)).toContain("conversation.create");
    expect(rig.calls.every((record) => record.home === HOME)).toBe(true);
    expect(rig.entry.last()).toBe(result);
  });

  it("adds no bind, permission or send call of its own", async () => {
    const rig = createRig();

    await rig.prepare();

    const capabilities = capabilitiesOf(rig);

    expect(capabilities).not.toContain("conversation.switch");
    expect(capabilities).not.toContain("message.send");
    expect(capabilities).not.toContain("agent.update");
    expect(capabilities).not.toContain("conversation.update");
  });

  it("answers needs-setup for a home with no agent and writes nothing", async () => {
    const rig = createRig({ world: worldOf([], []) });
    const result = await rig.prepare();

    expect(result).toMatchObject({ status: "needs-setup", code: "NO_AGENT" });
    expect(capabilitiesOf(rig)).toEqual(["agent.list"]);
    expect(rig.entry.last()).toBe(result);
  });

  it("continues from settings once the agent the settings page created is listed", async () => {
    const rig = createRig({ world: worldOf([], []) });

    expect((await rig.prepare()).status).toBe("needs-setup");

    // The settings page created the agent; the entry is asked again.
    rig.setWorld(worldOf(AGENTS, []));

    const conversation = readyOf(await rig.prepare());

    expect(conversation.agentId).toBe(AGENT_A_ID);
    expect(conversation.target.scope.home).toBe(HOME);
  });

  it("reuses the current agent's empty conversation instead of creating one", async () => {
    const empty = row(AGENT_A_ID, "empty-conversation");
    const rig = createRig({
      world: worldOf(AGENTS, [empty]),
      messagePages: { "empty-conversation": messageListReply([]) },
    });
    const conversation = readyOf(await rig.prepare());

    expect(conversation.conversationId).toBe("empty-conversation");
    expect(conversation.reused).toBe(true);
    expect(capabilitiesOf(rig)).toContain("conversation.list");
    expect(capabilitiesOf(rig)).toContain("message.list");
    expect(capabilitiesOf(rig)).not.toContain("conversation.create");
    expect(rig.world().conversations).toHaveLength(1);
  });

  it("creates when the only candidate already holds messages", async () => {
    // The count is the prefilter; the message page is the proof.
    const rig = createRig({ world: worldOf(AGENTS, [row(AGENT_A_ID, "used-conversation")]) });
    const conversation = readyOf(await rig.prepare());

    expect(conversation.reused).toBe(false);
    expect(conversation.conversationId).toMatch(/^created-/);
    expect(capabilitiesOf(rig)).toContain("conversation.create");
  });

  it("retries a conversation listing it could not read", async () => {
    const rig = createRig({
      handlers: {
        "conversation.list": () => refused("REJECTED", "the listing could not be read"),
      },
    });
    const failed = await rig.prepare();

    expect(failureOf(failed)).toEqual({ code: "LIST_FAILED", recovery: "retry" });
    expect(failed.status === "failed" && failed.agentId).toBe(AGENT_A_ID);
    expect(capabilitiesOf(rig)).not.toContain("conversation.create");

    rig.setHandlers({});

    const conversation = readyOf(await rig.prepare());

    expect(conversation.agentId).toBe(AGENT_A_ID);
    expect(capabilitiesOf(rig).filter((name) => name === "conversation.create")).toHaveLength(1);
  });

  it("retries a create whose answer was lost by adopting the row it left behind", async () => {
    const rig = createRig({
      handlers: {
        "conversation.create": (call) => {
          const agentId = createdAgentOf(call);

          if (agentId === null) return refused("REJECTED", "no agent");

          rig.append(row(agentId, "created-lost", 0));

          return { ok: true, completion: "accepted" };
        },
      },
    });
    const failed = await rig.prepare();

    expect(failureOf(failed)).toEqual({ code: "CREATE_UNCONFIRMED", recovery: "retry" });

    const conversation = readyOf(await rig.prepare());

    expect(conversation.conversationId).toBe("created-lost");
    expect(conversation.reused).toBe(true);
    expect(capabilitiesOf(rig).filter((name) => name === "conversation.create")).toHaveLength(1);
  });

  it("refuses the target when the agent scope moves while the conversation is created", async () => {
    const rig = createRig({
      handlers: {
        "conversation.create": async (call) => {
          const agentId = createdAgentOf(call);

          if (agentId === null) return refused("REJECTED", "no agent");

          rig.append(row(agentId, "created-for-a", 0));

          // The reader switched agents while the create answer travelled.
          await rig.selection.choose(AGENT_B_ID);

          return answered({ conversation: row(agentId, "created-for-a", 0) });
        },
      },
    });
    const failed = await rig.prepare();

    expect(failureOf(failed)).toEqual({ code: "SCOPE_MOVED", recovery: "retry" });

    // The next attempt is the same entry, and it now serves the reader's choice.
    rig.setHandlers({});

    const conversation = readyOf(await rig.prepare());

    expect(conversation.agentId).toBe(AGENT_B_ID);
    expect(conversation.conversationId).not.toBe("created-for-a");
  });

  it("re-reads under the new generation after a child restart", async () => {
    const rig = createRig();
    const first = readyOf(await rig.prepare());

    expect(first.target.scope.generation).toBe(1);

    rig.setConnection({ generation: 2 });

    const second = readyOf(await rig.prepare());

    expect(second.conversationId).toBe(first.conversationId);
    expect(second.target.scope.generation).toBe(2);
    expect(capabilitiesOf(rig).filter((name) => name === "conversation.create")).toHaveLength(1);
  });

  it("refuses a remembered target whose connection generation is gone", async () => {
    // The empty conversation is stamped under generation 1; the generation moves
    // while its message page is being probed, so the pair cannot be adopted.
    let pages = 0;
    const rig = createRig({
      world: worldOf(AGENTS, [row(AGENT_A_ID, "empty-conversation")]),
      handlers: {
        "message.list": () => {
          pages += 1;
          if (pages === 1) rig.setConnection({ generation: 2 });

          return messageListReply([]);
        },
      },
    });
    const failed = await rig.prepare();

    expect(failureOf(failed)).toEqual({ code: "TARGET_STALE", recovery: "retry" });

    const conversation = readyOf(await rig.prepare());

    expect(conversation.conversationId).toBe("empty-conversation");
    expect(conversation.target.scope.generation).toBe(2);
  });

  it("reports a connection that is not up without asking the engine", async () => {
    const rig = createRig({ connection: { phase: "failed" } });
    const failed = await rig.prepare();

    expect(failureOf(failed)).toEqual({ code: "NOT_CONNECTED", recovery: "reconnect" });
    expect(rig.calls).toHaveLength(0);
  });

  it("reports a connection that drops during the conversation listing", async () => {
    const rig = createRig({
      handlers: {
        "conversation.list": () => {
          rig.setConnection({ phase: "failed" });

          return refused("NOT_CONNECTED", "the engine channel closed while listing");
        },
      },
    });
    const failed = await rig.prepare();

    expect(failureOf(failed)).toEqual({ code: "NOT_CONNECTED", recovery: "reconnect" });
  });

  it("refuses an agent the listing no longer carries", async () => {
    const rig = createRig({ initialAgentId: "agent-gone" });
    const failed = await rig.prepare();

    expect(failureOf(failed)).toEqual({ code: "AGENT_LOST", recovery: "reselect" });
    expect(capabilitiesOf(rig)).not.toContain("conversation.list");
  });

  it("reports an agent listing that could not be read", async () => {
    const rig = createRig({
      handlers: { "agent.list": () => refused("REJECTED", "the agent listing failed") },
    });
    const failed = await rig.prepare();

    expect(failureOf(failed)).toEqual({ code: "AGENT_LIST_FAILED", recovery: "retry" });
  });

  it("shares one request between two clicks", async () => {
    const listing = deferred<CommandReply>();
    const rig = createRig({
      handlers: {
        "conversation.list": () => listing.promise,
      },
    });
    const first = rig.prepare();
    const second = rig.prepare();

    listing.resolve(conversationListReply([]));

    const [left, right] = await Promise.all([first, second]);

    expect(left).toBe(right);
    expect(readyOf(left).agentId).toBe(AGENT_A_ID);
    expect(capabilitiesOf(rig).filter((name) => name === "conversation.create")).toHaveLength(1);
  });

  it("confirms the remembered conversation before answering it again", async () => {
    const rig = createRig();
    const first = readyOf(await rig.prepare());
    const listed = capabilitiesOf(rig).filter((name) => name === "conversation.list").length;

    const second = readyOf(await rig.prepare());

    expect(second).toBe(first);
    expect(capabilitiesOf(rig).filter((name) => name === "conversation.list")).toHaveLength(listed);
    expect(capabilitiesOf(rig)).toContain("conversation.get");
    expect(capabilitiesOf(rig).filter((name) => name === "message.list")).toHaveLength(1);
    expect(capabilitiesOf(rig).filter((name) => name === "conversation.create")).toHaveLength(1);
  });

  it("opens a new conversation after the remembered one receives a message", async () => {
    const empty = row(AGENT_A_ID, "empty-conversation");
    const rig = createRig({
      world: worldOf(AGENTS, [empty]),
      messagePages: { "empty-conversation": messageListReply([]) },
    });
    const first = readyOf(await rig.prepare());

    expect(first.conversationId).toBe("empty-conversation");

    // A turn was sent into it; the next "new conversation" must not reuse it.
    rig.setMessagePage("empty-conversation", messageListReply(messagesFor("empty-conversation")));

    const second = readyOf(await rig.prepare());

    expect(second.conversationId).not.toBe("empty-conversation");
    expect(second.reused).toBe(false);
    expect(second.agentId).toBe(AGENT_A_ID);
    expect(capabilitiesOf(rig).filter((name) => name === "conversation.create")).toHaveLength(1);
  });

  it("reconciles a remembered conversation that was hidden", async () => {
    const empty = row(AGENT_A_ID, "empty-conversation");
    const rig = createRig({
      world: worldOf(AGENTS, [empty]),
      messagePages: { "empty-conversation": messageListReply([]) },
    });

    expect(readyOf(await rig.prepare()).conversationId).toBe("empty-conversation");

    rig.setWorld(
      worldOf(
        AGENTS,
        rig
          .world()
          .conversations.map((item) =>
            item.id === "empty-conversation" ? { ...item, hidden: true } : item,
          ),
      ),
    );

    const second = readyOf(await rig.prepare());

    expect(second.conversationId).not.toBe("empty-conversation");
    expect(second.reused).toBe(false);
    expect(capabilitiesOf(rig).filter((name) => name === "conversation.create")).toHaveLength(1);
  });

  it("reconciles a remembered conversation that was deleted", async () => {
    const rig = createRig();
    const first = readyOf(await rig.prepare());

    rig.setWorld({
      ...rig.world(),
      conversations: rig.world().conversations.filter((item) => item.id !== first.conversationId),
      deleted: [...rig.world().deleted, first.conversationId],
    });

    const second = readyOf(await rig.prepare());

    expect(second.conversationId).not.toBe(first.conversationId);
    expect(second.reused).toBe(false);
    expect(second.agentId).toBe(AGENT_A_ID);
  });

  it("retries a probe that failed inside the same generation", async () => {
    const empty = row(AGENT_A_ID, "empty-conversation");
    const rig = createRig({
      world: worldOf(AGENTS, [empty]),
      messagePages: { "empty-conversation": messageListReply([]) },
    });

    expect(readyOf(await rig.prepare()).conversationId).toBe("empty-conversation");

    rig.setMessagePage(
      "empty-conversation",
      refused("REJECTED", "the message page could not be read"),
    );

    expect(failureOf(await rig.prepare())).toEqual({ code: "LIST_FAILED", recovery: "retry" });

    rig.setMessagePage("empty-conversation", messageListReply([]));

    const recovered = readyOf(await rig.prepare());

    expect(recovered.conversationId).toBe("empty-conversation");
    expect(recovered.target.scope.generation).toBe(1);
  });

  it("reads again after the caller forgets the association", async () => {
    const rig = createRig();
    const first = readyOf(await rig.prepare());

    rig.entry.forget();

    const second = readyOf(await rig.prepare());

    expect(second.conversationId).toBe(first.conversationId);
    expect(capabilitiesOf(rig).filter((name) => name === "conversation.list").length).toBe(2);
  });
});
