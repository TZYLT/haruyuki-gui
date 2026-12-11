// @vitest-environment jsdom
/**
 * The search page's panel half, from a host frame to the state the body draws.
 *
 * What these cases pin that the body's own suite cannot: the body is handed one
 * state and draws it, so it can prove nothing about who produced that state. The
 * container below is the producer, and the claims about it are the ones a
 * screenshot cannot show:
 *
 * - the request this document posts has one shape, and the query travels exactly
 *   as it was typed;
 * - an answer is applied only under the request id it answers, so a late answer
 *   for an earlier query cannot repaint the page;
 * - a refusal keeps the engine's sentence verbatim, and a timeout and a closed
 *   channel are drawn as different sentences rather than one combined failure;
 * - an empty reading is a successful search that matched nothing, not an error;
 * - widening is visible text, is never inferred, and a request that claims an
 *   unauthorized widening is clamped before it leaves the page;
 * - a failure offers the body's retry, which repeats the same query under a new
 *   id;
 * - activating a row posts one open with its triple untouched, and the host's
 *   failed answer is drawn under the id the open named;
 * - the definition the panel registers mounts the container on the panel's own
 *   channel, which is the path every real document takes.
 *
 * The channel is a recorder in most cases, the same way the panel's other suites
 * stand one in: nothing here posts to an editor, and the one case that exercises
 * the real channel installs the same page handle the editor provides.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { createTranslator, LocaleProvider, searchPage, type PageProps } from "@haruyuki/ui";

import { resetWebviewApi } from "../bridge.js";
import {
  readSearchPageAnswer,
  SearchPageContainer,
  searchPageRequestMessage,
  withSearchPageContainer,
  type SearchPageOutboundMessage,
  type SearchPagePort,
} from "../search-page-container.js";

/** The translator every case asserts through, so copy is read from the catalogue. */
const t = createTranslator("en");

/** One channel whose sends are recorded and whose answers the case delivers. */
interface RecordingPort {
  readonly port: SearchPagePort;
  /** Every message this document posted, in order. */
  readonly posted: SearchPageOutboundMessage[];
  /** Deliver one host message into the document. */
  deliver(message: unknown): void;
}

/**
 * Build one recording channel.
 *
 * @returns the channel and the two halves a case uses
 */
function recordingPort(): RecordingPort {
  const posted: SearchPageOutboundMessage[] = [];
  let listener: ((message: unknown) => void) | null = null;

  return {
    posted,
    port: {
      post(message: SearchPageOutboundMessage): void {
        posted.push(message);
      },
      subscribe(next: (message: unknown) => void): () => void {
        listener = next;

        return () => {
          listener = null;
        };
      },
    },
    deliver(message: unknown): void {
      listener?.(message);
    },
  };
}

/** One reading with the given hits and no losses. */
function reading(hits: readonly unknown[], hidden = 0, unattributed = 0): unknown {
  return { hits, hidden, unattributed };
}

/** One readable result row. */
function hit(snippet: string, messageId = "msg-1"): unknown {
  return {
    agentId: "agent-a",
    conversationId: "conv-1",
    messageId,
    createdAt: "2026-01-02T03:04:05Z",
    snippet,
  };
}

/**
 * Submit one query through the field and the button, as a reader does.
 *
 * @param user the user session driving the page
 * @param query the text to type
 */
async function submit(user: ReturnType<typeof userEvent.setup>, query: string): Promise<void> {
  await user.type(screen.getByRole("searchbox", { name: t("page.search.label") }), query);
  await user.click(screen.getByRole("button", { name: t("page.search.submit") }));
}

/**
 * Draw one result and activate its row with Enter, as a reader does.
 *
 * @param user the user session driving the page
 * @param channel the channel the page posts through
 * @returns the id the open was posted under
 */
async function openFirstResult(
  user: ReturnType<typeof userEvent.setup>,
  channel: RecordingPort,
): Promise<string> {
  await submit(user, "needle");

  act(() => {
    channel.deliver({
      kind: "search.page.result",
      requestId: channel.posted[0]?.requestId ?? "",
      reading: reading([hit("the needle in the haystack")]),
    });
  });

  const row = screen.getByText("the needle in the haystack").closest("li");

  row?.focus();
  await user.keyboard("{Enter}");

  return channel.posted[1]?.requestId ?? "";
}

afterEach(() => {
  resetWebviewApi();
});

describe("the idle document", () => {
  it("says how to start and posts nothing before a reader asks", () => {
    const channel = recordingPort();

    render(<SearchPageContainer t={t} port={channel.port} />);

    expect(screen.getByText(t("page.search.idleTitle"))).toBeDefined();
    expect(screen.getByText(t("page.search.idleDescription"))).toBeDefined();
    expect(channel.posted).toHaveLength(0);
  });
});

describe("a submitted search", () => {
  it("posts one request with the query exactly as typed and shows the wait", async () => {
    const user = userEvent.setup();
    const channel = recordingPort();

    render(<SearchPageContainer t={t} port={channel.port} />);

    // The query keeps its internal spacing: the host validates what the reader
    // typed, not a version of it this page rewrote.
    await submit(user, "two needles");

    expect(channel.posted).toHaveLength(1);
    expect(channel.posted[0]).toEqual({
      kind: "search.page.request",
      requestId: expect.any(String),
      query: "two needles",
      allAgents: false,
    });
    expect(channel.posted[0]?.requestId).not.toBe("");
    expect(screen.getByText(t("page.search.searching", { query: "two needles" }))).toBeDefined();
  });

  it("posts the date bounds the reader stated, and omits the ones it did not", async () => {
    const user = userEvent.setup();
    const both = recordingPort();

    const first = render(<SearchPageContainer t={t} port={both.port} />);

    // The date labels come from the surface's own defaults until the catalogue
    // declares those keys, so this test names the sentence the body draws.
    fireEvent.change(screen.getByLabelText("From date"), {
      target: { value: "2026-01-01" },
    });
    fireEvent.change(screen.getByLabelText("To date"), {
      target: { value: "2026-01-31" },
    });
    await submit(user, "needle");

    expect(both.posted[0]).toEqual({
      kind: "search.page.request",
      requestId: expect.any(String),
      query: "needle",
      allAgents: false,
      startDate: "2026-01-01",
      endDate: "2026-01-31",
    });

    first.unmount();

    const oneEnded = recordingPort();

    render(<SearchPageContainer t={t} port={oneEnded.port} />);
    fireEvent.change(screen.getByLabelText("From date"), {
      target: { value: "2026-02-01" },
    });
    await submit(user, "needle");

    expect(oneEnded.posted[0]).toMatchObject({ startDate: "2026-02-01" });
    expect(oneEnded.posted[0]).not.toHaveProperty("endDate");
  });

  it("draws the reading the host sends, including the host's loss counts", async () => {
    const user = userEvent.setup();
    const channel = recordingPort();

    render(<SearchPageContainer t={t} port={channel.port} />);
    await submit(user, "needle");

    const requestId = channel.posted[0]?.requestId ?? "";

    act(() => {
      channel.deliver({
        kind: "search.page.result",
        requestId,
        reading: reading([hit("the needle in the haystack")], 2, 1),
      });
    });

    // The text the host extracted is drawn untouched, and so is the engine's
    // timestamp: neither is reformatted here.
    expect(screen.getByText("the needle in the haystack")).toBeDefined();
    expect(screen.getByText("2026-01-02T03:04:05Z")).toBeDefined();
    expect(screen.getByText(t("page.search.hidden", { count: 2 }))).toBeDefined();
    expect(screen.getByText(t("page.search.unattributed", { count: 1 }))).toBeDefined();
    expect(
      screen.getByRole("heading", { name: t("page.search.agentGroup", { agentId: "agent-a" }) }),
    ).toBeDefined();
    expect(screen.queryByText(t("page.search.errorTitle"))).toBeNull();
  });

  it("draws an empty reading as a successful search that matched nothing", async () => {
    const user = userEvent.setup();
    const channel = recordingPort();

    render(<SearchPageContainer t={t} port={channel.port} />);
    await submit(user, "needle");

    act(() => {
      channel.deliver({
        kind: "search.page.result",
        requestId: channel.posted[0]?.requestId ?? "",
        reading: reading([]),
      });
    });

    expect(screen.getByText(t("page.search.emptyTitle"))).toBeDefined();
    expect(screen.getByText(t("page.search.emptyDescriptionAgent"))).toBeDefined();
    expect(screen.queryByText(t("page.search.errorTitle"))).toBeNull();
    expect(screen.queryByText(t("page.search.refusedTitle"))).toBeNull();
  });
});

describe("a search that produced no reading", () => {
  it("keeps an engine refusal's own sentence verbatim", async () => {
    const user = userEvent.setup();
    const channel = recordingPort();
    const refusal = "invalid_scope: runtime.agent_id is required";

    render(<SearchPageContainer t={t} port={channel.port} />);
    await submit(user, "needle");

    act(() => {
      channel.deliver({
        kind: "search.page.failed",
        requestId: channel.posted[0]?.requestId ?? "",
        reason: "refused",
        message: refusal,
      });
    });

    expect(screen.getByText(t("page.search.refusedTitle"))).toBeDefined();
    expect(screen.getByText(refusal)).toBeDefined();
    expect(screen.queryByText(t("page.search.errorTitle"))).toBeNull();
  });

  it("tells a timeout apart from a dropped channel by the host's sentence", async () => {
    const user = userEvent.setup();
    const channel = recordingPort();
    const timedOut = "The search timed out before the engine answered.";
    const disconnected = "The link to the engine closed before the search answered.";

    render(<SearchPageContainer t={t} port={channel.port} />);

    await submit(user, "first");
    act(() => {
      channel.deliver({
        kind: "search.page.failed",
        requestId: channel.posted[0]?.requestId ?? "",
        reason: "timeout",
        message: timedOut,
      });
    });

    expect(screen.getByText(t("page.search.errorTitle"))).toBeDefined();
    expect(screen.getByText(timedOut)).toBeDefined();

    // The second search replaces the first failure rather than stacking on it.
    await submit(user, "second");
    act(() => {
      channel.deliver({
        kind: "search.page.failed",
        requestId: channel.posted[1]?.requestId ?? "",
        reason: "disconnected",
        message: disconnected,
      });
    });

    expect(screen.getByText(disconnected)).toBeDefined();
    expect(screen.queryByText(timedOut)).toBeNull();
  });

  it("offers the body's retry, which repeats the query under a new id", async () => {
    const user = userEvent.setup();
    const channel = recordingPort();

    render(<SearchPageContainer t={t} port={channel.port} />);
    fireEvent.change(screen.getByLabelText("From date"), {
      target: { value: "2026-01-01" },
    });
    await submit(user, "needle");

    act(() => {
      channel.deliver({
        kind: "search.page.failed",
        requestId: channel.posted[0]?.requestId ?? "",
        reason: "disconnected",
        message: "The link to the engine closed before the search answered.",
      });
    });

    await user.click(screen.getByRole("button", { name: t("page.error.retry") }));

    expect(channel.posted).toHaveLength(2);
    // The retry repeats the whole request, the date bound included.
    expect(channel.posted[1]).toMatchObject({
      kind: "search.page.request",
      query: "needle",
      allAgents: false,
      startDate: "2026-01-01",
    });
    expect(channel.posted[1]).not.toHaveProperty("endDate");
    expect(channel.posted[1]?.requestId).not.toBe(channel.posted[0]?.requestId);
    expect(screen.getByText(t("page.search.searching", { query: "needle" }))).toBeDefined();
  });
});

describe("answers that do not belong to the query on screen", () => {
  it("drops a late answer for an earlier request", async () => {
    const user = userEvent.setup();
    const channel = recordingPort();

    render(<SearchPageContainer t={t} port={channel.port} />);

    await submit(user, "first");
    const firstId = channel.posted[0]?.requestId ?? "";

    await user.clear(screen.getByRole("searchbox", { name: t("page.search.label") }));
    await user.type(screen.getByRole("searchbox", { name: t("page.search.label") }), "second");
    await user.click(screen.getByRole("button", { name: t("page.search.submit") }));

    act(() => {
      channel.deliver({
        kind: "search.page.result",
        requestId: firstId,
        reading: reading([hit("a result for the first query")]),
      });
    });

    expect(screen.queryByText("a result for the first query")).toBeNull();
    expect(screen.getByText(t("page.search.searching", { query: "second" }))).toBeDefined();

    act(() => {
      channel.deliver({
        kind: "search.page.result",
        requestId: channel.posted[1]?.requestId ?? "",
        reading: reading([hit("a result for the second query")]),
      });
    });

    expect(screen.getByText("a result for the second query")).toBeDefined();
  });

  it("leaves the drawn state alone when a frame is unreadable", async () => {
    const user = userEvent.setup();
    const channel = recordingPort();

    render(<SearchPageContainer t={t} port={channel.port} />);
    await submit(user, "needle");

    const requestId = channel.posted[0]?.requestId ?? "";

    act(() => {
      // A reading whose counts are missing, a failure with no sentence, and a
      // frame for another part of the page: every one is a frame this page
      // cannot apply, so none of them may replace the wait or invent a state.
      channel.deliver({ kind: "search.page.result", requestId, reading: { hits: [] } });
      channel.deliver({ kind: "search.page.failed", requestId, reason: "timeout" });
      channel.deliver({ kind: "topic.read.result", requestId, boundaries: [] });
    });

    expect(screen.getByText(t("page.search.searching", { query: "needle" }))).toBeDefined();
    expect(screen.queryByText(t("page.search.emptyTitle"))).toBeNull();
    expect(screen.queryByText(t("page.search.errorTitle"))).toBeNull();
  });

  it("reads only the answer frames this page speaks", () => {
    expect(
      readSearchPageAnswer({
        kind: "search.page.result",
        requestId: "request-1",
        reading: { hits: [], hidden: 0, unattributed: 0 },
      }),
    ).not.toBeNull();
    expect(
      readSearchPageAnswer({
        kind: "search.page.failed",
        requestId: "request-1",
        reason: "disconnected",
        message: "The link closed.",
      }),
    ).not.toBeNull();
    expect(
      readSearchPageAnswer({
        kind: "search.page.failed",
        requestId: "request-1",
        reason: "timeout",
      }),
    ).toBeNull();
    expect(
      readSearchPageAnswer({
        kind: "search.page.result",
        requestId: "request-1",
        reading: { hits: [], hidden: -1, unattributed: 0 },
      }),
    ).toBeNull();
    expect(readSearchPageAnswer({ kind: "topic.read.result", requestId: "request-1" })).toBeNull();
    expect(readSearchPageAnswer("search.page.result")).toBeNull();
  });
});

describe("widening the search", () => {
  it("states the effective scope in visible text and widens only when asked", async () => {
    const user = userEvent.setup();
    const narrow = recordingPort();
    const first = render(<SearchPageContainer t={t} port={narrow.port} />);

    // Not widened: the page says so in text, and the request says so on the wire.
    expect(screen.getByText(t("page.search.scopeAgent"))).toBeDefined();
    expect(screen.queryByText(t("page.search.scopeAllAgents"))).toBeNull();
    expect(document.querySelector('[data-all-agents="false"]')).not.toBeNull();

    await submit(user, "needle");
    expect(narrow.posted[0]).toMatchObject({ kind: "search.page.request", allAgents: false });

    first.unmount();

    const wide = recordingPort();

    render(<SearchPageContainer t={t} port={wide.port} allAgents />);

    // The explicit widening is text a reader can check, not only a flag.
    expect(screen.getByText(t("page.search.scopeAllAgents"))).toBeDefined();
    expect(document.querySelector('[data-all-agents="true"]')).not.toBeNull();

    await submit(user, "needle");
    expect(wide.posted[0]).toMatchObject({ kind: "search.page.request", allAgents: true });
  });

  it("clamps a widening this document was not authorized for", () => {
    // The first arm is the defect this clamp exists for: a page that claimed a
    // widening the document cannot make must not reach the host with it.
    expect(
      searchPageRequestMessage("request-1", { query: "needle", allAgents: true }, false),
    ).toEqual({
      kind: "search.page.request",
      requestId: "request-1",
      query: "needle",
      allAgents: false,
    });
    expect(
      searchPageRequestMessage("request-1", { query: "needle", allAgents: true }, true).allAgents,
    ).toBe(true);
    expect(
      searchPageRequestMessage("request-1", { query: "needle", allAgents: false }, true).allAgents,
    ).toBe(false);
  });
});

describe("the restricted agent set", () => {
  it("posts no request until the reader asks for the agent list", async () => {
    const user = userEvent.setup();
    const channel = recordingPort();

    render(<SearchPageContainer t={t} port={channel.port} />);

    expect(channel.posted).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: t("page.search.scopeChoose") }));

    expect(channel.posted).toHaveLength(1);
    expect(channel.posted[0]).toMatchObject({ kind: "search.page.scope.list" });
    expect(screen.getByText(t("page.search.scopeLoading"))).toBeDefined();
  });

  it("draws the agents the host verified and applies the reader's whole selection", async () => {
    const user = userEvent.setup();
    const channel = recordingPort();

    render(<SearchPageContainer t={t} port={channel.port} />);

    await user.click(screen.getByRole("button", { name: t("page.search.scopeChoose") }));

    act(() => {
      channel.deliver({
        kind: "search.page.scope.listed",
        requestId: channel.posted[0]?.requestId ?? "",
        agents: [
          { id: "agent-a", name: "Alpha" },
          { id: "agent-b", name: "Beta" },
        ],
        selected: [],
      });
    });

    await user.click(screen.getByRole("checkbox", { name: "Alpha agent-a" }));
    await user.click(screen.getByRole("checkbox", { name: "Beta agent-b" }));
    await user.click(screen.getByRole("button", { name: t("page.search.scopeApply") }));

    expect(channel.posted[channel.posted.length - 1]).toMatchObject({
      kind: "search.page.scope.choose",
      agentIds: ["agent-a", "agent-b"],
    });
  });

  it("offers the whole listing in one press and posts every listed id", async () => {
    const user = userEvent.setup();
    const channel = recordingPort();

    render(<SearchPageContainer t={t} port={channel.port} />);

    await user.click(screen.getByRole("button", { name: t("page.search.scopeChoose") }));

    act(() => {
      channel.deliver({
        kind: "search.page.scope.listed",
        requestId: channel.posted[0]?.requestId ?? "",
        agents: [
          { id: "agent-a", name: "Alpha" },
          { id: "agent-b", name: "Beta" },
        ],
        selected: [],
      });
    });

    await user.click(screen.getByRole("button", { name: t("page.search.scopeChooseAll") }));

    // One request naming every listed agent, in the host's order: the page still
    // only asks, and the host is the side that confirms and applies it.
    expect(channel.posted[channel.posted.length - 1]).toMatchObject({
      kind: "search.page.scope.choose",
      agentIds: ["agent-a", "agent-b"],
    });
    expect(screen.getByText(t("page.search.scopeAgent"))).toBeDefined();
  });

  it("changes the scope only after the host confirms, and clears the old reading", async () => {
    const user = userEvent.setup();
    const channel = recordingPort();

    render(<SearchPageContainer t={t} port={channel.port} />);

    await submit(user, "needle");

    act(() => {
      channel.deliver({
        kind: "search.page.result",
        requestId: channel.posted[0]?.requestId ?? "",
        reading: reading([hit("the needle in the haystack")]),
      });
    });

    await user.click(screen.getByRole("button", { name: t("page.search.scopeChoose") }));

    act(() => {
      channel.deliver({
        kind: "search.page.scope.listed",
        requestId: channel.posted[channel.posted.length - 1]?.requestId ?? "",
        agents: [
          { id: "agent-a", name: "Alpha" },
          { id: "agent-b", name: "Beta" },
        ],
        selected: [],
      });
    });

    await user.click(screen.getByRole("checkbox", { name: "Alpha agent-a" }));
    await user.click(screen.getByRole("checkbox", { name: "Beta agent-b" }));
    await user.click(screen.getByRole("button", { name: t("page.search.scopeApply") }));

    // The reader's apply is a request: until the host answers that it widened,
    // the page still states the old scope and keeps the old rows.
    expect(screen.getByText(t("page.search.scopeAgent"))).toBeDefined();
    expect(screen.getByText("the needle in the haystack")).toBeDefined();

    act(() => {
      channel.deliver({
        kind: "search.page.scope.chosen",
        requestId: channel.posted[channel.posted.length - 1]?.requestId ?? "",
        status: "widened",
        selected: ["agent-a", "agent-b"],
        message: null,
      });
    });

    expect(
      screen.getByText(t("page.search.scopeRestricted", { agents: "agent-a, agent-b" })),
    ).toBeDefined();
    // The rows on screen belonged to the replaced set, so the page is idle again.
    expect(screen.queryByText("the needle in the haystack")).toBeNull();
  });

  it("draws the coverage a partial reading states", async () => {
    const user = userEvent.setup();
    const channel = recordingPort();

    render(<SearchPageContainer t={t} port={channel.port} />);

    await submit(user, "needle");

    act(() => {
      channel.deliver({
        kind: "search.page.result",
        requestId: channel.posted[0]?.requestId ?? "",
        reading: {
          ...(reading([hit("the needle in the haystack")]) as Record<string, unknown>),
          coverage: {
            requested: ["agent-a", "agent-b", "agent-c"],
            answered: ["agent-a", "agent-c"],
            failed: [{ agentId: "agent-b", message: "the engine refused the search" }],
          },
        },
      });
    });

    expect(
      screen.getByText(t("page.search.coverageAnswered", { agents: "agent-a" })),
    ).toBeDefined();
    // One row per confirmed agent: the one that matched, the one that answered
    // without a match, and the one that was never searched -- never collapsed
    // into one "no matches" statement.
    expect(
      screen.getByText(t("page.search.coverageWithHits", { agentId: "agent-a", count: 1 })),
    ).toBeDefined();
    expect(screen.getByText(t("page.search.coverageNoHits", { agentId: "agent-c" }))).toBeDefined();
    expect(
      screen.getByText(
        t("page.search.coverageFailed", {
          agentId: "agent-b",
          reason: "the engine refused the search",
        }),
      ),
    ).toBeDefined();
    // And the note names the list this coverage is about.
    expect(screen.getByText(t("page.search.coverageConfirmedList", { count: 3 }))).toBeDefined();
  });
});

describe("opening a result", () => {
  it("posts one open with the row's triple untouched when Enter activates it", async () => {
    const user = userEvent.setup();
    const channel = recordingPort();

    render(<SearchPageContainer t={t} port={channel.port} />);

    const openId = await openFirstResult(user, channel);

    // The row is drawn as a control only because a channel can carry the open.
    expect(screen.getByText(t("page.search.openHint"))).toBeDefined();
    expect(channel.posted).toHaveLength(2);
    expect(channel.posted[1]).toEqual({
      kind: "search.page.open",
      requestId: expect.any(String),
      agentId: "agent-a",
      conversationId: "conv-1",
      messageId: "msg-1",
    });
    expect(openId).not.toBe("");
  });

  it("draws the host's failed open under the id the open named", async () => {
    const user = userEvent.setup();
    const channel = recordingPort();
    const sentence = "This build cannot open a search result yet.";

    render(<SearchPageContainer t={t} port={channel.port} />);

    const openId = await openFirstResult(user, channel);

    act(() => {
      channel.deliver({
        kind: "search.page.failed",
        requestId: openId,
        reason: "error",
        message: sentence,
      });
    });

    expect(screen.getByText(t("page.search.errorTitle"))).toBeDefined();
    expect(screen.getByText(sentence)).toBeDefined();
    expect(screen.queryByText("the needle in the haystack")).toBeNull();
    // Retrying a search would not reopen the row, so no retry is offered.
    expect(screen.queryByRole("button", { name: t("page.error.retry") })).toBeNull();
  });

  it("leaves the page alone when a failure names no request id", async () => {
    const user = userEvent.setup();
    const channel = recordingPort();

    render(<SearchPageContainer t={t} port={channel.port} />);

    await openFirstResult(user, channel);

    act(() => {
      // The host logs an open it cannot answer instead of inventing an id; a
      // page that matched it anyway would have to guess which click failed.
      channel.deliver({
        kind: "search.page.failed",
        reason: "error",
        message: "This build cannot open a search result yet.",
      });
    });

    expect(screen.getByText("the needle in the haystack")).toBeDefined();
    expect(screen.queryByText(t("page.search.errorTitle"))).toBeNull();
  });

  it("offers no open when the page has no host to send it to", async () => {
    const user = userEvent.setup();

    // No port and no editor handle: the panel's own channel posts into nothing,
    // so a row that announced an open would be a control that does nothing.
    render(<SearchPageContainer t={t} />);
    await submit(user, "needle");

    act(() => {
      globalThis.dispatchEvent(
        new MessageEvent("message", {
          data: {
            kind: "search.page.result",
            // The first page-local request id; this case has no channel to
            // record the value from.
            requestId: "search-1",
            reading: reading([hit("the needle in the haystack")]),
          },
        }),
      );
    });

    expect(screen.getByText("the needle in the haystack")).toBeDefined();
    expect(screen.queryByText(t("page.search.openHint"))).toBeNull();

    const row = screen.getByText("the needle in the haystack").closest("li");

    expect(row?.getAttribute("tabindex")).toBeNull();
  });
});

describe("the registered page", () => {
  it("mounts the container on the panel's own channel and applies a host answer", async () => {
    const user = userEvent.setup();
    const posted: Record<string, unknown>[] = [];

    // The handle the editor provides: one `acquireVsCodeApi`, one postMessage.
    Reflect.set(globalThis, "acquireVsCodeApi", () => ({
      postMessage(message: unknown): void {
        posted.push(message as Record<string, unknown>);
      },
    }));
    resetWebviewApi();

    const Page = withSearchPageContainer(searchPage).component;
    const props: PageProps = {
      instanceId: "search-1",
      params: {},
      active: true,
      visible: true,
      setTitle: () => undefined,
      setBadge: () => undefined,
      openPage: () => "opened",
      close: () => undefined,
    };

    render(
      <LocaleProvider locale="en">
        <Page {...props} />
      </LocaleProvider>,
    );

    // The shared definition's own title and the catalogue's copy reached the
    // surface, so this is the shared page mounted by this container.
    expect(screen.getByRole("heading", { level: 1, name: "Search" })).toBeDefined();
    expect(screen.getByText(t("page.search.idleTitle"))).toBeDefined();

    await submit(user, "needle");

    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ kind: "search.page.request", query: "needle" });

    const requestId = posted[0]?.["requestId"] as string;

    act(() => {
      globalThis.dispatchEvent(
        new MessageEvent("message", {
          data: {
            kind: "search.page.result",
            requestId,
            reading: reading([hit("the needle in the haystack")]),
          },
        }),
      );
    });

    expect(screen.getByText("the needle in the haystack")).toBeDefined();
  });
});
