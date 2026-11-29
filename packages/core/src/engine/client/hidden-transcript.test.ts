/**
 * The hidden-record reads.
 *
 * The cases below pin what the module exists for:
 *
 * - **the scope is the query** - the list is asked for with `agent_id` and
 *   `hidden_only` written here, because the engine filters by the query and not
 *   by the connection, and there is no call without an agent;
 * - **no partial lists** - a row that names another agent, is not flagged hidden
 *   or is the built-in conversation refuses the whole answer instead of being
 *   filtered out of it;
 * - **identity before content** - a transcript is read only after an unscoped
 *   retrieve says the record is hidden and belongs to the agent that asked, and
 *   no page request is made when it does not;
 * - **no cross-read** - every answer carries the pair it is about, so a late
 *   answer for one agent cannot be applied to another selection;
 * - **read only** - the module names three read capabilities and no write one.
 *
 * The row and retrieve fixtures are the shapes the engine actually sent for a
 * hidden record, including the `hidden` flag the typed retrieve row does not
 * declare.
 */

import { describe, expect, it } from "vitest";

import type { EngineClientErrorCode } from "./errors";
import {
  HIDDEN_LIST_LIMIT,
  HIDDEN_TRANSCRIPT_LIMIT,
  createHiddenTranscripts,
} from "./hidden-transcript.js";
import { defaultTimeoutMs, maxTimeoutMs } from "./timeouts";
import type { CommandRequest, CommandResult } from "./types";

/* ------------------------------------------------------------------------- */
/* Fixtures                                                                  */
/* ------------------------------------------------------------------------- */

/** The agent every fixture belongs to. */
const AGENT = "agent-a";

/** The hidden record every fixture is about. */
const RECORD = "local-conv-2";

/** One hidden row, in the shape the engine sent it. */
function rowOf(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: RECORD,
    agent_id: AGENT,
    archived: false,
    created_at: "2026-11-29T05:42:27.506Z",
    updated_at: "2026-11-29T05:42:27.590Z",
    last_message_at: "2026-11-29T05:42:27.508Z",
    summary: "hidden alpha one",
    in_context_message_ids: [],
    hidden: true,
    origin: "unknown",
    context_message_count: 0,
    ...overrides,
  };
}

/** One answered reply. */
function answered(data: unknown): CommandResult {
  return { ok: true, data, raw: data };
}

/** One refused reply, classified by the engine client's own code. */
function refused(code: EngineClientErrorCode, engineText?: string): CommandResult {
  return {
    ok: false,
    error: {
      code,
      detail: `the channel reported ${code}`,
      ...(engineText === undefined ? {} : { engineText }),
    },
  };
}

/* ------------------------------------------------------------------------- */
/* A host that records what it was asked                                     */
/* ------------------------------------------------------------------------- */

interface PendingRequest {
  readonly request: CommandRequest;
  readonly settle: (result: CommandResult) => void;
}

/** A sender whose replies the test decides. */
function createSender() {
  const requests: CommandRequest[] = [];
  const pending: PendingRequest[] = [];

  return {
    requests,
    sent: (index: number): CommandRequest => {
      const request = requests[index];

      if (request === undefined) {
        throw new Error(`no request was sent at index ${String(index)}`);
      }

      return request;
    },
    capabilities: (): readonly string[] => requests.map((request) => request.capability),
    send: (request: CommandRequest): Promise<CommandResult> =>
      new Promise<CommandResult>((resolve) => {
        requests.push(request);
        pending.push({ request, settle: resolve });
      }),
    answerNext: (result: CommandResult): void => {
      const entry = pending.shift();

      if (entry === undefined) {
        throw new Error("no request was waiting for an answer");
      }

      entry.settle(result);
    },
    answerAt: (index: number, result: CommandResult): void => {
      const [entry] = pending.splice(index, 1);

      if (entry === undefined) {
        throw new Error(`no request was waiting at index ${String(index)}`);
      }

      entry.settle(result);
    },
  };
}

/** Let every pending microtask run. */
async function flush(): Promise<void> {
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

/** A harness: one recording sender and the actions over it. */
function harness() {
  const sender = createSender();

  return { sender, actions: createHiddenTranscripts({ send: sender.send }) };
}

/* ------------------------------------------------------------------------- */
/* Listing                                                                   */
/* ------------------------------------------------------------------------- */

describe("list", () => {
  it("asks for exactly one agent's hidden records, with a page size", async () => {
    const { actions, sender } = harness();
    const run = actions.list({ agentId: AGENT });

    await flush();

    expect(sender.sent(0)).toEqual({
      capability: "conversation.list",
      body: { query: { agent_id: AGENT, hidden_only: true, limit: HIDDEN_LIST_LIMIT } },
      timeoutMs: defaultTimeoutMs("conversation.list"),
    });
    // Unscoped on the wire: the agent filter is the query, not a runtime.
    expect(sender.sent(0).runtime).toBeUndefined();

    sender.answerNext(answered({ conversations: [rowOf()] }));

    const result = await run;

    expect(result).toEqual({
      ok: true,
      agentId: AGENT,
      conversations: [
        {
          id: RECORD,
          agentId: AGENT,
          title: "hidden alpha one",
          updatedAt: "2026-11-29T05:42:27.590Z",
          lastMessageAt: "2026-11-29T05:42:27.508Z",
          contextMessageCount: 0,
        },
      ],
    });
  });

  it("keeps an unreported field unreported rather than inventing a value", async () => {
    const { actions, sender } = harness();
    const run = actions.list({ agentId: AGENT });

    await flush();
    sender.answerNext(
      answered({
        conversations: [
          rowOf({
            summary: null,
            updated_at: null,
            last_message_at: null,
            context_message_count: undefined,
          }),
        ],
      }),
    );

    const result = await run;

    expect(result).toEqual({
      ok: true,
      agentId: AGENT,
      conversations: [
        {
          id: RECORD,
          agentId: AGENT,
          title: null,
          updatedAt: null,
          lastMessageAt: null,
          contextMessageCount: null,
        },
      ],
    });
  });

  it("refuses the whole answer when one row belongs to another agent", async () => {
    const { actions, sender } = harness();
    const run = actions.list({ agentId: AGENT });

    await flush();
    sender.answerNext(
      answered({ conversations: [rowOf(), rowOf({ id: "local-conv-5", agent_id: "agent-b" })] }),
    );

    const result = await run;

    expect(result).toEqual({
      ok: false,
      failure: {
        code: "scope-mismatch",
        message: "The engine answered about another agent's conversation.",
      },
    });
  });

  it("refuses a row that is not flagged hidden", async () => {
    const { actions, sender } = harness();
    const run = actions.list({ agentId: AGENT });

    await flush();
    sender.answerNext(answered({ conversations: [rowOf({ hidden: undefined })] }));

    const result = await run;

    expect(result.ok).toBe(false);
    expect(result.ok ? null : result.failure.code).toBe("not-hidden");
  });

  it("refuses the built-in conversation even if it arrives flagged hidden", async () => {
    const { actions, sender } = harness();
    const run = actions.list({ agentId: AGENT });

    await flush();
    sender.answerNext(answered({ conversations: [rowOf({ id: "default" })] }));

    const result = await run;

    expect(result.ok ? null : result.failure.code).toBe("not-hidden");
  });

  it("refuses a duplicated record instead of drawing one row twice", async () => {
    const { actions, sender } = harness();
    const run = actions.list({ agentId: AGENT });

    await flush();
    sender.answerNext(answered({ conversations: [rowOf(), rowOf()] }));

    const result = await run;

    expect(result.ok ? null : result.failure.code).toBe("unreadable-answer");
  });

  it("refuses a page that carried more rows than were asked for", async () => {
    const { actions, sender } = harness();
    const run = actions.list({ agentId: AGENT });

    await flush();
    const rows = Array.from({ length: HIDDEN_LIST_LIMIT + 1 }, (_, index) =>
      rowOf({ id: `local-conv-${String(index)}` }),
    );
    sender.answerNext(answered({ conversations: rows }));

    const result = await run;

    expect(result.ok ? null : result.failure.code).toBe("oversized-answer");
  });

  it("draws an empty list as an empty list", async () => {
    const { actions, sender } = harness();
    const run = actions.list({ agentId: AGENT });

    await flush();
    sender.answerNext(answered({ conversations: [] }));

    expect(await run).toEqual({ ok: true, agentId: AGENT, conversations: [] });
  });

  it("refuses a request with no agent before sending anything", async () => {
    const { actions, sender } = harness();

    const result = await actions.list({ agentId: "" });

    expect(result.ok ? null : result.failure.code).toBe("invalid-request");
    expect(sender.requests).toHaveLength(0);
  });

  it("passes an engine refusal through with the engine's own words", async () => {
    const { actions, sender } = harness();
    const run = actions.list({ agentId: AGENT });

    await flush();
    sender.answerNext(refused("TIMEOUT", "no answer within 10000 ms"));

    const result = await run;

    expect(result).toEqual({
      ok: false,
      failure: { code: "TIMEOUT", message: "no answer within 10000 ms" },
    });
  });

  it("refuses an answer whose records member is not a list", async () => {
    const { actions, sender } = harness();
    const run = actions.list({ agentId: AGENT });

    await flush();
    sender.answerNext(answered({ conversations: "none" }));

    expect((await run).ok).toBe(false);
  });
});

/* ------------------------------------------------------------------------- */
/* Reading one record                                                        */
/* ------------------------------------------------------------------------- */

describe("read", () => {
  it("proves the record is hidden and this agent's before reading its messages", async () => {
    const { actions, sender } = harness();
    const run = actions.read({ agentId: AGENT, conversationId: RECORD });

    await flush();

    expect(sender.sent(0)).toEqual({
      capability: "conversation.get",
      body: { conversation_id: RECORD },
      timeoutMs: defaultTimeoutMs("conversation.get"),
    });
    expect(sender.sent(0).runtime).toBeUndefined();

    sender.answerNext(answered({ conversation: rowOf() }));
    await flush();

    expect(sender.sent(1)).toEqual({
      capability: "message.list",
      body: {
        conversation_id: RECORD,
        query: { limit: HIDDEN_TRANSCRIPT_LIMIT, order: "desc" },
      },
      timeoutMs: defaultTimeoutMs("message.list"),
    });

    const page = { messages: [], next_before: null, has_more: false };
    sender.answerNext(answered(page));

    const result = await run;

    expect(result).toEqual({
      ok: true,
      agentId: AGENT,
      conversationId: RECORD,
      conversation: {
        id: RECORD,
        agentId: AGENT,
        title: "hidden alpha one",
        updatedAt: "2026-11-29T05:42:27.590Z",
        lastMessageAt: "2026-11-29T05:42:27.508Z",
        contextMessageCount: 0,
      },
      page,
    });
  });

  it("refuses another agent's record without asking for its messages", async () => {
    const { actions, sender } = harness();
    const run = actions.read({ agentId: AGENT, conversationId: RECORD });

    await flush();
    sender.answerNext(answered({ conversation: rowOf({ agent_id: "agent-b" }) }));

    const result = await run;

    expect(result.ok ? null : result.failure.code).toBe("scope-mismatch");
    expect(sender.capabilities()).toEqual(["conversation.get"]);
  });

  it("refuses a visible record without asking for its messages", async () => {
    const { actions, sender } = harness();
    const run = actions.read({ agentId: AGENT, conversationId: RECORD });

    await flush();
    sender.answerNext(answered({ conversation: rowOf({ hidden: false }) }));

    const result = await run;

    expect(result.ok ? null : result.failure.code).toBe("not-hidden");
    expect(sender.capabilities()).toEqual(["conversation.get"]);
  });

  it("refuses an id the engine returned no record for", async () => {
    const { actions, sender } = harness();
    const run = actions.read({ agentId: AGENT, conversationId: RECORD });

    await flush();
    sender.answerNext(answered({ conversation: null }));

    const result = await run;

    expect(result.ok ? null : result.failure.code).toBe("not-hidden");
    expect(sender.capabilities()).toEqual(["conversation.get"]);
  });

  it("refuses a record whose id is not the one that was asked for", async () => {
    const { actions, sender } = harness();
    const run = actions.read({ agentId: AGENT, conversationId: RECORD });

    await flush();
    sender.answerNext(answered({ conversation: rowOf({ id: "local-conv-9" }) }));

    const result = await run;

    expect(result.ok ? null : result.failure.code).toBe("scope-mismatch");
    expect(sender.capabilities()).toEqual(["conversation.get"]);
  });

  it("refuses the built-in conversation without a single request", async () => {
    const { actions, sender } = harness();

    const result = await actions.read({ agentId: AGENT, conversationId: "default" });

    expect(result.ok ? null : result.failure.code).toBe("not-hidden");
    expect(sender.requests).toHaveLength(0);
  });

  it("passes a refused page through and claims no transcript", async () => {
    const { actions, sender } = harness();
    const run = actions.read({ agentId: AGENT, conversationId: RECORD });

    await flush();
    sender.answerNext(answered({ conversation: rowOf() }));
    await flush();
    sender.answerNext(refused("REJECTED", "conversation not found"));

    const result = await run;

    expect(result).toEqual({
      ok: false,
      failure: { code: "REJECTED", message: "conversation not found" },
    });
  });

  it("refuses a request missing either id before sending anything", async () => {
    const { actions, sender } = harness();

    const noAgent = await actions.read({ agentId: "", conversationId: RECORD });
    const noRecord = await actions.read({ agentId: AGENT, conversationId: "" });

    expect(noAgent.ok ? null : noAgent.failure.code).toBe("invalid-request");
    expect(noRecord.ok ? null : noRecord.failure.code).toBe("invalid-request");
    expect(sender.requests).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------------- */
/* The invariants that hold for every read                                   */
/* ------------------------------------------------------------------------- */

describe("scope and bounds", () => {
  it("uses three read capabilities and no write one", async () => {
    const { actions, sender } = harness();

    const list = actions.list({ agentId: AGENT });
    await flush();
    sender.answerNext(answered({ conversations: [] }));
    await list;

    const read = actions.read({ agentId: AGENT, conversationId: RECORD });
    await flush();
    sender.answerNext(answered({ conversation: rowOf() }));
    await flush();
    sender.answerNext(answered({ messages: [], next_before: null, has_more: false }));
    await read;

    expect(new Set(sender.capabilities())).toEqual(
      new Set(["conversation.list", "conversation.get", "message.list"]),
    );
    for (const request of sender.requests) {
      expect(request.runtime).toBeUndefined();
    }
  });

  it("gives every request a finite budget at or below its family ceiling", async () => {
    const { actions, sender } = harness();
    const run = actions.list({ agentId: AGENT });

    await flush();
    sender.answerNext(answered({ conversations: [] }));
    await run;

    for (const request of sender.requests) {
      expect(typeof request.timeoutMs).toBe("number");
      expect(request.timeoutMs).toBeLessThanOrEqual(maxTimeoutMs(request.capability));
    }
  });

  it("keeps two agents' answers apart, whichever finishes first", async () => {
    const { actions, sender } = harness();

    const first = actions.list({ agentId: "agent-a" });
    const second = actions.list({ agentId: "agent-b" });

    await flush();

    // The later request answers first; neither answer may claim the other agent.
    sender.answerAt(1, answered({ conversations: [rowOf({ id: "b-1", agent_id: "agent-b" })] }));
    sender.answerAt(0, answered({ conversations: [rowOf()] }));

    const [one, two] = await Promise.all([first, second]);

    expect(one.ok && one.agentId).toBe("agent-a");
    expect(two.ok && two.agentId).toBe("agent-b");
    expect(two.ok && two.conversations[0]?.agentId).toBe("agent-b");
  });
});
