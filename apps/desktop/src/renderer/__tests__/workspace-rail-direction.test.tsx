// @vitest-environment jsdom
/**
 * The rails' one side control: which way it points, what it is called, and where
 * it moves the card.
 *
 * Why this is its own file
 *   The control is the smallest surface in the rails and the one whose wording is
 *   easiest to leave stale: the button used to be named after the destination
 *   rail, so a card on the left still said "Move to left". The point of this case
 *   is that the glyph, the accessible name and the stored destination are one
 *   statement read from the side the card is on, and that pressing it moves the
 *   card that way.
 *
 * The real rails are mounted the way the window mounts them, around a stand-in
 * for the page area, with the layout held in local state so the moved card is
 * drawn on its new side and its control can be asked again.
 */

import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState, type ReactElement } from "react";
import { describe, expect, it } from "vitest";

import {
  STRUCTURE_CARD_ID,
  WORKSPACE_RAIL_LAYOUT_VERSION,
  type WorkspaceRailCard,
  type WorkspaceRailLayout,
} from "../workspace-rail-layout.js";
import {
  WorkspaceRail,
  createWorkspaceRailDragChannel,
  workspaceRailLabel,
  type WorkspaceRailContent,
  type WorkspaceRailLabels,
} from "../workspace-rails.js";

const LABELS: WorkspaceRailLabels = {
  region: "Workspace rails",
  leftRail: "Left rail",
  rightRail: "Right rail",
  hideRail: "Hide rail",
  showRail: "Show rail",
  emptyRail: "No cards",
  collapseCard: "Collapse",
  expandCard: "Expand",
  moveCardLeft: "Move to left",
  moveCardRight: "Move to right",
  hideCard: "Hide card",
  showCard: "Show card",
  openCardAsPage: "Open as page",
  hiddenCards: "Hidden cards",
};

const STRUCTURE = {
  title: "Agent sessions",
  header: <div>Agent head</div>,
  body: null,
};

const CONTENT: WorkspaceRailContent = {
  structure: STRUCTURE,
  infoCards: [{ id: "usage", title: "Usage", content: <div>Usage body</div> }],
};

/** @param left the left side @param right the right side @returns a valid layout */
function layout(left: WorkspaceRailCard[], right: WorkspaceRailCard[] = []): WorkspaceRailLayout {
  return { version: WORKSPACE_RAIL_LAYOUT_VERSION, left, right, extras: {} };
}

/** One card, with the fields the rails read. */
function card(id: string, kind: "structure" | "info"): WorkspaceRailCard {
  return { id, kind, collapsed: false, hidden: false, extras: {} };
}

/** The two real rails, with the layout held in state. */
function Harness(): ReactElement {
  const [current, setCurrent] = useState<WorkspaceRailLayout>(() =>
    layout([card(STRUCTURE_CARD_ID, "structure")], [card("usage", "info")]),
  );
  const [channel] = useState(createWorkspaceRailDragChannel);
  const shared = {
    layout: current,
    content: CONTENT,
    labels: LABELS,
    dragChannel: channel,
    onLayoutChange: (next: WorkspaceRailLayout) => setCurrent(next),
    onVisibilityChange: () => undefined,
    onCardToPage: () => undefined,
  };

  return (
    <div>
      <WorkspaceRail side="left" visible {...shared} />
      <div data-testid="workspace-rails-center" />
      <WorkspaceRail side="right" visible {...shared} />
    </div>
  );
}

/** @param side one rail @returns the card ids it draws, in document order */
function cardIds(side: "left" | "right"): string[] {
  return within(screen.getByTestId(`workspace-rails-rail-${side}`))
    .queryAllByRole("article")
    .map((element) => element.getAttribute("data-card-id") ?? "");
}

describe("the rails' side control", () => {
  it("points away from the rail it sits in, and its glyph, name and destination agree", () => {
    render(<Harness />);

    for (const side of ["left", "right"] as const) {
      const expected = side === "left" ? LABELS.moveCardRight : LABELS.moveCardLeft;
      const expectedGlyph = side === "left" ? "→" : "←";
      const expectedDestination = side === "left" ? "right" : "left";

      for (const element of within(
        screen.getByTestId(`workspace-rails-rail-${side}`),
      ).queryAllByRole("article")) {
        const title = within(element).getByRole("heading").textContent ?? "";
        const control = within(element).getByRole("button", {
          name: workspaceRailLabel(expected, title),
        });

        expect(control.textContent).toBe(expectedGlyph);
        expect(control.getAttribute("data-move-to")).toBe(expectedDestination);
        expect(control.getAttribute("title")).toBe(workspaceRailLabel(expected, title));
      }
    }
  });

  it("moves the card to the side its arrow points at, and the control follows the card", () => {
    render(<Harness />);

    // The right rail's Usage card carries the left-pointing control.
    const fromRight = within(screen.getByTestId("workspace-rails-rail-right")).getByTestId(
      "workspace-rails-move-usage",
    );

    expect(fromRight.textContent).toBe("←");
    expect(fromRight.getAttribute("data-move-to")).toBe("left");

    fireEvent.click(fromRight);

    expect(cardIds("left")).toEqual([STRUCTURE_CARD_ID, "usage"]);
    expect(cardIds("right")).toEqual([]);

    // The moved card's control is now the right-pointing one: it reads the side
    // the card is on, so the same button never keeps the old direction.
    const moved = within(screen.getByTestId("workspace-rails-rail-left")).getByTestId(
      "workspace-rails-move-usage",
    );

    expect(moved.textContent).toBe("→");
    expect(moved.getAttribute("data-move-to")).toBe("right");
    expect(moved.getAttribute("aria-label")).toBe(
      workspaceRailLabel(LABELS.moveCardRight, "Usage"),
    );
  });
});
