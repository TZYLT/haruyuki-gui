/**
 * The desktop search container.
 *
 * Three groups of cases. The pure mapping is pinned first: the triple and the
 * creation time are forwarded unchanged, the snippet is whatever the injected
 * projection answered, an empty snippet keeps its hit and records why, and one
 * unaddressable hit refuses the answer instead of being trimmed off the list.
 *
 * The failure classification is pinned next: the engine's own refusal keeps its
 * sentence and its `refused` arm, a timeout and a dropped link stay `error` with
 * the route's sentence, and a widening the host did not grant is an error with
 * the host's own words.
 *
 * The controller is pinned last, through the hook and through the shared body:
 * the query and the pane claim are the payload, no widening is invented, a
 * missing claim fails before a request is sent, the last query can be retried,
 * and the four states reach the page. The transport and the visible-text
 * projection are fakes throughout, so no preload, engine or Node package is
 * involved.
 */

// @vitest-environment jsdom
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { MessageSearchSnippet } from "@haruyuki/core";

import type { SearchMessageKey, SearchPageHit, SearchTranslate } from "@haruyuki/ui";
import type {
  MessageSearchClaim,
  MessageSearchCoverage,
  MessageSearchReply,
  MessageSearchRequest,
  MessageSearchScopeChooseReply,
  MessageSearchScopeListReply,
  MessageSearchScopeOpenReply,
} from "../../shared/channels/message-search.js";
import {
  mapMessageSearchReading,
  searchPageFailureOf,
  searchPageHitOf,
  SearchPageContainer,
  useSearchPageController,
  type SearchPageContainerCopy,
  type SearchPageControllerOptions,
} from "../search-page-container.js";
import type { SearchHitOpenOutcome } from "../open-at-message.js";

/* ------------------------------------------------------------------------- */
/* Fakes and fixtures                                                        */
/* ------------------------------------------------------------------------- */

/** The pane claim every attempt presents unless a case says otherwise. */
const CLAIM: MessageSearchClaim = {
  token: "claim-1",
  agentId: "agent-a",
  conversationId: "conversation-1",
};

/** Every sentence the shared body draws, in test wording. */
const SEARCH_COPY: Readonly<Record<SearchMessageKey, string>> = {
  "page.search.title": "Search",
  "page.search.label": "Search messages",
  "page.search.submit": "Search",
  "page.search.scopeAgent": "This agent only",
  "page.search.scopeAllAgents": "All agents",
  "page.search.scopeRestricted": "Searching agents {agents}",
  "page.search.scopeTitle": "Search scope",
  "page.search.scopeChoose": "Choose agents",
  "page.search.scopeLoading": "Reading the agents this window may search",
  "page.search.scopeApply": "Apply",
  "page.search.scopeChooseAll": "Every agent in this list",
  "page.search.coverageAnswered": "Results from {agents}",
  "page.search.coverageFailed": "Agent {agentId}: {reason}",
  "page.search.coverageWithHits": "{agentId}: {count} matching messages",
  "page.search.coverageNoHits": "{agentId}: searched, no matching messages",
  "page.search.coverageUnreportedReason": "no reason was reported",
  "page.search.coverageConfirmedList":
    "Coverage of the {count} agents confirmed when the scope was applied",
  "page.search.emptyDescriptionAgents": "No message these agents wrote contains that word",
  "page.search.idleTitle": "Nothing searched yet",
  "page.search.idleDescription": "Type a word and press Enter",
  "page.search.searching": "Searching for {query}",
  "page.search.resultsLabel": "Search results",
  "page.search.openHint": "Open this message",
  "page.search.agentGroup": "Agent {agentId}",
  "page.search.conversationGroup": "Conversation {conversationId}",
  "page.search.emptyTitle": "No matches",
  "page.search.emptyDescriptionAgent": "No message this agent wrote contains that word",
  "page.search.emptyDescriptionAllAgents": "No message any agent wrote contains that word",
  "page.search.hidden": "{count} hidden by the visibility check",
  "page.search.unattributed": "{count} could not be attributed",
  "page.search.errorTitle": "The search failed",
  "page.search.refusedTitle": "The search was refused",
};

/**
 * Resolve `{name}` placeholders the way the catalogue would.
 *
 * @param template the sentence
 * @param values the named values, if any
 * @returns the resolved sentence
 */
function interpolate(
  template: string,
  values: Readonly<Record<string, unknown>> | undefined,
): string {
  if (values === undefined) return template;

  return template.replace(/\{([A-Za-z][A-Za-z0-9]*)\}/g, (match, name: string) =>
    name in values ? String(values[name]) : match,
  );
}

/** The translator the body draws through. */
const fakeTranslate = ((
  key: SearchMessageKey,
  values?: Readonly<Record<string, unknown>>,
): string => interpolate(SEARCH_COPY[key] ?? "", values)) as SearchTranslate;

/** The sentences this container asks the host for. */
const CONTAINER_COPY: SearchPageContainerCopy = {
  noClaim: "This pane holds no claim, so it cannot search.",
  answerUnusable: "The search answer could not be used.",
  openPending: "Looking for the message",
  openMissing: "That message is no longer in the conversation.",
  openUnreadable: "The message could not be located.",
};

/**
 * One transported hit, as the route forwards the data plane's decoded hit.
 *
 * @param overrides the fields a case cares about
 * @returns the transported element
 */
function transportedHit(
  overrides: { readonly messageId?: string; readonly content?: string } = {},
): unknown {
  return {
    triple: {
      agentId: "agent-a",
      conversationId: "conversation-1",
      messageId: overrides.messageId ?? "message-1",
    },
    createdAt: "2026-01-01T00:00:00Z",
    messageType: "user_message",
    raw: { message_type: "user_message", content: overrides.content ?? "a matching passage" },
  };
}

/**
 * A stand-in for the data plane's visible-text projection.
 *
 * The real projection's rules are the data plane's own tests; this stub answers
 * only what the container consumes: the text and the reason it is empty.
 *
 * @param raw the untouched element
 * @returns the projected snippet
 */
function snippetOf(raw: unknown): MessageSearchSnippet {
  const record = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const content = record["content"];
  const text = typeof content === "string" ? content.trim() : "";

  return text === ""
    ? { text: "", truncated: false, reason: "withheld-message" }
    : { text, truncated: false, reason: null };
}

/** One successful answer carrying the given hits. */
function readingOf(hits: readonly unknown[]): MessageSearchReply {
  return {
    ok: true,
    reading: { hits, empty: hits.length === 0, hidden: 0, unattributed: 0 },
  };
}

/** The answer a search returns when a case does not say otherwise. */
const OK_REPLY = readingOf([transportedHit()]);

/** A reading the route answered with two hits, one of them without text. */
const MIXED_REPLY = readingOf([
  transportedHit({ messageId: "message-1", content: "a matching passage" }),
  transportedHit({ messageId: "message-2", content: "" }),
]);

/** A timeout, in the engine client's own wording. */
const TIMEOUT_REPLY = {
  ok: false,
  code: "timeout",
  detail: "timeout after 30000 ms waiting for message.search",
  engineText: null,
} as const satisfies MessageSearchReply;

/** A link that was ready and dropped. */
const DISCONNECTED_REPLY = {
  ok: false,
  code: "disconnected",
  detail: "channel was ready and dropped; the search was not sent",
  engineText: null,
} as const satisfies MessageSearchReply;

/** The engine refusing the search, with its own sentence. */
const REFUSED_REPLY = {
  ok: false,
  code: "refused",
  detail: "the engine refused the search",
  engineText: "the scope names no searchable agent",
} as const satisfies MessageSearchReply;

/** The host refusing a widening the reader asked for. */
const WIDENING_REPLY = {
  ok: false,
  code: "all-agents-not-authorized",
  detail: "searching every agent is not authorized on this surface",
  engineText: null,
} as const satisfies MessageSearchReply;

/** One merged answer whose coverage states which agents were actually read. */
function readingWithCoverage(): MessageSearchReply {
  const coverage: MessageSearchCoverage = {
    requested: ["agent-a", "agent-b"],
    answered: ["agent-a"],
    failed: [{ agentId: "agent-b", message: "the engine refused the search" }],
  };

  return {
    ok: true,
    reading: {
      hits: [transportedHit()],
      empty: false,
      hidden: 0,
      unattributed: 0,
      coverage,
    },
  };
}

/** What a fake transport is asked, and what it answers. */
type ReplySource =
  MessageSearchReply | ((request: MessageSearchRequest) => Promise<MessageSearchReply>);

/** What one harness case varies. */
interface HarnessOptions {
  readonly reply?: ReplySource;
  readonly claim?: MessageSearchClaim | null;
  readonly allAgents?: boolean;
  /** What the host answers for a listing; the default lists two agents. */
  readonly listScope?: MessageSearchScopeListReply;
  /** What the host answers for a chosen set; the default changes nothing. */
  readonly chooseScope?: MessageSearchScopeChooseReply;
  /** What the host answers for an open re-check; the default allows it. */
  readonly openVerdict?: MessageSearchScopeOpenReply;
  readonly onOpenHit?: (
    hit: SearchPageHit,
  ) => SearchHitOpenOutcome | Promise<SearchHitOpenOutcome> | void;
}

/**
 * Build the fake transport, the claim provider and the options one case needs.
 *
 * @param options the fields a case overrides
 * @returns the fake transport's spy and the controller options
 */
function harnessOf(options: HarnessOptions = {}) {
  const replyOption: ReplySource = options.reply ?? OK_REPLY;
  const search = vi.fn(async (request: MessageSearchRequest): Promise<MessageSearchReply> =>
    typeof replyOption === "function" ? replyOption(request) : replyOption,
  );
  const listScopeAgents = vi.fn(
    async (): Promise<MessageSearchScopeListReply> =>
      options.listScope ?? {
        ok: true,
        agents: [
          { id: "agent-a", name: "Alpha" },
          { id: "agent-b", name: "Beta" },
        ],
        selected: [],
      },
  );
  const chooseScopeAgents = vi.fn(
    async (): Promise<MessageSearchScopeChooseReply> =>
      options.chooseScope ?? { ok: true, changed: false, selected: [], message: null },
  );
  const verifyOpen = vi.fn(
    async (): Promise<MessageSearchScopeOpenReply> => options.openVerdict ?? { ok: true },
  );
  const claimOf = vi.fn((): MessageSearchClaim | null =>
    options.claim === undefined ? CLAIM : options.claim,
  );
  const controllerOptions: SearchPageControllerOptions = {
    transport: { search, listScopeAgents, chooseScopeAgents, verifyOpen },
    claimOf,
    snippetOf,
    copy: CONTAINER_COPY,
    ...(options.allAgents === undefined ? {} : { allAgents: options.allAgents }),
    ...(options.onOpenHit === undefined ? {} : { onOpenHit: options.onOpenHit }),
  };

  return { search, listScopeAgents, chooseScopeAgents, verifyOpen, claimOf, controllerOptions };
}

/**
 * Render the container over one harness.
 *
 * @param options the fields a case overrides
 * @returns the fake transport's spy and what `render` returned
 */
function draw(options: HarnessOptions = {}) {
  const harness = harnessOf(options);

  return {
    ...harness,
    ...render(<SearchPageContainer t={fakeTranslate} {...harness.controllerOptions} />),
  };
}

/**
 * Type a query and submit the form the shared body draws.
 *
 * @param query the query to type
 */
async function submit(query: string): Promise<void> {
  const user = userEvent.setup();

  await user.type(screen.getByRole("searchbox", { name: "Search messages" }), query);
  await user.click(screen.getByRole("button", { name: "Search" }));
}

/* ------------------------------------------------------------------------- */
/* Mapping a reading                                                         */
/* ------------------------------------------------------------------------- */

describe("mapMessageSearchReading", () => {
  it("forwards the triple, the creation time and the projected snippet", () => {
    const mapped = mapMessageSearchReading(
      { hits: [transportedHit()], empty: false, hidden: 4, unattributed: 2 },
      snippetOf,
    );

    expect(mapped?.hits).toEqual([
      {
        agentId: "agent-a",
        conversationId: "conversation-1",
        messageId: "message-1",
        createdAt: "2026-01-01T00:00:00Z",
        snippet: "a matching passage",
      },
    ]);
    expect(mapped?.hidden).toBe(4);
    expect(mapped?.unattributed).toBe(2);
    expect(mapped?.withheld).toEqual([]);
  });

  it("keeps a hit whose snippet is empty and records its reason", () => {
    const mapped = mapMessageSearchReading(
      {
        hits: [
          transportedHit({ messageId: "message-1", content: "a matching passage" }),
          transportedHit({ messageId: "message-2", content: "   " }),
        ],
        empty: false,
        hidden: 0,
        unattributed: 0,
      },
      snippetOf,
    );

    // The empty one is still a match: it stays in the reading instead of being
    // subtracted, and the reason travels beside the reading.
    expect(mapped?.hits).toHaveLength(2);
    expect(mapped?.hits[1]).toMatchObject({ messageId: "message-2", snippet: "" });
    expect(mapped?.withheld).toEqual([{ messageId: "message-2", reason: "withheld-message" }]);
  });

  it("refuses the answer when one hit cannot be addressed", () => {
    const mapped = mapMessageSearchReading(
      {
        hits: [transportedHit(), { triple: { agentId: "agent-a" }, createdAt: "2026-01-01" }],
        empty: false,
        hidden: 0,
        unattributed: 0,
      },
      snippetOf,
    );

    expect(mapped).toBeNull();
  });
});

describe("searchPageHitOf", () => {
  it("keeps the creation time as the engine's string", () => {
    const read = searchPageHitOf(transportedHit({ messageId: "message-9" }), snippetOf);

    expect(read?.hit.createdAt).toBe("2026-01-01T00:00:00Z");
    expect(read?.hit.messageId).toBe("message-9");
    expect(read?.withheld).toBeNull();
  });
});

/* ------------------------------------------------------------------------- */
/* Classifying a failure                                                     */
/* ------------------------------------------------------------------------- */

describe("searchPageFailureOf", () => {
  it("keeps the engine's refusal verbatim on the refused arm", () => {
    expect(searchPageFailureOf(REFUSED_REPLY)).toEqual({
      kind: "refused",
      message: "the scope names no searchable agent",
    });
  });

  it("treats the engine's scope refusal as a refusal", () => {
    expect(
      searchPageFailureOf({
        code: "invalid-scope",
        detail: "the engine refused the search scope",
        engineText: "invalid_scope: message.search requires runtime.agent_id",
      }),
    ).toEqual({
      kind: "refused",
      message: "invalid_scope: message.search requires runtime.agent_id",
    });
  });

  it("classifies a timeout as an error and keeps the route's sentence", () => {
    expect(searchPageFailureOf(TIMEOUT_REPLY)).toEqual({
      kind: "error",
      message: "timeout after 30000 ms waiting for message.search",
    });
  });

  it("classifies a dropped link as an error and keeps the route's sentence", () => {
    expect(searchPageFailureOf(DISCONNECTED_REPLY)).toEqual({
      kind: "error",
      message: "channel was ready and dropped; the search was not sent",
    });
  });

  it("classifies a widening the host did not grant as an error", () => {
    expect(searchPageFailureOf(WIDENING_REPLY)).toEqual({
      kind: "error",
      message: "searching every agent is not authorized on this surface",
    });
  });
});

/* ------------------------------------------------------------------------- */
/* Searching through the transport                                           */
/* ------------------------------------------------------------------------- */

describe("useSearchPageController", () => {
  it("sends the query and the pane claim, and invents no widening", async () => {
    const harness = harnessOf();
    const { result } = renderHook(() => useSearchPageController(harness.controllerOptions));

    await act(async () => {
      result.current.search({ query: "needle", allAgents: false });
    });

    await waitFor(() => expect(result.current.state.kind).toBe("results"));

    expect(harness.search).toHaveBeenCalledTimes(1);
    expect(harness.search).toHaveBeenCalledWith({ query: "needle", claim: CLAIM });
    expect(harness.search.mock.calls[0]?.[0]).not.toHaveProperty("all_agents");
    expect(harness.search.mock.calls[0]?.[0]).not.toHaveProperty("start_date");
    expect(harness.search.mock.calls[0]?.[0]).not.toHaveProperty("end_date");
    expect(result.current.retry).toBeUndefined();
  });

  it("sends the date bounds the reader stated, and neither when absent", async () => {
    const harness = harnessOf();
    const { result } = renderHook(() => useSearchPageController(harness.controllerOptions));

    await act(async () => {
      result.current.search({
        query: "needle",
        allAgents: false,
        startDate: "2026-01-01",
        endDate: "2026-01-31",
      });
    });

    await waitFor(() => expect(result.current.state.kind).toBe("results"));

    expect(harness.search.mock.calls[0]?.[0]).toEqual({
      query: "needle",
      start_date: "2026-01-01",
      end_date: "2026-01-31",
      claim: CLAIM,
    });

    await act(async () => {
      result.current.search({ query: "needle", allAgents: false, startDate: "2026-02-01" });
    });

    // A one-ended range sends only the end it has; the absent bound must not
    // become an empty string the engine would treat as a malformed frame.
    expect(harness.search.mock.calls[1]?.[0]).toEqual({
      query: "needle",
      start_date: "2026-02-01",
      claim: CLAIM,
    });
    expect(harness.search.mock.calls[1]?.[0]).not.toHaveProperty("end_date");
  });

  it("states the widening only while the host says the reader asked", async () => {
    const harness = harnessOf({ reply: WIDENING_REPLY, allAgents: true });
    const { result } = renderHook(() => useSearchPageController(harness.controllerOptions));

    await act(async () => {
      result.current.search({ query: "needle", allAgents: true });
    });

    await waitFor(() => expect(result.current.state.kind).toBe("failed"));

    expect(harness.search.mock.calls[0]?.[0]).toMatchObject({ all_agents: true });
    expect(result.current.state).toEqual({
      kind: "failed",
      failure: {
        kind: "error",
        message: "searching every agent is not authorized on this surface",
      },
    });
  });

  it("does not widen a request the host never offered", async () => {
    const harness = harnessOf();
    const { result } = renderHook(() => useSearchPageController(harness.controllerOptions));

    await act(async () => {
      result.current.search({ query: "needle", allAgents: true });
    });

    await waitFor(() => expect(result.current.state.kind).toBe("results"));

    expect(harness.search.mock.calls[0]?.[0]).not.toHaveProperty("all_agents");
  });

  it("fails before sending when the pane holds no claim", async () => {
    const harness = harnessOf({ claim: null });
    const { result } = renderHook(() => useSearchPageController(harness.controllerOptions));

    await act(async () => {
      result.current.search({ query: "needle", allAgents: false });
    });

    expect(harness.search).not.toHaveBeenCalled();
    expect(result.current.state).toEqual({
      kind: "failed",
      failure: { kind: "error", message: CONTAINER_COPY.noClaim },
    });
    expect(result.current.retry).toBeDefined();
  });

  it("fails the search when the answer carries a hit it cannot address", async () => {
    const harness = harnessOf({ reply: readingOf([{ triple: null }]) });
    const { result } = renderHook(() => useSearchPageController(harness.controllerOptions));

    await act(async () => {
      result.current.search({ query: "needle", allAgents: false });
    });

    await waitFor(() => expect(result.current.state.kind).toBe("failed"));
    expect(result.current.state).toMatchObject({
      failure: { kind: "error", message: CONTAINER_COPY.answerUnusable },
    });
  });

  it("retries the last query through the transport", async () => {
    let calls = 0;
    const harness = harnessOf({
      reply: async () => {
        calls += 1;

        return calls === 1 ? TIMEOUT_REPLY : OK_REPLY;
      },
    });
    const { result } = renderHook(() => useSearchPageController(harness.controllerOptions));

    await act(async () => {
      result.current.search({ query: "needle", allAgents: false, startDate: "2026-01-01" });
    });

    await waitFor(() => expect(result.current.state.kind).toBe("failed"));
    expect(result.current.retry).toBeDefined();

    await act(async () => {
      result.current.retry?.();
    });

    await waitFor(() => expect(result.current.state.kind).toBe("results"));

    expect(harness.search).toHaveBeenCalledTimes(2);
    // A retry repeats the whole request, the date bound included.
    expect(harness.search.mock.calls[1]?.[0]).toEqual({
      query: "needle",
      start_date: "2026-01-01",
      claim: CLAIM,
    });
  });
});

/* ------------------------------------------------------------------------- */
/* Drawing the page                                                          */
/* ------------------------------------------------------------------------- */

describe("SearchPageContainer", () => {
  it("draws this pane's agent scope until the host states a widening", () => {
    draw();

    expect(screen.getByText("This agent only")).toBeDefined();
  });

  it("draws the widened scope only from the host's own statement", () => {
    draw({ allAgents: true });

    expect(screen.getByText("All agents")).toBeDefined();
  });

  it("draws the reading the transport answered", async () => {
    const { container } = draw({ reply: MIXED_REPLY });

    await submit("needle");

    expect(await screen.findByText("a matching passage")).toBeDefined();
    // The hit with no visible text is still a row, not a result the page dropped.
    expect(container.querySelector('[data-message-id="message-2"]')).not.toBeNull();
    expect(screen.getAllByText("2026-01-01T00:00:00Z")).toHaveLength(2);
  });

  it("draws the empty state for a successful answer with no match", async () => {
    draw({ reply: readingOf([]) });

    await submit("needle");

    expect(await screen.findByText("No matches")).toBeDefined();
  });

  it("draws the engine's refusal on its own arm", async () => {
    draw({ reply: REFUSED_REPLY });

    await submit("needle");

    expect(await screen.findByText("The search was refused")).toBeDefined();
    expect(screen.getByText("the scope names no searchable agent")).toBeDefined();
  });

  it("draws a timeout as an error, not a refusal", async () => {
    draw({ reply: TIMEOUT_REPLY });

    await submit("needle");

    expect(await screen.findByText("The search failed")).toBeDefined();
    expect(screen.getByText("timeout after 30000 ms waiting for message.search")).toBeDefined();
    expect(screen.queryByText("The search was refused")).toBeNull();
  });

  it("retries the failed search from the page", async () => {
    let calls = 0;
    draw({
      reply: async () => {
        calls += 1;

        return calls === 1 ? DISCONNECTED_REPLY : OK_REPLY;
      },
    });

    await submit("needle");
    expect(await screen.findByText("The search failed")).toBeDefined();

    await userEvent.setup().click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("a matching passage")).toBeDefined();
  });

  it("opens the focused row with the triple the transport answered", async () => {
    const opened: SearchPageHit[] = [];
    draw({
      reply: MIXED_REPLY,
      onOpenHit: (hit) => {
        opened.push(hit);
      },
    });

    await submit("needle");
    const row = (await screen.findByText("a matching passage")).closest("li");
    row?.focus();
    await userEvent.keyboard("{Enter}");

    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({
      agentId: "agent-a",
      conversationId: "conversation-1",
      messageId: "message-1",
    });
  });

  it("draws no row focus stop when the pane has nowhere to open a hit", async () => {
    draw({ reply: MIXED_REPLY });

    await submit("needle");
    const row = (await screen.findByText("a matching passage")).closest("li");

    expect(row?.getAttribute("tabindex")).toBeNull();
    expect(screen.queryByText("Open this message")).toBeNull();
  });

  it("says that a message the conversation no longer holds is gone", async () => {
    draw({ reply: MIXED_REPLY, onOpenHit: () => ({ status: "missing" }) });

    await submit("needle");
    const row = (await screen.findByText("a matching passage")).closest("li");
    row?.focus();
    await userEvent.keyboard("{Enter}");

    expect(await screen.findByText(CONTAINER_COPY.openMissing)).toBeTruthy();
  });

  it("states the read's own reason when the message could not be located", async () => {
    draw({
      reply: MIXED_REPLY,
      onOpenHit: () => ({ status: "unreadable", detail: "the engine is busy" }),
    });

    await submit("needle");
    const row = (await screen.findByText("a matching passage")).closest("li");
    row?.focus();
    await userEvent.keyboard("{Enter}");

    expect(await screen.findByText("the engine is busy")).toBeTruthy();
  });

  it("drops a slower answer that a newer activation replaced", async () => {
    let settleFirst: (outcome: SearchHitOpenOutcome) => void = () => undefined;
    const first = new Promise<SearchHitOpenOutcome>((resolve) => {
      settleFirst = resolve;
    });
    let calls = 0;

    draw({
      reply: MIXED_REPLY,
      onOpenHit: () => {
        calls += 1;

        return calls === 1 ? first : { status: "opened" };
      },
    });

    await submit("needle");
    const row = (await screen.findByText("a matching passage")).closest("li");
    row?.focus();
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("{Enter}");

    await act(async () => {
      settleFirst({ status: "missing" });
      await Promise.resolve();
    });

    // The replaced answer is not painted over the request that replaced it.
    expect(screen.queryByText(CONTAINER_COPY.openMissing)).toBeNull();
  });
  it("lists only the agents the host proved for this connection", async () => {
    const harness = draw();

    await userEvent.setup().click(await screen.findByRole("button", { name: "Choose agents" }));

    expect(harness.listScopeAgents).toHaveBeenCalledWith(CLAIM);
    expect(await screen.findByRole("checkbox", { name: "Alpha agent-a" })).toBeDefined();
    expect(screen.getByRole("checkbox", { name: "Beta agent-b" })).toBeDefined();
    expect(screen.queryByText("agent-c")).toBeNull();
  });

  it("states that widening is unavailable instead of widening silently", async () => {
    draw({
      listScope: {
        ok: false,
        code: "scope-unavailable",
        message: "This window cannot widen the search scope.",
      },
    });

    await userEvent.setup().click(await screen.findByRole("button", { name: "Choose agents" }));

    expect(await screen.findByText("This window cannot widen the search scope.")).toBeTruthy();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    // The single-agent story is untouched: nothing was widened by falling back.
    expect(screen.getByText("This agent only")).toBeDefined();
  });

  it("hands the host the whole selection and drops the previous scope's reading", async () => {
    const harness = draw({
      chooseScope: { ok: true, changed: true, selected: ["agent-b"], message: null },
    });

    await submit("needle");
    expect(await screen.findByText("a matching passage")).toBeDefined();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Choose agents" }));
    await user.click(await screen.findByRole("checkbox", { name: "Beta agent-b" }));
    await user.click(screen.getByRole("button", { name: "Apply" }));

    expect(harness.chooseScopeAgents).toHaveBeenCalledWith(CLAIM, ["agent-b"]);
    // The applied scope moved, so the old rows are dropped rather than painted
    // under the agents the page now states.
    await waitFor(() => expect(screen.queryByText("a matching passage")).toBeNull());
    expect(screen.getByText("Nothing searched yet")).toBeDefined();
    expect(screen.getByText("Searching agents agent-b")).toBeDefined();
  });

  it("keeps the reading when the host answered that nothing changed", async () => {
    const harness = draw();

    await submit("needle");
    expect(await screen.findByText("a matching passage")).toBeDefined();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Choose agents" }));
    await user.click(await screen.findByRole("checkbox", { name: "Beta agent-b" }));
    await user.click(screen.getByRole("button", { name: "Apply" }));

    expect(harness.chooseScopeAgents).toHaveBeenCalledWith(CLAIM, ["agent-b"]);
    // A cancel is not a partial change: the rows produced under the applied
    // scope stay exactly where they were.
    expect(screen.getByText("a matching passage")).toBeDefined();
    expect(screen.getByText("This agent only")).toBeDefined();
  });

  it("draws the coverage a merged answer states", async () => {
    draw({ reply: readingWithCoverage() });

    await submit("needle");

    expect(await screen.findByText("Results from agent-a")).toBeDefined();
    expect(screen.getByText("Agent agent-b: the engine refused the search")).toBeDefined();
  });

  it("refuses to open a row the host will not re-verify", async () => {
    const opened: SearchPageHit[] = [];
    draw({
      reply: MIXED_REPLY,
      openVerdict: {
        ok: false,
        code: "refused",
        message:
          "The applied search scope does not cover this result's agent, so nothing was opened.",
      },
      onOpenHit: (hit) => {
        opened.push(hit);
      },
    });

    await submit("needle");
    const row = (await screen.findByText("a matching passage")).closest("li");
    row?.focus();
    await userEvent.keyboard("{Enter}");

    expect(
      await screen.findByText(
        "The applied search scope does not cover this result's agent, so nothing was opened.",
      ),
    ).toBeTruthy();
    expect(opened).toHaveLength(0);
  });
});
