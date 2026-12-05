/**
 * Opening one search result at the message it names, as the host does it.
 *
 * The cases pin the four claims the feature rests on, one file because they are one
 * decision:
 *
 * 1. **The host proves the triple before it opens anything.** An agent this home
 *    does not list, a conversation owned by another agent, and a message the
 *    conversation no longer holds are each refused with a sentence that names all
 *    three ids, and the opener is never asked to show a panel.
 * 2. **Crossing agents is an explicit act.** A hit from another agent asks a
 *    question that names the target agent, the conversation and the message; the
 *    answer decides, and a dismissal opens nothing at all.
 * 3. **A late answer moves nothing.** An answer captured under one generation and
 *    delivered under another is reported `stale`: no panel, no pointer.
 * 4. **A proven hit is opened once and pointed at once.** The conversation is shown,
 *    and the pointer the document consumes is for the same three ids.
 *
 * The cancel case is the mutation check for claim 2: deleting the confirmation arm
 * in `openSearchHit` opens the foreign agent's conversation here and turns it red.
 */

import { describe, expect, it, vi } from "vitest";

import type { Block, TextBlock } from "@haruyuki/protocol";

import {
  openSearchHit,
  searchHitConfirmationText,
  type SearchHitConfirmation,
  type SearchHitOpenPorts,
  type SearchHitPage,
  type SearchHitRefusalReason,
  type SearchHitTarget,
  type SearchHitVerification,
} from "../search-hit-open.js";
import type { ConversationRevealPointer } from "../conversation-reveal.js";

/** The agent this panel's search runs under. */
const BOUND_AGENT = "agent-a";

/** The panel's confirmed conversation. */
const BOUND_CONVERSATION = "conversation-default";

/** One hit the engine reported, in this panel's own scope. */
const HIT: SearchHitTarget = {
  agentId: BOUND_AGENT,
  conversationId: BOUND_CONVERSATION,
  messageId: "message-3",
};

/** The same message, found in another agent's conversation by a widened search. */
const FOREIGN_HIT: SearchHitTarget = {
  agentId: "agent-b",
  conversationId: "conversation-7",
  messageId: "message-9",
};

/** One text block, with the fields the content model declares. */
function textBlock(messageId: string): TextBlock {
  return {
    id: `${messageId}:text`,
    messageId,
    runId: null,
    role: "user",
    type: "text",
    text: `body of ${messageId}`,
    flavor: "markdown",
    status: "complete",
  };
}

/** One message page, oldest first, with the paging facts a case cares about. */
function pageOf(
  messageIds: readonly string[],
  options: {
    readonly hasMore?: boolean;
    readonly cursor?: string | null;
    readonly error?: string;
  } = {},
): SearchHitPage {
  return {
    blocks: messageIds.map(textBlock) as readonly Block[],
    hasMore: options.hasMore ?? false,
    cursor: options.cursor ?? null,
    error: options.error ?? null,
  };
}

/** What one case varies about the ports. */
interface PortOverrides {
  readonly binding?: { readonly agentId: string; readonly conversationId: string } | null;
  readonly verification?: SearchHitVerification;
  readonly confirm?: (question: SearchHitConfirmation) => Promise<boolean>;
  /** Pages the reader answers, in order; the last one repeats. */
  readonly pages?: readonly SearchHitPage[];
  /** Move the generation after the first read, to simulate a late answer. */
  readonly generationAfterRead?: number;
}

/** One harness: the ports and the recordings a case asserts through. */
interface Harness {
  readonly ports: SearchHitOpenPorts;
  readonly confirm: ReturnType<typeof vi.fn>;
  readonly opened: { readonly agentId: string; readonly conversationId: string }[];
  readonly pointers: ConversationRevealPointer[];
  readonly verify: ReturnType<typeof vi.fn>;
  readonly log: ReturnType<typeof vi.fn>;
  readonly readPage: ReturnType<typeof vi.fn>;
}

/**
 * Build the opener's ports over scripted answers.
 *
 * @param overrides the facts one case varies
 * @returns the ports and their recordings
 */
function harness(overrides: PortOverrides = {}): Harness {
  const opened: { readonly agentId: string; readonly conversationId: string }[] = [];
  const pointers: ConversationRevealPointer[] = [];
  const log = vi.fn();
  let generation = 3;
  let read = 0;

  const verify = vi.fn(async (): Promise<SearchHitVerification> => {
    return overrides.verification ?? { ok: true };
  });

  const confirm = vi.fn(async (question: SearchHitConfirmation): Promise<boolean> => {
    return overrides.confirm === undefined ? true : overrides.confirm(question);
  });

  const readPage = vi.fn(async (): Promise<SearchHitPage> => {
    const pages = overrides.pages ?? [pageOf([HIT.messageId])];
    const page = pages[Math.min(read, pages.length - 1)];

    read += 1;

    if (overrides.generationAfterRead !== undefined && read >= 1) {
      generation = overrides.generationAfterRead;
    }

    return page ?? pageOf([]);
  });

  const ports: SearchHitOpenPorts = {
    binding: () =>
      overrides.binding === undefined
        ? { agentId: BOUND_AGENT, conversationId: BOUND_CONVERSATION }
        : overrides.binding,
    generation: () => generation,
    verify,
    confirm,
    readPage,
    openConversation: (target) => {
      opened.push(target);
    },
    holdPointer: (pointer) => {
      pointers.push(pointer);
    },
    log,
  };

  return { ports, confirm, opened, pointers, verify, log, readPage };
}

describe("opening a result in the panel's own scope", () => {
  it("proves the triple, opens the conversation and points at the message", async () => {
    const test = harness();

    const outcome = await openSearchHit(HIT, test.ports);

    expect(outcome).toEqual({ status: "opened" });
    expect(test.verify).toHaveBeenCalledWith(HIT);
    // No question is asked for the panel's own agent.
    expect(test.confirm).not.toHaveBeenCalled();
    expect(test.opened).toEqual([{ agentId: BOUND_AGENT, conversationId: BOUND_CONVERSATION }]);
    expect(test.pointers).toEqual([
      {
        agentId: BOUND_AGENT,
        conversationId: BOUND_CONVERSATION,
        messageId: HIT.messageId,
        generation: 3,
      },
    ]);
  });

  it("walks older pages until the message is in one", async () => {
    const test = harness({
      pages: [
        pageOf(["message-1"], { hasMore: true, cursor: "message-1" }),
        pageOf(["message-1", HIT.messageId], { hasMore: true, cursor: "message-1" }),
      ],
    });

    const outcome = await openSearchHit(HIT, test.ports);

    expect(outcome).toEqual({ status: "opened" });
    expect(test.readPage).toHaveBeenCalledTimes(2);
    expect(test.readPage).toHaveBeenLastCalledWith(HIT, "message-1");
  });
});

describe("refusing a triple the host cannot prove", () => {
  it("refuses an agent this home does not list, before any panel exists", async () => {
    const test = harness({
      verification: {
        ok: false,
        reason: "unknown-agent",
        message: "This home does not list agent-b.",
      },
    });

    const outcome = await openSearchHit(FOREIGN_HIT, test.ports);

    expect(outcome.status).toBe("refused");

    if (outcome.status !== "refused") throw new Error("expected a refusal");

    expect(outcome.reason).toBe("unknown-agent");
    expect(outcome.message).toContain(FOREIGN_HIT.agentId);
    expect(outcome.message).toContain(FOREIGN_HIT.conversationId);
    expect(outcome.message).toContain(FOREIGN_HIT.messageId);
    expect(outcome.message).toContain("agent-b");
    expect(test.opened).toEqual([]);
    expect(test.pointers).toEqual([]);
    // The foreign agent is refused before the reader is asked anything.
    expect(test.confirm).not.toHaveBeenCalled();
  });

  it("refuses a conversation whose record names another agent", async () => {
    const test = harness({
      verification: {
        ok: false,
        reason: "wrong-agent",
        message: "That conversation belongs to agent agent-c.",
      },
    });

    const outcome = await openSearchHit(FOREIGN_HIT, test.ports);

    expect(outcome).toMatchObject({
      status: "refused",
      reason: "unknown-conversation",
    });
    expect(test.opened).toEqual([]);
  });

  it("refuses a message the conversation no longer holds", async () => {
    const test = harness({ pages: [pageOf(["message-1"])] });

    const outcome = await openSearchHit(HIT, test.ports);

    expect(outcome.status).toBe("refused");

    if (outcome.status !== "refused") throw new Error("expected a refusal");

    expect(outcome.reason).toBe("message-missing");
    expect(outcome.message).toContain(HIT.messageId);
    expect(test.opened).toEqual([]);
    expect(test.pointers).toEqual([]);
  });

  it("refuses a page read the engine could not answer, instead of claiming the message is gone", async () => {
    const test = harness({ pages: [pageOf([], { error: "the engine is busy" })] });

    const outcome = await openSearchHit(HIT, test.ports);

    expect(outcome.status).toBe("refused");

    if (outcome.status !== "refused") throw new Error("expected a refusal");

    expect(outcome.reason).toBe("unverifiable");
    expect(outcome.message).toContain("the engine is busy");
    expect(test.opened).toEqual([]);
  });

  it("refuses a triple with a blank id without asking the host anything", async () => {
    const test = harness();

    const outcome = await openSearchHit({ ...HIT, messageId: "   " }, test.ports);

    expect(outcome.status).toBe("refused");
    expect(test.verify).not.toHaveBeenCalled();
    expect(test.opened).toEqual([]);
  });

  it("refuses when the panel has no confirmed conversation to search under", async () => {
    const test = harness({ binding: null });

    const outcome = await openSearchHit(HIT, test.ports);

    expect(outcome.status).toBe("refused");
    expect(test.verify).not.toHaveBeenCalled();
    expect(test.opened).toEqual([]);
  });
});

describe("crossing agents is an explicit act", () => {
  it("asks with a question that names the target agent, conversation and message", async () => {
    const test = harness({ confirm: async () => true });

    await openSearchHit(FOREIGN_HIT, test.ports);

    expect(test.confirm).toHaveBeenCalledTimes(1);

    const question = test.confirm.mock.calls[0]?.[0] as SearchHitConfirmation;

    expect(question).toMatchObject(FOREIGN_HIT);
    expect(question.boundAgentId).toBe(BOUND_AGENT);
    expect(question.text).toContain(FOREIGN_HIT.agentId);
    expect(question.text).toContain(FOREIGN_HIT.conversationId);
    expect(question.text).toContain(FOREIGN_HIT.messageId);
    expect(question.text).toContain(BOUND_AGENT);
    expect(question.text).toBe(searchHitConfirmationText(FOREIGN_HIT, BOUND_AGENT));
  });

  it("opened the foreign conversation after an explicit yes", async () => {
    const test = harness({
      confirm: async () => true,
      pages: [pageOf([FOREIGN_HIT.messageId])],
    });

    const outcome = await openSearchHit(FOREIGN_HIT, test.ports);

    expect(outcome).toEqual({ status: "opened" });
    expect(test.opened).toEqual([
      { agentId: FOREIGN_HIT.agentId, conversationId: FOREIGN_HIT.conversationId },
    ]);
  });

  it("cancels with zero navigation when the reader dismisses the question", async () => {
    const test = harness({ confirm: async () => false });

    const outcome = await openSearchHit(FOREIGN_HIT, test.ports);

    expect(outcome).toEqual({ status: "cancelled" });
    expect(test.opened).toEqual([]);
    expect(test.pointers).toEqual([]);
    // The question was asked, and the pages were not walked for an open that will
    // not happen.
    expect(test.confirm).toHaveBeenCalledTimes(1);
    expect(test.readPage).not.toHaveBeenCalled();
    expect(test.log).toHaveBeenCalledWith("SEARCH_HIT_CANCELLED", {
      agentId: FOREIGN_HIT.agentId,
    });
  });
});

describe("a late answer moves nothing", () => {
  it("reports stale when the generation moved while the pages were read", async () => {
    const test = harness({ generationAfterRead: 9 });

    const outcome = await openSearchHit(HIT, test.ports);

    expect(outcome).toEqual({ status: "stale" });
    expect(test.opened).toEqual([]);
    expect(test.pointers).toEqual([]);
  });
});
