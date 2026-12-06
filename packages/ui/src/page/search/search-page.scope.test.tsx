/**
 * The search body's restricted-set control and coverage notes.
 *
 * These are the two parts of the body a reader reaches only when a host can widen
 * a search to a chosen set of agents. The cases pin the three claims that make
 * the control safe to draw:
 *
 * - it lists exactly the agents the host handed it, and no control at all when
 *   the host supplied none;
 * - pressing apply hands the host the reader's whole selection -- it is a
 *   request, not a scope change: toggling or applying alone never moves the
 *   scope sentence, because only the host's confirmed answer can;
 * - a reading produced by several agents states which answered and which did
 *   not, so a partial answer is never drawn as a complete one.
 */

// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { SearchPageAgentChoices, SearchPageBodyProps, SearchPageReading } from "./types.js";
import { SearchPageBody } from "./search-page.js";
import { fakeTranslate, hit } from "./test-fixtures.js";
import type { SearchPageState } from "./types.js";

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

/** One listing of two host-verified agents. */
function choices(overrides: Partial<SearchPageAgentChoices> = {}): SearchPageAgentChoices {
  return {
    status: "listed",
    agents: [
      { id: "agent-a", name: "Alpha" },
      { id: "agent-b", name: "Beta" },
    ],
    selected: [],
    message: null,
    ...overrides,
  };
}

/** A reading with the given hits and no losses. */
function reading(hits: SearchPageReading["hits"]): SearchPageReading {
  return { hits, hidden: 0, unattributed: 0 };
}

describe("the restricted-set control", () => {
  it("draws nothing when the host supplied no choices", () => {
    draw({ kind: "idle" });

    expect(screen.queryByRole("region", { name: "Scope" })).toBeNull();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    // The existing sentence is untouched: no host, no widening story.
    expect(screen.getByText("This agent only")).toBeDefined();
  });

  it("lists exactly the agents the host handed it", () => {
    draw({ kind: "idle" }, { agentChoices: choices(), onLoadAgents: vi.fn() });

    const boxes = screen.getAllByRole("checkbox");

    expect(boxes).toHaveLength(2);
    expect(screen.getByRole("checkbox", { name: "Alpha agent-a" })).toBeDefined();
    expect(screen.getByRole("checkbox", { name: "Beta agent-b" })).toBeDefined();
    expect(screen.queryByText("agent-c")).toBeNull();
  });

  it("says nothing about a scope it has not been told, and asks on demand", async () => {
    const user = userEvent.setup();
    const onLoadAgents = vi.fn();

    draw({ kind: "idle" }, { agentChoices: choices({ status: "idle" }), onLoadAgents });

    expect(screen.getByText("This agent only")).toBeDefined();

    await user.click(screen.getByRole("button", { name: "Choose agents" }));

    expect(onLoadAgents).toHaveBeenCalledTimes(1);
  });

  it("draws the host's sentence while the list is unavailable", () => {
    draw(
      { kind: "idle" },
      { agentChoices: choices({ status: "unavailable", agents: [], message: "the home moved" }) },
    );

    expect(screen.getByText("the home moved")).toBeDefined();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  });

  it("hands the host every selected agent only when applied", async () => {
    const user = userEvent.setup();
    const onChooseAgents = vi.fn();

    draw({ kind: "idle" }, { agentChoices: choices(), onChooseAgents });

    await user.click(screen.getByRole("checkbox", { name: "Alpha agent-a" }));
    await user.click(screen.getByRole("checkbox", { name: "Beta agent-b" }));

    // Toggling is a draft: the host hears nothing until the reader applies it.
    expect(onChooseAgents).not.toHaveBeenCalled();
    expect(screen.getByText("This agent only")).toBeDefined();

    await user.click(screen.getByRole("button", { name: "Apply set" }));

    expect(onChooseAgents).toHaveBeenCalledTimes(1);
    expect(onChooseAgents).toHaveBeenCalledWith(["agent-a", "agent-b"]);
  });

  it("cannot apply an empty selection", () => {
    draw({ kind: "idle" }, { agentChoices: choices(), onChooseAgents: vi.fn() });

    expect(screen.getByRole("button", { name: "Apply set" }).hasAttribute("disabled")).toBe(true);
  });

  it("offers every listed agent in one press, and asks for exactly that list", async () => {
    const user = userEvent.setup();
    const onChooseAgents = vi.fn();

    draw({ kind: "idle" }, { agentChoices: choices(), onChooseAgents });

    await user.click(screen.getByRole("button", { name: "Every agent in this list" }));

    // One request naming the listed ids, in the host's own order: the same
    // per-agent set request the checkboxes send, not a different wire form.
    expect(onChooseAgents).toHaveBeenCalledTimes(1);
    expect(onChooseAgents).toHaveBeenCalledWith(["agent-a", "agent-b"]);
    // The page asked; it did not apply: the scope sentence still states the old
    // scope until the host answers that the reader confirmed the new one.
    expect(screen.getByText("This agent only")).toBeDefined();
  });

  it("sends the whole listing even when it is longer than a screenful", async () => {
    const user = userEvent.setup();
    const onChooseAgents = vi.fn();
    const many = Array.from({ length: 70 }, (_unused, index) => ({
      id: `agent-${String(index)}`,
      name: `Agent ${String(index)}`,
    }));

    draw({ kind: "idle" }, { agentChoices: choices({ agents: many }), onChooseAgents });

    await user.click(screen.getByRole("button", { name: "Every agent in this list" }));

    expect(onChooseAgents).toHaveBeenCalledWith(many.map((agent) => agent.id));
  });

  it("cannot ask for the whole of an empty listing", () => {
    draw({ kind: "idle" }, { agentChoices: choices({ agents: [] }), onChooseAgents: vi.fn() });

    expect(
      screen.getByRole("button", { name: "Every agent in this list" }).hasAttribute("disabled"),
    ).toBe(true);
  });

  it("names the applied set in the scope sentence", () => {
    draw({ kind: "idle" }, { agentChoices: choices({ selected: ["agent-a", "agent-b"] }) });

    expect(screen.getByText("Agents agent-a, agent-b")).toBeDefined();
    expect(screen.queryByText("This agent only")).toBeNull();
  });

  it("keeps the scope sentence after a cancelled apply, because only a host answer moves it", async () => {
    const user = userEvent.setup();
    const onChooseAgents = vi.fn();

    draw({ kind: "idle" }, { agentChoices: choices(), onChooseAgents });

    await user.click(screen.getByRole("checkbox", { name: "Alpha agent-a" }));
    await user.click(screen.getByRole("button", { name: "Apply set" }));

    // The host declined: it posts no wider `selected`, so the page still says the
    // previous scope. A cancel changes nothing.
    expect(onChooseAgents).toHaveBeenCalledWith(["agent-a"]);
    expect(screen.getByText("This agent only")).toBeDefined();
    expect(screen.queryByText("Agents agent-a")).toBeNull();
  });
});

describe("the coverage a partial reading states", () => {
  it("names the agents that answered and those that did not", () => {
    draw({
      kind: "results",
      reading: {
        ...reading([hit({ agentId: "agent-a", messageId: "message-1" })]),
        coverage: {
          requested: ["agent-a", "agent-b"],
          answered: ["agent-a"],
          failed: [{ agentId: "agent-b", message: "the engine refused this search" }],
        },
      },
    });

    expect(screen.getByText("Answered by agent-a")).toBeDefined();
    expect(
      screen.getByText("Agent agent-b was not searched: the engine refused this search"),
    ).toBeDefined();
    // The rows that did answer are still drawn: a partial answer is not a failure.
    expect(screen.getByText("a matching passage")).toBeDefined();
  });

  it("draws no coverage line for a single-agent reading", () => {
    draw({ kind: "results", reading: reading([hit()]) });

    expect(screen.queryByTestId("search-coverage")).toBeNull();
  });

  it("states each confirmed agent's own outcome, including the ones not searched", () => {
    draw({
      kind: "results",
      reading: {
        ...reading([
          hit({ agentId: "agent-a", messageId: "message-1" }),
          hit({ agentId: "agent-a", messageId: "message-2" }),
        ]),
        coverage: {
          requested: ["agent-a", "agent-b", "agent-c"],
          answered: ["agent-a", "agent-b"],
          failed: [{ agentId: "agent-c", message: "the engine refused this search" }],
        },
      },
    });

    // One row per agent the confirmed list named, each in its own state: an
    // agent that matched, an agent that answered without a match, and an agent
    // that was never searched. The last one never reads as "no matches".
    expect(screen.getByText("agent-a: 2 matching messages")).toBeDefined();
    expect(screen.getByText("agent-b: searched, no matching messages")).toBeDefined();
    expect(
      screen.getByText("Agent agent-c was not searched: the engine refused this search"),
    ).toBeDefined();
    // And the note says which list the coverage is about, so an agent created
    // after the scope was applied is not implied.
    expect(
      screen.getByText("Coverage of the 3 agents confirmed when the scope was applied"),
    ).toBeDefined();
    // The rows that did answer are still drawn: a partial answer is not a failure.
    expect(screen.getAllByText("a matching passage")).toHaveLength(2);
  });

  it("says a not-searched agent's reason is unreported rather than inventing one", () => {
    draw({
      kind: "results",
      reading: {
        ...reading([hit({ agentId: "agent-a" })]),
        coverage: {
          requested: ["agent-a", "agent-d"],
          answered: ["agent-a"],
          failed: [],
        },
      },
    });

    expect(
      screen.getByText("Agent agent-d was not searched: no reason was reported"),
    ).toBeDefined();
  });

  it("explains an empty result from a chosen set in its own words", () => {
    draw(
      {
        kind: "results",
        reading: {
          ...reading([]),
          coverage: {
            requested: ["agent-a", "agent-b"],
            answered: ["agent-a", "agent-b"],
            failed: [],
          },
        },
      },
      { agentChoices: choices({ selected: ["agent-a", "agent-b"] }) },
    );

    expect(screen.getByText("Agents agent-a, agent-b")).toBeDefined();
    expect(screen.getByText("No matches")).toBeDefined();
    expect(screen.getByText("No message those agents wrote contains that word")).toBeDefined();
    // Both agents were searched and neither matched; that is stated per agent,
    // not summarised as a single answer.
    expect(screen.getAllByText(/searched, no matching messages/)).toHaveLength(2);
  });
});
