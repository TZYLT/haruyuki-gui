/**
 * Self-test for the conversation workspace fixtures.
 *
 * Three jobs, in the order the fixture is trusted:
 *   1. determinism - two builds of one world are equal, so a failure is
 *      reproducible and a passing run says something;
 *   2. coverage - every fact the suites rely on (two agents, the agent-direct
 *      conversation, hidden, deleted, generations, events, a disconnect, the
 *      200- and 501-row worlds) is present and says what it claims;
 *   3. one cross-seam case - the synthetic answers drive the real
 *      `listConversationPage`, so the fixture and the reader agree about
 *      50+1 lookahead, the cursor, the agent-direct row and cross-agent
 *      refusal. The reader is never mocked here.
 */

import { listConversationPage } from "@haruyuki/core";
import type { CommandCall, CommandReply } from "@haruyuki/core";
import { describe, expect, it } from "vitest";

import {
  AGENT_A_ID,
  AGENT_B_CONVERSATION_ID,
  AGENT_B_ID,
  DEFAULT_CONVERSATION_ID,
  DELETED_CONVERSATION_ID,
  HIDDEN_CONVERSATION_ID,
  OVERFLOW_WORLD_SIZE,
  PAGE_SIZE,
  SMALL_WORLD_SIZE,
  agentListReply,
  answered,
  conversationActivityAt,
  conversationDeleteReply,
  conversationEvents,
  conversationGetReply,
  conversationListReply,
  conversationUpdateReply,
  createEngine,
  createGenerationClock,
  createWorld,
  disconnectedReply,
  engineInstant,
  generatedConversationId,
  generatedConversations,
  messageListReply,
  messagesFor,
  overflowWorld,
  pageConversations,
  smallWorld,
  staleAnswerScript,
  timeVariantRows,
  type FixtureEngine,
  type FixtureWorld,
} from "./workspace-fixtures.js";

/** The payload of an `answered` reply, refusing anything else. */
function payload(reply: CommandReply): Record<string, unknown> {
  if (!reply.ok || reply.completion !== "answered") {
    throw new Error("the reply did not answer");
  }

  if (typeof reply.data !== "object" || reply.data === null) {
    throw new Error("the answer carried no payload object");
  }

  return reply.data as Record<string, unknown>;
}

/** The conversation ids one page's rows name, in order. */
function conversationIds(rows: readonly { readonly conversationId: string }[]): readonly string[] {
  return rows.map((row) => row.conversationId);
}

/** The agent-direct target every paging case starts from. */
const PRIMARY = { agentId: AGENT_A_ID, conversationId: DEFAULT_CONVERSATION_ID };

/**
 * Read every page through the real reader and keep the pages.
 *
 * Fails the test rather than looping when the cursor stops advancing.
 */
async function readAllPages(
  engine: FixtureEngine,
  primary: { readonly agentId: string; readonly conversationId: string },
): Promise<readonly { readonly ids: readonly string[]; readonly next: string | null }[]> {
  const pages: { ids: readonly string[]; next: string | null }[] = [];
  let after: string | null = null;

  for (;;) {
    const page = await listConversationPage(engine.invoke, primary, after);

    expect(page.ok).toBe(true);
    if (!page.ok) throw new Error(page.reason);

    const ids = conversationIds(page.rows);

    pages.push({ ids, next: page.next });
    if (page.next === null) return pages;

    expect(page.next).not.toBe(after);
    after = page.next;
  }
}

describe("the fixture is deterministic", () => {
  it("builds the same 200-row world twice", () => {
    const first = createWorld(SMALL_WORLD_SIZE);
    const second = createWorld(SMALL_WORLD_SIZE);

    expect(first).toEqual(second);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(first.conversations).toHaveLength(SMALL_WORLD_SIZE + 3);
  });

  it("builds the same 501-row world twice", () => {
    const first = overflowWorld();
    const second = overflowWorld();

    expect(first).toEqual(second);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(first.conversations).toHaveLength(OVERFLOW_WORLD_SIZE + 3);
  });

  it("generates rows from an index, never from a clock", () => {
    const rows = generatedConversations(3);

    expect(rows.map((row) => row.id)).toEqual([
      "conversation-0001",
      "conversation-0002",
      "conversation-0003",
    ]);
    expect(rows.map((row) => row.last_message_at)).toEqual([
      engineInstant(0),
      engineInstant(1),
      engineInstant(2),
    ]);
    expect(generatedConversationId(500)).toBe("conversation-0501");
  });
});

describe("the world covers the workspace matrix", () => {
  it("names two agents, in listing order", () => {
    const world = createWorld(0);

    expect(world.agents.map((agent) => agent.id)).toEqual([AGENT_A_ID, AGENT_B_ID]);
    expect(world.agents[0]?.id).toBe(AGENT_A_ID);
  });

  it("keeps the agent-direct conversation out of the listing but readable by get", () => {
    const world = createWorld(2);
    const listing = pageConversations(
      world.conversations,
      { agent_id: AGENT_A_ID },
      {
        omitIds: [DEFAULT_CONVERSATION_ID],
      },
    );

    expect(listing.map((row) => row.id)).not.toContain(DEFAULT_CONVERSATION_ID);
    expect(world.conversations.some((row) => row.id === DEFAULT_CONVERSATION_ID)).toBe(true);
  });

  it("hides the hidden row unless the query asks for it", () => {
    const world = createWorld(2);

    expect(pageConversations(world.conversations, {}).map((row) => row.id)).not.toContain(
      HIDDEN_CONVERSATION_ID,
    );
    expect(
      pageConversations(world.conversations, { include_hidden: true }).map((row) => row.id),
    ).toContain(HIDDEN_CONVERSATION_ID);
    expect(
      pageConversations(world.conversations, { hidden_only: true }).map((row) => row.id),
    ).toEqual([HIDDEN_CONVERSATION_ID]);
  });

  it("refuses a read of a deleted target and of an unknown id", async () => {
    const engine = createEngine(createWorld(1));

    for (const conversationId of [DELETED_CONVERSATION_ID, "conversation-unknown"]) {
      const answer = await engine.invoke({
        capability: "conversation.get",
        body: { conversation_id: conversationId },
      });

      expect(answer.ok).toBe(false);
      if (answer.ok) return;
      expect(answer.code).toBe("REJECTED");
      expect(answer.engineText).toBe("conversation not found");
    }

    const refused = await engine.invoke({
      capability: "message.list",
      body: { conversation_id: DELETED_CONVERSATION_ID },
    });

    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.code).toBe("REJECTED");
  });

  it("reads a hidden conversation through get", async () => {
    const engine = createEngine(createWorld(1));

    expect(
      payload(
        await engine.invoke({
          capability: "conversation.get",
          body: { conversation_id: HIDDEN_CONVERSATION_ID },
        }),
      ),
    ).toMatchObject({ conversation: { id: HIDDEN_CONVERSATION_ID, hidden: true } });
  });

  it("lists hidden rows only when the query asks for them", async () => {
    const engine = createEngine(createWorld(1));
    const ids = async (query: Record<string, unknown>): Promise<readonly string[]> => {
      const rows = payload(
        await engine.invoke({ capability: "conversation.list", body: { query } }),
      )["conversations"] as readonly { readonly id: string }[];

      return rows.map((row) => row.id);
    };

    expect(await ids({ agent_id: AGENT_A_ID })).not.toContain(HIDDEN_CONVERSATION_ID);
    expect(await ids({ agent_id: AGENT_A_ID, include_hidden: true })).toContain(
      HIDDEN_CONVERSATION_ID,
    );
    expect(await ids({ agent_id: AGENT_A_ID, hidden_only: true })).toEqual([
      HIDDEN_CONVERSATION_ID,
    ]);
  });

  it("keeps every timestamp as the engine's own string", () => {
    const rows = timeVariantRows();

    expect(rows.map(conversationActivityAt)).toEqual([
      engineInstant(2),
      engineInstant(4),
      engineInstant(5),
      null,
      null,
    ]);
  });

  it("sorts rows with no timestamp last and still pages them", () => {
    const ordered = pageConversations(timeVariantRows(), { limit: 10 });

    expect(ordered.map((row) => row.id)).toEqual([
      "time-updated",
      "time-last-message",
      "time-all",
      "time-none",
      "time-created",
    ]);
  });

  it("orders by the same activity fallback the listing states", () => {
    const world = createWorld(3);
    const rows = pageConversations(world.conversations, { agent_id: AGENT_A_ID });

    expect(rows.map((row) => row.id)).toEqual([
      DEFAULT_CONVERSATION_ID,
      generatedConversationId(2),
      generatedConversationId(1),
      generatedConversationId(0),
    ]);
  });
});

describe("the replies name the capability's fields", () => {
  it("answers the six engine shapes", () => {
    const world = createWorld(1);
    const row = world.conversations[0];

    if (row === undefined) throw new Error("the world is empty");

    expect(payload(agentListReply(world.agents))).toEqual({ agents: world.agents });
    expect(payload(conversationListReply(world.conversations))).toEqual({
      conversations: world.conversations,
    });
    expect(payload(conversationGetReply(row))).toEqual({ conversation: row });
    expect(payload(conversationGetReply(null))).toEqual({ conversation: null });
    expect(payload(conversationUpdateReply(null))).toEqual({ conversation: null });
    expect(payload(conversationDeleteReply("conversation-0001"))).toEqual({
      conversation_id: "conversation-0001",
    });
    expect(payload(messageListReply(messagesFor("conversation-0001")))).toEqual({
      messages: messagesFor("conversation-0001"),
      has_more: false,
      next_before: null,
    });
  });

  it("marks a disconnect as a failure value, not a throw", () => {
    const reply = disconnectedReply("the channel closed mid-listing");

    expect(reply).toEqual({
      ok: false,
      code: "NOT_CONNECTED",
      detail: "the channel closed mid-listing",
    });
  });
});

describe("generations, events and stale signals", () => {
  it("issues generations monotonically", () => {
    const clock = createGenerationClock();

    expect(clock.current()).toBe(0);
    expect(clock.next()).toBe(1);
    expect(clock.next()).toBe(2);
    expect(clock.issued()).toEqual([1, 2]);
    expect(clock.current()).toBe(2);
  });

  it("states create, rename, hide and delete in order", () => {
    const events = conversationEvents();

    expect(events.map((event) => event.kind)).toEqual(["created", "renamed", "hidden", "deleted"]);
    expect(events.map((event) => event.capability)).toEqual([
      "conversation.create",
      "conversation.update",
      "conversation.update",
      "conversation.delete",
    ]);
    expect(events.every((event) => event.agent_id === AGENT_A_ID)).toBe(true);
    expect(events.every((event) => event.conversation_id === "conversation-created")).toBe(true);

    const hiddenEvent = events[2];

    if (hiddenEvent === undefined) throw new Error("the sequence has no hidden event");

    expect(payload(hiddenEvent.reply)).toMatchObject({
      conversation: { hidden: true, summary: "Renamed conversation" },
    });
  });

  it("scripts late, duplicated, reordered and disconnected answers", () => {
    const { deliveries } = staleAnswerScript();

    expect(deliveries).toHaveLength(6);

    const duplicated = deliveries.filter((answer) => answer.issued === 1);

    expect(duplicated).toHaveLength(2);
    expect(payload(duplicated[0]?.reply ?? { ok: false, code: "REJECTED" })).toEqual(
      payload(duplicated[1]?.reply ?? { ok: false, code: "REJECTED" }),
    );

    const issueOrder = deliveries.map((answer) => answer.issued);

    expect(issueOrder).not.toEqual([...issueOrder].sort((left, right) => left - right));

    const late = deliveries[4];
    const earlier = deliveries[3];

    if (late === undefined || earlier === undefined) throw new Error("the script is short");

    expect(late.issued).toBeLessThan(earlier.issued);
    expect(late.generation).toBeLessThan(earlier.generation);

    const oldRows = payload(late.reply)["conversations"] as unknown[];
    const freshRows = payload(earlier.reply)["conversations"] as unknown[];

    expect(Array.isArray(oldRows) && Array.isArray(freshRows)).toBe(true);
    expect(oldRows).not.toEqual(freshRows);
    expect(oldRows.length).toBeLessThan(freshRows.length);

    const disconnect = deliveries[5];

    expect(disconnect?.generation).toBe(5);
    expect(disconnect?.reply.ok).toBe(false);
    if (disconnect === undefined || disconnect.reply.ok) throw new Error("no disconnect sample");
    expect(disconnect.reply.code).toBe("NOT_CONNECTED");
  });
});

describe("writes are read back through the same engine", () => {
  it("unhides a row and the listing shows it afterwards", async () => {
    const engine = createEngine(createWorld(1));

    const before = await listConversationPage(engine.invoke, { agentId: AGENT_A_ID }, null);

    expect(before.ok).toBe(true);
    if (!before.ok) return;
    expect(conversationIds(before.rows)).not.toContain(HIDDEN_CONVERSATION_ID);

    const write = await engine.invoke({
      capability: "conversation.update",
      body: { conversation_id: HIDDEN_CONVERSATION_ID, body: { hidden: false } },
    });

    expect(payload(write)).toMatchObject({ conversation: { hidden: false } });

    const after = await listConversationPage(engine.invoke, { agentId: AGENT_A_ID }, null);

    expect(after.ok).toBe(true);
    if (!after.ok) return;
    expect(conversationIds(after.rows)).toContain(HIDDEN_CONVERSATION_ID);
  });

  it("renames a row and the listing reads the new title", async () => {
    const engine = createEngine(createWorld(1));

    await engine.invoke({
      capability: "conversation.update",
      body: { conversation_id: generatedConversationId(0), body: { summary: "Renamed row" } },
    });

    const page = await listConversationPage(engine.invoke, { agentId: AGENT_A_ID }, null);

    expect(page.ok).toBe(true);
    if (!page.ok) return;
    expect(page.rows).toContainEqual({
      agentId: AGENT_A_ID,
      conversationId: generatedConversationId(0),
      title: "Renamed row",
      activityAt: engineInstant(0),
    });
  });

  it("deletes a row and the listing stops naming it", async () => {
    const engine = createEngine(createWorld(2));
    const target = generatedConversationId(1);

    const answer = await engine.invoke({
      capability: "conversation.delete",
      body: { conversation_id: target },
    });

    expect(payload(answer)).toEqual({ conversation_id: target });
    expect(engine.world().deleted).toContain(target);

    const page = await listConversationPage(engine.invoke, { agentId: AGENT_A_ID }, null);

    expect(page.ok).toBe(true);
    if (!page.ok) return;
    expect(conversationIds(page.rows)).not.toContain(target);
  });
});

describe("the real listing reader agrees with the fixture", () => {
  it("asks for 50+1, advances the cursor and pages a 501-row listing without losing or repeating", async () => {
    const engine = createEngine(overflowWorld());
    const pages = await readAllPages(engine, PRIMARY);
    const displayed = pages.flatMap((page) => page.ids);

    expect(pages).toHaveLength(11);
    expect(pages.map((page) => page.ids.length)).toEqual([
      50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 2,
    ]);
    expect(displayed).toHaveLength(OVERFLOW_WORLD_SIZE + 1);
    expect(new Set(displayed).size).toBe(displayed.length);
    expect(displayed.filter((id) => id !== DEFAULT_CONVERSATION_ID)).toHaveLength(
      OVERFLOW_WORLD_SIZE,
    );
    expect(displayed[0]).toBe(DEFAULT_CONVERSATION_ID);
    expect(displayed.slice(1)).toEqual(
      Array.from({ length: OVERFLOW_WORLD_SIZE }, (_, index) =>
        generatedConversationId(OVERFLOW_WORLD_SIZE - 1 - index),
      ),
    );

    const calls = engine.calls.filter((call) => call.capability === "conversation.list");

    expect(calls).toHaveLength(11);
    expect(calls[0]?.body).toEqual({
      query: {
        agent_id: AGENT_A_ID,
        include_hidden: false,
        limit: PAGE_SIZE + 1,
        order: "desc",
      },
    });

    for (const [index, call] of calls.entries()) {
      const query = call.body["query"] as Record<string, unknown>;

      expect(query["limit"]).toBe(PAGE_SIZE + 1);
      expect(query["order"]).toBe("desc");
      expect(query["include_hidden"]).toBe(false);

      if (index === 0) expect("after" in query).toBe(false);
      else expect(query["after"]).toBe(pages[index - 1]?.next);
    }
  });

  it("pages a 200-row listing and keeps the agent-direct row on the first page only", async () => {
    const engine = createEngine(smallWorld());
    const pages = await readAllPages(engine, PRIMARY);
    const displayed = pages.flatMap((page) => page.ids);

    expect(pages).toHaveLength(5);
    expect(pages.map((page) => page.ids.length)).toEqual([50, 50, 50, 50, 1]);
    expect(displayed[0]).toBe(DEFAULT_CONVERSATION_ID);
    expect(displayed.filter((id) => id === DEFAULT_CONVERSATION_ID)).toHaveLength(1);
    expect(displayed).toHaveLength(SMALL_WORLD_SIZE + 1);
    expect(new Set(displayed).size).toBe(displayed.length);
  });

  it("cannot page one agent into another agent's rows", async () => {
    const invoke = (): Promise<CommandReply> =>
      Promise.resolve(
        conversationListReply([
          { id: "conversation-b", agent_id: AGENT_B_ID, summary: "Other agent's conversation" },
        ]),
      );

    await expect(listConversationPage(invoke, { agentId: AGENT_A_ID }, null)).resolves.toEqual({
      ok: false,
      reason: "The engine returned a conversation for another agent.",
    });
  });

  it("reads the second agent's listing without a synthetic primary row", async () => {
    const engine = createEngine(createWorld(0));
    const page = await listConversationPage(engine.invoke, { agentId: AGENT_B_ID }, null);

    expect(page).toEqual({
      ok: true,
      rows: [
        {
          agentId: AGENT_B_ID,
          conversationId: AGENT_B_CONVERSATION_ID,
          title: "Other agent's conversation",
          activityAt: engineInstant(10),
        },
      ],
      next: null,
    });
  });

  it("projects the first usable activity timestamp and drops the field when none parses", async () => {
    const rows = timeVariantRows();
    const invoke = (call: CommandCall): Promise<CommandReply> => {
      const query = (call.body["query"] ?? {}) as Record<string, unknown>;

      return Promise.resolve(conversationListReply(pageConversations(rows, query)));
    };
    const page = await listConversationPage(invoke, { agentId: AGENT_A_ID }, null);

    expect(page.ok).toBe(true);
    if (!page.ok) return;

    expect(page.rows.map((row) => row.conversationId)).toEqual([
      "time-updated",
      "time-last-message",
      "time-all",
      "time-none",
      "time-created",
    ]);
    expect(page.rows[0]?.activityAt).toBe(engineInstant(5));
    expect(page.rows[1]?.activityAt).toBe(engineInstant(4));
    expect(page.rows[2]?.activityAt).toBe(engineInstant(2));
    expect("activityAt" in (page.rows[3] ?? {})).toBe(false);
    expect("activityAt" in (page.rows[4] ?? {})).toBe(false);
  });
});

describe("the fixture engine is a world, not a reply list", () => {
  it("records every call it answered", async () => {
    const engine = createEngine(createWorld(0));

    await engine.invoke({ capability: "agent.list", body: {} });
    await engine.invoke({
      capability: "conversation.list",
      body: { query: { agent_id: AGENT_A_ID } },
    });

    expect(engine.calls.map((call) => call.capability)).toEqual([
      "agent.list",
      "conversation.list",
    ]);
  });

  it("refuses a capability it does not model", async () => {
    const engine = createEngine(createWorld(0));
    const reply = await engine.invoke({ capability: "file.read", body: {} });

    expect(reply.ok).toBe(false);
    if (reply.ok) return;
    expect(reply.code).toBe("UNKNOWN_COMMAND");
  });

  it("answers agent.list with the world's agents", async () => {
    const engine = createEngine(createWorld(0));
    const world: FixtureWorld = engine.world();

    expect(payload(await engine.invoke({ capability: "agent.list", body: {} }))).toEqual({
      agents: world.agents,
    });
    expect(payload(answered({ agents: world.agents }))).toEqual({ agents: world.agents });
  });
});
