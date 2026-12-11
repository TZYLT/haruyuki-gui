/**
 * The schedule page's "open that run" verb.
 *
 * What the cases guard
 *   A run record addresses a conversation, and this shell has two routes to it:
 *   the ordinary history read, and the engine's read-only hidden-record reader.
 *   The cases pin which is tried first, that the hidden reader is only asked
 *   after the history route refuses, that a record neither route reads is a
 *   failure carrying the engine's own sentence, that a hidden record is refused
 *   when it belongs to an agent this window does not show, and that no failure
 *   reaches either destination. A verb that rejected, or that opened a page it
 *   never proved, would look the same on screen as one that worked.
 *
 * @vitest-environment node
 */

import { describe, expect, it, vi, type Mock } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";
import type {
  SchedulePageResult,
  SchedulePageRunOpenOutcome,
  SchedulePageRunOpenRequest,
} from "@haruyuki/ui";

import { createScheduleRunOpen, type ScheduleRunOpenTarget } from "../schedule-run-open.js";

/** The agent every case's record attributes. */
const AGENT = "agent-a";

/** The conversation every case's record addresses. */
const CONVERSATION = "conv-1";

/** The run id every case's record carries. */
const RUN = "run-1";

/** The ordinary route's own refusal, as the engine wrote it. */
const HISTORY_REFUSAL = "this conversation is not readable through the history route";

/**
 * One run record, as the page posts it.
 *
 * @param overrides the members this case changes
 * @returns the request
 */
function record(overrides: Partial<SchedulePageRunOpenRequest> = {}): SchedulePageRunOpenRequest {
  return {
    conversationId: CONVERSATION,
    agentId: AGENT,
    runId: RUN,
    ...overrides,
  };
}

/** @param data the decoded answer @returns one answered command */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/**
 * One refusal the engine wrote itself.
 *
 * @param engineText the engine's own sentence
 * @returns the refused reply
 */
function refused(engineText: string): CommandReply {
  return { ok: false, code: "REJECTED", detail: "the engine refused", engineText };
}

/**
 * One page of a message list, as the command answers it.
 *
 * @param conversationId the conversation the page is about
 * @returns the page payload
 */
function messagePage(conversationId: string): unknown {
  return {
    conversation_id: conversationId,
    messages: [],
    has_more: false,
    next_before: null,
  };
}

/**
 * One hidden record, as the engine's retrieve answers it.
 *
 * @param agentId the agent the record belongs to
 * @param conversationId the record's id
 * @returns the retrieve payload
 */
function hiddenRecord(agentId: string, conversationId: string): unknown {
  return {
    conversation: {
      id: conversationId,
      hidden: true,
      agent_id: agentId,
      summary: "a dream",
      updated_at: "2026-01-01T00:00:00.000Z",
      last_message_at: "2026-01-01T00:00:00.000Z",
      context_message_count: 2,
    },
  };
}

/**
 * One retrieve payload for a conversation that is not a hidden record.
 *
 * @param agentId the agent the conversation belongs to
 * @param conversationId the conversation's id
 * @returns the retrieve payload
 */
function ordinaryConversation(agentId: string, conversationId: string): unknown {
  return {
    conversation: {
      id: conversationId,
      hidden: false,
      agent_id: agentId,
      summary: "an ordinary conversation",
      updated_at: "2026-01-01T00:00:00.000Z",
      last_message_at: "2026-01-01T00:00:00.000Z",
      context_message_count: 2,
    },
  };
}

/** The harness one case drives. */
interface Harness {
  /** The verb under test. */
  readonly open: (
    request: SchedulePageRunOpenRequest,
  ) => Promise<SchedulePageResult<SchedulePageRunOpenOutcome>>;
  /** Every command the verb sent, in order. */
  readonly calls: CommandCall[];
  /** The conversation destination, recording what it was handed. */
  readonly openConversation: Mock<() => void>;
  /** The records destination, reporting what the case asked it to. */
  readonly openRecords: Mock<() => boolean>;
}

/**
 * Build the verb over one answering command route.
 *
 * @param options what the engine answers, which agent the window shows, what the
 *   records destination reports and whether the conversation destination opens
 * @returns the verb and the three recording ports
 */
function harness(options: {
  readonly reply: (call: CommandCall) => CommandReply | Promise<CommandReply>;
  readonly shownAgentId?: string | null;
  readonly recordsOpen?: boolean;
  readonly conversationOpens?: boolean;
}): Harness {
  const calls: CommandCall[] = [];

  const openConversation = vi.fn((): void => {
    if (options.conversationOpens === false) throw new Error("the tab did not open");
  });
  const openRecords = vi.fn((): boolean => options.recordsOpen ?? true);

  const open = createScheduleRunOpen({
    invoke: async (call) => {
      calls.push(call);

      return options.reply(call);
    },
    shownAgentId: () => (options.shownAgentId === undefined ? AGENT : options.shownAgentId),
    openConversation,
    openRecords,
  });

  return { open, calls, openConversation, openRecords };
}

/** @param call one command @returns the conversation it names, as the frame spells it */
function conversationOf(call: CommandCall): unknown {
  return call.body["conversation_id"];
}

describe("opening a recorded run through this shell", () => {
  it("reads the record's own conversation first and opens it as a conversation", async () => {
    const test = harness({ reply: () => answered(messagePage(CONVERSATION)) });

    const result = await test.open(record());

    // The ordinary case answers read-write: it is a conversation page, not the
    // settings page's read-only reader.
    expect(result).toEqual({ ok: true, value: { state: "opened", readOnly: false } });

    // The pair the record names is the pair that is opened, and the run id
    // travels with it so the destination can name the run.
    expect(test.openConversation).toHaveBeenCalledWith({
      agentId: AGENT,
      conversationId: CONVERSATION,
      runId: RUN,
    } satisfies ScheduleRunOpenTarget);
    expect(test.openRecords).not.toHaveBeenCalled();

    // One read, of the conversation the record names, under the record's agent.
    const [reading] = test.calls;

    if (reading === undefined) throw new Error("the ordinary route was never asked");

    expect(test.calls).toHaveLength(1);
    expect(reading.capability).toBe("message.list");
    expect(conversationOf(reading)).toBe(CONVERSATION);
    expect(reading.body["query"]).toMatchObject({ agent_id: AGENT });
  });

  it("asks the hidden reader only after the history route refuses, and opens the records", async () => {
    let reads = 0;

    const test = harness({
      reply: (call) => {
        if (call.capability === "conversation.get") {
          return answered(hiddenRecord(AGENT, "conv-hidden"));
        }

        if (call.capability !== "message.list") return refused("this build asks for nothing else");

        reads += 1;

        // The first read is the ordinary route, which refuses the hidden record;
        // the second is the hidden reader's own page request.
        return reads === 1 ? refused(HISTORY_REFUSAL) : answered(messagePage("conv-hidden"));
      },
    });

    const result = await test.open(record({ conversationId: "conv-hidden" }));

    // A hidden record is read-only: it is presented by the settings page, never
    // opened as a conversation.
    expect(result).toEqual({ ok: true, value: { state: "opened", readOnly: true } });
    expect(test.openRecords).toHaveBeenCalledTimes(1);
    expect(test.openConversation).not.toHaveBeenCalled();

    // The identity the reader proved is the record's own pair.
    const identity = test.calls.find((call) => call.capability === "conversation.get");

    if (identity === undefined) throw new Error("the hidden reader was never asked");

    expect(conversationOf(identity)).toBe("conv-hidden");
  });

  it("answers a record neither route reads with the history route's own sentence", async () => {
    const test = harness({
      reply: (call) =>
        call.capability === "conversation.get"
          ? answered(ordinaryConversation(AGENT, CONVERSATION))
          : refused(HISTORY_REFUSAL),
    });

    const result = await test.open(record());

    // The engine wrote about this conversation through the history route, so
    // that is the sentence the reader sees -- not the reader's "not hidden".
    expect(result).toEqual({
      ok: false,
      error: { code: "not-found", message: HISTORY_REFUSAL, engineText: HISTORY_REFUSAL },
    });
    expect(test.openConversation).not.toHaveBeenCalled();
    expect(test.openRecords).not.toHaveBeenCalled();
  });

  it("cannot open a hidden record the engine says belongs to another agent", async () => {
    let reads = 0;

    const test = harness({
      reply: (call) => {
        if (call.capability === "conversation.get") {
          // The id is addressable, but the record names an agent this request
          // did not ask about; the reader refuses instead of handing it over.
          return answered(hiddenRecord("agent-b", "conv-hidden"));
        }

        if (call.capability !== "message.list") return refused("this build asks for nothing else");

        reads += 1;

        return reads === 1 ? refused(HISTORY_REFUSAL) : answered(messagePage("conv-hidden"));
      },
    });

    const result = await test.open(record({ conversationId: "conv-hidden" }));

    // Nothing was opened and the history route's own refusal is what the reader
    // is given: the record was never proven to be this agent's.
    expect(result).toEqual({
      ok: false,
      error: { code: "not-found", message: HISTORY_REFUSAL, engineText: HISTORY_REFUSAL },
    });
    expect(test.openRecords).not.toHaveBeenCalled();
    expect(test.openConversation).not.toHaveBeenCalled();
  });

  it("refuses a record that names no agent, before asking any route", async () => {
    const test = harness({ reply: () => answered(messagePage(CONVERSATION)) });

    const result = await test.open(record({ agentId: null }));

    expect(result.ok).toBe(false);

    if (result.ok) throw new Error("an unattributed record must not open");

    expect(result.error.code).toBe("refused");
    expect(result.error.engineText).toBeNull();
    expect(result.error.message).toMatch(/names no agent/);

    // Nothing was asked and nothing was opened: without an agent there is no
    // record to prove and no destination that could present one.
    expect(test.calls).toEqual([]);
    expect(test.openConversation).not.toHaveBeenCalled();
    expect(test.openRecords).not.toHaveBeenCalled();
  });

  it("refuses a blank agent, as it refuses a missing one", async () => {
    const test = harness({ reply: () => answered(messagePage(CONVERSATION)) });

    const result = await test.open(record({ agentId: "   " }));

    expect(result.ok).toBe(false);

    if (result.ok) throw new Error("a blank agent must not open");

    expect(result.error.code).toBe("refused");
    expect(test.calls).toEqual([]);
    expect(test.openRecords).not.toHaveBeenCalled();
  });

  it("refuses a hidden record of an agent this window does not show", async () => {
    let reads = 0;

    const test = harness({
      shownAgentId: "agent-b",
      reply: (call) => {
        if (call.capability === "conversation.get") {
          return answered(hiddenRecord(AGENT, "conv-hidden"));
        }

        if (call.capability !== "message.list") return refused("this build asks for nothing else");

        reads += 1;

        return reads === 1 ? refused(HISTORY_REFUSAL) : answered(messagePage("conv-hidden"));
      },
    });

    const result = await test.open(record({ conversationId: "conv-hidden" }));

    expect(result.ok).toBe(false);

    if (result.ok) throw new Error("another agent's record must not open");

    // The refusal names the agent the window shows, so a reader can see why the
    // record they picked is not the one on screen.
    expect(result.error.code).toBe("refused");
    expect(result.error.message).toContain("agent-b");
    expect(result.error.engineText).toBeNull();
    expect(test.openRecords).not.toHaveBeenCalled();
  });

  it("answers a records destination that reports it did not open as unavailable", async () => {
    let reads = 0;

    const test = harness({
      recordsOpen: false,
      reply: (call) => {
        if (call.capability === "conversation.get") {
          return answered(hiddenRecord(AGENT, "conv-hidden"));
        }

        if (call.capability !== "message.list") return refused("this build asks for nothing else");

        reads += 1;

        return reads === 1 ? refused(HISTORY_REFUSAL) : answered(messagePage("conv-hidden"));
      },
    });

    const result = await test.open(record({ conversationId: "conv-hidden" }));

    expect(result).toEqual({
      ok: false,
      error: {
        code: "unavailable",
        message: expect.stringContaining("did not open"),
        engineText: null,
      },
    });
    expect(test.openRecords).toHaveBeenCalledTimes(1);
  });

  it("answers a conversation destination that threw as unavailable, never as a rejection", async () => {
    const test = harness({
      conversationOpens: false,
      reply: () => answered(messagePage(CONVERSATION)),
    });

    const result = await test.open(record());

    expect(result.ok).toBe(false);

    if (result.ok) throw new Error("a destination that threw must not be an open");

    expect(result.error.code).toBe("unavailable");
  });

  it("never rejects, however the command route fails", async () => {
    const test = harness({
      reply: () => {
        throw new Error("the child is gone");
      },
    });

    const result = await test.open(record());

    // One answer per ask: a page that heard nothing could not tell "still
    // working" from "there is no engine".
    expect(result.ok).toBe(false);
    expect(test.openConversation).not.toHaveBeenCalled();
    expect(test.openRecords).not.toHaveBeenCalled();
  });
});
