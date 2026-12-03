// @vitest-environment jsdom
/**
 * The top bar's agent switcher.
 *
 * The component is controlled, so each case is a literal snapshot: what the card
 * draws in every state, which row is pressed, and which sink a press reaches.
 * The switcher is deliberately only an agent control -- starting conversations
 * and the agent's history live on the rail's structure card -- so the cases also
 * pin that down: a ready panel holds the agent rows and nothing else.
 */

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import {
  WorkspaceAgentSwitcher,
  type AgentSwitcherCopy,
  type AgentSwitcherRow,
  type WorkspaceAgentSwitcherProps,
} from "../workspace-agent-header.js";
import type { AgentSelectionSnapshot } from "../workspace-agent-selection.js";

const COPY: AgentSwitcherCopy = {
  label: "Agents",
  selectLabel: "Select an agent",
  loading: "Reading agents",
  empty: "No agents yet",
  failure: "The agent list could not be read",
  retry: "Try again",
};

const A: AgentSwitcherRow = { id: "agent-a", name: "Agent A", description: "Writes recipes" };
const B: AgentSwitcherRow = { id: "agent-b", name: "Agent B" };

/** @param rows the agents to publish @param currentAgentId the chosen id @returns a ready snapshot */
function ready(
  rows: readonly AgentSwitcherRow[],
  currentAgentId: string | null,
): AgentSelectionSnapshot<AgentSwitcherRow> {
  return { state: { status: "ready", agents: rows }, currentAgentId };
}

/** Every prop a case does not care about, with the sinks spied. */
function props(overrides: Partial<WorkspaceAgentSwitcherProps> = {}): WorkspaceAgentSwitcherProps {
  return {
    snapshot: ready([A, B], "agent-a"),
    copy: COPY,
    onSelect: vi.fn(),
    onRetry: vi.fn(),
    ...overrides,
  };
}

/** @param overrides props to merge @returns the mounted switcher */
function mount(overrides: Partial<WorkspaceAgentSwitcherProps> = {}) {
  return render(<WorkspaceAgentSwitcher {...props(overrides)} />);
}

/** @returns the card button */
function card(): HTMLElement {
  return screen.getByTestId("workspace-agent-switcher-card");
}

describe("WorkspaceAgentSwitcher", () => {
  it("draws the loading state on the card and in the panel", async () => {
    const user = userEvent.setup();
    mount({ snapshot: { state: { status: "loading" }, currentAgentId: null } });

    expect(card().textContent).toContain(COPY.loading);
    expect(card().getAttribute("aria-busy")).toBe("true");
    expect(card().getAttribute("aria-expanded")).toBe("false");

    await user.click(card());

    const panel = screen.getByTestId("workspace-agent-switcher-panel");
    expect(panel.getAttribute("data-status")).toBe("loading");
    expect(within(panel).getByText(COPY.loading)).toBeTruthy();
    expect(within(panel).queryAllByRole("button")).toHaveLength(0);
  });

  it("draws the failed state with the engine's own detail and one retry entry", async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    mount({
      snapshot: {
        state: { status: "failed", failure: { detail: "engine unreachable", retryable: true } },
        currentAgentId: null,
      },
      onRetry,
    });

    expect(card().textContent).toContain(COPY.failure);

    await user.click(card());
    const panel = screen.getByTestId("workspace-agent-switcher-panel");
    expect(within(panel).getByText("engine unreachable")).toBeTruthy();

    await user.click(within(panel).getByRole("button", { name: COPY.retry }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("offers no retry when the failure said asking again cannot help", async () => {
    const user = userEvent.setup();
    mount({
      snapshot: {
        state: { status: "failed", failure: { detail: null, retryable: false } },
        currentAgentId: null,
      },
    });

    await user.click(card());
    const panel = screen.getByTestId("workspace-agent-switcher-panel");

    expect(within(panel).getByText(COPY.failure)).toBeTruthy();
    expect(within(panel).queryByRole("button", { name: COPY.retry })).toBeNull();
  });

  it("offers no retry entry when the host wired no retry sink", async () => {
    const user = userEvent.setup();
    render(
      <WorkspaceAgentSwitcher
        snapshot={{
          state: { status: "failed", failure: { detail: null, retryable: true } },
          currentAgentId: null,
        }}
        copy={COPY}
        onSelect={vi.fn()}
      />,
    );

    await user.click(card());
    const panel = screen.getByTestId("workspace-agent-switcher-panel");
    expect(within(panel).queryByRole("button")).toBeNull();
  });

  it("draws the empty state and no rows for an engine with no agents", async () => {
    const user = userEvent.setup();
    mount({ snapshot: { state: { status: "empty" }, currentAgentId: null } });

    expect(card().textContent).toContain(COPY.empty);

    await user.click(card());
    const panel = screen.getByTestId("workspace-agent-switcher-panel");
    expect(within(panel).getByText(COPY.empty)).toBeTruthy();
    expect(within(panel).queryByRole("listitem")).toBeNull();
  });

  it("shows the only agent on the card and as the one pressed row", async () => {
    const user = userEvent.setup();
    mount({ snapshot: ready([A], "agent-a") });

    expect(card().textContent).toContain("Agent A");
    expect(card().textContent).not.toContain("Writes recipes");

    await user.click(card());
    const panel = screen.getByTestId("workspace-agent-switcher-panel");
    const agent = within(panel).getByTestId("workspace-agent-switcher-agent-agent-a");
    expect(agent.getAttribute("aria-pressed")).toBe("true");
    expect(within(panel).getAllByRole("listitem")).toHaveLength(1);
  });

  it("keeps the switcher compact and explains what the dropdown selects", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    mount({ snapshot: ready([{ ...A, icon: <span>◎</span> }, B], "agent-a"), onSelect });

    expect(card().textContent).toContain("Agent A");
    expect(card().textContent).not.toContain("Writes recipes");
    expect(card().textContent).not.toContain("◎");
    expect(card().getAttribute("aria-label")).toContain(COPY.selectLabel);

    await user.click(card());
    const panel = screen.getByTestId("workspace-agent-switcher-panel");
    expect(within(panel).getByText(COPY.selectLabel)).toBeTruthy();
    expect(panel.textContent).not.toContain("Writes recipes");
    const second = within(panel).getByTestId("workspace-agent-switcher-agent-agent-b");
    expect(second.getAttribute("aria-pressed")).toBe("false");

    await user.click(second);

    // A switch names one agent and reaches exactly one sink: it opens nothing and
    // leaves every open tab, its params and its draft alone.
    expect(onSelect.mock.calls).toEqual([["agent-b"]]);
  });

  it("closes the panel and gives the keyboard focus back to the card after a selection", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    mount({ onSelect });

    await user.click(card());
    const panel = screen.getByTestId("workspace-agent-switcher-panel");
    const second = within(panel).getByTestId("workspace-agent-switcher-agent-agent-b");
    // A keyboard reader reaches the row and chooses it without touching the pointer.
    second.focus();
    await user.keyboard("{Enter}");

    expect(onSelect.mock.calls).toEqual([["agent-b"]]);
    expect(screen.queryByTestId("workspace-agent-switcher-panel")).toBeNull();
    expect(document.activeElement).toBe(card());
  });

  it("falls back to the id when the engine reported no name", () => {
    mount({ snapshot: ready([{ id: "agent-unnamed", name: null }], "agent-unnamed") });

    expect(card().textContent).toContain("agent-unnamed");
  });

  it("draws the selection prompt when no agent is chosen yet", () => {
    mount({ snapshot: ready([A, B], null) });

    expect(card().textContent).toContain(COPY.selectLabel);
    expect(card().textContent).not.toContain("Agent A");
  });

  it("closes on Escape and puts focus back on the card", async () => {
    const user = userEvent.setup();
    mount();

    await user.click(card());
    expect(screen.getByTestId("workspace-agent-switcher-panel")).toBeTruthy();

    await user.keyboard("{Escape}");

    expect(screen.queryByTestId("workspace-agent-switcher-panel")).toBeNull();
    expect(document.activeElement).toBe(card());
  });

  it("closes when a press lands outside the switcher", async () => {
    const user = userEvent.setup();
    mount();

    await user.click(card());
    await user.click(document.body);

    expect(screen.queryByTestId("workspace-agent-switcher-panel")).toBeNull();
  });
});
