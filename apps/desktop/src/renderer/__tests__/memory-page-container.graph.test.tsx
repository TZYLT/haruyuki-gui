// @vitest-environment jsdom
/**
 * The desktop memory container's graph section.
 *
 * The graph is a second view of the folder listing the container already holds,
 * so these cases drive the same fake transport and the same real page body as
 * the container's own suite; what they pin is that the read asks for the
 * entries' links, that the graph the route shaped is drawn with the agent it
 * belongs to, that a graph stating no links is not drawn as a graph with none,
 * and that the section sits above the folder so a reader who opened the page for
 * the graph is already looking at it.
 */

import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  answer,
  draw,
  entryOf,
  fakeTransport,
  graphOf,
  listOf,
} from "./memory-page-container-harness.js";

describe("the memory container's graph", () => {
  it("asks the list for the entries' links, so the graph is not read as empty", async () => {
    const wire = fakeTransport({
      list: async () =>
        answer("list", listOf([entryOf("notes/today.md")], { graph: graphOf(["notes/today.md"]) })),
    });

    draw(wire.transport);

    await screen.findByTestId("memory-list");

    // Without this flag the engine omits `references` entirely, and the page
    // would have to draw "unreadable" for every store it ever opens.
    expect(wire.list).toHaveBeenCalledWith({ include_references: true });
  });

  it("draws the graph the route shaped, with its links, and names this pane's agent", async () => {
    const wire = fakeTransport({
      list: async () =>
        answer(
          "list",
          listOf([entryOf("notes/today.md"), entryOf("notes/plan.md")], {
            graph: graphOf(
              ["notes/today.md", "notes/plan.md"],
              [["notes/today.md", "notes/plan.md"]],
            ),
          }),
        ),
    });

    draw(wire.transport);

    await screen.findByTestId("memory-graph");

    expect(screen.getByTestId("memory-graph").getAttribute("data-agent")).toBe("agent-a");
    const drawing = screen.getByTestId("memory-graph-drawing");
    expect(drawing.getAttribute("data-nodes")).toBe("2");
    expect(drawing.getAttribute("data-links")).toBe("1");
  });

  it("says the graph could not be read when the answer states no links", async () => {
    const wire = fakeTransport({
      list: async () => answer("list", listOf([entryOf("notes/today.md")])),
    });

    draw(wire.transport);

    await screen.findByTestId("memory-graph-unreadable");
    expect(screen.queryByTestId("memory-graph-no-links")).toBeNull();
  });

  it("says files link to nothing when the answer stated empty links", async () => {
    const wire = fakeTransport({
      list: async () =>
        answer("list", listOf([entryOf("notes/today.md")], { graph: graphOf(["notes/today.md"]) })),
    });

    draw(wire.transport);

    await screen.findByTestId("memory-graph-no-links");
    expect(screen.queryByTestId("memory-graph-unreadable")).toBeNull();
  });

  it("draws the graph above the folder, so the command lands on it", async () => {
    const wire = fakeTransport({
      list: async () =>
        answer("list", listOf([entryOf("notes/today.md")], { graph: graphOf(["notes/today.md"]) })),
    });

    draw(wire.transport);

    const graph = await screen.findByTestId("memory-graph");
    const layout = screen.getByTestId("memory-layout");

    // The graph precedes the folder in document order: a reader who opened the
    // page for the graph sees it without scrolling past a full-height column.
    expect(graph.compareDocumentPosition(layout) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
