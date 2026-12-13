// @vitest-environment jsdom
/**
 * The graph section's states, and the page drawing them.
 *
 * The section is a view of the folder listing the page already holds, so every
 * case here starts from one {@link MemoryListState} and asserts which sentence
 * the section draws. The four states the repository already uses for a reading
 * are covered (`loading`, `error`, `empty`, `unreadable`) plus the two a graph
 * adds (`no-links`, `ready`), and the distinctions that make the section honest:
 * an answer that never asked for links is not an answer with no links, and an
 * empty store is not an error.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { createMemoryTranslator } from "./copy.js";
import { memoryGraphStateOf } from "./graph-state.js";
import { MemoryGraphPanel } from "./graph-panel.js";
import {
  memoryGraphFixture,
  memoryGraphNodeFixture,
  memoryListFixture,
  memoryListWithGraphFixture,
} from "./test-fixtures.js";
import type { MemoryListState } from "./types.js";

const t = createMemoryTranslator();

/** @param state the list state @returns the listing it must be built from */
function listStateOf(overrides: Parameters<typeof memoryListFixture>[0]): MemoryListState {
  return { kind: "ready", reading: memoryListFixture(overrides) };
}

describe("memoryGraphStateOf", () => {
  it("draws nothing before the folder is read", () => {
    expect(memoryGraphStateOf({ kind: "idle" })).toEqual({ kind: "idle" });
  });

  it("reports the folder read in flight as loading, not as an empty graph", () => {
    expect(memoryGraphStateOf({ kind: "loading" })).toEqual({ kind: "loading" });
  });

  it("reports the folder read's failure as no graph, not as an empty one", () => {
    const failure = { kind: "engine" as const, message: "the engine refused" };

    expect(memoryGraphStateOf({ kind: "error", failure })).toEqual({ kind: "error" });
  });

  it("calls an answer that stated no links unreadable, never empty", () => {
    const state = memoryGraphStateOf(
      listStateOf({
        entries: [memoryGraphNodeFixture().path, "notes/plan.md"].map((path) => ({
          path,
          isSystem: false,
          description: null,
          sizeBytes: 1,
          kind: "markdown" as const,
        })),
        graph: { kind: "unreadable" },
      }),
    );

    expect(state).toEqual({ kind: "unreadable" });
  });

  it("says a store with no files has nothing to draw, whichever flag made it so", () => {
    for (const overrides of [
      { entries: [], total: 0, memfsEnabled: false, memfsInitialized: false },
      { entries: [], total: 0, memfsEnabled: true, memfsInitialized: false },
      { entries: [], total: 0, memfsEnabled: true, memfsInitialized: true },
    ]) {
      expect(memoryGraphStateOf(listStateOf(overrides))).toEqual({ kind: "empty" });
    }
  });

  it("draws files with no links between them as no-links", () => {
    const graph = memoryGraphFixture({ links: [] });
    const state = memoryGraphStateOf(listStateOf(memoryListWithGraphFixture(graph)));

    expect(state.kind).toBe("no-links");
  });

  it("draws the graph when the answer stated links", () => {
    const graph = memoryGraphFixture({
      links: [{ from: "notes/today.md", to: "notes/plan.md" }],
    });
    const state = memoryGraphStateOf(listStateOf(memoryListWithGraphFixture(graph)));

    expect(state.kind).toBe("ready");
  });
});

describe("the graph section", () => {
  /** @param state the section's state @returns the rendered section */
  function renderPanel(state: ReturnType<typeof memoryGraphStateOf>) {
    return render(<MemoryGraphPanel state={state} actions={undefined} agentId="agent-a" t={t} />);
  }

  it("draws the loading sentence while the folder read is in flight", () => {
    renderPanel({ kind: "loading" });

    expect(screen.getByTestId("memory-graph-loading").textContent).toBe(
      t("page.memory.graphLoading"),
    );
  });

  it("says the graph did not arrive when the read failed, and does not restate the reason", () => {
    renderPanel({ kind: "error" });

    expect(screen.getByTestId("memory-graph-error").textContent).toBe(t("page.memory.graphFailed"));
  });

  it("explains that there is nothing to draw, and offers no way to change the store", () => {
    renderPanel({ kind: "empty" });

    expect(screen.getByTestId("memory-graph-empty").textContent).toBe(t("page.memory.graphEmpty"));
    // Not a drawing with no links, and not a control: enabling the store is a
    // lifecycle verb with its own confirmation path.
    expect(screen.queryByTestId("memory-graph-no-links")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("draws the unreadable sentence when the answer stated no links", () => {
    renderPanel({ kind: "unreadable" });

    expect(screen.getByTestId("memory-graph-unreadable").textContent).toContain(
      t("page.memory.graphUnreadableTitle"),
    );
  });

  it("draws the no-links sentence above the nodes", () => {
    const graph = memoryGraphFixture({ links: [] });

    renderPanel({ kind: "no-links", graph });

    expect(screen.getByTestId("memory-graph-no-links").textContent).toBe(
      t("page.memory.graphNoLinks"),
    );
    expect(screen.getAllByTestId("memory-graph-node")).toHaveLength(2);
  });

  it("draws one link per stated pair and one node per file", () => {
    const graph = memoryGraphFixture({
      links: [
        { from: "notes/today.md", to: "notes/plan.md" },
        { from: "notes/plan.md", to: "notes/today.md" },
      ],
    });

    renderPanel({ kind: "ready", graph });

    const drawing = screen.getByTestId("memory-graph-drawing");
    expect(drawing.getAttribute("data-nodes")).toBe("2");
    expect(drawing.getAttribute("data-links")).toBe("2");
  });

  it("says a partial graph is partial, and names the refused path with the host's sentence", () => {
    const graph = memoryGraphFixture({
      partial: true,
      refused: [
        { path: "../outside.md", message: "A memory path must stay inside the memory root." },
      ],
    });

    renderPanel({ kind: "ready", graph });

    expect(screen.getByTestId("memory-graph-partial").textContent).toContain(
      t("page.memory.graphPartial"),
    );
    const refused = screen.getByTestId("memory-graph-refused");
    expect(refused.textContent).toContain("../outside.md");
    expect(refused.textContent).toContain("A memory path must stay inside the memory root.");
  });

  it("notes a reference that names no file, and never draws it as one", () => {
    const graph = memoryGraphFixture({
      partial: true,
      missing: [{ path: "gone.md", from: "notes/today.md" }],
    });

    renderPanel({ kind: "ready", graph });

    const missing = screen.getByTestId("memory-graph-missing");
    expect(missing.textContent).toContain("gone.md");
    expect(screen.getAllByTestId("memory-graph-node")).toHaveLength(2);
  });

  it("calls the page's own openFile when a node is activated", () => {
    const openFile = vi.fn();
    const graph = memoryGraphFixture({ links: [] });

    render(
      <MemoryGraphPanel
        state={{ kind: "ready", graph }}
        actions={{ openFile }}
        agentId="agent-a"
        t={t}
      />,
    );

    const node = screen
      .getAllByTestId("memory-graph-node")
      .find((element) => element.getAttribute("data-path") === "notes/today.md");

    expect(node).toBeDefined();
    node?.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(openFile).toHaveBeenCalledWith("notes/today.md");
  });

  it("names the agent whose memory the section draws", () => {
    renderPanel({ kind: "no-links", graph: memoryGraphFixture({ links: [] }) });

    const section = screen.getByTestId("memory-graph");

    expect(section.getAttribute("data-agent")).toBe("agent-a");
    expect(screen.getByTestId("memory-graph-agent").textContent).toContain("agent-a");
  });

  it("draws no section at all when the pane has no bound agent", () => {
    const { container } = render(
      <MemoryGraphPanel
        state={{ kind: "no-links", graph: memoryGraphFixture({ links: [] }) }}
        actions={undefined}
        agentId=""
        t={t}
      />,
    );

    // There is no agent this page could be showing, so there is no graph to
    // show and no heading claiming one.
    expect(container.innerHTML).toBe("");
  });

  it("draws a node as a static row when the page has no way to open a file", () => {
    const graph = memoryGraphFixture({ links: [] });

    renderPanel({ kind: "no-links", graph });

    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("highlights connected nodes and edges on hover", () => {
    const graph = memoryGraphFixture({
      nodes: [
        memoryGraphNodeFixture({ path: "notes/today.md", isSystem: true }),
        memoryGraphNodeFixture({ path: "notes/plan.md", isSystem: false }),
        memoryGraphNodeFixture({ path: "notes/other.md", isSystem: false }),
      ],
      links: [{ from: "notes/today.md", to: "notes/plan.md" }],
    });

    renderPanel({ kind: "ready", graph });

    const nodes = screen.getAllByTestId("memory-graph-node");
    const today = nodes.find((el) => el.getAttribute("data-path") === "notes/today.md")!;
    const plan = nodes.find((el) => el.getAttribute("data-path") === "notes/plan.md")!;
    const other = nodes.find((el) => el.getAttribute("data-path") === "notes/other.md")!;

    fireEvent.mouseEnter(today);

    expect(today.getAttribute("data-highlighted")).toBe("true");
    expect(plan.getAttribute("data-highlighted")).toBe("true");
    expect(other.getAttribute("data-dimmed")).toBe("true");

    const link = screen
      .getByTestId("memory-graph-drawing")
      .querySelector('.hz-memory__graph-link[data-from="notes/today.md"]');
    expect(link?.getAttribute("data-highlighted")).toBe("true");

    fireEvent.mouseLeave(today);
    expect(today.getAttribute("data-highlighted")).toBeNull();
    expect(other.getAttribute("data-dimmed")).toBeNull();
  });

  it("keeps fixed-size text in a scrollable canvas for large collections", () => {
    const nodes = Array.from({ length: 90 }, (_, i) =>
      memoryGraphNodeFixture({ path: `notes/项目开发中的测试记录文件-${i}.md` }),
    );
    renderPanel({ kind: "no-links", graph: memoryGraphFixture({ nodes }) });
    const drawing = screen.getByTestId("memory-graph-drawing");
    expect(drawing.parentElement?.classList.contains("hz-memory__graph-viewport")).toBe(true);
    expect(drawing.hasAttribute("viewBox")).toBe(false);
    expect(Number(drawing.getAttribute("height"))).toBeGreaterThan(1000);
    const last = screen.getAllByTestId("memory-graph-node").at(-1)!;
    expect(last.querySelector("text")?.textContent).toContain("…");
    expect(last.querySelector("title")?.textContent).toContain(nodes[89]!.path);
  });

  it("drags a node without triggering openFile on release", () => {
    const openFile = vi.fn();
    const graph = memoryGraphFixture({
      links: [{ from: "notes/today.md", to: "notes/plan.md" }],
    });

    render(
      <MemoryGraphPanel
        state={{ kind: "ready", graph }}
        actions={{ openFile }}
        agentId="agent-a"
        t={t}
      />,
    );

    const drawing = screen.getByTestId("memory-graph-drawing");
    const today = screen
      .getAllByTestId("memory-graph-node")
      .find((el) => el.getAttribute("data-path") === "notes/today.md")!;
    const circleBefore = today.querySelector("circle")!;
    const xBefore = Number(circleBefore.getAttribute("cx"));

    fireEvent.pointerDown(today, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(drawing, { clientX: 140, clientY: 120, pointerId: 1 });
    fireEvent.pointerUp(drawing, { clientX: 140, clientY: 120, pointerId: 1 });
    fireEvent.click(today);

    const xAfter = Number(today.querySelector("circle")?.getAttribute("cx"));
    expect(xAfter).not.toBe(xBefore);
    expect(openFile).not.toHaveBeenCalled();
  });
});
