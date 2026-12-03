/**
 * What a new chat decides before it writes.
 *
 * Three outcomes have to stay apart, because a reader sees three different
 * things: an empty conversation that was already there is continued, a
 * conversation is created, or the question "did the create happen" is handed
 * back to the surface. Each test below drives one edge of that triangle through
 * a fake engine, and the assertions are chosen so a wrong rule turns one of them
 * red rather than passing quietly.
 *
 * The fake engine is a store, not a script: the reuse scan must find what the
 * listing would report, the history probe must answer from the same store, and a
 * create must add a row before the answer travels. A scripted list of replies
 * would let a call sequence match while the decision was wrong -- adopting a
 * conversation that was never listed, or reconciling against a set the engine
 * never state.
 */

import { afterEach, describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import {
  createWorkspaceConversationCreator,
  type ConversationCreateResult,
  type WorkspaceConversationCreator,
} from "../workspace-conversation-create.js";

/** One conversation the fake engine holds. The store is newest first. */
interface FakeConversation {
  readonly id: string;
  readonly agentId: string;
  readonly hidden?: boolean;
  readonly archived?: boolean;
  /** Omitted when a test needs a row that states no count. */
  readonly contextMessageCount?: number;
  /** How many messages the message listing returns for it. */
  readonly messages?: number;
}

/** A fake engine: one store, a replaceable create arm, and a call log. */
interface FakeEngine {
  /** Every call the creator made, in order. */
  readonly calls: CommandCall[];
  /** Newest first, like the engine's listing. */
  readonly store: FakeConversation[];
  /** How many create frames were issued. */
  creates: number;
  /** The next id `createNow` will hand out. */
  next: number;
  /** Replaces the create arm; the default adds one empty conversation. */
  onCreate?: (agentId: string) => Promise<CommandReply> | CommandReply;
  /** Replaces the listing arm when a test needs an unreadable answer. */
  onList?: () => CommandReply;
  /** Replaces the history arm when a test needs an unreadable answer. */
  onMessages?: (conversationId: string) => CommandReply;
}

/** One answered command carrying one payload. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A visible, empty conversation of the default agent, with the stated overrides. */
function conversation(
  id: string,
  overrides: Partial<Omit<FakeConversation, "id">> = {},
): FakeConversation {
  return { id, agentId: "agent-a", contextMessageCount: 0, messages: 0, ...overrides };
}

/** A row that states no `context_message_count`: the count is silence, not zero. */
function conversationWithoutCount(id: string): FakeConversation {
  return { id, agentId: "agent-a" };
}

/** A fake engine holding the given conversations. */
function fakeEngine(rows: readonly FakeConversation[] = []): FakeEngine {
  return { calls: [], store: [...rows], creates: 0, next: 1 };
}

/** One row as the listing would report it, including the fields this module ignores. */
function listRow(row: FakeConversation): Record<string, unknown> {
  return {
    id: row.id,
    agent_id: row.agentId,
    archived: row.archived === true,
    archived_at: row.archived === true ? "2025-12-01T00:00:00.000Z" : null,
    created_at: "2025-12-01T00:00:00.000Z",
    updated_at: "2025-12-01T00:00:00.000Z",
    // Set on every row, newest or not: a fresh conversation has it too, which is
    // exactly why it cannot be used to classify an empty one.
    last_message_at: "2025-12-01T00:00:00.000Z",
    ...(row.hidden === true ? { hidden: true } : {}),
    ...(row.contextMessageCount === undefined
      ? {}
      : { context_message_count: row.contextMessageCount }),
  };
}

/** The answer to a listing read, read from the store rather than from a script. */
function listAnswer(engine: FakeEngine, call: CommandCall): CommandReply {
  const query = isRecord(call.body["query"]) ? call.body["query"] : {};
  const agentId = typeof query["agent_id"] === "string" ? query["agent_id"] : "";
  const includeHidden = query["include_hidden"] === true;
  const limit = typeof query["limit"] === "number" ? query["limit"] : engine.store.length;

  const rows = engine.store
    .filter((row) => row.agentId === agentId && (includeHidden || row.hidden !== true))
    .slice(0, limit)
    .map(listRow);

  return answered({ conversations: rows });
}

/** The answer to one history page, capped by the page size that was asked for. */
function messagesAnswer(engine: FakeEngine, call: CommandCall): CommandReply {
  const conversationId =
    typeof call.body["conversation_id"] === "string" ? call.body["conversation_id"] : "";
  const query = isRecord(call.body["query"]) ? call.body["query"] : {};
  const row = engine.store.find((candidate) => candidate.id === conversationId);
  const count = row?.messages ?? 0;
  const limit = typeof query["limit"] === "number" ? query["limit"] : count;
  const messages = Array.from({ length: Math.min(count, limit) }, (_, index) => ({
    id: `${conversationId}-m${index + 1}`,
  }));

  return answered({ messages, has_more: count > limit, next_before: null });
}

/** One created conversation, added to the store, with the receipt an engine sends. */
function createNow(engine: FakeEngine, agentId: string): CommandReply {
  const id = `conv-${engine.next}`;

  engine.next += 1;
  engine.store.unshift({ id, agentId, contextMessageCount: 0, messages: 0 });

  return answered({
    success: true,
    conversation: {
      id,
      agent_id: agentId,
      archived: false,
      archived_at: null,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
      last_message_at: "2026-01-01T00:00:00.000Z",
      summary: null,
      in_context_message_ids: [],
    },
  });
}

/** The fake command path: one answer per capability, straight from the store. */
async function answer(engine: FakeEngine, call: CommandCall): Promise<CommandReply> {
  engine.calls.push(call);

  switch (call.capability) {
    case "conversation.create": {
      engine.creates += 1;

      const body = call.body["body"];
      const agentId =
        typeof body === "object" &&
        body !== null &&
        "agent_id" in body &&
        typeof body.agent_id === "string"
          ? body.agent_id
          : "";

      if (engine.onCreate !== undefined) return engine.onCreate(agentId);

      return createNow(engine, agentId);
    }

    case "conversation.list":
      return engine.onList !== undefined ? engine.onList() : listAnswer(engine, call);

    case "message.list": {
      const conversationId =
        typeof call.body["conversation_id"] === "string" ? call.body["conversation_id"] : "";

      return engine.onMessages !== undefined
        ? engine.onMessages(conversationId)
        : messagesAnswer(engine, call);
    }

    default:
      throw new Error(`the fake engine does not answer ${call.capability}`);
  }
}

/** Every creator a test built, disposed in reverse order so the claim is released. */
const disposers: WorkspaceConversationCreator[] = [];

/**
 * Build one creator over a fake engine.
 *
 * The writer guarantee is off unless a test states it, which is the same default
 * the production wiring gets: an unstated guarantee must not be credited by
 * omission.
 */
function creatorOf(engine: FakeEngine, exclusiveWriter = false): WorkspaceConversationCreator {
  const made = createWorkspaceConversationCreator({
    invoke: (call) => answer(engine, call),
    ...(exclusiveWriter ? { exclusiveWriter: true } : {}),
  });

  disposers.push(made);

  return made;
}

/** Every capability the creator asked for, in order. */
function capabilities(engine: FakeEngine): string[] {
  return engine.calls.map((call) => call.capability);
}

/** Every conversation whose history page was read, in order. */
function askedConversations(engine: FakeEngine): string[] {
  return engine.calls
    .filter((call) => call.capability === "message.list")
    .map((call) =>
      typeof call.body["conversation_id"] === "string" ? call.body["conversation_id"] : "",
    );
}

/** The conversation id one result names, or a failure that says why there is none. */
function conversationOf(result: ConversationCreateResult): string {
  if (!result.ok) throw new Error(`expected a conversation, got ${result.code}: ${result.detail}`);

  return result.conversationId;
}

/** Whether one result reports an adopted conversation. */
function reusedOf(result: ConversationCreateResult): boolean {
  if (!result.ok) throw new Error(`expected a conversation, got ${result.code}: ${result.detail}`);

  return result.reused;
}

/** One stored conversation. */
function rowOf(engine: FakeEngine, id: string): FakeConversation {
  const row = engine.store.find((candidate) => candidate.id === id);

  if (row === undefined) throw new Error(`the fake store holds no conversation ${id}`);

  return row;
}

/** A promise settled by the test, used to hold a call in flight. */
function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let settle: () => void = () => {};

  const promise = new Promise<void>((resolve) => {
    settle = resolve;
  });

  return { promise, resolve: settle };
}

/** A pause, used to make one agent's create resolve after another's. */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

afterEach(() => {
  for (const made of disposers.splice(0).reverse()) made.dispose();
});

describe("adopting the empty conversation that is already there", () => {
  it("reuses the newest empty visible conversation and creates nothing", async () => {
    const engine = fakeEngine([
      conversation("conv-newest"),
      conversation("conv-oldest"),
      conversation("conv-full", { messages: 4, contextMessageCount: 4 }),
    ]);

    const result = await creatorOf(engine).createOrReuse("agent-a");

    expect(result).toEqual({ ok: true, conversationId: "conv-newest", reused: true });
    expect(engine.creates).toBe(0);
    expect(capabilities(engine)).not.toContain("conversation.create");
    // The scan stops at the first empty row, so the older empty one and the used
    // one are never asked about: their history is not read.
    expect(askedConversations(engine)).toEqual(["conv-newest"]);
  });

  it("skips a candidate whose count lied and continues to the next empty one", async () => {
    const engine = fakeEngine([
      // The count says zero while the history page has a row: the page is the
      // authority, so this conversation is not adopted.
      conversation("conv-counted", { contextMessageCount: 0, messages: 1 }),
      conversation("conv-empty"),
    ]);

    const result = await creatorOf(engine).createOrReuse("agent-a");

    expect(result).toEqual({ ok: true, conversationId: "conv-empty", reused: true });
    expect(askedConversations(engine)).toEqual(["conv-counted", "conv-empty"]);
    expect(engine.creates).toBe(0);
  });

  it("does not classify a row that states no count, and creates instead", async () => {
    const engine = fakeEngine([conversationWithoutCount("conv-silent")]);

    const result = await creatorOf(engine).createOrReuse("agent-a");

    expect(reusedOf(result)).toBe(false);
    expect(conversationOf(result)).toBe("conv-1");
    expect(askedConversations(engine)).toEqual([]);
  });

  it("never reuses the agent-direct conversation, a hidden row, or an archived row", async () => {
    const engine = fakeEngine([
      conversation("default"),
      conversation("conv-hidden", { hidden: true }),
      conversation("conv-archived", { archived: true }),
      conversation("conv-full", { messages: 2, contextMessageCount: 2 }),
    ]);

    const result = await creatorOf(engine, true).createOrReuse("agent-a");

    expect(reusedOf(result)).toBe(false);
    expect(conversationOf(result)).toBe("conv-1");
    // None of the three excluded rows was read, so none of them could be adopted.
    expect(askedConversations(engine)).toEqual([]);
    expect(engine.creates).toBe(1);
  });

  it("creates nothing when a candidate's history cannot be read", async () => {
    const engine = fakeEngine([conversation("conv-1")]);

    engine.onMessages = () => ({ ok: false, code: "TIMEOUT", detail: "the probe timed out" });

    const result = await creatorOf(engine, true).createOrReuse("agent-a");

    expect(result).toMatchObject({ ok: false, code: "failed" });
    // Doubt about one candidate is not permission to write: the next empty
    // conversation may be the one the reader meant.
    expect(engine.creates).toBe(0);
  });
});

describe("creating when nothing empty is listed", () => {
  it("issues one create with the agent in the body and adopts the answer", async () => {
    const engine = fakeEngine([conversation("conv-full", { messages: 3, contextMessageCount: 3 })]);

    const result = await creatorOf(engine).createOrReuse("agent-a");

    expect(result).toEqual({ ok: true, conversationId: "conv-1", reused: false });
    expect(engine.creates).toBe(1);

    const create = engine.calls.find((call) => call.capability === "conversation.create");

    expect(create?.body).toEqual({ body: { agent_id: "agent-a" } });
    // The wire has no runtime scope for a create, so the agent travels in the
    // body and no scope is sent.
    expect(create?.runtime).toBeUndefined();
  });

  it("creates nothing when the listing cannot be read before the frame", async () => {
    const engine = fakeEngine([]);
    let reads = 0;

    engine.onList = () => {
      reads += 1;

      // The scan's own read succeeds so the failure lands on the baseline read,
      // which is the one that makes a reconciliation possible.
      return reads === 1
        ? answered({ conversations: [] })
        : { ok: false, code: "TIMEOUT", detail: "the second read timed out" };
    };

    const result = await creatorOf(engine, true).createOrReuse("agent-a");

    expect(result).toMatchObject({ ok: false, code: "failed" });
    // Without a baseline the frame could not be reconciled, so it is not sent.
    expect(engine.creates).toBe(0);
  });

  it("reports the create's refusal when nothing appeared", async () => {
    const engine = fakeEngine([]);

    engine.onCreate = () => ({ ok: false, code: "NOT_CONNECTED", detail: "no live channel" });

    const result = await creatorOf(engine, true).createOrReuse("agent-a");

    if (result.ok) throw new Error("expected a refusal");

    expect(result.code).toBe("failed");
    expect(result.detail).toContain("NOT_CONNECTED");
    expect(engine.creates).toBe(1);
  });
});

describe("two agents, one process", () => {
  it("gives each agent its own conversation when both are in flight", async () => {
    const engine = fakeEngine([]);

    engine.onCreate = async (agentId) => {
      await delay(agentId === "agent-a" ? 20 : 0);

      return createNow(engine, agentId);
    };

    const made = creatorOf(engine);
    const [a, b] = await Promise.all([
      made.createOrReuse("agent-a"),
      made.createOrReuse("agent-b"),
    ]);

    const aId = conversationOf(a);
    const bId = conversationOf(b);

    expect(aId).not.toBe(bId);
    expect(rowOf(engine, aId).agentId).toBe("agent-a");
    expect(rowOf(engine, bId).agentId).toBe("agent-b");
    expect(engine.creates).toBe(2);
  });

  it("collapses an overlapping double click into one create", async () => {
    const engine = fakeEngine([]);
    const gate = deferred();

    engine.onCreate = async (agentId) => {
      await gate.promise;

      return createNow(engine, agentId);
    };

    const made = creatorOf(engine);
    const first = made.createOrReuse("agent-a");
    const second = made.createOrReuse("agent-a");

    gate.resolve();

    const [a, b] = await Promise.all([first, second]);

    expect(a).toEqual(b);
    expect(engine.creates).toBe(1);
    expect(reusedOf(a)).toBe(false);
  });

  it("reuses what the first click made when the click comes again", async () => {
    const engine = fakeEngine([]);
    const made = creatorOf(engine);

    const first = conversationOf(await made.createOrReuse("agent-a"));
    const second = conversationOf(await made.createOrReuse("agent-a"));

    expect(second).toBe(first);
    // A second click that arrives after the first one settled finds the empty
    // conversation it just made and continues it instead of making another.
    expect(engine.creates).toBe(1);
  });

  it("refuses a second creator in this process instead of writing past the first", async () => {
    const engine = fakeEngine([]);
    const owner = creatorOf(engine);
    const second = creatorOf(engine);

    const result = await second.createOrReuse("agent-a");

    expect(result).toMatchObject({ ok: false, code: "locked" });
    // The second creator issued nothing at all: not a listing, not a create.
    expect(engine.calls).toEqual([]);
    expect(engine.creates).toBe(0);
    // The claim is a process fact, not a per-call one: the owner still works.
    expect(conversationOf(await owner.createOrReuse("agent-a"))).toBe("conv-1");
  });
});

describe("refusing an answer that does not name this agent's conversation", () => {
  it("refuses a receipt that names another agent", async () => {
    const engine = fakeEngine([]);

    engine.onCreate = () => createNow(engine, "agent-b");

    const result = await creatorOf(engine, true).createOrReuse("agent-a");

    expect(result).toMatchObject({ ok: false, code: "failed" });
    expect(engine.creates).toBe(1);
  });

  it("refuses a receipt with no conversation id", async () => {
    const engine = fakeEngine([]);

    engine.onCreate = () => answered({ success: true, conversation: { agent_id: "agent-a" } });

    const result = await creatorOf(engine, true).createOrReuse("agent-a");

    expect(result).toMatchObject({ ok: false, code: "failed" });
    expect(engine.creates).toBe(1);
  });
});

describe("settling a create whose answer was lost", () => {
  it("adopts the single empty conversation the lost create left behind", async () => {
    const engine = fakeEngine([]);

    engine.onCreate = (agentId) => {
      createNow(engine, agentId);

      throw new Error("the link dropped after the frame was written");
    };

    const result = await creatorOf(engine, true).createOrReuse("agent-a");

    expect(result).toEqual({
      ok: true,
      conversationId: "conv-1",
      reused: false,
      zeroHistory: true,
    });
    expect(engine.creates).toBe(1);
    // The row was adopted after its history page confirmed it is empty, not on
    // the strength of "one row appeared". The direct conversation is asked too,
    // because the listing cannot report it and a home from before the marker
    // needs "no history anywhere" as evidence.
    expect(askedConversations(engine)).toEqual(["conv-1", "default"]);
  });

  it("does not adopt a lone new conversation when the writer set is not proven", async () => {
    const engine = fakeEngine([]);

    engine.onCreate = (agentId) => {
      createNow(engine, agentId);

      throw new Error("the link dropped after the frame was written");
    };

    // The composition root did not state that this process is the only writer,
    // so another window, shell or process could have made that row.
    const made = creatorOf(engine, false);
    const result = await made.createOrReuse("agent-a");

    expect(result).toMatchObject({ ok: false, code: "uncertain" });
    expect(engine.creates).toBe(1);

    // The question stays open: no adoption and no second frame.
    expect(await made.createOrReuse("agent-a")).toMatchObject({ ok: false, code: "uncertain" });
    expect(engine.creates).toBe(1);
  });

  it("reports a question when two conversations appeared", async () => {
    const engine = fakeEngine([]);

    engine.onCreate = (agentId) => {
      // Another writer created one at the same moment as the lost frame.
      engine.store.unshift(conversation("conv-other", { agentId }));
      createNow(engine, agentId);

      throw new Error("the link dropped after the frame was written");
    };

    const made = creatorOf(engine, true);
    const result = await made.createOrReuse("agent-a");

    expect(result).toMatchObject({ ok: false, code: "uncertain" });
    expect(engine.creates).toBe(1);

    // Neither row can be attributed, so the second call adopts neither of them.
    expect(await made.createOrReuse("agent-a")).toMatchObject({ ok: false, code: "uncertain" });
    expect(engine.creates).toBe(1);
  });

  it("reports a failure when the lost create left nothing behind", async () => {
    const engine = fakeEngine([]);

    engine.onCreate = () => {
      throw new Error("the frame never left");
    };

    const made = creatorOf(engine, true);
    const result = await made.createOrReuse("agent-a");

    expect(result).toMatchObject({ ok: false, code: "failed" });
    expect(engine.creates).toBe(1);

    // No second frame while the outcome is open.
    expect(await made.createOrReuse("agent-a")).toMatchObject({ ok: false, code: "uncertain" });
    expect(engine.creates).toBe(1);
  });

  it("subtracts the conversations that existed before the frame from the diff", async () => {
    const engine = fakeEngine([conversationWithoutCount("conv-silent")]);

    engine.onCreate = () => {
      throw new Error("the frame never left");
    };

    const result = await creatorOf(engine, true).createOrReuse("agent-a");

    // `conv-silent` was listed before the frame, so it is not "new": with nothing
    // added the create is a failure, not a conversation to adopt. A diff taken
    // against an empty set would adopt a conversation this call did not make.
    expect(result).toMatchObject({ ok: false, code: "failed" });
    expect(engine.creates).toBe(1);
  });

  it("does not adopt a lone new conversation that already has messages", async () => {
    const engine = fakeEngine([]);

    engine.onCreate = (agentId) => {
      engine.store.unshift(conversation("conv-1", { agentId, messages: 2 }));

      throw new Error("the link dropped after the frame was written");
    };

    const result = await creatorOf(engine, true).createOrReuse("agent-a");

    expect(result).toMatchObject({ ok: false, code: "uncertain" });
  });

  it("reconciles a lost answer while a second request is waiting", async () => {
    const engine = fakeEngine([]);
    const gate = deferred();

    engine.onCreate = async (agentId) => {
      await gate.promise;
      createNow(engine, agentId);

      throw new Error("the link dropped after the frame was written");
    };

    const made = creatorOf(engine, true);
    const first = made.createOrReuse("agent-a");
    const second = made.createOrReuse("agent-a");

    gate.resolve();

    const [a, b] = await Promise.all([first, second]);

    expect(engine.creates).toBe(1);
    expect(a).toEqual(b);
    expect(conversationOf(a)).toBe("conv-1");
    // The waiting request took part in the reconciliation instead of issuing a
    // create of its own: the conversation it received is the one that appeared.
    // The direct conversation is asked as well, for the zero-history evidence.
    expect(askedConversations(engine)).toEqual(["conv-1", "default"]);
  });

  it("does not adopt a row after the creation claim was given away", async () => {
    const engine = fakeEngine([]);
    const gate = deferred();

    engine.onCreate = async (agentId) => {
      await gate.promise;
      createNow(engine, agentId);

      throw new Error("the link dropped after the frame was written");
    };

    const made = creatorOf(engine, true);
    const first = made.createOrReuse("agent-a");

    // The engine is being replaced: this creator gives the claim back and a
    // successor takes it before the old request reconciles.
    made.dispose();
    const successor = creatorOf(engine, true);

    gate.resolve();

    expect(await first).toMatchObject({ ok: false, code: "uncertain" });
    expect(engine.creates).toBe(1);
    // The successor adopts the orphaned empty conversation, which is the point of
    // handing the claim over rather than duplicating.
    expect(conversationOf(await successor.createOrReuse("agent-a"))).toBe("conv-1");
  });

  it("keeps the unanswered create open across a safe reuse", async () => {
    const engine = fakeEngine([conversation("conv-used", { messages: 2, contextMessageCount: 2 })]);

    engine.onCreate = () => {
      throw new Error("the frame never left");
    };

    const made = creatorOf(engine, true);

    expect(await made.createOrReuse("agent-a")).toMatchObject({ ok: false, code: "failed" });

    // Something else emptied the conversation (a cleanup, a compaction). It now
    // predates the unanswered create, so continuing it writes nothing new.
    engine.store.splice(0, 1, conversation("conv-used"));

    expect(await made.createOrReuse("agent-a")).toMatchObject({ ok: true, reused: true });

    // Messages arrive in it again, so it is no longer a candidate. The question
    // is still open, so the answer is still a question and not a create.
    engine.store.splice(0, 1, conversation("conv-used", { messages: 2, contextMessageCount: 2 }));

    expect(await made.createOrReuse("agent-a")).toMatchObject({ ok: false, code: "uncertain" });
    expect(engine.creates).toBe(1);
  });

  it("lets an explicit refresh start a new attempt", async () => {
    const engine = fakeEngine([]);

    engine.onCreate = () => {
      throw new Error("the frame never left");
    };

    const made = creatorOf(engine, true);

    expect(await made.createOrReuse("agent-a")).toMatchObject({ ok: false, code: "failed" });
    expect(await made.createOrReuse("agent-a")).toMatchObject({ ok: false, code: "uncertain" });
    expect(engine.creates).toBe(1);

    delete engine.onCreate;
    made.refresh("agent-a");

    const retried = await made.createOrReuse("agent-a");

    expect(retried).toMatchObject({ ok: true, reused: false });
    expect(engine.creates).toBe(2);
  });
});

describe("a creator that may not act", () => {
  it("stops asking the engine once it is locked", async () => {
    const engine = fakeEngine([]);
    const made = creatorOf(engine);

    made.lock("the engine is being replaced");

    expect(await made.createOrReuse("agent-a")).toEqual({
      ok: false,
      code: "locked",
      detail: "the engine is being replaced",
    });
    expect(engine.calls).toEqual([]);
  });

  it("refuses an empty agent id without asking the engine", async () => {
    const engine = fakeEngine([]);

    expect(await creatorOf(engine).createOrReuse("")).toMatchObject({
      ok: false,
      code: "failed",
    });
    expect(engine.calls).toEqual([]);
  });
});
