/**
 * The search page's host half as this shell composes it.
 *
 * `./search-page-messages.ts` already has its own suite for the frame rules; the
 * cases below pin what this module adds: where the engine scope comes from, what
 * a command failure becomes on the page, what an open does when this build has
 * no opener, and that the search direction is built and released by the page's
 * own link. A test that drove only the forwarder could pass while the panel
 * never supplied it a binding, and a test that mocked the action could pass
 * while the command call had the wrong capability.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import type { ConversationFeed } from "../conversation-feed.js";
import type { CoreHost } from "../core-host.js";
import type { PanelLink } from "../panel.js";
import { createPageLink } from "../page-link.js";
import { createPagePosters } from "../page-posters.js";
import type { DisplayPrefsPublished, StatusMessage } from "../panel-messages.js";
import {
  createSearchPageLink,
  type SearchPageHitTriple,
  type SearchPageLink,
  type SearchPageOpenResult,
} from "../search-page-link.js";

/** The pair every case runs as, when the host has confirmed one. */
const PAIR = { agentId: "agent-a", conversationId: "default" };

/** One successful command reply. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** One engine answer with a single readable user message. */
function engineAnswer(text: string): unknown {
  return {
    success: true,
    results: [
      {
        message_id: "message-1",
        created_at: "2026-01-01T00:00:00.000Z",
        agent_id: PAIR.agentId,
        conversation_id: PAIR.conversationId,
        message_type: "user_message",
        content: text,
      },
    ],
  };
}

/** One search request as the panel posts it. */
function request(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: "search.page.request",
    requestId: "search-1",
    query: "needle",
    allAgents: false,
    ...overrides,
  };
}

/** One open as the panel's opener will post it. */
function open(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: "search.page.open",
    requestId: "search-1",
    agentId: PAIR.agentId,
    conversationId: PAIR.conversationId,
    messageId: "message-1",
    ...overrides,
  };
}

/** The harness one unit case drives. */
interface Harness {
  readonly link: SearchPageLink;
  readonly posted: Record<string, unknown>[];
  readonly invoke: ReturnType<typeof vi.fn>;
  readonly calls: CommandCall[];
  readonly log: ReturnType<typeof vi.fn>;
  /** Replace the binding the link reads on the next search. */
  bind(pair: typeof PAIR | null): void;
}

/**
 * Build one link over recording ports.
 *
 * @param options the reply to answer commands with, and the ports a case injects
 * @returns the link and everything it was handed
 */
function harness(
  options: {
    readonly reply?: (call: CommandCall) => CommandReply;
    readonly allowsAllAgents?: () => boolean;
    readonly openHit?: (
      hit: SearchPageHitTriple,
    ) => SearchPageOpenResult | Promise<SearchPageOpenResult>;
  } = {},
): Harness {
  const posted: Record<string, unknown>[] = [];
  const calls: CommandCall[] = [];
  let pair: typeof PAIR | null = PAIR;

  const invoke = vi.fn(async (call: CommandCall): Promise<CommandReply> => {
    calls.push(call);

    return options.reply?.(call) ?? answered(engineAnswer("the needle in the haystack"));
  });

  const log = vi.fn();

  const link = createSearchPageLink({
    post: (message) => {
      posted.push(message as Record<string, unknown>);
    },
    invoke,
    binding: () => pair,
    log,
    ...(options.allowsAllAgents === undefined ? {} : { allowsAllAgents: options.allowsAllAgents }),
    ...(options.openHit === undefined ? {} : { openHit: options.openHit }),
  });

  return {
    link,
    posted,
    invoke,
    calls,
    log,
    bind(next): void {
      pair = next;
    },
  };
}

describe("the search page's engine port", () => {
  it("runs the panel's query against the pair the host confirmed", async () => {
    const test = harness();

    test.link.receive(request());

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    // The scope is the host's, never the frame's: the request carried no ids.
    expect(test.calls[0]).toEqual({
      capability: "message.search",
      body: { query: "needle", search_mode: "fts", limit: 10 },
      runtime: { agent_id: PAIR.agentId, conversation_id: PAIR.conversationId },
    });

    // The answer is the forwarder's reading: the triple the engine reported, the
    // instant it reported, and the text the shared extractor found.
    expect(test.posted[0]).toMatchObject({
      kind: "search.page.result",
      requestId: "search-1",
      reading: {
        hits: [
          {
            agentId: PAIR.agentId,
            conversationId: PAIR.conversationId,
            messageId: "message-1",
            createdAt: "2026-01-01T00:00:00.000Z",
            snippet: "the needle in the haystack",
          },
        ],
        hidden: 0,
        unattributed: 0,
      },
    });
  });

  it("keeps the engine's refusal sentence as a refusal", async () => {
    const test = harness({
      reply: () => answered({ success: false, error: "the engine refused this search" }),
    });

    test.link.receive(request());

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.posted[0]).toEqual({
      kind: "search.page.failed",
      requestId: "search-1",
      reason: "refused",
      message: "the engine refused this search",
    });
  });

  it("answers a search that arrived before a confirmed pair without sending it", async () => {
    const test = harness();

    test.bind(null);
    test.link.receive(request());

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.invoke).not.toHaveBeenCalled();
    expect(test.posted[0]).toMatchObject({
      kind: "search.page.failed",
      requestId: "search-1",
      reason: "error",
    });
    expect((test.posted[0]?.["message"] as string).length).toBeGreaterThan(0);
  });

  it("refuses a stated widening this shell cannot grant, in the host's own words", async () => {
    const test = harness();

    test.link.receive(request({ allAgents: true }));

    expect(test.invoke).not.toHaveBeenCalled();
    expect(test.posted[0]).toEqual({
      kind: "search.page.failed",
      requestId: "search-1",
      reason: "refused",
      message: "Searching every agent is not authorized for this window.",
    });
  });

  it("drops a frame that is not a search with a readable id, without calling the engine", async () => {
    const test = harness();

    // No id: nobody to answer, and no search started.
    test.link.receive({ kind: "search.page.request", query: "needle", allAgents: false });
    // Another family's message: not this page's at all.
    test.link.receive({ kind: "conversation.send", text: "hello" });
    // Not a record.
    test.link.receive("search.page.request");

    await Promise.resolve();

    expect(test.invoke).not.toHaveBeenCalled();
    expect(test.posted).toHaveLength(0);
  });
});

describe("opening one search result", () => {
  it("hands the engine's triple to the host action untouched", async () => {
    const openHit = vi.fn((): SearchPageOpenResult => ({ status: "opened" }));
    const test = harness({ openHit });

    test.link.receive(open());

    await vi.waitFor(() => {
      expect(openHit).toHaveBeenCalledTimes(1);
    });

    expect(openHit).toHaveBeenCalledWith({
      agentId: PAIR.agentId,
      conversationId: PAIR.conversationId,
      messageId: "message-1",
    });
    expect(test.posted).toHaveLength(0);
  });

  it("draws the host's own sentence when the open refused the triple", async () => {
    const message =
      "The result names agent agent-a, conversation default, message message-1. " +
      "This engine home does not list that agent, so nothing was opened.";
    const test = harness({ openHit: () => ({ status: "refused", message }) });

    test.link.receive(open());

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.posted[0]).toEqual({
      kind: "search.page.failed",
      requestId: "search-1",
      reason: "error",
      message,
    });
  });

  it("says nothing when the reader cancelled the open", async () => {
    const test = harness({ openHit: () => ({ status: "cancelled" }) });

    test.link.receive(open());

    await vi.waitFor(() => {
      expect(test.log).toHaveBeenCalledWith("SEARCH_OPEN_CANCELLED", {});
    });

    expect(test.posted).toHaveLength(0);
  });

  it("says nothing when the answer arrived after the binding moved", async () => {
    const test = harness({ openHit: () => ({ status: "stale" }) });

    test.link.receive(open());

    await vi.waitFor(() => {
      expect(test.log).toHaveBeenCalledWith("SEARCH_OPEN_STALE", {});
    });

    expect(test.posted).toHaveLength(0);
  });

  it("answers an open this build cannot perform instead of dropping it", async () => {
    const test = harness();

    test.link.receive(open());

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.posted[0]).toEqual({
      kind: "search.page.failed",
      requestId: "search-1",
      reason: "error",
      message: "This build cannot open a search result yet.",
    });
    expect(test.log).toHaveBeenCalledWith("SEARCH_OPEN_UNAVAILABLE", {});
  });

  it("refuses an open whose triple has a missing id without calling the opener", async () => {
    const openHit = vi.fn();
    const test = harness({ openHit });

    test.link.receive(open({ messageId: "  " }));

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(openHit).not.toHaveBeenCalled();
    expect(test.posted[0]).toMatchObject({
      kind: "search.page.failed",
      requestId: "search-1",
      reason: "error",
    });
  });

  it("answers an opener that rejects as a failed open", async () => {
    const test = harness({ openHit: () => Promise.reject(new Error("no tab")) });

    test.link.receive(open());

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.posted[0]).toMatchObject({
      kind: "search.page.failed",
      requestId: "search-1",
      reason: "error",
      message: "The search result could not be opened.",
    });
  });
});

describe("the link's lifetime", () => {
  it("stops answering and stops searching once disposed", async () => {
    const test = harness();

    test.link.receive(request());
    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    test.link.dispose();
    test.link.receive(request({ requestId: "search-2" }));

    await Promise.resolve();

    expect(test.invoke).toHaveBeenCalledTimes(1);
    expect(test.posted).toHaveLength(1);
  });

  it("is built by the page link for the search page and released with it", async () => {
    const invoke = vi.fn(async (): Promise<CommandReply> => answered(engineAnswer("found")));
    const posted: Record<string, unknown>[] = [];
    const links = new Map<"search", Map<string, PanelLink>>();

    const core = {
      onFrame: () => () => undefined,
      onStatus: () => () => undefined,
      invoke,
      sessionRequest: () => undefined,
      announce: () => undefined,
    } as unknown as CoreHost;

    const feed = {
      identity: PAIR,
      settled: true,
      resolve: async () => undefined,
      adopt: () => undefined,
      subscribe: () => () => undefined,
      publish: () => undefined,
    } as unknown as ConversationFeed;

    const concrete = {
      webview: {
        postMessage(message: unknown): void {
          posted.push(message as Record<string, unknown>);
        },
      },
    } as unknown as Parameters<typeof createPageLink>[2];

    createPageLink(
      {
        core,
        conversation: feed,
        prefs: { set: () => undefined },
        log: { write: () => undefined, event: vi.fn() } as never,
        statusPosters: createPagePosters<StatusMessage>(),
        prefsPosters: createPagePosters<DisplayPrefsPublished>(),
        links,
        publishDisplayPrefs: () => undefined,
        lastStatus: () => null,
        rememberStatus: () => undefined,
        handleAction: () => undefined,
      },
      {
        announcementOf: () => null,
        applyDisplayPrefsChange: () => undefined,
        actionOf: () => null,
      },
      concrete,
      "search",
      "search-1",
    );

    const link = links.get("search")?.get("search-1");

    if (link === undefined) throw new Error("the search page's link was not registered");

    link.receive(request());

    await vi.waitFor(() => {
      expect(posted).toHaveLength(1);
    });

    expect(invoke).toHaveBeenCalledWith(expect.objectContaining({ capability: "message.search" }));

    link.dispose();
    link.receive(request({ requestId: "search-2" }));

    await Promise.resolve();

    // The panel's own dispose is what releases the direction: no second command
    // leaves after the panel let go, and no answer is posted into it.
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(posted).toHaveLength(1);
  });
});
