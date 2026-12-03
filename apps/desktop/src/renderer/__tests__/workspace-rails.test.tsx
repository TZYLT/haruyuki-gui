// @vitest-environment jsdom
/**
 * The workspace rails: the two-card drag model, the keyboard equivalents, and
 * the layout they persist.
 *
 * The component cases mount the two real rails the way the window does, around a
 * stand-in for the page area, and drive them the way a reader would -- a press
 * on a card's title, a drop where the pointer would be, a key on a focused
 * control -- so what is asserted is what the shell would draw and what it would
 * be asked to save. Pointer geometry is stubbed per element because jsdom
 * reports every box as zero; the drop decision itself is also exercised as a
 * pure function, so the two halves of the rule are checked independently.
 *
 * The model cases cover the file-facing half: the split-side JSON, its read-only
 * rules for values another build wrote, and the unknown data a downgrade must not
 * lose.
 */

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import {
  STRUCTURE_CARD_ID,
  WORKSPACE_RAIL_EXTRAS_KEY,
  WORKSPACE_RAIL_LAYOUT_VERSION,
  defaultWorkspaceRailLayout,
  readWorkspaceRailLayout,
  resetWorkspaceRailLayout,
  serializeWorkspaceRailLayout,
  writeWorkspaceRailLayout,
  type WorkspaceRailCard,
  type WorkspaceRailLayout,
} from "../workspace-rail-layout.js";
import { WORKSPACE_RAIL_DROP_PREVIEW_HEIGHT } from "../workspace-rail-drop.js";
import {
  WORKSPACE_RAIL_MAX_WIDTH,
  WORKSPACE_RAIL_MIN_WIDTH,
  WorkspaceRail,
  clampWorkspaceRailWidth,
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
  body: (
    <ul>
      <li>Conversation A</li>
    </ul>
  ),
};

const INFO = [
  { id: "usage", title: "Usage", content: <div>Usage body</div> },
  { id: "facts", title: "Facts", content: <div>Facts body</div> },
];

const CONTENT: WorkspaceRailContent = { structure: STRUCTURE, infoCards: INFO };

/** The stub workspace: two rail slots either end of a thousand-pixel span. */
const WORKSPACE = {
  leftSlot: { left: 0, top: 0, width: 256, height: 600 },
  rightSlot: { left: 744, top: 0, width: 256, height: 600 },
  centerX: 500,
  centerY: 300,
};

/** One card's stubbed box in the left rail, in document order. */
const LEFT_CARD_TOPS = { [STRUCTURE_CARD_ID]: 20, usage: 140, facts: 260 } as const;
const RIGHT_CARD_TOPS = { [STRUCTURE_CARD_ID]: 20, usage: 20, facts: 140 } as const;

interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** @param overrides fields to change @returns the structure card */
function structure(overrides: Partial<WorkspaceRailCard> = {}): WorkspaceRailCard {
  return {
    id: STRUCTURE_CARD_ID,
    kind: "structure",
    collapsed: false,
    hidden: false,
    extras: {},
    ...overrides,
  };
}

/** @param id the info card id @param overrides fields to change @returns that info card */
function info(id: string, overrides: Partial<WorkspaceRailCard> = {}): WorkspaceRailCard {
  return { id, kind: "info", collapsed: false, hidden: false, extras: {}, ...overrides };
}

/** @param left the left side @param right the right side @returns a valid layout */
function layout(left: WorkspaceRailCard[], right: WorkspaceRailCard[] = []): WorkspaceRailLayout {
  return { version: WORKSPACE_RAIL_LAYOUT_VERSION, left, right, extras: {} };
}

/** @param calls the layout callback's recorded calls @returns the last layout it was handed */
function lastLayout(calls: readonly unknown[][]): WorkspaceRailLayout {
  const call = calls[calls.length - 1];
  if (call === undefined) throw new Error("no layout change was reported");

  return call[0] as WorkspaceRailLayout;
}

/** @param element the element to give a box @param box the box to report */
function stubBox(element: Element, box: Box): void {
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
 * Give the mounted rails and their cards real boxes.
 *
 * The slots are the workspace rectangle the side decision measures against; the
 * cards give the insertion rule its midlines.
 */
function stubGeometry(): void {
  stubBox(screen.getByTestId("workspace-rails-slot-left"), WORKSPACE.leftSlot);
  stubBox(screen.getByTestId("workspace-rails-slot-right"), WORKSPACE.rightSlot);

  for (const side of ["left", "right"] as const) {
    const id = `workspace-rails-rail-${side}`;
    const rail = screen.getByTestId(id);
    const cards = within(rail).queryAllByRole("article");
    const tops = side === "left" ? LEFT_CARD_TOPS : RIGHT_CARD_TOPS;
    cards.forEach((card, position) => {
      const cardId = card.getAttribute("data-card-id") ?? "";
      const top =
        (tops as Record<string, number | undefined>)[cardId] ??
        (side === "left" ? 20 : 20) + position * 120;
      stubBox(card, { left: side === "left" ? 8 : 752, top, width: 240, height: 100 });
    });
  }
}

/**
 * Dispatch one pointer-positioned drag event the way a browser would.
 *
 * `fireEvent` cannot carry `clientX`/`clientY` on jsdom's event shim, and the
 * production handlers read them from the native event, so the test constructs
 * the event itself and puts the coordinates on it.
 *
 * @param type the drag event to dispatch
 * @param x the pointer's viewport x
 * @param y the pointer's viewport y
 */
function dispatchDrag(type: "dragover" | "drop", x: number, y: number): void {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clientX", { value: x });
  Object.defineProperty(event, "clientY", { value: y });

  const target = screen.queryByTestId("workspace-rails-center") ?? document.body;

  act(() => {
    target.dispatchEvent(event);
  });
}

/** @param cardId the card whose title handle to press @returns nothing */
function beginDrag(cardId: string): void {
  fireEvent.dragStart(screen.getByTestId(`workspace-rails-grip-${cardId}`));
}

/** @returns the card ids in one rail, in document order */
function cardIds(side: "left" | "right"): string[] {
  return within(screen.getByTestId(`workspace-rails-rail-${side}`))
    .queryAllByRole("article")
    .map((card) => card.getAttribute("data-card-id") ?? "");
}

interface HarnessProps {
  readonly initialLayout?: WorkspaceRailLayout;
  readonly initialVisible?: { readonly left: boolean; readonly right: boolean };
  readonly width?: number;
  readonly onLayout?: (next: WorkspaceRailLayout) => void;
  readonly onVisibility?: (side: "left" | "right", visible: boolean) => void;
  readonly onPage?: (cardId: string) => void;
}

/**
 * The two real rails, mounted the way the window mounts them: the frame places
 * each side itself, and the window hands both mounts the one drag channel.
 * The callbacks are spied on first so a case can assert both the rendered
 * result and what the shell would have been asked to store.
 *
 * @param props the initial state and the spied callbacks
 * @returns the two rails around a stand-in for the page area
 */
function Harness(props: HarnessProps): ReactElement {
  const [current, setCurrent] = useState<WorkspaceRailLayout>(
    () => props.initialLayout ?? defaultWorkspaceRailLayout(["usage", "facts"]),
  );
  const [visible, setVisible] = useState(props.initialVisible ?? { left: true, right: true });
  const [channel] = useState(createWorkspaceRailDragChannel);
  const shared = {
    layout: current,
    content: CONTENT,
    labels: LABELS,
    dragChannel: channel,
    onLayoutChange: (next: WorkspaceRailLayout) => {
      props.onLayout?.(next);
      setCurrent(next);
    },
    onVisibilityChange: (side: "left" | "right", next: boolean) => {
      props.onVisibility?.(side, next);
      setVisible((previous) =>
        side === "left" ? { ...previous, left: next } : { ...previous, right: next },
      );
    },
    onCardToPage: (cardId: string) => props.onPage?.(cardId),
    ...(props.width === undefined ? {} : { width: props.width }),
  };
  return (
    <div>
      <WorkspaceRail side="left" visible={visible.left} {...shared} />
      <div data-testid="workspace-rails-center" />
      <WorkspaceRail side="right" visible={visible.right} {...shared} />
    </div>
  );
}

describe("workspace rails", () => {
  it("renders the left rail's cards in model order and collapses one in place", () => {
    const onLayout = vi.fn();
    render(<Harness onLayout={onLayout} />);

    expect(cardIds("left")).toEqual([STRUCTURE_CARD_ID, "usage", "facts"]);

    const usage = screen.getByTestId("workspace-rails-card-usage");
    expect(within(usage).getByText("Usage body")).toBeTruthy();

    const collapse = within(usage).getByRole("button", {
      name: workspaceRailLabel(LABELS.collapseCard, "Usage"),
    });
    expect(collapse.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(collapse);

    const collapsed = screen.getByTestId("workspace-rails-card-usage");
    const expand = within(collapsed).getByRole("button", {
      name: workspaceRailLabel(LABELS.expandCard, "Usage"),
    });
    expect(collapsed.getAttribute("data-collapsed")).toBe("true");
    expect(expand.getAttribute("aria-expanded")).toBe("false");
    expect(within(collapsed).queryByText("Usage body")).toBeNull();
    expect(screen.getByText("Facts body")).toBeTruthy();
    expect(lastLayout(onLayout.mock.calls).left[1]?.collapsed).toBe(true);
  });

  it("carries one symmetric side control per card and none of the old move entries", () => {
    render(<Harness />);

    for (const side of ["left", "right"] as const) {
      const destination = side === "left" ? LABELS.moveCardRight : LABELS.moveCardLeft;
      const cards = within(screen.getByTestId(`workspace-rails-rail-${side}`)).queryAllByRole(
        "article",
      );

      for (const card of cards) {
        const title = within(card).getByRole("heading").textContent ?? "";
        expect(
          within(card).getByRole("button", { name: workspaceRailLabel(destination, title) }),
        ).toBeTruthy();
        expect(within(card).queryByRole("combobox")).toBeNull();
      }
    }

    // The picker, the band's place entry and the per-card order arrows are gone:
    // the drag and the one side button are the whole movement surface.
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByTestId("workspace-rails-drop-left")).toBeNull();
    expect(screen.queryByTestId("workspace-rails-drop-right")).toBeNull();
    for (const removed of ["Move up", "Move down"]) {
      expect(screen.queryByRole("button", { name: `${removed}: Usage` })).toBeNull();
    }
  });

  it("moves a card into the empty right rail by dragging its title to the right half", () => {
    const onLayout = vi.fn();
    render(<Harness onLayout={onLayout} />);
    stubGeometry();

    expect(cardIds("right")).toEqual([]);

    beginDrag("usage");
    dispatchDrag("dragover", 900, 300);
    expect(
      screen.getByTestId("workspace-rails-preview-right").getAttribute("data-drop-index"),
    ).toBe("0");
    dispatchDrag("drop", 900, 300);

    expect(cardIds("right")).toEqual(["usage"]);
    expect(cardIds("left")).toEqual([STRUCTURE_CARD_ID, "facts"]);
    expect(lastLayout(onLayout.mock.calls).right.map((card) => card.id)).toEqual(["usage"]);
    expect(screen.queryByTestId("workspace-rails-preview-right")).toBeNull();
  });

  it("inserts at the head, between cards, and at the tail by the pointer's midline", () => {
    const initial = layout([structure()], [info("usage"), info("facts")]);

    const at = (y: number): number => {
      const onLayout = vi.fn();
      const mounted = render(<Harness initialLayout={initial} onLayout={onLayout} />);
      stubGeometry();

      beginDrag(STRUCTURE_CARD_ID);
      dispatchDrag("dragover", 900, y);
      const index = screen
        .getByTestId("workspace-rails-preview-right")
        .getAttribute("data-drop-index");
      dispatchDrag("drop", 900, y);

      expect(lastLayout(onLayout.mock.calls).right.map((card) => card.id)).toEqual(
        ["usage", "facts"]
          .slice(0, Number(index))
          .concat([STRUCTURE_CARD_ID])
          .concat(["usage", "facts"].slice(Number(index))),
      );

      for (const card of ["usage", "facts"] as const) {
        expect(screen.getByTestId(`workspace-rails-card-${card}`)).toBeTruthy();
      }
      mounted.unmount();

      return Number(index);
    };

    expect(at(10)).toBe(0);
    expect(at(90)).toBe(1);
    expect(at(400)).toBe(2);
  });

  it("measures the insertion point after the dragged card is taken out", () => {
    const onLayout = vi.fn();
    render(<Harness onLayout={onLayout} />);
    stubGeometry();

    // The structure group starts at the head; dropping it between Usage and
    // Facts must not count its own midline and land one place short.
    beginDrag(STRUCTURE_CARD_ID);
    dispatchDrag("dragover", 100, 250);
    dispatchDrag("drop", 100, 250);

    expect(cardIds("left")).toEqual(["usage", STRUCTURE_CARD_ID, "facts"]);
    expect(lastLayout(onLayout.mock.calls).left.map((card) => card.id)).toEqual([
      "usage",
      STRUCTURE_CARD_ID,
      "facts",
    ]);
  });

  it("draws the 24px preview at the head, the tail and on an empty rail", () => {
    const empty = layout([structure()], []);
    const first = render(<Harness initialLayout={empty} />);
    stubGeometry();

    beginDrag(STRUCTURE_CARD_ID);
    dispatchDrag("dragover", 900, 300);
    const head = screen.getByTestId("workspace-rails-preview-right");
    expect(head.getAttribute("data-drop-height")).toBe(String(WORKSPACE_RAIL_DROP_PREVIEW_HEIGHT));
    expect(head.style.height).toBe("24px");
    expect(head.getAttribute("data-drop-index")).toBe("0");

    // The same coordinate again, now with a band already drawn, is the same
    // target: an empty rail has no midlines for a band to shift.
    dispatchDrag("dragover", 900, 300);
    expect(
      screen.getByTestId("workspace-rails-preview-right").getAttribute("data-drop-index"),
    ).toBe("0");
    first.unmount();

    const withTail = layout([structure()], [info("usage")]);
    const second = render(<Harness initialLayout={withTail} />);
    stubGeometry();
    beginDrag(STRUCTURE_CARD_ID);
    dispatchDrag("dragover", 900, 400);
    expect(
      screen.getByTestId("workspace-rails-preview-right").getAttribute("data-drop-index"),
    ).toBe("1");
    second.unmount();
  });

  it("paints the preview out of flow, so a drawn band cannot change the next target", () => {
    const onLayout = vi.fn();
    render(
      <Harness
        initialLayout={layout([structure()], [info("usage"), info("facts")])}
        onLayout={onLayout}
      />,
    );
    stubGeometry();

    beginDrag(STRUCTURE_CARD_ID);
    dispatchDrag("dragover", 900, 10);
    const head = screen.getByTestId("workspace-rails-preview-right");
    expect(head.getAttribute("data-drop-index")).toBe("0");

    // The band is not in the card list's flow and is not a measured card: the
    // list still holds exactly the two cards it held before the drag began.
    expect(head.style.position).toBe("absolute");
    expect(head.hasAttribute("data-workspace-rail-card")).toBe(false);
    expect(
      within(screen.getByTestId("workspace-rails-rail-right")).getAllByRole("article"),
    ).toHaveLength(2);

    // Same pointer coordinate, after previews at the tail, the head and the
    // middle, must resolve to the same insertion position every time.
    dispatchDrag("dragover", 900, 400);
    expect(
      screen.getByTestId("workspace-rails-preview-right").getAttribute("data-drop-index"),
    ).toBe("2");
    dispatchDrag("dragover", 900, 10);
    expect(
      screen.getByTestId("workspace-rails-preview-right").getAttribute("data-drop-index"),
    ).toBe("0");
    dispatchDrag("dragover", 900, 90);
    expect(
      screen.getByTestId("workspace-rails-preview-right").getAttribute("data-drop-index"),
    ).toBe("1");
    dispatchDrag("dragover", 900, 90);
    expect(
      screen.getByTestId("workspace-rails-preview-right").getAttribute("data-drop-index"),
    ).toBe("1");

    expect(onLayout).not.toHaveBeenCalled();
  });

  it("draws a preview on a collapsed rail and drops into it without changing visibility", () => {
    const onVisibility = vi.fn();
    const onLayout = vi.fn();
    render(
      <Harness
        initialLayout={layout([structure(), info("usage")], [])}
        initialVisible={{ left: true, right: false }}
        onVisibility={onVisibility}
        onLayout={onLayout}
      />,
    );
    stubGeometry();

    expect(screen.getByTestId("workspace-rails-rail-right").getAttribute("data-visible")).toBe(
      "false",
    );

    beginDrag("usage");
    dispatchDrag("dragover", 900, 300);
    const preview = screen.getByTestId("workspace-rails-preview-right");
    expect(preview.getAttribute("data-drop-height")).toBe("24");

    // A collapsed rail has no card positions at all, so the target is stable
    // whatever came before it: appended, at every coordinate.
    dispatchDrag("dragover", 900, 400);
    expect(
      screen.getByTestId("workspace-rails-preview-right").getAttribute("data-drop-index"),
    ).toBe("0");
    dispatchDrag("dragover", 900, 300);
    expect(
      screen.getByTestId("workspace-rails-preview-right").getAttribute("data-drop-index"),
    ).toBe("0");
    dispatchDrag("drop", 900, 300);

    expect(lastLayout(onLayout.mock.calls).right.map((card) => card.id)).toEqual(["usage"]);
    // A drop writes the layout and nothing else: the rail stays as the reader
    // left it, and the strip is the way back to what just moved there.
    expect(onVisibility).not.toHaveBeenCalled();
    expect(screen.getByTestId("workspace-rails-rail-right").getAttribute("data-visible")).toBe(
      "false",
    );
  });

  it("writes preview state only while dragging, and cleans it on cancel", () => {
    const onLayout = vi.fn();
    const onVisibility = vi.fn();
    render(<Harness onLayout={onLayout} onVisibility={onVisibility} />);
    stubGeometry();

    beginDrag("usage");
    dispatchDrag("dragover", 900, 300);
    dispatchDrag("dragover", 100, 300);
    dispatchDrag("dragover", 900, 40);

    expect(
      screen.getByTestId("workspace-rails-preview-right").getAttribute("data-drop-index"),
    ).toBe("0");
    expect(onLayout).not.toHaveBeenCalled();
    expect(onVisibility).not.toHaveBeenCalled();

    act(() => {
      document.dispatchEvent(new Event("dragend", { bubbles: true }));
    });

    expect(screen.queryByTestId("workspace-rails-preview-right")).toBeNull();
    expect(screen.queryByTestId("workspace-rails-preview-left")).toBeNull();
    expect(onLayout).not.toHaveBeenCalled();
    expect(onVisibility).not.toHaveBeenCalled();
  });

  it("writes the layout once when the pointer is released", () => {
    const onLayout = vi.fn();
    render(<Harness onLayout={onLayout} />);
    stubGeometry();

    beginDrag("usage");
    dispatchDrag("dragover", 900, 300);
    dispatchDrag("dragover", 900, 320);
    dispatchDrag("drop", 900, 320);

    expect(onLayout).toHaveBeenCalledTimes(1);
    expect(cardIds("right")).toEqual(["usage"]);
  });

  it("paints nothing over the centre, and measures a centre release by distance", () => {
    const onLayout = vi.fn();
    render(<Harness onLayout={onLayout} />);
    stubGeometry();

    beginDrag("usage");
    dispatchDrag("dragover", WORKSPACE.centerX + 40, WORKSPACE.centerY);

    // The page area shows no hint; the band is in the rail that would take it.
    expect(
      within(screen.getByTestId("workspace-rails-center")).queryByTestId(
        "workspace-rails-preview-right",
      ),
    ).toBeNull();
    expect(screen.getByTestId("workspace-rails-preview-right")).toBeTruthy();

    dispatchDrag("drop", WORKSPACE.centerX + 40, WORKSPACE.centerY);

    expect(cardIds("right")).toEqual(["usage"]);
  });

  it("keeps a card on its own side when released on the centre line", () => {
    const onLayout = vi.fn();
    render(<Harness onLayout={onLayout} />);
    stubGeometry();

    beginDrag("usage");
    dispatchDrag("dragover", WORKSPACE.centerX, 50);
    expect(screen.getByTestId("workspace-rails-preview-left").getAttribute("data-drop-index")).toBe(
      "0",
    );
    dispatchDrag("drop", WORKSPACE.centerX, 50);

    expect(onLayout).toHaveBeenCalledTimes(1);
    expect(lastLayout(onLayout.mock.calls).right).toHaveLength(0);
    expect(lastLayout(onLayout.mock.calls).left.map((card) => card.id)).toEqual([
      "usage",
      STRUCTURE_CARD_ID,
      "facts",
    ]);
  });

  it("ignores a release outside the workspace and a drag it did not start", () => {
    const onLayout = vi.fn();
    render(<Harness onLayout={onLayout} />);
    stubGeometry();

    beginDrag("usage");
    dispatchDrag("dragover", 900, -20);
    expect(screen.queryByTestId("workspace-rails-preview-right")).toBeNull();
    dispatchDrag("drop", 900, -20);
    expect(onLayout).not.toHaveBeenCalled();

    // A tab or a file dragged from outside never installs the rail's listener,
    // so nothing it drops can move a card.
    const foreign = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperties(foreign, {
      clientX: { value: 900 },
      clientY: { value: 300 },
      dataTransfer: {
        value: { types: ["application/x-haruyuki-workspace-tab"], getData: () => "tab-1" },
      },
    });
    act(() => {
      screen.getByTestId("workspace-rails-center").dispatchEvent(foreign);
    });

    expect(onLayout).not.toHaveBeenCalled();
    expect(cardIds("right")).toEqual([]);
  });

  it("reorders and moves a card from the keyboard through its title handle", async () => {
    const onLayout = vi.fn();
    const user = userEvent.setup();
    render(<Harness onLayout={onLayout} />);

    const grip = screen.getByTestId(`workspace-rails-grip-${STRUCTURE_CARD_ID}`);
    expect(grip.getAttribute("aria-keyshortcuts")).toContain("Alt+ArrowDown");
    grip.focus();
    await user.keyboard("{Alt>}{ArrowDown}{/Alt}");

    expect(cardIds("left")).toEqual(["usage", STRUCTURE_CARD_ID, "facts"]);

    await user.keyboard("{Alt>}{ArrowRight}{/Alt}");

    expect(cardIds("right")).toEqual([STRUCTURE_CARD_ID]);
    expect(cardIds("left")).toEqual(["usage", "facts"]);
    expect(document.activeElement?.getAttribute("data-card-id")).toBe(STRUCTURE_CARD_ID);
  });

  it("moves a card to the other side with the card's one movement button", () => {
    const onLayout = vi.fn();
    render(<Harness onLayout={onLayout} />);

    fireEvent.click(
      within(screen.getByTestId("workspace-rails-card-usage")).getByRole("button", {
        name: workspaceRailLabel(LABELS.moveCardRight, "Usage"),
      }),
    );

    expect(cardIds("right")).toEqual(["usage"]);
    expect(lastLayout(onLayout.mock.calls).right.map((card) => card.id)).toEqual(["usage"]);
  });

  it("keeps the structure group whole while an info card moves on its own", () => {
    render(<Harness />);

    fireEvent.click(
      within(screen.getByTestId("workspace-rails-card-agent-sessions")).getByRole("button", {
        name: workspaceRailLabel(LABELS.moveCardRight, "Agent sessions"),
      }),
    );

    const moved = screen.getByTestId("workspace-rails-card-agent-sessions");
    expect(within(moved).getByText("Agent head")).toBeTruthy();
    expect(within(moved).getByText("Conversation A")).toBeTruthy();
    expect(cardIds("left")).toEqual(["usage", "facts"]);
  });

  it("hides a rail to zero width and restores it from the strip", () => {
    const onVisibility = vi.fn();
    render(<Harness width={240} onVisibility={onVisibility} />);

    const initial = screen.getByTestId("workspace-rails-rail-left");
    expect(initial.style.width).toBe("240px");
    expect(within(initial).getByText("Usage body")).toBeTruthy();

    fireEvent.click(screen.getByTestId("workspace-rails-handle-left"));

    const hidden = screen.getByTestId("workspace-rails-rail-left");
    expect(hidden.style.width).toBe("0px");
    expect(hidden.getAttribute("data-visible")).toBe("false");
    expect(screen.queryByText("Usage body")).toBeNull();

    // The strip is still there: hiding a rail must not hide the way back.
    expect(screen.getByTestId("workspace-rails-handle-left").getAttribute("aria-expanded")).toBe(
      "false",
    );

    fireEvent.click(screen.getByTestId("workspace-rails-handle-left"));

    const restored = screen.getByTestId("workspace-rails-rail-left");
    const width = Number.parseFloat(restored.style.width);
    expect(width).toBeGreaterThanOrEqual(WORKSPACE_RAIL_MIN_WIDTH);
    expect(width).toBeLessThanOrEqual(WORKSPACE_RAIL_MAX_WIDTH);
    expect(screen.getByText("Usage body")).toBeTruthy();
    expect(onVisibility.mock.calls).toEqual([
      ["left", false],
      ["left", true],
    ]);
  });

  it("clamps a requested width and keeps the right rail hidden when the caller says so", () => {
    const first = render(<Harness width={999} initialVisible={{ left: true, right: true }} />);
    expect(screen.getByTestId("workspace-rails-rail-left").style.width).toBe(
      `${WORKSPACE_RAIL_MAX_WIDTH}px`,
    );
    first.unmount();

    render(<Harness width={120} initialVisible={{ left: true, right: false }} />);
    expect(screen.getByTestId("workspace-rails-rail-left").style.width).toBe(
      `${WORKSPACE_RAIL_MIN_WIDTH}px`,
    );
    expect(screen.getByTestId("workspace-rails-rail-right").style.width).toBe("0px");
    expect(screen.getByTestId("workspace-rails-handle-right").getAttribute("aria-expanded")).toBe(
      "false",
    );
  });

  it("reports a card as a page and restores a hidden one", () => {
    const onPage = vi.fn();
    const onLayout = vi.fn();
    render(<Harness onPage={onPage} onLayout={onLayout} />);

    fireEvent.click(
      within(screen.getByTestId("workspace-rails-card-usage")).getByRole("button", {
        name: workspaceRailLabel(LABELS.openCardAsPage, "Usage"),
      }),
    );
    expect(onPage).toHaveBeenCalledWith("usage");

    fireEvent.click(
      within(screen.getByTestId("workspace-rails-card-facts")).getByRole("button", {
        name: workspaceRailLabel(LABELS.hideCard, "Facts"),
      }),
    );

    expect(screen.queryByTestId("workspace-rails-card-facts")).toBeNull();
    const hiddenSection = screen.getByTestId("workspace-rails-hidden-left");
    const restore = within(hiddenSection).getByRole("button", {
      name: workspaceRailLabel(LABELS.showCard, "Facts"),
    });
    expect(lastLayout(onLayout.mock.calls).left[2]?.hidden).toBe(true);

    fireEvent.click(restore);
    expect(screen.getByTestId("workspace-rails-card-facts")).toBeTruthy();
    expect(lastLayout(onLayout.mock.calls).left[2]?.hidden).toBe(false);
  });

  it("never offers or honors hiding the structure card", () => {
    const first = render(<Harness />);
    const agent = screen.getByTestId(`workspace-rails-card-${STRUCTURE_CARD_ID}`);

    expect(
      within(agent).queryByRole("button", {
        name: workspaceRailLabel(LABELS.hideCard, STRUCTURE.title),
      }),
    ).toBeNull();
    first.unmount();

    // A layout written before the rule existed is still rendered whole.
    render(<Harness initialLayout={layout([structure({ hidden: true }), info("usage")])} />);
    expect(screen.getByTestId(`workspace-rails-card-${STRUCTURE_CARD_ID}`)).toBeTruthy();
    expect(screen.queryByTestId("workspace-rails-hidden-left")).toBeNull();
  });
});

describe("WorkspaceRail", () => {
  it("renders one side alone and acts on it without the other side mounted", () => {
    const onLayout = vi.fn();
    render(
      <WorkspaceRail
        side="right"
        visible
        layout={layout([structure()], [info("usage")])}
        content={CONTENT}
        labels={LABELS}
        onLayoutChange={onLayout}
        onVisibilityChange={vi.fn()}
        onCardToPage={vi.fn()}
      />,
    );

    expect(screen.queryByTestId("workspace-rails-rail-left")).toBeNull();
    expect(
      within(screen.getByTestId("workspace-rails-rail-right")).getByTestId(
        "workspace-rails-card-usage",
      ),
    ).toBeTruthy();

    fireEvent.click(
      within(screen.getByTestId("workspace-rails-card-usage")).getByRole("button", {
        name: workspaceRailLabel(LABELS.moveCardLeft, "Usage"),
      }),
    );

    expect(lastLayout(onLayout.mock.calls).left.map((card) => card.id)).toEqual([
      STRUCTURE_CARD_ID,
      "usage",
    ]);
  });

  it("carries a drag between two separately mounted rails through the shared channel", () => {
    const channel = createWorkspaceRailDragChannel();
    const onLeft = vi.fn();
    const onRight = vi.fn();
    const start = layout([structure(), info("usage")]);

    render(
      <>
        <WorkspaceRail
          side="left"
          visible
          layout={start}
          content={CONTENT}
          labels={LABELS}
          dragChannel={channel}
          onLayoutChange={onLeft}
          onVisibilityChange={vi.fn()}
          onCardToPage={vi.fn()}
        />
        <WorkspaceRail
          side="right"
          visible
          layout={start}
          content={CONTENT}
          labels={LABELS}
          dragChannel={channel}
          onLayoutChange={onRight}
          onVisibilityChange={vi.fn()}
          onCardToPage={vi.fn()}
        />
      </>,
    );
    stubGeometry();

    beginDrag("usage");
    dispatchDrag("dragover", 900, 300);
    // The side that does not hold the card still draws the shared preview.
    expect(screen.getByTestId("workspace-rails-preview-right")).toBeTruthy();
    dispatchDrag("drop", 900, 300);

    // The drag belongs to the mount it started in, so that mount is the one
    // writer; the shell hands both sides the same callback in production.
    expect(onRight).not.toHaveBeenCalled();
    expect(lastLayout(onLeft.mock.calls).right.map((card) => card.id)).toEqual(["usage"]);
  });
});

describe("workspace rail layout", () => {
  it("round-trips split sides, unknown ids and unknown fields", () => {
    const stored: WorkspaceRailLayout = {
      version: WORKSPACE_RAIL_LAYOUT_VERSION,
      left: [
        structure({ collapsed: true, extras: { "x-card": 7 } }),
        info("future-card", { extras: { "x-future": { note: "keep" } } }),
      ],
      right: [info("usage", { hidden: true })],
      extras: { "x-doc": "keep", width: 999 },
    };

    const written = writeWorkspaceRailLayout({ "other.key": "kept" }, stored);
    expect(written.status).toBe("written");
    if (written.status !== "written") return;

    expect(written.extras["other.key"]).toBe("kept");
    const value = written.extras[WORKSPACE_RAIL_EXTRAS_KEY] as Record<string, unknown>;
    expect(value["version"]).toBe(WORKSPACE_RAIL_LAYOUT_VERSION);
    expect(value["width"]).toBe(999);

    const left = value["left"] as Array<Record<string, unknown>>;
    const right = value["right"] as Array<Record<string, unknown>>;
    expect(left.map((card) => card["id"])).toEqual([STRUCTURE_CARD_ID, "future-card"]);
    expect(right.map((card) => card["id"])).toEqual(["usage"]);
    expect(left[0]?.["x-card"]).toBe(7);
    expect(left[1]?.["x-future"]).toEqual({ note: "keep" });
    expect(left.some((card) => "side" in card)).toBe(false);

    const read = readWorkspaceRailLayout(written.extras);
    expect(read.status).toBe("ok");
    if (read.status !== "ok") return;
    expect(read.layout).toEqual(stored);

    const decoded = JSON.parse(JSON.stringify(written.extras)) as Record<string, unknown>;
    expect(readWorkspaceRailLayout(decoded)).toEqual(read);
  });

  it("keeps exactly one structure card when both sides name it", () => {
    const duplicated = {
      [WORKSPACE_RAIL_EXTRAS_KEY]: {
        version: WORKSPACE_RAIL_LAYOUT_VERSION,
        left: [{ id: STRUCTURE_CARD_ID, kind: "structure" }, { id: "usage" }],
        right: [{ id: STRUCTURE_CARD_ID, kind: "structure" }],
      },
    };

    const read = readWorkspaceRailLayout(duplicated);
    expect(read.status).toBe("ok");
    if (read.status !== "ok") return;
    expect(read.layout.left.map((card) => card.id)).toEqual([STRUCTURE_CARD_ID, "usage"]);
    expect(read.layout.right).toHaveLength(0);
    expect(
      [...read.layout.left, ...read.layout.right].filter((card) => card.id === STRUCTURE_CARD_ID),
    ).toHaveLength(1);

    const serialised = serializeWorkspaceRailLayout(
      layout([structure(), info("usage")], [structure()]),
    );
    const storedLeft = serialised["left"] as Array<Record<string, unknown>>;
    const storedRight = serialised["right"] as Array<Record<string, unknown>>;
    expect(
      [...storedLeft, ...storedRight].filter((card) => card["id"] === STRUCTURE_CARD_ID),
    ).toHaveLength(1);
  });

  it("treats an unversioned or newer value as read-only and preserves its bytes", () => {
    const unversioned = { [WORKSPACE_RAIL_EXTRAS_KEY]: { left: [], right: [] }, sibling: 1 };
    expect(readWorkspaceRailLayout(unversioned)).toEqual({
      status: "read-only",
      reason: "unversioned",
    });
    expect(writeWorkspaceRailLayout(unversioned, defaultWorkspaceRailLayout())).toEqual({
      status: "refused",
      reason: "unversioned",
    });
    expect(unversioned).toMatchObject({ sibling: 1 });

    const newer = {
      [WORKSPACE_RAIL_EXTRAS_KEY]: { version: 2, left: [], right: [], "x-new": true },
      sibling: 1,
    };
    expect(readWorkspaceRailLayout(newer)).toEqual({
      status: "read-only",
      reason: "unsupported",
      version: 2,
    });
    expect(writeWorkspaceRailLayout(newer, defaultWorkspaceRailLayout())).toEqual({
      status: "refused",
      reason: "unsupported",
    });
    expect(newer[WORKSPACE_RAIL_EXTRAS_KEY]).toEqual({
      version: 2,
      left: [],
      right: [],
      "x-new": true,
    });

    const reset = resetWorkspaceRailLayout(newer);
    expect(WORKSPACE_RAIL_EXTRAS_KEY in reset).toBe(false);
    expect(reset["sibling"]).toBe(1);
    expect(readWorkspaceRailLayout(reset)).toEqual({ status: "absent" });
  });

  it("reports a missing key as absent and a malformed version-1 value as invalid", () => {
    expect(readWorkspaceRailLayout(undefined)).toEqual({ status: "absent" });
    expect(readWorkspaceRailLayout({})).toEqual({ status: "absent" });

    const broken = {
      [WORKSPACE_RAIL_EXTRAS_KEY]: { version: 1, left: "not-an-array", right: [] },
    };
    expect(readWorkspaceRailLayout(broken)).toEqual({
      status: "read-only",
      reason: "invalid",
    });
    expect(writeWorkspaceRailLayout(broken, defaultWorkspaceRailLayout())).toEqual({
      status: "refused",
      reason: "invalid",
    });

    const missingRight = {
      [WORKSPACE_RAIL_EXTRAS_KEY]: { version: 1, left: [] },
    };
    expect(writeWorkspaceRailLayout(missingRight, defaultWorkspaceRailLayout())).toEqual({
      status: "refused",
      reason: "invalid",
    });
  });

  it("clamps widths and leaves width out of the version-1 body", () => {
    expect(clampWorkspaceRailWidth(undefined)).toBe(240);
    expect(clampWorkspaceRailWidth(120)).toBe(WORKSPACE_RAIL_MIN_WIDTH);
    expect(clampWorkspaceRailWidth(999)).toBe(WORKSPACE_RAIL_MAX_WIDTH);
    expect(clampWorkspaceRailWidth(Number.NaN)).toBe(240);

    const serialised = serializeWorkspaceRailLayout(defaultWorkspaceRailLayout(["usage"]));
    expect(serialised["width"]).toBeUndefined();

    const read = readWorkspaceRailLayout({
      [WORKSPACE_RAIL_EXTRAS_KEY]: {
        version: WORKSPACE_RAIL_LAYOUT_VERSION,
        left: [],
        right: [],
        width: 320,
      },
    });
    expect(read.status).toBe("ok");
    if (read.status !== "ok") return;
    expect(read.layout.extras["width"]).toBe(320);
    expect(read.layout.left.map((card) => card.id)).toEqual([STRUCTURE_CARD_ID]);
  });
});
