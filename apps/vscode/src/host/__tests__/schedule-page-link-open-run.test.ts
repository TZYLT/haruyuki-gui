/**
 * The schedule page's host half answering an open of one recorded run.
 *
 * What the cases guard
 *   The open verb is built from ports the composition root passes, and the frame
 *   is the only thing that reaches it. The cases below pin that the record's own
 *   conversation, agent and run id travel from the frame to the verb unchanged,
 *   that the answer is stamped with the pair the panel shows, that a frame with
 *   no conversation is answered rather than sent, and that an answer produced
 *   after the panel's binding moved is dropped like every other late answer.
 *
 * @vitest-environment node
 */

import { describe, expect, it, vi, type Mock } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import {
  createSchedulePageLink,
  type SchedulePageLink,
  type SchedulePageLinkDeps,
} from "../schedule-page-link.js";
import type { ScheduleRunOpenPorts } from "../schedule-run-open.js";

/** The pair the panel shows in every case. */
const PAIR = { agentId: "agent-a", conversationId: "conv-1" };

/** The pair the panel moves to in the late-answer case. */
const MOVED = { agentId: "agent-b", conversationId: "conv-2" };

/** One answered command. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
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
 * One open frame, as the run-history panel's control posts it.
 *
 * @param overrides the members this case changes
 * @returns the frame
 */
function openFrame(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: "schedule.page.request",
    requestId: "req-open",
    action: "openRun",
    conversationId: "conv-1",
    agentId: "agent-a",
    runId: "run-1",
    ...overrides,
  };
}

/** The harness one case drives. */
interface Harness {
  readonly link: SchedulePageLink;
  /** Every message the link posted, in order. */
  readonly posted: Record<string, unknown>[];
  /** Every command the link sent, in order. */
  readonly calls: CommandCall[];
  /** The conversation destination the open verb was given. */
  readonly openConversation: Mock<() => void>;
  /** Replace the pair the link reads on the next request. */
  bind(pair: typeof PAIR | null): void;
}

/**
 * Build one link over recording ports.
 *
 * @param options the answer to send and whether the build opens runs at all
 * @returns the link and everything it was handed
 */
function harness(
  options: {
    readonly reply?: (call: CommandCall) => CommandReply | Promise<CommandReply>;
    readonly opensRuns?: boolean;
  } = {},
): Harness {
  const posted: Record<string, unknown>[] = [];
  const calls: CommandCall[] = [];
  const openConversation = vi.fn((): void => undefined);
  let pair: typeof PAIR | null = PAIR;

  const invoke = async (call: CommandCall): Promise<CommandReply> => {
    calls.push(call);

    return options.reply === undefined ? answered(messagePage("conv-1")) : options.reply(call);
  };

  const openRun: ScheduleRunOpenPorts = {
    invoke,
    shownAgentId: () => PAIR.agentId,
    openConversation,
    openRecords: () => true,
  };

  const deps: SchedulePageLinkDeps = {
    post: (message) => {
      posted.push(message as Record<string, unknown>);
    },
    invoke,
    binding: () => pair,
    log: () => undefined,
    ...(options.opensRuns === false ? {} : { openRun }),
  };

  return {
    link: createSchedulePageLink(deps),
    posted,
    calls,
    openConversation,
    bind(next): void {
      pair = next;
    },
  };
}

/**
 * Wait for one answer to an open frame.
 *
 * @param test one harness
 * @returns the answer the link posted
 */
async function openAnswer(test: Harness): Promise<Record<string, unknown>> {
  await vi.waitFor(() => {
    expect(test.posted.some((message) => message["kind"] === "schedule.page.answer")).toBe(true);
  });

  const answer = test.posted.find((message) => message["kind"] === "schedule.page.answer");

  if (answer === undefined) throw new Error("the open frame was never answered");

  return answer;
}

describe("the schedule page's open direction", () => {
  it("opens the record the frame names, under the pair the panel shows", async () => {
    const test = harness();

    test.link.receive(openFrame());

    const answer = await openAnswer(test);

    // The exact target the record carries reaches the conversation destination;
    // nothing is substituted from the panel's own pair.
    expect(test.openConversation).toHaveBeenCalledWith({
      agentId: "agent-a",
      conversationId: "conv-1",
      runId: "run-1",
    });

    expect(answer).toEqual({
      kind: "schedule.page.answer",
      requestId: "req-open",
      binding: PAIR,
      result: { ok: true, value: { state: "opened", readOnly: false } },
    });
  });

  it("reads the record's own conversation through the command route", async () => {
    const test = harness();

    test.link.receive(openFrame({ conversationId: "conv-run", runId: null }));

    await openAnswer(test);

    // The pair travels as the record stated it: a run belongs to the agent and
    // the conversation the log recorded, not to the panel's current pair.
    expect(test.calls).toEqual([
      {
        capability: "message.list",
        body: {
          conversation_id: "conv-run",
          query: {
            agent_id: "agent-a",
            limit: 50,
            order: "desc",
            include_out_of_context: true,
          },
        },
      },
    ]);
  });

  it("answers a frame that names no conversation instead of sending it", async () => {
    const test = harness();

    test.link.receive(openFrame({ conversationId: undefined }));

    const answer = await openAnswer(test);

    // There is nothing to open, so the host's own sentence travels and no
    // command leaves; an id read from an absent member would be a guess.
    expect(answer).toMatchObject({
      requestId: "req-open",
      binding: PAIR,
      result: { ok: false, error: { code: "unavailable", engineText: null } },
    });
    expect(test.calls).toEqual([]);
    expect(test.openConversation).not.toHaveBeenCalled();
  });

  it("answers the host's sentence when this build has no open verb", async () => {
    const test = harness({ opensRuns: false });

    test.link.receive(openFrame());

    const answer = await openAnswer(test);

    expect(answer).toMatchObject({
      requestId: "req-open",
      result: { ok: false, error: { code: "unavailable" } },
    });
    expect(test.openConversation).not.toHaveBeenCalled();
  });

  it("drops an open answered after the panel's binding moved", async () => {
    const gate: { release: () => void } = { release: () => undefined };
    const held = new Promise<void>((resolve) => {
      gate.release = resolve;
    });

    const test = harness({
      reply: async () => {
        await held;

        return answered(messagePage("conv-1"));
      },
    });

    test.link.receive(openFrame());

    // The panel re-binds while the read is out: the answer belongs to the panel
    // the reader left, so it is dropped rather than painted under the new pair.
    test.bind(MOVED);
    gate.release();

    await vi.waitFor(() => {
      expect(test.posted.some((message) => message["kind"] === "schedule.page.binding")).toBe(true);
    });

    expect(test.posted.some((message) => message["kind"] === "schedule.page.answer")).toBe(false);

    const announcement = test.posted.find((message) => message["kind"] === "schedule.page.binding");

    expect(announcement).toEqual({ kind: "schedule.page.binding", binding: MOVED });
  });
});
