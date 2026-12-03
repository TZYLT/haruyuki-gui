// @vitest-environment jsdom
/**
 * The rail card's heading, its controls and the collapse strip.
 *
 * The card title is a heading and the drag handle is a button, so the heading
 * wraps the button rather than sitting inside it -- a button's content model is
 * phrasing content and a heading inside one is invalid markup. These cases pin
 * that shape and the keyboard route to the controls the card already has, so the
 * restructure cannot cost a reader the collapse, side, hide or open actions.
 *
 * They also pin the strip's position: it stays beside the rail on the side facing
 * the centre, so collapsing a rail leaves the way back between the rail and the
 * page area rather than at the window's outer edge, and the strip keeps the 24px
 * band a drop paints there.
 */

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { WORKSPACE_RAIL_DROP_PREVIEW_HEIGHT } from "../workspace-rail-drop.js";
import { defaultWorkspaceRailLayout, type WorkspaceRailLayout } from "../workspace-rail-layout.js";
import {
  WorkspaceRail,
  createWorkspaceRailDragChannel,
  workspaceRailLabel,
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
  body: <div>Conversation list</div>,
};

const INFO = [{ id: "usage", title: "Usage", content: <div>Usage body</div> }];

/**
 * The stubbed workspace rectangle the drop side is measured against.
 *
 * @param element the element to give a box
 * @param box its reported box
 */
function stubBox(
  element: Element,
  box: { left: number; top: number; width: number; height: number },
): void {
  element.getBoundingClientRect = () =>
    ({
      left: box.left,
      top: box.top,
      width: box.width,
      height: box.height,
      right: box.left + box.width,
      bottom: box.top + box.height,
      x: box.left,
      y: box.top,
      toJSON: () => ({}),
    }) as DOMRect;
}

/**
 * Give the two slots the positions of a 1000px workspace.
 */
function stubWorkspace(): void {
  stubBox(screen.getByTestId("workspace-rails-slot-left"), {
    left: 0,
    top: 0,
    width: 256,
    height: 600,
  });
  stubBox(screen.getByTestId("workspace-rails-slot-right"), {
    left: 744,
    top: 0,
    width: 256,
    height: 600,
  });
}

/**
 * Dispatch one pointer-positioned drag event the way a browser would.
 *
 * @param type the drag event to dispatch
 * @param x the pointer's viewport x
 * @param y the pointer's viewport y
 */
function dispatchDrag(type: "dragover" | "drop", x: number, y: number): void {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clientX", { value: x });
  Object.defineProperty(event, "clientY", { value: y });

  act(() => {
    (screen.queryByTestId("workspace-rails-center") ?? document.body).dispatchEvent(event);
  });
}

/** @param id the card whose title handle to press */
function beginDrag(id: string): void {
  fireEvent.dragStart(screen.getByTestId(`workspace-rails-grip-${id}`));
}

interface HarnessProps {
  readonly initialLayout?: WorkspaceRailLayout;
  readonly initialVisible?: { readonly left: boolean; readonly right: boolean };
  readonly onLayout?: (next: WorkspaceRailLayout) => void;
}

/**
 * The two real rails, mounted the way the window mounts them: the frame places
 * each side itself, and the window hands both mounts the one drag channel.
 *
 * @param props the initial state and the layout callback
 * @returns the two rails around a stand-in for the page area
 */
function Harness(props: HarnessProps): ReactElement {
  const [current, setCurrent] = useState<WorkspaceRailLayout>(
    () => props.initialLayout ?? defaultWorkspaceRailLayout(["usage"]),
  );
  const [visible, setVisible] = useState(props.initialVisible ?? { left: true, right: true });
  const [channel] = useState(createWorkspaceRailDragChannel);
  const shared = {
    layout: current,
    content: { structure: STRUCTURE, infoCards: INFO },
    labels: LABELS,
    width: 240,
    dragChannel: channel,
    onLayoutChange: (next: WorkspaceRailLayout) => {
      props.onLayout?.(next);
      setCurrent(next);
    },
    onVisibilityChange: (side: "left" | "right", next: boolean) => {
      setVisible((previous) =>
        side === "left" ? { ...previous, left: next } : { ...previous, right: next },
      );
    },
    onCardToPage: () => undefined,
  };

  return (
    <div>
      <WorkspaceRail side="left" visible={visible.left} {...shared} />
      <div data-testid="workspace-rails-center" />
      <WorkspaceRail side="right" visible={visible.right} {...shared} />
    </div>
  );
}

/** @param id the info card id @returns that card's element */
function card(id: string): HTMLElement {
  return screen.getByTestId(`workspace-rails-card-${id}`);
}

/** @param id the info card id @returns its title handle */
function grip(id: string): HTMLElement {
  return within(card(id)).getByTestId(`workspace-rails-grip-${id}`);
}

describe("rail card structure", () => {
  it("wraps the drag handle in the heading instead of nesting a heading in a button", () => {
    render(<Harness />);

    for (const heading of screen.getAllByRole("heading")) {
      expect(heading.closest("button")).toBeNull();
    }

    const usage = card("usage");
    const title = within(usage).getByRole("heading");
    expect(title.textContent).toBe("Usage");
    expect(within(title).getByTestId("workspace-rails-grip-usage")).toBeTruthy();
    expect(grip("usage").getAttribute("aria-keyshortcuts")).toContain("Alt+ArrowDown");
  });
});

describe("rail card keyboard route", () => {
  it("tabs from the title handle through every control the card already has", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    grip("usage").focus();

    const expected = [
      workspaceRailLabel(LABELS.collapseCard, "Usage"),
      workspaceRailLabel(LABELS.moveCardRight, "Usage"),
      workspaceRailLabel(LABELS.hideCard, "Usage"),
      workspaceRailLabel(LABELS.openCardAsPage, "Usage"),
    ];

    for (const name of expected) {
      await user.tab();
      expect(document.activeElement).toBe(within(card("usage")).getByRole("button", { name }));
    }
  });

  it("collapses, moves and hides from the keyboard", async () => {
    const user = userEvent.setup();
    const onLayout = vi.fn();
    render(<Harness onLayout={onLayout} />);

    within(card("usage"))
      .getByRole("button", { name: workspaceRailLabel(LABELS.collapseCard, "Usage") })
      .focus();
    await user.keyboard("{Enter}");
    expect(card("usage").getAttribute("data-collapsed")).toBe("true");

    within(card("usage"))
      .getByRole("button", { name: workspaceRailLabel(LABELS.moveCardRight, "Usage") })
      .focus();
    await user.keyboard("{Enter}");
    expect(
      within(screen.getByTestId("workspace-rails-rail-right")).getByTestId(
        "workspace-rails-card-usage",
      ),
    ).toBeTruthy();

    within(card("usage"))
      .getByRole("button", { name: workspaceRailLabel(LABELS.hideCard, "Usage") })
      .focus();
    await user.keyboard("{Enter}");
    expect(screen.queryByTestId("workspace-rails-card-usage")).toBeNull();
    expect(screen.getByTestId("workspace-rails-hidden-right")).toBeTruthy();
    expect(onLayout).toHaveBeenCalled();
  });
});

describe("collapse strip placement", () => {
  it("keeps each strip between its rail and the centre", () => {
    render(<Harness />);

    const leftSlot = screen.getByTestId("workspace-rails-slot-left");
    const leftRail = within(leftSlot).getByTestId("workspace-rails-rail-left");
    const leftStrip = within(leftSlot).getByTestId("workspace-rails-handle-left");
    // The left rail sits at the window's left edge; the strip following it in
    // document order puts the strip on the centre side.
    expect(
      leftRail.compareDocumentPosition(leftStrip) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    const rightSlot = screen.getByTestId("workspace-rails-slot-right");
    const rightRail = within(rightSlot).getByTestId("workspace-rails-rail-right");
    const rightStrip = within(rightSlot).getByTestId("workspace-rails-handle-right");
    // The right rail sits at the window's right edge; the strip preceding it is
    // the centre side, not the outer edge.
    expect(
      rightStrip.compareDocumentPosition(rightRail) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      rightRail.compareDocumentPosition(rightStrip) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeFalsy();
  });

  it("still paints the 24px band on a hidden strip", () => {
    render(<Harness initialVisible={{ left: true, right: false }} />);
    stubWorkspace();

    expect(screen.getByTestId("workspace-rails-handle-right")).toBeTruthy();

    beginDrag("usage");
    dispatchDrag("dragover", 900, 300);

    const preview = screen.getByTestId("workspace-rails-preview-right");
    expect(preview.getAttribute("data-drop-height")).toBe(
      String(WORKSPACE_RAIL_DROP_PREVIEW_HEIGHT),
    );
    expect(WORKSPACE_RAIL_DROP_PREVIEW_HEIGHT).toBe(24);
  });
});
