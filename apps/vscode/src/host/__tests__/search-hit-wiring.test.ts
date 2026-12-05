/**
 * The whole host flow of one search-result open, wired as the shell wires it.
 *
 * `../search-hit-open.ts` and `../conversation-reveal.ts` each have their own cases;
 * this file drives the composition the shell actually builds -- the search page's
 * link, the opener over the wiring's ports, and the conversation document attached to
 * the one pointer channel -- so a gap between those pieces fails here:
 *
 * - a proven hit opens one conversation and hands its message to that document once
 *   the document says it is mounted;
 * - a refused hit is answered on the search page with the host's sentence and opens
 *   nothing;
 * - a dismissed cross-agent confirmation posts nothing anywhere;
 * - an accepted one opens the other agent's conversation under the three ids the
 *   question named;
 * - a read that finishes after the activation moved opens nothing at all.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { conversationRevealReadyMessage } from "../../shared/conversation-reveal-messages.js";
import type { ConversationActionRuntime } from "../workspace-conversation-action-io.js";
import { createSearchHitWiring, type SearchHitWiring } from "../search-hit-wiring.js";
import { openSearchHit } from "../search-hit-open.js";
import { createSearchPageLink, type SearchPageLink } from "../search-page-link.js";

/** The pair the search panel's own scope is bound to. */
const BOUND = { agentId: "agent-a", conversationId: "conversation-default" } as const;

/** The home every read is made in. */
const HOME = "J:/engine-home";

/** One hit in the panel's own scope. */
const HIT = { ...BOUND, messageId: "message-3" } as const;

/** One hit another agent's conversation answered with. */
const FOREIGN = {
  agentId: "agent-b",
  conversationId: "conversation-7",
  messageId: "message-9",
} as const;

/** The conversation message the engine answers with, newest first. */
function messagePage(messageId: string): unknown {
  return {
    messages: [
      {
        id: messageId,
        message_type: "user_message",
        content: [{ type: "text", text: "found it" }],
      },
    ],
    has_more: false,
    next_before: null,
  };
}

/** One answered reply. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** One refused reply. */
function refused(engineText: string): CommandReply {
  return { ok: false, code: "REJECTED", detail: "refused", engineText };
}

/** Everything one case scripts and records. */
interface Harness {
  readonly wiring: SearchHitWiring;
  readonly search: SearchPageLink;
  /** Post one open frame, as the search document does. */
  readonly open: (hit: { agentId: string; conversationId: string; messageId: string }) => void;
  readonly opened: { readonly agentId: string; readonly conversationId: string }[];
  readonly confirm: ReturnType<typeof vi.fn>;
  readonly searchFrames: Record<string, unknown>[];
  /** Attach one conversation document and deliver its ready statement. */
  readonly mountConversation: (pair: {
    readonly agentId: string;
    readonly conversationId: string;
  }) => {
    readonly posted: { readonly messageId: string; readonly requestId: string }[];
    readonly ready: () => void;
  };
  /** The generation every read is fenced with. */
  readonly setGeneration: (value: number) => void;
}

/**
 * Build the composition one window's search page and conversation tab run on.
 *
 * @param options which agents the engine lists, which records it holds, and whether
 *   the dialog accepts
 * @returns the harness
 */
function harness(
  options: {
    readonly agents?: readonly string[];
    readonly ownedConversation?: { readonly id: string; readonly agentId: string };
    readonly accepts?: boolean;
    readonly generationAfterMessageRead?: number;
  } = {},
): Harness {
  let generation = 1;
  const opened: { agentId: string; conversationId: string }[] = [];
  const searchFrames: Record<string, unknown>[] = [];
  const confirm = vi.fn(async (_text: string) => options.accepts === true);

  const agents = options.agents ?? [BOUND.agentId, FOREIGN.agentId];

  const invoke = vi.fn(async (call: CommandCall): Promise<CommandReply> => {
    if (call.capability === "agent.get") {
      const body = call.body as Record<string, unknown>;
      const agentId = typeof body["agent_id"] === "string" ? body["agent_id"] : "";

      return agents.includes(agentId)
        ? answered({ agent: { id: agentId } })
        : refused("no such agent");
    }

    if (call.capability === "conversation.get") {
      const body = call.body as Record<string, unknown>;
      const id = typeof body["conversation_id"] === "string" ? body["conversation_id"] : "";
      const owned = options.ownedConversation;

      if (owned !== undefined && owned.id === id) {
        return answered({ conversation: { id: owned.id, agent_id: owned.agentId } });
      }

      return refused("no such conversation");
    }

    if (call.capability === "message.list") {
      const body = call.body as Record<string, unknown>;
      const conversationId =
        typeof body["conversation_id"] === "string" ? body["conversation_id"] : "";

      if (options.generationAfterMessageRead !== undefined) {
        generation = options.generationAfterMessageRead;
      }

      return answered(
        messagePage(conversationId === FOREIGN.conversationId ? FOREIGN.messageId : HIT.messageId),
      );
    }

    return refused("unexpected capability");
  });

  const workspace: ConversationActionRuntime = {
    connection: () => ({ home: HOME, generation, phase: "connected" }),
    invoke: (_home, call) => invoke(call),
  };

  const wiring = createSearchHitWiring({
    workspace,
    home: () => HOME,
    invoke,
    generation: () => generation,
    confirm: (text) => confirm(text),
    openConversation: (target) => {
      opened.push({ agentId: target.agentId, conversationId: target.conversationId });
    },
  });

  const search = createSearchPageLink({
    post: (message) => {
      searchFrames.push(message as Record<string, unknown>);
    },
    invoke,
    binding: () => BOUND,
    openHit: (hit) => openSearchHit(hit, { ...wiring.ports, binding: () => BOUND }),
    log: () => undefined,
  });

  return {
    wiring,
    search,
    opened,
    confirm,
    searchFrames,
    setGeneration(value: number): void {
      generation = value;
    },
    open(hit): void {
      search.receive({
        kind: "search.page.open",
        requestId: "open-1",
        agentId: hit.agentId,
        conversationId: hit.conversationId,
        messageId: hit.messageId,
      });
    },
    mountConversation(pair) {
      const posted: { messageId: string; requestId: string }[] = [];
      const document = wiring.reveal.connect(pair, (message) => {
        posted.push({ messageId: message.messageId, requestId: message.requestId });
      });

      return {
        posted,
        ready(): void {
          document.receive(conversationRevealReadyMessage());
        },
      };
    },
  };
}

/** Let every already-resolved read finish, so the case sees the final state. */
async function settle(): Promise<void> {
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

describe("one search result, from the panel to the conversation's document", () => {
  it("opens the conversation and hands its message to the document that mounted", async () => {
    const test = harness({
      ownedConversation: { id: BOUND.conversationId, agentId: BOUND.agentId },
    });

    test.open(HIT);

    await vi.waitFor(() => {
      expect(test.opened).toHaveLength(1);
    });

    expect(test.opened).toEqual([{ agentId: BOUND.agentId, conversationId: BOUND.conversationId }]);
    // Nothing was said to the search document: the open happened.
    expect(test.searchFrames.filter((frame) => frame["kind"] === "search.page.failed")).toEqual([]);

    const document = test.mountConversation(BOUND);

    // The pointer waited for the document to say it was mounted.
    expect(document.posted).toEqual([]);

    document.ready();

    expect(document.posted).toEqual([{ requestId: "reveal-1", messageId: HIT.messageId }]);

    // Delivered once: a document that reloads hears nothing more.
    document.ready();

    expect(document.posted).toHaveLength(1);
  });

  it("answers the search page with the host's sentence when the agent cannot be proved", async () => {
    const test = harness({ agents: [BOUND.agentId] });

    test.open(FOREIGN);

    await vi.waitFor(() => {
      expect(test.searchFrames).toHaveLength(1);
    });

    const failure = test.searchFrames[0] as Record<string, unknown>;

    expect(failure["kind"]).toBe("search.page.failed");
    expect(failure["message"]).toContain(FOREIGN.agentId);
    expect(failure["message"]).toContain(FOREIGN.conversationId);
    expect(failure["message"]).toContain(FOREIGN.messageId);
    expect(test.opened).toEqual([]);
  });

  it("opens nothing and says nothing when the reader dismisses a cross-agent question", async () => {
    const test = harness({
      accepts: false,
      ownedConversation: { id: FOREIGN.conversationId, agentId: FOREIGN.agentId },
    });

    test.open(FOREIGN);

    await vi.waitFor(() => {
      expect(test.confirm).toHaveBeenCalledTimes(1);
    });

    expect(test.confirm.mock.calls[0]?.[0]).toContain(FOREIGN.agentId);
    expect(test.confirm.mock.calls[0]?.[0]).toContain(FOREIGN.conversationId);
    expect(test.opened).toEqual([]);
    expect(test.searchFrames).toEqual([]);

    const document = test.mountConversation(FOREIGN);

    document.ready();

    expect(document.posted).toEqual([]);
  });

  it("opens the other agent's conversation when the reader accepts", async () => {
    const test = harness({
      accepts: true,
      ownedConversation: { id: FOREIGN.conversationId, agentId: FOREIGN.agentId },
    });

    test.open(FOREIGN);

    await vi.waitFor(() => {
      expect(test.opened).toHaveLength(1);
    });

    expect(test.opened).toEqual([
      { agentId: FOREIGN.agentId, conversationId: FOREIGN.conversationId },
    ]);

    const document = test.mountConversation(FOREIGN);

    document.ready();

    expect(document.posted).toEqual([{ requestId: "reveal-1", messageId: FOREIGN.messageId }]);
  });

  it("moves nothing when the message read finishes after the activation moved", async () => {
    const test = harness({
      ownedConversation: { id: BOUND.conversationId, agentId: BOUND.agentId },
      generationAfterMessageRead: 9,
    });

    test.open(HIT);

    await vi.waitFor(() => {
      expect(test.wiring.reveal.pendingCount()).toBe(0);
    });

    await settle();

    expect(test.opened).toEqual([]);

    const document = test.mountConversation(BOUND);

    document.ready();

    expect(document.posted).toEqual([]);
  });
});
