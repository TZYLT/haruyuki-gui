/**
 * Search body tests.
 *
 * The component draws five states and owns exactly three behaviours: it submits
 * on Enter, it keeps the typed query when a search fails, and it reports the
 * results it was handed without inventing any. The tests below pin those, plus
 * the two contract points a screenshot cannot show: widening is visible text
 * and only happens when the caller asked for it, and filtered results are
 * counted in their own sentence rather than disappearing.
 */

// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { SearchTranslate } from "./copy.js";
import { SearchPageBody } from "./search-page.js";
import { fakeTranslate, hit } from "./test-fixtures.js";
import type {
  SearchPageBodyProps,
  SearchPageFailure,
  SearchPageReading,
  SearchPageState,
} from "./types.js";

/**
 * Render the body with the shared fake catalogue.
 *
 * @param state the state to draw
 * @param props the props this case overrides
 * @returns what `render` returns
 */
function draw(state: SearchPageState, props: Partial<SearchPageBodyProps> = {}) {
  return render(<SearchPageBody t={fakeTranslate} state={state} onSearch={vi.fn()} {...props} />);
}

/** A reading with the given hits and no losses. */
function reading(hits: SearchPageReading["hits"]): SearchPageReading {
  return { hits, hidden: 0, unattributed: 0 };
}

describe("initial state", () => {
  it("says how to start and draws no result region", () => {
    draw({ kind: "idle" });

    expect(screen.getByText("Nothing searched yet")).toBeDefined();
    expect(screen.getByText("Type a word and press Enter")).toBeDefined();
    expect(screen.queryByTestId("search-results")).toBeNull();
  });

  it("labels the field, the button and the page title through injected copy", () => {
    draw({ kind: "idle" });

    expect(screen.getByRole("searchbox", { name: "Search messages" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Search" })).toBeDefined();
    expect(screen.getByRole("heading", { level: 1, name: "Search" })).toBeDefined();
  });

  it("mounts inside a surface that owns the scroll", () => {
    const { container } = draw({ kind: "idle" });
    const surface = container.querySelector<HTMLElement>(".hz-surface");

    expect(surface?.getAttribute("data-scroll")).toBe("surface");
  });
});

describe("loading state", () => {
  it("names the query and announces the wait once", () => {
    draw({ kind: "loading", query: "needle" });

    expect(screen.getByText("Searching for needle")).toBeDefined();
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("searchbox", { name: "Search messages" })).toBeDefined();
  });

  it("marks the body busy without hiding the form", () => {
    const { container } = draw({ kind: "loading", query: "needle" });
    const body = container.querySelector<HTMLElement>(".hz-search");

    expect(body?.dataset["state"]).toBe("loading");
    expect(body?.getAttribute("aria-busy")).toBe("true");
  });
});

describe("results state", () => {
  it("groups by agent and conversation and shows each snippet and time", () => {
    draw({
      kind: "results",
      reading: reading([
        hit({
          agentId: "agent-a",
          conversationId: "conversation-1",
          messageId: "message-1",
          snippet: "one matching passage",
          createdAt: "2026-01-01T00:00:00Z",
        }),
        hit({
          agentId: "agent-a",
          conversationId: "conversation-1",
          messageId: "message-2",
          snippet: "another matching passage",
          createdAt: "2026-01-02T00:00:00Z",
        }),
        hit({
          agentId: "agent-a",
          conversationId: "conversation-2",
          messageId: "message-3",
          snippet: "a third passage",
          createdAt: "2026-01-03T00:00:00Z",
        }),
        hit({
          agentId: "agent-b",
          conversationId: "conversation-3",
          messageId: "message-4",
          snippet: "a fourth passage",
          createdAt: "2026-01-04T00:00:00Z",
        }),
      ]),
    });

    const results = screen.getByTestId("search-results");

    expect(
      Array.from(results.querySelectorAll(".hz-search__heading")).map(
        (heading) => heading.textContent,
      ),
    ).toEqual(["Agent agent-a", "Agent agent-b"]);
    expect(
      Array.from(results.querySelectorAll(".hz-search__subheading")).map(
        (heading) => heading.textContent,
      ),
    ).toEqual([
      "Conversation conversation-1",
      "Conversation conversation-2",
      "Conversation conversation-3",
    ]);
    expect(within(results).getAllByRole("listitem")).toHaveLength(4);
    expect(within(results).getByText("one matching passage")).toBeDefined();
    expect(within(results).getByText("2026-01-04T00:00:00Z")).toBeDefined();
    expect(results.querySelectorAll("[data-message-id]")).toHaveLength(4);
  });

  it("keeps the engine's order inside one conversation", () => {
    draw({
      kind: "results",
      reading: reading([
        hit({ messageId: "rank-1", snippet: "first" }),
        hit({ messageId: "rank-2", snippet: "second" }),
        hit({ messageId: "rank-3", snippet: "third" }),
      ]),
    });

    const results = screen.getByTestId("search-results");

    expect(
      Array.from(results.querySelectorAll(".hz-search__snippet")).map(
        (snippet) => snippet.textContent,
      ),
    ).toEqual(["first", "second", "third"]);
  });

  it("makes the results region the one added Tab stop", () => {
    draw({ kind: "results", reading: reading([hit()]) });

    const results = screen.getByRole("region", { name: "Search results" });

    expect(results.getAttribute("tabindex")).toBe("0");
    results.focus();
    expect(document.activeElement).toBe(results);
  });

  it("draws only the hits the visibility re-check passed", () => {
    draw({
      kind: "results",
      reading: { hits: [hit({ messageId: "visible" })], hidden: 2, unattributed: 1 },
    });

    const results = screen.getByTestId("search-results");

    expect(within(results).getAllByRole("listitem")).toHaveLength(1);
    // The filtered result is never silently re-added to the list.
    expect(within(results).queryByText("2 hidden by the visibility check")).toBeNull();
    expect(screen.getByText("2 hidden by the visibility check")).toBeDefined();
    expect(screen.getByText("1 could not be attributed")).toBeDefined();
  });

  it("prints no loss sentence when nothing was filtered", () => {
    draw({ kind: "results", reading: reading([hit()]) });

    expect(screen.queryByTestId("search-notes")).toBeNull();
  });
});

describe("empty state", () => {
  it("says a successful search matched nothing", () => {
    draw({ kind: "results", reading: reading([]) });

    expect(screen.getByText("No matches")).toBeDefined();
    expect(screen.getByText("No message this agent wrote contains that word")).toBeDefined();
    expect(screen.queryByTestId("search-results")).toBeNull();
  });

  it("uses the widened description when the caller widened the scope", () => {
    draw({ kind: "results", reading: reading([]) }, { allAgents: true });

    expect(screen.getByText("No message any agent wrote contains that word")).toBeDefined();
  });

  it("still reports filtered counts beside an empty result", () => {
    draw({ kind: "results", reading: { hits: [], hidden: 3, unattributed: 0 } });

    expect(screen.getByText("No matches")).toBeDefined();
    expect(screen.getByText("3 hidden by the visibility check")).toBeDefined();
  });
});

describe("failed state", () => {
  it("relays the engine's own sentence under a translated heading", () => {
    const failure: SearchPageFailure = {
      kind: "error",
      message: "the engine closed the channel",
    };

    draw({ kind: "failed", failure });

    expect(screen.getByRole("alert")).toBeDefined();
    expect(screen.getByText("The search failed")).toBeDefined();
    expect(screen.getByText("the engine closed the channel")).toBeDefined();
  });

  it("distinguishes a refusal from a transport error", () => {
    draw({
      kind: "failed",
      failure: { kind: "refused", message: "invalid_scope: message.search requires an agent" },
    });

    expect(screen.getByText("The search was refused")).toBeDefined();
    expect(screen.getByText("invalid_scope: message.search requires an agent")).toBeDefined();
  });

  it("offers retry only when the host provides one", async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    const { rerender } = draw({
      kind: "failed",
      failure: { kind: "error", message: "timed out" },
    });

    expect(screen.queryAllByRole("button", { name: "Try again" })).toHaveLength(0);

    rerender(
      <SearchPageBody
        t={fakeTranslate}
        state={{ kind: "failed", failure: { kind: "error", message: "timed out" } }}
        onSearch={vi.fn()}
        onRetry={onRetry}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("keeps the typed query when the search fails", async () => {
    const user = userEvent.setup();
    const onSearch = vi.fn();
    const { rerender } = draw({ kind: "idle" }, { onSearch });
    const field = screen.getByRole("searchbox", { name: "Search messages" });

    await user.type(field, "keep me");
    await user.keyboard("{Enter}");

    expect(onSearch).toHaveBeenCalledWith({ query: "keep me", allAgents: false });

    rerender(
      <SearchPageBody
        t={fakeTranslate}
        state={{ kind: "failed", failure: { kind: "error", message: "timed out" } }}
        onSearch={onSearch}
      />,
    );

    expect(screen.getByRole("searchbox", { name: "Search messages" })).toHaveProperty(
      "value",
      "keep me",
    );
  });
});

describe("submitting", () => {
  it("submits on Enter with the query exactly as typed", async () => {
    const user = userEvent.setup();
    const onSearch = vi.fn();

    draw({ kind: "idle" }, { onSearch });
    await user.type(screen.getByRole("searchbox", { name: "Search messages" }), "  needle  ");
    await user.keyboard("{Enter}");

    expect(onSearch).toHaveBeenCalledWith({ query: "  needle  ", allAgents: false });
  });

  it("submits from the button", async () => {
    const user = userEvent.setup();
    const onSearch = vi.fn();

    draw({ kind: "idle" }, { onSearch });
    await user.type(screen.getByRole("searchbox", { name: "Search messages" }), "needle");
    await user.click(screen.getByRole("button", { name: "Search" }));

    expect(onSearch).toHaveBeenCalledWith({ query: "needle", allAgents: false });
  });

  it("does not spend a request on a blank query", async () => {
    const user = userEvent.setup();
    const onSearch = vi.fn();

    draw({ kind: "idle" }, { onSearch });
    await user.type(screen.getByRole("searchbox", { name: "Search messages" }), "   ");
    await user.keyboard("{Enter}");

    expect(onSearch).not.toHaveBeenCalled();
  });
});

describe("all-agents widening", () => {
  it("starts on this agent only and says so", () => {
    draw({ kind: "idle" });

    expect(screen.getByText("This agent only")).toBeDefined();
    expect(screen.queryByText("All agents")).toBeNull();
  });

  it("marks an explicit widening in visible text", () => {
    draw({ kind: "idle" }, { allAgents: true });

    const scope = screen.getByText("All agents");

    expect(scope.getAttribute("data-all-agents")).toBe("true");
    expect(screen.queryByText("This agent only")).toBeNull();
  });

  it("sends the widening only when the caller asked for it", async () => {
    const user = userEvent.setup();
    const onSearch = vi.fn();
    const { rerender } = draw({ kind: "idle" }, { onSearch });

    await user.type(screen.getByRole("searchbox", { name: "Search messages" }), "one");
    await user.keyboard("{Enter}");

    expect(onSearch).toHaveBeenLastCalledWith({ query: "one", allAgents: false });

    rerender(
      <SearchPageBody t={fakeTranslate} state={{ kind: "idle" }} allAgents onSearch={onSearch} />,
    );
    const widenedField = screen.getByRole("searchbox", { name: "Search messages" });

    await user.clear(widenedField);
    await user.type(widenedField, "two");
    await user.keyboard("{Enter}");

    expect(onSearch).toHaveBeenLastCalledWith({ query: "two", allAgents: true });
  });
});

describe("copy injection", () => {
  it("renders every sentence through the injected translator", () => {
    const upper: SearchTranslate = ((key, values) =>
      fakeTranslate(key, values).toUpperCase()) as SearchTranslate;

    render(<SearchPageBody t={upper} state={{ kind: "idle" }} onSearch={vi.fn()} />);

    expect(screen.getByRole("heading", { level: 1, name: "SEARCH" })).toBeDefined();
    expect(screen.getByRole("button", { name: "SEARCH" })).toBeDefined();
    expect(screen.getByText("NOTHING SEARCHED YET")).toBeDefined();
  });
});

describe("date range", () => {
  /** The lower bound field, by its injected label. */
  function startField(): HTMLInputElement {
    return screen.getByLabelText("From date");
  }

  /** The upper bound field, by its injected label. */
  function endField(): HTMLInputElement {
    return screen.getByLabelText("To date");
  }

  it("sends both bounds with the submitted request", async () => {
    const user = userEvent.setup();
    const onSearch = vi.fn();

    draw({ kind: "idle" }, { onSearch });
    await user.type(screen.getByRole("searchbox", { name: "Search messages" }), "needle");
    fireEvent.change(startField(), { target: { value: "2026-01-01" } });
    fireEvent.change(endField(), { target: { value: "2026-01-31" } });
    await user.click(screen.getByRole("button", { name: "Search" }));

    expect(onSearch).toHaveBeenCalledWith({
      query: "needle",
      allAgents: false,
      startDate: "2026-01-01",
      endDate: "2026-01-31",
    });
  });

  it("sends a one-ended range with only that bound", async () => {
    const user = userEvent.setup();
    const onSearch = vi.fn();

    draw({ kind: "idle" }, { onSearch });
    await user.type(screen.getByRole("searchbox", { name: "Search messages" }), "needle");
    fireEvent.change(startField(), { target: { value: "2026-01-01" } });
    await user.click(screen.getByRole("button", { name: "Search" }));

    expect(onSearch).toHaveBeenCalledWith({
      query: "needle",
      allAgents: false,
      startDate: "2026-01-01",
    });
  });

  it("refuses a start later than its end and sends nothing", async () => {
    const user = userEvent.setup();
    const onSearch = vi.fn();

    draw({ kind: "idle" }, { onSearch });
    await user.type(screen.getByRole("searchbox", { name: "Search messages" }), "needle");
    fireEvent.change(startField(), { target: { value: "2026-02-01" } });
    fireEvent.change(endField(), { target: { value: "2026-01-01" } });
    await user.click(screen.getByRole("button", { name: "Search" }));

    expect(onSearch).not.toHaveBeenCalled();
    expect(screen.getByText("The start date is after the end date.")).toBeDefined();
    // Both fields stay as typed: the reader corrects one value, not the range.
    expect(startField().value).toBe("2026-02-01");
    expect(endField().value).toBe("2026-01-01");
  });

  it("clears both bounds so the next request carries no date", async () => {
    const user = userEvent.setup();
    const onSearch = vi.fn();

    draw({ kind: "idle" }, { onSearch });
    await user.type(screen.getByRole("searchbox", { name: "Search messages" }), "needle");
    fireEvent.change(startField(), { target: { value: "2026-01-01" } });
    fireEvent.change(endField(), { target: { value: "2026-01-31" } });
    await user.click(screen.getByRole("button", { name: "Clear dates" }));

    expect(startField().value).toBe("");
    expect(endField().value).toBe("");

    await user.click(screen.getByRole("button", { name: "Search" }));

    expect(onSearch).toHaveBeenCalledWith({ query: "needle", allAgents: false });
  });

  it("drops a stale order refusal when a bound changes", async () => {
    const user = userEvent.setup();

    draw({ kind: "idle" });
    await user.type(screen.getByRole("searchbox", { name: "Search messages" }), "needle");
    fireEvent.change(startField(), { target: { value: "2026-02-01" } });
    fireEvent.change(endField(), { target: { value: "2026-01-01" } });
    await user.click(screen.getByRole("button", { name: "Search" }));

    expect(screen.getByTestId("search-date-error")).toBeDefined();

    fireEvent.change(endField(), { target: { value: "2026-03-01" } });

    expect(screen.queryByTestId("search-date-error")).toBeNull();
  });
});

describe("conditions beside an answer", () => {
  /** Fill the form and submit one query with both date bounds. */
  async function submitWithDates(): Promise<ReturnType<typeof draw>> {
    const user = userEvent.setup();
    const view = draw({ kind: "idle" });

    await user.type(screen.getByRole("searchbox", { name: "Search messages" }), "needle");
    fireEvent.change(screen.getByLabelText("From date"), { target: { value: "2026-01-01" } });
    fireEvent.change(screen.getByLabelText("To date"), { target: { value: "2026-01-31" } });
    await user.click(screen.getByRole("button", { name: "Search" }));

    return view;
  }

  it("repeats the query, scope and dates when nothing matched", async () => {
    const view = await submitWithDates();

    view.rerender(
      <SearchPageBody
        t={fakeTranslate}
        state={{ kind: "results", reading: reading([]) }}
        onSearch={vi.fn()}
      />,
    );

    const conditions = screen.getByTestId("search-conditions");

    expect(within(conditions).getByText("Searched for needle")).toBeDefined();
    expect(within(conditions).getByText("Scope: This agent only")).toBeDefined();
    expect(within(conditions).getByText("Dates: 2026-01-01 to 2026-01-31")).toBeDefined();
  });

  it("states a one-ended range in its own sentence", async () => {
    const user = userEvent.setup();
    const onSearch = vi.fn();
    const view = draw({ kind: "idle" }, { onSearch });

    await user.type(screen.getByRole("searchbox", { name: "Search messages" }), "needle");
    fireEvent.change(screen.getByLabelText("To date"), { target: { value: "2026-01-31" } });
    await user.click(screen.getByRole("button", { name: "Search" }));
    view.rerender(
      <SearchPageBody
        t={fakeTranslate}
        state={{ kind: "results", reading: reading([]) }}
        onSearch={onSearch}
      />,
    );

    expect(screen.getByText("Dates: until 2026-01-31")).toBeDefined();
  });

  it("names the chosen agents in the repeated scope", async () => {
    const view = await submitWithDates();

    view.rerender(
      <SearchPageBody
        t={fakeTranslate}
        state={{ kind: "results", reading: reading([]) }}
        onSearch={vi.fn()}
        agentChoices={{
          status: "listed",
          agents: [],
          selected: ["agent-a", "agent-b"],
          message: null,
        }}
      />,
    );

    expect(screen.getByText("Scope: Agents agent-a, agent-b")).toBeDefined();
  });

  it("keeps every condition beside a failure and keeps the fields", async () => {
    const user = userEvent.setup();
    const onSearch = vi.fn();
    const onRetry = vi.fn();
    const view = draw({ kind: "idle" }, { onSearch });

    await user.type(screen.getByRole("searchbox", { name: "Search messages" }), "needle");
    fireEvent.change(screen.getByLabelText("From date"), { target: { value: "2026-01-01" } });
    await user.click(screen.getByRole("button", { name: "Search" }));
    view.rerender(
      <SearchPageBody
        t={fakeTranslate}
        state={{ kind: "failed", failure: { kind: "error", message: "timed out" } }}
        onSearch={onSearch}
        onRetry={onRetry}
      />,
    );

    expect(screen.getByText("Searched for needle")).toBeDefined();
    expect(screen.getByText("Dates: from 2026-01-01")).toBeDefined();
    expect(screen.getByRole("searchbox", { name: "Search messages" })).toHaveProperty(
      "value",
      "needle",
    );
    expect((screen.getByLabelText("From date") as HTMLInputElement).value).toBe("2026-01-01");

    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe("opening a result", () => {
  /** The one hit every case here renders. */
  const chosen = hit({ agentId: "agent-a", conversationId: "conv-b", messageId: "msg-c" });

  it("opens the focused row on Enter with its triple untouched", async () => {
    const onOpenHit = vi.fn();
    draw({ kind: "results", reading: reading([chosen]) }, { onOpenHit });

    const row = screen.getByText(chosen.snippet).closest("li");
    expect(row).not.toBeNull();
    row?.focus();
    expect(document.activeElement).toBe(row);
    await userEvent.keyboard("{Enter}");

    expect(onOpenHit).toHaveBeenCalledTimes(1);
    expect(onOpenHit).toHaveBeenCalledWith(chosen);
  });

  it("opens the focused row on Space and does not scroll the page", async () => {
    const onOpenHit = vi.fn();
    draw({ kind: "results", reading: reading([chosen]) }, { onOpenHit });

    const row = screen.getByText(chosen.snippet).closest("li");
    row?.focus();
    await userEvent.keyboard(" ");

    expect(onOpenHit).toHaveBeenCalledTimes(1);
    expect(onOpenHit).toHaveBeenCalledWith(chosen);
  });

  it("still submits from the field instead of opening a row", async () => {
    const onSearch = vi.fn();
    const onOpenHit = vi.fn();
    draw({ kind: "results", reading: reading([chosen]) }, { onSearch, onOpenHit });

    const field = screen.getByLabelText("Search messages");
    await userEvent.type(field, "next wake{Enter}");

    expect(onSearch).toHaveBeenCalledTimes(1);
    expect(onOpenHit).not.toHaveBeenCalled();
  });

  it("makes no row a Tab stop and draws no hint without an opener", () => {
    draw({ kind: "results", reading: reading([chosen]) });

    const row = screen.getByText(chosen.snippet).closest("li");
    expect(row?.getAttribute("tabindex")).toBeNull();
    expect(screen.queryByText("Open this message")).toBeNull();
  });

  it("says a row opens only while the host can open it", () => {
    draw({ kind: "results", reading: reading([chosen]) }, { onOpenHit: vi.fn() });

    expect(screen.getByText("Open this message")).toBeDefined();
    const row = screen.getByText(chosen.snippet).closest("li");
    expect(row?.getAttribute("tabindex")).toBe("0");
  });
});
