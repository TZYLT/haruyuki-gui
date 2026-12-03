/**
 * Engine-side fixtures for the conversation workspace suites.
 *
 * What this module is
 *   A small, deterministic model of the engine facts these suites need: two
 *   agents, an agent-direct conversation, a hidden conversation, a conversation
 *   that has been deleted, a generated listing of a chosen length, and the
 *   replies `agent.list`, `conversation.list`, `conversation.get`,
 *   `conversation.update`, `conversation.delete` and `message.list` answer
 *   with. It is not a test file: the suites import it the way production
 *   imports a collaborator, and it is typechecked with them.
 *
 * Why a world and a paginator rather than fixed replies
 *   A reply list handed out in order stops working the moment a suite pages
 *   more than once, asks twice, or writes before it reads. The engine's
 *   listing semantics are small enough to model honestly - filter by agent,
 *   exclude hidden rows unless asked, order by activity, page from an `after`
 *   cursor - and once they are modelled, a suite drives the real readers with
 *   the real answers instead of mocking the reader under test.
 *
 * Why the field names are the capability types' names
 *   Every row is named as `packages/protocol/src/contract/capability-types/`
 *   names it (`agent_id`, `last_message_at`, `hidden`, `has_more`,
 *   `next_before`), so a fixture cannot quietly teach a test a second spelling
 *   of the wire. The rows are restricted to the fields the readers actually
 *   read: the full SDK row types (`AgentState`, `Conversation`) carry a dozen
 *   unrelated required fields, and inventing them here would bind the fixture
 *   to an SDK version it does not otherwise depend on.
 *
 * Why the values are strings and arithmetic
 *   The engine states its timestamps as strings, and the readers compare them as
 *   strings, so the fixture keeps them as strings too. Every value is derived
 *   from a fixed epoch and an index: no `Date.now`, no `Math.random`, so two
 *   builds of the same world are equal and a failure is reproducible.
 *
 * What this module deliberately does not decide
 *   Nothing here knows about scopes, generations or staleness. It can hand a
 *   suite an answer tagged with a generation, a duplicated answer, a reordered
 *   answer and a disconnect, but the rule about which of them may become state
 *   belongs to the package that owns that rule.
 */

import type { CommandCall, CommandReply } from "@haruyuki/core";
import type { CapabilityOutput } from "@haruyuki/protocol";

/** The invoke signature the shared readers and the host take one command at a time. */
export type Invoke = (call: CommandCall) => Promise<CommandReply>;

/**
 * One conversation row, as the engine's listing carries it.
 *
 * `title` is present because the listing prefers it over `summary`; the SDK's
 * conversation row does not spell it, so it is declared here rather than
 * picked from the capability type.
 */
type ListedConversation = CapabilityOutput<"conversation.list">["conversations"][number];

export type FixtureConversationRow = Pick<
  ListedConversation,
  "id" | "agent_id" | "summary" | "hidden" | "created_at" | "last_message_at" | "updated_at"
> & {
  readonly title?: string;
};

/**
 * One agent row.
 *
 * `agent.list` rows are the SDK's `AgentState`, whose required fields describe
 * memory, tools and model wiring no suite here asserts. The fixtures carry the
 * fields the shared readers and the agent picker read, and no more.
 */
export interface FixtureAgentRow {
  readonly id: string;
  readonly name: string;
  /** The engine's description, when it sends one; the picker draws it as detail. */
  readonly description?: string;
}

/** Everything one fixture world holds: the agents, the rows, and what is gone. */
export interface FixtureWorld {
  readonly agents: readonly FixtureAgentRow[];
  readonly conversations: readonly FixtureConversationRow[];
  /** Ids the engine used to know and no longer does. Reads for them are refused. */
  readonly deleted: readonly string[];
}

/** The two agents every world names; the first one is the listing's first row. */
export const AGENT_A_ID = "agent-a";
export const AGENT_B_ID = "agent-b";

/** The engine's id for an agent's agent-direct conversation, which the listing omits. */
export const DEFAULT_CONVERSATION_ID = "default";

/** A conversation the listing hides unless the query asks for hidden rows. */
export const HIDDEN_CONVERSATION_ID = "hidden-conversation";

/** A conversation id the engine no longer knows: the deleted target. */
export const DELETED_CONVERSATION_ID = "deleted-conversation";

/** The one conversation the second agent owns. */
export const AGENT_B_CONVERSATION_ID = "agent-b-conversation";

/** The page size the shared reader asks for; its lookahead asks for one more. */
export const PAGE_SIZE = 50;

/** The world size that exercises several pages without crossing the lookahead bound often. */
export const SMALL_WORLD_SIZE = 200;

/** The world size whose total crosses the paging bound in one listing. */
export const OVERFLOW_WORLD_SIZE = 501;

/** The fixed instant the generated timestamps start at. */
const EPOCH_MS = Date.parse("2026-01-01T00:00:00.000Z");

/**
 * One engine-shaped timestamp `minute` minutes after the fixture epoch.
 *
 * @param minute whole minutes since the fixed epoch
 * @returns the instant as the engine writes it
 */
export function engineInstant(minute: number): string {
  return new Date(EPOCH_MS + minute * 60_000).toISOString();
}

/**
 * The id of the generated conversation at `index`.
 *
 * @param index zero-based position in the generated run
 * @returns an id that sorts in the same order as the position
 */
export function generatedConversationId(index: number): string {
  return `conversation-${String(index + 1).padStart(4, "0")}`;
}

/**
 * A deterministic run of conversation rows, newest last.
 *
 * @param count how many rows to build
 * @param agentId the agent that owns them
 * @returns the rows, in ascending activity order
 */
export function generatedConversations(
  count: number,
  agentId: string = AGENT_A_ID,
): readonly FixtureConversationRow[] {
  return Array.from({ length: count }, (_, index) => {
    const at = engineInstant(index);

    return {
      id: generatedConversationId(index),
      agent_id: agentId,
      summary: `Conversation ${String(index + 1).padStart(4, "0")}`,
      created_at: at,
      updated_at: at,
      last_message_at: at,
    };
  });
}

/**
 * A world of `count` generated agent-A rows plus the named specials.
 *
 * The specials are what the matrix needs and a generated run cannot express:
 * the agent-direct conversation (hidden from the listing), a hidden row, a row
 * owned by the other agent, and one deleted id.
 *
 * @param count how many generated conversation rows to include
 * @returns the world
 */
export function createWorld(count: number): FixtureWorld {
  const lateAt = engineInstant(count + 10);

  return {
    agents: [
      { id: AGENT_A_ID, name: "Agent A", description: "The first agent the engine lists" },
      { id: AGENT_B_ID, name: "Agent B", description: "The second agent" },
    ],
    conversations: [
      {
        id: DEFAULT_CONVERSATION_ID,
        agent_id: AGENT_A_ID,
        created_at: engineInstant(count + 1),
        updated_at: engineInstant(count + 2),
        last_message_at: engineInstant(count + 3),
      },
      {
        id: HIDDEN_CONVERSATION_ID,
        agent_id: AGENT_A_ID,
        summary: "Hidden conversation",
        hidden: true,
        created_at: engineInstant(count + 4),
        updated_at: engineInstant(count + 5),
        last_message_at: engineInstant(count + 6),
      },
      {
        id: AGENT_B_CONVERSATION_ID,
        agent_id: AGENT_B_ID,
        summary: "Other agent's conversation",
        created_at: engineInstant(count + 7),
        updated_at: engineInstant(count + 8),
        last_message_at: lateAt,
      },
      ...generatedConversations(count),
    ],
    deleted: [DELETED_CONVERSATION_ID],
  };
}

/** The world the multi-page cases use. */
export function smallWorld(): FixtureWorld {
  return createWorld(SMALL_WORLD_SIZE);
}

/** The world whose listing crosses the paging bound. */
export function overflowWorld(): FixtureWorld {
  return createWorld(OVERFLOW_WORLD_SIZE);
}

/** Which of the three engine timestamps a row carries. */
export type TimeFieldVariant = "all" | "last-message" | "updated" | "created" | "none";

/**
 * One row per missing-timestamp combination.
 *
 * The readers fall back through `last_message_at`, `updated_at`, `created_at`
 * and drop the field entirely when none of them is a parsable instant, so the
 * fallback needs rows where each of the three is absent in turn.
 *
 * @returns five rows, one per variant, each with a distinct id
 */
export function timeVariantRows(): readonly FixtureConversationRow[] {
  return [
    {
      id: "time-all",
      agent_id: AGENT_A_ID,
      summary: "Every timestamp",
      created_at: engineInstant(0),
      updated_at: engineInstant(1),
      last_message_at: engineInstant(2),
    },
    {
      id: "time-last-message",
      agent_id: AGENT_A_ID,
      summary: "No last message",
      created_at: engineInstant(3),
      updated_at: engineInstant(4),
    },
    {
      id: "time-updated",
      agent_id: AGENT_A_ID,
      summary: "No update",
      created_at: engineInstant(5),
    },
    {
      id: "time-created",
      agent_id: AGENT_A_ID,
      summary: "No timestamps",
    },
    {
      id: "time-none",
      agent_id: AGENT_A_ID,
      summary: "Only a summary",
    },
  ];
}

/**
 * The timestamp a row is ordered by, read with the reader's own fallback.
 *
 * @param row one conversation row
 * @returns the first present instant, or `null` when the row carries none
 */
export function conversationActivityAt(row: FixtureConversationRow): string | null {
  for (const value of [row.last_message_at, row.updated_at, row.created_at]) {
    if (typeof value === "string" && value !== "") return value;
  }

  return null;
}

/** One listing query, in the capability's own field names. */
export interface ConversationPageQuery {
  readonly agent_id?: string | null;
  readonly after?: string | null;
  readonly limit?: number;
  readonly order?: "asc" | "desc";
  readonly include_hidden?: boolean;
  readonly hidden_only?: boolean;
}

/**
 * Order rows the way the listing does: newest activity first, ties by id.
 *
 * A row with no timestamp sorts last in descending order because an absent
 * value compares below every real one.
 *
 * @param rows the rows to order
 * @param order the requested direction
 * @returns a new array
 */
function orderedConversations(
  rows: readonly FixtureConversationRow[],
  order: "asc" | "desc",
): readonly FixtureConversationRow[] {
  return [...rows].sort((left, right) => {
    const leftAt = conversationActivityAt(left) ?? "";
    const rightAt = conversationActivityAt(right) ?? "";
    const byTime = leftAt < rightAt ? -1 : leftAt > rightAt ? 1 : 0;
    const ascending = byTime !== 0 ? byTime : left.id < right.id ? -1 : left.id > right.id ? 1 : 0;

    return order === "asc" ? ascending : -ascending;
  });
}

/**
 * One page of a conversation listing, with the engine's semantics.
 *
 * The cursor is exclusive: the answer starts at the row after the anchor. An
 * anchor the engine no longer knows (the row was deleted between pages)
 * restarts the page from the top rather than looping; that is the fixture's
 * rule, since the engine's behaviour for a vanished anchor is not recorded.
 *
 * @param rows every row the engine knows
 * @param query the listing query
 * @param options ids to leave out of the listing (the agent-direct conversation)
 * @returns the page's rows
 */
export function pageConversations(
  rows: readonly FixtureConversationRow[],
  query: ConversationPageQuery = {},
  options: { readonly omitIds?: readonly string[] } = {},
): readonly FixtureConversationRow[] {
  const omitted = new Set(options.omitIds ?? []);
  const visible = rows.filter((row) => {
    if (omitted.has(row.id)) return false;
    if (typeof query.agent_id === "string" && row.agent_id !== query.agent_id) return false;
    if (query.hidden_only === true) return row.hidden === true;

    return query.include_hidden === true || row.hidden !== true;
  });
  const ordered = orderedConversations(visible, query.order ?? "desc");
  const after = query.after ?? null;
  const anchor = after === null ? -1 : ordered.findIndex((row) => row.id === after);
  const start = anchor === -1 ? 0 : anchor + 1;
  const limit = query.limit ?? PAGE_SIZE;

  return ordered.slice(start, start + Math.max(0, limit));
}

/** An `answered` reply carrying one payload. */
export function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** One failure arm's code, without importing the code union a second time. */
type FailureCode = Extract<CommandReply, { readonly ok: false }>["code"];

/**
 * A refused reply.
 *
 * @param code the classification the engine's client would report
 * @param detail an English sentence for logs
 * @param engineText the engine's own words, when the case has any
 * @returns the failure arm
 */
export function refused(code: FailureCode, detail: string, engineText?: string): CommandReply {
  return { ok: false, code, detail, ...(engineText === undefined ? {} : { engineText }) };
}

/**
 * The reply a channel that closed mid-flight produces.
 *
 * This is the sample the staleness suites need: the query was issued, the
 * channel is gone, and there is no answer to apply.
 *
 * @param detail what the caller was waiting for
 * @returns the `NOT_CONNECTED` failure arm
 */
export function disconnectedReply(
  detail = "the engine channel closed before the answer",
): CommandReply {
  return refused("NOT_CONNECTED", detail);
}

/** The `agent.list` answer. */
export function agentListReply(agents: readonly FixtureAgentRow[]): CommandReply {
  return answered({ agents });
}

/** The `conversation.list` answer. */
export function conversationListReply(rows: readonly FixtureConversationRow[]): CommandReply {
  return answered({ conversations: rows });
}

/**
 * The `conversation.get` answer: the row the engine knows, or the explicit empty
 * arm when it answers successfully with no record.
 *
 * The capability's output type allows `null`, so the fixture keeps an arm for
 * it: a reader that separates "answered with no record" from "refused the read"
 * needs both answers to exist and to stay distinguishable. The engine harness
 * still refuses an unknown or deleted id, because the engine does; the two arms
 * are different facts, and the empty one is not a substitute for the refusal.
 */
export function conversationGetReply(row: FixtureConversationRow | null): CommandReply {
  return answered({ conversation: row });
}

/** The `conversation.update` answer: the row as the write left it. */
export function conversationUpdateReply(row: FixtureConversationRow | null): CommandReply {
  return answered({ conversation: row });
}

/** The `conversation.delete` answer. */
export function conversationDeleteReply(conversationId: string): CommandReply {
  return answered({ conversation_id: conversationId });
}

/** One message row, as `message.list` carries it. */
export interface FixtureMessageRow {
  readonly id: string;
  readonly message_type: "user_message" | "assistant_message" | "system_message";
  readonly date: string;
}

/** Paging facts a `message.list` answer states. */
export interface MessagePage {
  readonly hasMore: boolean;
  readonly nextBefore: string | null;
}

/** The `message.list` answer. */
export function messageListReply(
  messages: readonly FixtureMessageRow[],
  page: MessagePage = { hasMore: false, nextBefore: null },
): CommandReply {
  return answered({
    messages,
    has_more: page.hasMore,
    next_before: page.nextBefore,
  });
}

/** A deterministic two-message history for one conversation id. */
export function messagesFor(conversationId: string): readonly FixtureMessageRow[] {
  return [
    { id: `${conversationId}-message-1`, message_type: "user_message", date: engineInstant(0) },
    {
      id: `${conversationId}-message-2`,
      message_type: "assistant_message",
      date: engineInstant(1),
    },
  ];
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param body a command body @param key the field to read @returns the string, or `null` */
function stringField(body: Record<string, unknown>, key: string): string | null {
  const value = body[key];

  return typeof value === "string" && value !== "" ? value : null;
}

/** A listing query narrowed out of an untrusted command body. */
function queryOf(call: CommandCall): ConversationPageQuery {
  const value = call.body["query"];

  if (!isRecord(value)) return {};

  return {
    ...(typeof value["agent_id"] === "string" ? { agent_id: value["agent_id"] } : {}),
    ...(typeof value["after"] === "string" ? { after: value["after"] } : {}),
    ...(typeof value["limit"] === "number" ? { limit: value["limit"] } : {}),
    ...(value["order"] === "asc" || value["order"] === "desc" ? { order: value["order"] } : {}),
    ...(typeof value["include_hidden"] === "boolean"
      ? { include_hidden: value["include_hidden"] }
      : {}),
    ...(typeof value["hidden_only"] === "boolean" ? { hidden_only: value["hidden_only"] } : {}),
  };
}

/** A local engine: the answers, the calls it recorded, and the world after writes. */
export interface FixtureEngine {
  readonly invoke: Invoke;
  /** Every call, in the order the fixture received it. */
  readonly calls: readonly CommandCall[];
  /** The world as it stands now; writes through `invoke` are visible here. */
  world(): FixtureWorld;
}

/**
 * Build one in-process engine over a world.
 *
 * The reads answer from the world with the listing's own semantics; the writes
 * change the world and answer the row the write left behind, so a suite can
 * assert a read-back without a second mock.
 *
 * @param seed the world the engine starts from
 * @returns the engine
 */
export function createEngine(seed: FixtureWorld = smallWorld()): FixtureEngine {
  let world = seed;
  let writes = 0;
  const calls: CommandCall[] = [];

  /** Mint the timestamp a write leaves behind, deterministically. */
  const writeInstant = (): string => {
    const instant = engineInstant(world.conversations.length + 1000 + writes);
    writes += 1;

    return instant;
  };

  const invoke: Invoke = async (call) => {
    calls.push(call);

    const conversationId = stringField(call.body, "conversation_id");

    switch (call.capability) {
      case "agent.list":
        return agentListReply(world.agents);

      case "conversation.list":
        return conversationListReply(
          pageConversations(world.conversations, queryOf(call), {
            omitIds: [DEFAULT_CONVERSATION_ID],
          }),
        );

      case "conversation.get": {
        const row = world.conversations.find((item) => item.id === conversationId);

        // A named conversation the engine cannot produce is a failed read. The
        // answer is a failure value, not `{ conversation: null }`: the deletion
        // path tells a lost target apart from an empty engine by the refusal.
        if (row === undefined) {
          return refused(
            "REJECTED",
            `the engine refused a read of ${conversationId ?? "a conversation with no id"}`,
            "conversation not found",
          );
        }

        return conversationGetReply(row);
      }

      case "conversation.update": {
        const changes = isRecord(call.body["body"]) ? call.body["body"] : {};
        const current = world.conversations.find((item) => item.id === conversationId);

        if (current === undefined) return conversationUpdateReply(null);

        const hidden = typeof changes["hidden"] === "boolean" ? changes["hidden"] : current.hidden;
        const summary =
          typeof changes["summary"] === "string" ? changes["summary"] : current.summary;
        const title = typeof changes["title"] === "string" ? changes["title"] : current.title;
        const next: FixtureConversationRow = {
          ...current,
          updated_at: writeInstant(),
          ...(hidden === undefined ? {} : { hidden }),
          ...(summary === undefined ? {} : { summary }),
          ...(title === undefined ? {} : { title }),
        };

        world = {
          ...world,
          conversations: world.conversations.map((item) => (item.id === next.id ? next : item)),
        };

        return conversationUpdateReply(next);
      }

      case "conversation.delete": {
        if (conversationId === null) {
          return refused("REJECTED", "conversation.delete carried no conversation id");
        }

        world = {
          ...world,
          conversations: world.conversations.filter((item) => item.id !== conversationId),
          deleted: [...world.deleted, conversationId],
        };

        return conversationDeleteReply(conversationId);
      }

      case "message.list": {
        if (conversationId !== null && world.deleted.includes(conversationId)) {
          return refused(
            "REJECTED",
            `the engine refused a read of ${conversationId}`,
            "conversation not found",
          );
        }

        if (
          conversationId === null ||
          !world.conversations.some((item) => item.id === conversationId)
        ) {
          return messageListReply([]);
        }

        return messageListReply(messagesFor(conversationId));
      }

      default:
        return refused(
          "UNKNOWN_COMMAND",
          `the fixture engine does not implement ${call.capability}`,
        );
    }
  };

  return { invoke, calls, world: () => world };
}

/** The one monotonic counter a staleness suite tags its queries with. */
export interface GenerationClock {
  /** The generation new work would be tagged with now. */
  current(): number;
  /** Issue the next generation. */
  next(): number;
  /** Every generation this clock has issued, oldest first. */
  issued(): readonly number[];
}

/**
 * A deterministic generation counter.
 *
 * @param start the generation the clock begins at, before anything is issued
 * @returns the clock
 */
export function createGenerationClock(start = 0): GenerationClock {
  let generation = start;
  const issued: number[] = [];

  return {
    current: () => generation,
    next: () => {
      generation += 1;
      issued.push(generation);

      return generation;
    },
    issued: () => issued,
  };
}

/**
 * One answer as a staleness suite delivers it.
 *
 * `issued` is the order the query was sent and `generation` is the scope
 * generation it was stamped with, so the script alone says what is stale and
 * why: a delivery whose `issued` is below one already delivered is late, two
 * deliveries with the same `issued` are one answer seen twice, and a delivery
 * whose `generation` is below the newest one describes a scope that moved.
 */
export interface ScriptedAnswer {
  readonly issued: number;
  readonly generation: number;
  readonly capability: string;
  readonly reply: CommandReply;
}

/** A delivery sequence, in the order the wire hands the answers over. */
export interface StaleAnswerScript {
  readonly deliveries: readonly ScriptedAnswer[];
}

/**
 * The delivery sequences a staleness suite needs, as data.
 *
 * The rows differ between the two listing answers, so a consumer that applies a
 * late answer is distinguishable from one that applies the current answer. What
 * to do with these is the consumer's rule; this fixture only states the
 * sequence.
 *
 * @returns the scripted answers, in delivery order
 */
export function staleAnswerScript(): StaleAnswerScript {
  const fresh = createWorld(3);
  const older = createWorld(2);
  const listing = (world: FixtureWorld): CommandReply =>
    conversationListReply(
      pageConversations(world.conversations, {
        agent_id: AGENT_A_ID,
        include_hidden: false,
        limit: PAGE_SIZE + 1,
        order: "desc",
      }),
    );

  return {
    deliveries: [
      { issued: 1, generation: 2, capability: "conversation.list", reply: listing(fresh) },
      { issued: 1, generation: 2, capability: "conversation.list", reply: listing(fresh) },
      { issued: 2, generation: 3, capability: "agent.list", reply: agentListReply(fresh.agents) },
      { issued: 4, generation: 4, capability: "conversation.list", reply: listing(fresh) },
      { issued: 3, generation: 3, capability: "conversation.list", reply: listing(older) },
      {
        issued: 5,
        generation: 5,
        capability: "conversation.list",
        reply: disconnectedReply("the engine channel closed while listing conversations"),
      },
    ],
  };
}

/** The four facts a conversation rename, hide or removal is read from. */
export type ConversationEventKind = "created" | "renamed" | "hidden" | "deleted";

/**
 * One conversation fact, with the capability whose reply carries it.
 *
 * The engine states these through command replies rather than a dedicated
 * frame family: a create answers the row, an update answers the row as the
 * write left it, and a delete answers the id. A consumer turns them into state
 * by refreshing the listing.
 */
export interface FixtureConversationEvent {
  readonly kind: ConversationEventKind;
  readonly agent_id: string;
  readonly conversation_id: string;
  readonly capability: "conversation.create" | "conversation.update" | "conversation.delete";
  readonly reply: CommandReply;
}

/**
 * The minimal create, rename, hide, delete sequence for one conversation.
 *
 * @returns the four events, in the order the engine would state them
 */
export function conversationEvents(): readonly FixtureConversationEvent[] {
  const created: FixtureConversationRow = {
    id: "conversation-created",
    agent_id: AGENT_A_ID,
    summary: "Created conversation",
    created_at: engineInstant(0),
    updated_at: engineInstant(0),
    last_message_at: engineInstant(0),
  };
  const renamed: FixtureConversationRow = { ...created, summary: "Renamed conversation" };
  const hidden: FixtureConversationRow = { ...renamed, hidden: true };

  return [
    {
      kind: "created",
      agent_id: AGENT_A_ID,
      conversation_id: created.id,
      capability: "conversation.create",
      reply: answered({ conversation: created }),
    },
    {
      kind: "renamed",
      agent_id: AGENT_A_ID,
      conversation_id: created.id,
      capability: "conversation.update",
      reply: conversationUpdateReply(renamed),
    },
    {
      kind: "hidden",
      agent_id: AGENT_A_ID,
      conversation_id: created.id,
      capability: "conversation.update",
      reply: conversationUpdateReply(hidden),
    },
    {
      kind: "deleted",
      agent_id: AGENT_A_ID,
      conversation_id: created.id,
      capability: "conversation.delete",
      reply: conversationDeleteReply(created.id),
    },
  ];
}
