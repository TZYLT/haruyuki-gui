/**
 * The workspace rails: the two card columns either side of the main area.
 *
 * A left and a right rail, each a width-bounded column of cards, plus the thin
 * strip that can collapse one of them. The left rail normally carries the
 * structure group (the Agent header and its conversation list) followed by the
 * caller's information cards; the right rail is empty until the user moves
 * something there. The rail is a navigation surface, so it never contains the
 * page area itself.
 *
 * A card moves by one gesture: its title is the drag handle, and where the
 * pointer is released decides both the side and the position. There is no
 * picker and no "place" button; each card keeps exactly one move control, the
 * "move to the other side" button, because a side change should not need a
 * pointer. The side and position rules themselves are pure functions in
 * `workspace-rail-drop`; this component only measures boxes and reports them.
 *
 * The one visible hint is a 24px band at the insertion position. It is painted
 * out of flow, so drawing it cannot move a card's midline and change the answer
 * the next pointer move gets, and nothing is painted on the page area between
 * the rails. Dragging writes preview state only; releasing writes the layout
 * once through the caller's writer, and `dragend` -- including an Escape --
 * clears the preview. Visibility is not this component's write: a drop into a
 * hidden rail leaves it hidden, and the strip is the way back. (The shell
 * separately reveals the rail when the structure group arrives there, which is
 * the preference owner's existing rule.)
 *
 * Collapse, move-to-other-side and open-as-page are native buttons; only an
 * information card can also be hidden -- the structure group is the rail's whole
 * point and has no hidden state. The title handle is focusable and reorders with
 * Alt+ArrowUp / Alt+ArrowDown and moves with Alt+ArrowLeft / Alt+ArrowRight,
 * named by `aria-keyshortcuts`. Every word comes from `labels`, so this module
 * holds no catalogue dependency.
 */

import { WorkspaceRailResize } from "./workspace-rail-resize.js";

import {
  useEffect,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from "react";

import "./workspace-rails.css";
import {
  WORKSPACE_RAIL_DROP_PREVIEW_HEIGHT,
  workspaceRailDropPlan,
  workspaceRailDropSide,
  type WorkspaceRailDropBounds,
  type WorkspaceRailDropCard,
  type WorkspaceRailDropPreview,
} from "./workspace-rail-drop.js";
import {
  STRUCTURE_CARD_ID,
  moveWorkspaceRailCard,
  nudgeWorkspaceRailCard,
  setWorkspaceRailCardCollapsed,
  setWorkspaceRailCardHidden,
  type WorkspaceRailCard,
  type WorkspaceRailLayout,
  type WorkspaceRailSide,
} from "./workspace-rail-layout.js";

/** The narrowest a visible rail may be, in CSS pixels. */
export const WORKSPACE_RAIL_MIN_WIDTH = 200;

/** The widest a visible rail may be, in CSS pixels. */
export const WORKSPACE_RAIL_MAX_WIDTH = 280;

/** The width a rail takes when the caller names none. */
export const WORKSPACE_RAIL_DEFAULT_WIDTH = 240;

/** The drag MIME that marks a drag as a rail card rather than a tab or a file. */
export const WORKSPACE_RAIL_CARD_DRAG_TYPE = "application/x-haruyuki-workspace-rail-card";

/** The keys the title handle understands: order first, then side. */
const HANDLE_SHORTCUTS = "Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight";

/** The DOM marks the workspace rectangle and its cards are found by. */
const SLOT_SELECTOR = "[data-workspace-rail-slot]";
const CARD_SELECTOR = "[data-workspace-rail-card]";

/**
 * Clamp a requested rail width into the visible range.
 *
 * A non-finite value falls back to the default instead of becoming `NaNpx`; the
 * rounding keeps the DOM width an integer while the model stays unitless.
 *
 * @param width the caller's requested width, or undefined
 * @returns a width between the minimum and the maximum
 */
export function clampWorkspaceRailWidth(width: number | undefined): number {
  if (width === undefined || !Number.isFinite(width)) return WORKSPACE_RAIL_DEFAULT_WIDTH;

  return Math.min(WORKSPACE_RAIL_MAX_WIDTH, Math.max(WORKSPACE_RAIL_MIN_WIDTH, Math.round(width)));
}

/**
 * The drag state the two separately mounted rails share.
 *
 * The DOM's `DataTransfer` carries the card id in a real browser, so this channel
 * is not needed for one mount. It is needed when the sides are separate roots
 * (the frame's two slots) in an environment where the transfer is unavailable or
 * synthetic, and it is the only state the two sides must agree on: the card being
 * dragged, the preview the target side must draw, and the focus request that
 * follows a card moved to the other rail. The preview lives here rather than in
 * either component because both sides have to draw from the same value -- the
 * side the pointer is over owns it, the other side must stop drawing it.
 */
export interface WorkspaceRailDragChannel {
  begin(cardId: string): void;
  end(): void;
  peek(): string | null;
  requestFocus(cardId: string): void;
  pendingFocus(): string | null;
  clearFocus(): void;
  /** Replace the preview; a null clears it. Notifies every subscriber. */
  setPreview(preview: WorkspaceRailDropPreview | null): void;
  /** The preview either side should draw, or null when no drag is over the rails. */
  preview(): WorkspaceRailDropPreview | null;
  /** Observe preview changes; the returned function stops observing. */
  subscribe(listener: () => void): () => void;
}

/**
 * Create an empty drag channel.
 *
 * @returns a channel that remembers at most one card id, one focus request and
 *   one preview, and tells each subscriber when the preview moves
 */
export function createWorkspaceRailDragChannel(): WorkspaceRailDragChannel {
  let current: string | null = null;
  let focus: string | null = null;
  let preview: WorkspaceRailDropPreview | null = null;
  const listeners = new Set<() => void>();

  const announce = (): void => {
    for (const listener of listeners) listener();
  };

  return {
    begin(cardId: string): void {
      current = cardId;
    },
    end(): void {
      current = null;
    },
    peek(): string | null {
      return current;
    },
    requestFocus(cardId: string): void {
      focus = cardId;
    },
    pendingFocus(): string | null {
      return focus;
    },
    clearFocus(): void {
      focus = null;
    },
    setPreview(next: WorkspaceRailDropPreview | null): void {
      const same =
        preview === next ||
        (preview !== null &&
          next !== null &&
          preview.side === next.side &&
          preview.index === next.index &&
          preview.top === next.top);
      if (same) return;

      preview = next;
      announce();
    },
    preview(): WorkspaceRailDropPreview | null {
      return preview;
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * The copy every control in the rails needs.
 *
 * Supplied by the caller rather than read from a catalogue: the shell owns its
 * locale and this package does not import one.
 */
export interface WorkspaceRailLabels {
  /** Accessible name of the whole container. */
  readonly region: string;
  readonly leftRail: string;
  readonly rightRail: string;
  readonly hideRail: string;
  readonly showRail: string;
  readonly emptyRail: string;
  readonly collapseCard: string;
  readonly expandCard: string;
  readonly moveCardLeft: string;
  readonly moveCardRight: string;
  readonly hideCard: string;
  readonly showCard: string;
  readonly openCardAsPage: string;
  readonly resizeRail?: string;
  readonly hiddenCards: string;
}

/**
 * Compose one action label with the card or rail it acts on.
 *
 * The separator is the only literal here; both words come from the caller's
 * labels, so the result is translated copy in the caller's locale.
 *
 * @param action the action's own label
 * @param subject the card title or rail name
 * @returns the composed accessible name
 */
export function workspaceRailLabel(action: string, subject: string): string {
  return `${action}: ${subject}`;
}

/** The structure group: one movable, collapsible unit. */
export interface WorkspaceRailStructure {
  readonly title: string;
  /** The Agent header; it moves with the group and collapses with it. */
  readonly header: ReactNode;
  /** The conversation list; part of the same unit. */
  readonly body: ReactNode;
}

/** One independent information card. */
export interface WorkspaceRailInfoCard {
  readonly id: string;
  readonly title: string;
  readonly content: ReactNode;
  /**
   * The page this card promotes to, when it is not the card's own id.
   *
   * A card is a compact view of something a page can show, so the two ids usually
   * agree; a host that keeps a different id for the stored card can name the page
   * here instead of renaming the card a saved layout already holds.
   */
  readonly pageId?: string;
  /**
   * The params the promoted page opens with, read when the control is pressed.
   *
   * A function rather than a value: a card usually promotes what is selected at
   * the moment of the press, and a value captured when the content was built would
   * open the page on a row the reader has since left.
   */
  readonly pageParams?: () => Record<string, unknown>;
}

/** The content a rail maps onto its layout ids. */
export interface WorkspaceRailContent {
  readonly structure: WorkspaceRailStructure;
  readonly infoCards: readonly WorkspaceRailInfoCard[];
}

/** Props of one side rail, mounted on its own. */
export interface WorkspaceRailProps {
  readonly side: WorkspaceRailSide;
  readonly visible: boolean;
  readonly layout: WorkspaceRailLayout;
  readonly content: WorkspaceRailContent;
  readonly labels: WorkspaceRailLabels;
  /** Requested visible width; clamped into the 200-280 range. */
  readonly width?: number;
  readonly onResize?: (width: number) => void;
  /** The channel shared with the other side when it is a separate mount. */
  readonly dragChannel?: WorkspaceRailDragChannel;
  readonly onLayoutChange: (next: WorkspaceRailLayout) => void;
  readonly onVisibilityChange: (side: WorkspaceRailSide, visible: boolean) => void;
  /**
   * Promote one card to a page.
   *
   * The page id defaults to the card id and the params carry whatever the card was
   * showing when it was promoted. A host that can only open by id ignores both,
   * which is why they are optional parameters rather than a second callback.
   */
  readonly onCardToPage: (
    cardId: string,
    pageId?: string,
    params?: Record<string, unknown>,
  ) => void;
}

/** @param element the measured element @returns its box, as the browser reports it */
function boxOf(element: Element): DOMRect {
  return element.getBoundingClientRect();
}

/**
 * The rectangle a drag is measured inside, or null when no rail is mounted.
 *
 * The two slots are always in the document -- a hidden rail keeps its slot so
 * the strip has somewhere to live -- so their union is the workspace span even
 * while one side is collapsed.
 *
 * @returns the span of the rail slots, or null when there are none
 */
function workspaceBounds(): WorkspaceRailDropBounds | null {
  const slots = Array.from(document.querySelectorAll(SLOT_SELECTOR));
  if (slots.length === 0) return null;

  let left = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;

  for (const slot of slots) {
    const box = boxOf(slot);
    left = Math.min(left, box.left);
    right = Math.max(right, box.right);
    top = Math.min(top, box.top);
    bottom = Math.max(bottom, box.bottom);
  }

  if (![left, right, top, bottom].every(Number.isFinite)) return null;

  return { left, right, top, bottom };
}

/** @returns whether a pointer is inside the workspace rectangle */
function insideBounds(bounds: WorkspaceRailDropBounds, x: number, y: number): boolean {
  return x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom;
}

/**
 * Measure one rail's cards for the plan.
 *
 * Only the rendered cards are measured: a hidden card has no box and no position
 * on screen, so it cannot be an insertion anchor. The preview band is not a
 * `data-workspace-rail-card` and is painted out of flow, so it is never measured
 * -- the plan cannot depend on the preview it produced last time.
 *
 * @param side the rail to measure
 * @returns its visible cards' ids and vertical boxes, in display order
 */
function measureCards(side: WorkspaceRailSide): readonly WorkspaceRailDropCard[] {
  const rail = document.querySelector(`[data-workspace-rail="${side}"]`);
  if (rail === null) return [];

  return Array.from(rail.querySelectorAll(CARD_SELECTOR)).map((card) => {
    const box = boxOf(card);
    return { id: card.getAttribute("data-card-id") ?? "", top: box.top, bottom: box.bottom };
  });
}

/**
 * Read where a release at this point would put the dragged card.
 *
 * The rail's card list is the band's coordinate origin; a collapsed rail has no
 * list, and its band is drawn on the strip instead.
 *
 * @param layout the layout the drag started from
 * @param side the target rail
 * @param sourceId the card being dragged
 * @param pointerY the pointer's y
 * @returns the preview to publish
 */
function planDrop(
  layout: WorkspaceRailLayout,
  side: WorkspaceRailSide,
  sourceId: string,
  pointerY: number,
): WorkspaceRailDropPreview {
  const list = document.querySelector(`[data-workspace-rail-list="${side}"]`);

  return workspaceRailDropPlan({
    side,
    sourceId,
    model: layout[side],
    cards: measureCards(side),
    listTop: list === null ? 0 : boxOf(list).top,
    pointerY,
  });
}

/** Props of the internal card view. */
interface RailCardViewProps {
  readonly card: WorkspaceRailCard;
  readonly title: string;
  readonly content: ReactNode;
  readonly side: WorkspaceRailSide;
  readonly labels: WorkspaceRailLabels;
  readonly register: (cardId: string, node: HTMLElement | null) => void;
  readonly onDragStart: (event: ReactDragEvent<HTMLElement>, cardId: string) => void;
  readonly onDragEnd: () => void;
  readonly onCollapse: () => void;
  readonly onMove: (side: WorkspaceRailSide) => void;
  readonly onNudge: (delta: -1 | 1) => void;
  readonly onHide: () => void;
  readonly onOpenPage: () => void;
}

/**
 * Render one card, its title drag handle and its action group.
 *
 * The handle is the card's whole title area rather than the card box: a press on
 * a control inside the card must press that control, and a press on the title is
 * unambiguously "move this card". The card itself is not draggable, so a drag can
 * only start where the user can see a grip.
 *
 * @param props the card, its content and its callbacks
 * @returns the card element
 */
function RailCardView(props: RailCardViewProps): ReactElement {
  const { card, title, labels } = props;
  // The control means "move this card to the other side", so its wording and its
  // arrow both point from the side it is on. Reading the label from the current
  // side (rather than from the destination id) keeps the three things that say
  // direction -- glyph, accessible name and tooltip -- one statement.
  const movesToRight = props.side === "left";
  const otherSide: WorkspaceRailSide = movesToRight ? "right" : "left";
  const moveLabel = workspaceRailLabel(
    movesToRight ? labels.moveCardRight : labels.moveCardLeft,
    title,
  );

  /**
   * The keyboard route to the two things the drag does.
   *
   * Alt is required because a bare arrow key inside a scrollable rail has to keep
   * moving the reading position; the pair is named by `aria-keyshortcuts`.
   */
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (!event.altKey) return;

    if (event.key === "ArrowUp") {
      event.preventDefault();
      props.onNudge(-1);
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      props.onNudge(1);
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      props.onMove("left");
      return;
    }
    if (event.key === "ArrowRight") {
      event.preventDefault();
      props.onMove("right");
    }
  };

  return (
    <article
      className="hz-workspace-rail__card"
      data-testid={`workspace-rails-card-${card.id}`}
      data-card-id={card.id}
      data-card-kind={card.kind}
      data-collapsed={card.collapsed ? "true" : "false"}
      data-side={props.side}
      data-workspace-rail-card=""
      tabIndex={-1}
      ref={(node) => {
        props.register(card.id, node);
      }}
    >
      <header className="hz-workspace-rail__card-head">
        {/* The heading wraps the drag handle instead of sitting inside it: a
            button's content model is phrasing content, so a heading nested in the
            button is invalid markup. The heading keeps the grip's flex-item
            declarations so the title area stays as wide as it was and the whole
            strip remains the pointer's drag surface. */}
        <h3
          className="hz-workspace-rail__card-title"
          style={{ display: "flex", flex: "1 1 auto", alignItems: "center", minWidth: 0 }}
        >
          <button
            type="button"
            className="hz-workspace-rail__card-grip"
            data-testid={`workspace-rails-grip-${card.id}`}
            draggable
            aria-label={title}
            aria-keyshortcuts={HANDLE_SHORTCUTS}
            onDragStart={(event) => {
              props.onDragStart(event, card.id);
            }}
            onDragEnd={props.onDragEnd}
            onKeyDown={onKeyDown}
          >
            {title}
          </button>
        </h3>
        <div className="hz-workspace-rail__card-actions" role="group" aria-label={title}>
          <button
            type="button"
            className="hz-workspace-rail__card-action"
            aria-expanded={!card.collapsed}
            aria-label={workspaceRailLabel(
              card.collapsed ? labels.expandCard : labels.collapseCard,
              title,
            )}
            title={workspaceRailLabel(
              card.collapsed ? labels.expandCard : labels.collapseCard,
              title,
            )}
            onClick={props.onCollapse}
          >
            {card.collapsed ? "▸" : "▾"}
          </button>
          <button
            type="button"
            className="hz-workspace-rail__card-action"
            data-testid={`workspace-rails-move-${card.id}`}
            data-move-to={otherSide}
            aria-label={moveLabel}
            title={moveLabel}
            onClick={() => {
              props.onMove(otherSide);
            }}
          >
            {movesToRight ? "→" : "←"}
          </button>
          {card.kind === "info" && (
            <button
              type="button"
              className="hz-workspace-rail__card-action"
              aria-label={workspaceRailLabel(labels.hideCard, title)}
              title={workspaceRailLabel(labels.hideCard, title)}
              onClick={props.onHide}
            >
              {"×"}
            </button>
          )}
          {card.kind === "info" && (
            <button
              type="button"
              className="hz-workspace-rail__card-action"
              aria-label={workspaceRailLabel(labels.openCardAsPage, title)}
              title={workspaceRailLabel(labels.openCardAsPage, title)}
              onClick={props.onOpenPage}
            >
              {"↗"}
            </button>
          )}
        </div>
      </header>
      {card.collapsed ? null : <div className="hz-workspace-rail__card-body">{props.content}</div>}
    </article>
  );
}

/**
 * Render the strip that hides or restores one rail.
 *
 * It lives beside the rail rather than inside it: a hidden rail has width 0 and
 * no contents, and the way back must not disappear with it. It is the only
 * visibility control in the rails -- the top bar does not repeat it.
 *
 * @param props the side, its visibility and the toggle
 * @returns the strip button
 */
function RailHandle(props: {
  readonly side: WorkspaceRailSide;
  readonly visible: boolean;
  readonly labels: WorkspaceRailLabels;
  readonly onToggle: () => void;
}): ReactElement {
  const railName = props.side === "left" ? props.labels.leftRail : props.labels.rightRail;
  const label = workspaceRailLabel(
    props.visible ? props.labels.hideRail : props.labels.showRail,
    railName,
  );

  return (
    <button
      type="button"
      className="hz-workspace-rail__handle"
      data-testid={`workspace-rails-handle-${props.side}`}
      data-side={props.side}
      aria-expanded={props.visible}
      aria-label={label}
      title={label}
      onClick={props.onToggle}
    >
      {props.visible === (props.side === "left") ? "◀" : "▶"}
    </button>
  );
}

/**
 * Render the one drop hint a drag draws.
 *
 * @param props the rail it belongs to and the model position it names
 * @returns the 24px band
 */
function DropPreview(props: {
  readonly side: WorkspaceRailSide;
  readonly index: number;
  readonly top: number;
  readonly className: string;
}): ReactElement {
  return (
    <div
      className={props.className}
      data-testid={`workspace-rails-preview-${props.side}`}
      data-drop-index={props.index}
      data-drop-height={WORKSPACE_RAIL_DROP_PREVIEW_HEIGHT}
      // Out of flow on purpose: a band that pushed the following cards down
      // would move the very midlines the next pointer move is compared against.
      style={{
        position: "absolute",
        insetInline: 0,
        top: `${props.top}px`,
        height: `${WORKSPACE_RAIL_DROP_PREVIEW_HEIGHT}px`,
      }}
      aria-hidden="true"
    />
  );
}

/**
 * Render one side rail.
 *
 * @param props the side's state and callbacks
 * @returns the rail slot, whether the rail itself is visible or not
 */
export function WorkspaceRail(props: WorkspaceRailProps): ReactElement {
  const { side, visible, layout, content, labels } = props;
  const [previewWidth, setPreviewWidth] = useState<number | null>(null);
  const width = previewWidth ?? clampWorkspaceRailWidth(props.width);
  const localChannel = useRef<WorkspaceRailDragChannel | null>(null);
  const fallbackChannel = localChannel.current ?? createWorkspaceRailDragChannel();
  localChannel.current = fallbackChannel;
  const channel = props.dragChannel ?? fallbackChannel;
  const cardRefs = useRef(new Map<string, HTMLElement>());
  const detach = useRef<(() => void) | null>(null);
  const [preview, setPreview] = useState<WorkspaceRailDropPreview | null>(channel.preview());

  useEffect(() => {
    setPreview(channel.preview());

    return channel.subscribe(() => {
      setPreview(channel.preview());
    });
  }, [channel]);

  useEffect(() => {
    return () => {
      detach.current?.();
      detach.current = null;
    };
  }, []);

  useEffect(() => {
    const cardId = channel.pendingFocus();
    if (cardId === null) return;

    const node = cardRefs.current.get(cardId);
    if (node === undefined) return;

    channel.clearFocus();
    node.focus();
  });

  const railName = side === "left" ? labels.leftRail : labels.rightRail;

  const titleOf = (card: WorkspaceRailCard): string | null => {
    if (card.kind === "structure") return content.structure.title;

    return content.infoCards.find((info) => info.id === card.id)?.title ?? null;
  };

  const contentOf = (card: WorkspaceRailCard): ReactNode => {
    if (card.kind === "structure") {
      return (
        <>
          <div className="hz-workspace-rail__agent-head">{content.structure.header}</div>
          <div className="hz-workspace-rail__agent-sessions">{content.structure.body}</div>
        </>
      );
    }

    return content.infoCards.find((info) => info.id === card.id)?.content ?? null;
  };

  const known = layout[side].filter((card) => titleOf(card) !== null);
  // The structure group has no hidden state: a layout that reaches the view
  // still claiming one renders it visible rather than dropping the whole rail.
  const visibleCards = known.filter((card) => !card.hidden || card.kind === "structure");
  const hiddenCards = known.filter((card) => card.hidden && card.kind !== "structure");

  const commit = (next: WorkspaceRailLayout): void => {
    if (next !== layout) props.onLayoutChange(next);
  };

  const moveTo = (cardId: string, target: WorkspaceRailSide, index?: number): void => {
    const next = moveWorkspaceRailCard(layout, cardId, target, index);
    if (next === layout) return;
    if (target !== side) channel.requestFocus(cardId);
    commit(next);
  };

  /** Release the pointer drag, apply it once, and stop listening. */
  const finishDrag = (cardId: string, plan: WorkspaceRailDropPreview | null): void => {
    detach.current?.();
    detach.current = null;
    channel.setPreview(null);
    channel.end();
    if (plan === null) return;

    moveTo(cardId, plan.side, plan.index);
  };

  const startDrag = (event: ReactDragEvent<HTMLElement>, cardId: string): void => {
    channel.begin(cardId);
    channel.setPreview(null);
    event.stopPropagation();

    const transfer = event.dataTransfer;
    if (typeof transfer?.setData === "function") {
      try {
        transfer.setData(WORKSPACE_RAIL_CARD_DRAG_TYPE, cardId);
        transfer.effectAllowed = "move";
      } catch {
        // A synthetic event can refuse the custom type; the channel still carries
        // the id, so the drop does not depend on this succeeding.
      }
    }

    // One drag installs one listener set, on the rail the card came from: the
    // pointer may leave that rail for the other one or for the page area, and the
    // target is decided by distance rather than by which element is under it.
    detach.current?.();
    const onDragOver = (native: DragEvent): void => {
      if (channel.peek() !== cardId) return;

      const bounds = workspaceBounds();
      if (bounds === null || !insideBounds(bounds, native.clientX, native.clientY)) {
        channel.setPreview(null);
        return;
      }

      const targetSide = workspaceRailDropSide({
        pointerX: native.clientX,
        left: bounds.left,
        right: bounds.right,
        sourceSide: side,
      });
      channel.setPreview(planDrop(layout, targetSide, cardId, native.clientY));
      native.preventDefault();
    };
    const onDrop = (native: DragEvent): void => {
      if (channel.peek() !== cardId) return;

      const bounds = workspaceBounds();
      let plan: WorkspaceRailDropPreview | null = null;

      if (bounds !== null && insideBounds(bounds, native.clientX, native.clientY)) {
        const targetSide = workspaceRailDropSide({
          pointerX: native.clientX,
          left: bounds.left,
          right: bounds.right,
          sourceSide: side,
        });
        plan = planDrop(layout, targetSide, cardId, native.clientY);
        native.preventDefault();
      }

      finishDrag(cardId, plan);
    };
    const onDragEnd = (): void => {
      finishDrag(cardId, null);
    };

    document.addEventListener("dragover", onDragOver, true);
    document.addEventListener("drop", onDrop, true);
    document.addEventListener("dragend", onDragEnd, true);
    detach.current = () => {
      document.removeEventListener("dragover", onDragOver, true);
      document.removeEventListener("drop", onDrop, true);
      document.removeEventListener("dragend", onDragEnd, true);
    };
  };

  const toggleCollapsed = (card: WorkspaceRailCard): void => {
    commit(setWorkspaceRailCardCollapsed(layout, card.id, !card.collapsed));
  };

  const hide = (card: WorkspaceRailCard): void => {
    if (card.kind === "structure" || card.id === STRUCTURE_CARD_ID) return;
    commit(setWorkspaceRailCardHidden(layout, card.id, true));
  };

  const restore = (card: WorkspaceRailCard): void => {
    commit(setWorkspaceRailCardHidden(layout, card.id, false));
  };

  const cardItem = (card: WorkspaceRailCard): ReactElement => (
    <li key={card.id} className="hz-workspace-rail__card-item">
      <RailCardView
        card={card}
        title={titleOf(card) ?? card.id}
        content={contentOf(card)}
        side={side}
        labels={labels}
        register={(cardId, node) => {
          if (node === null) cardRefs.current.delete(cardId);
          else cardRefs.current.set(cardId, node);
        }}
        onDragStart={startDrag}
        onDragEnd={() => {
          finishDrag(card.id, null);
        }}
        onCollapse={() => {
          toggleCollapsed(card);
        }}
        onMove={(target) => {
          moveTo(card.id, target);
        }}
        onNudge={(delta) => {
          commit(nudgeWorkspaceRailCard(layout, card.id, delta));
        }}
        onHide={() => {
          hide(card);
        }}
        onOpenPage={() => {
          const info = content.infoCards.find((entry) => entry.id === card.id);
          const pageId = info?.pageId;
          const params = info?.pageParams?.();

          // A card that names neither keeps the one-argument call it always made:
          // the promotion is the card's own id, and a host callback that only
          // takes an id never sees a second or third argument it cannot use.
          if (pageId === undefined && params === undefined) {
            props.onCardToPage(card.id);
            return;
          }

          props.onCardToPage(card.id, pageId ?? card.id, params);
        }}
      />
    </li>
  );

  // The band is painted over the list, never inserted into it: an in-flow band
  // would push the following cards down and change the midlines the next pointer
  // move is compared against.
  const previewHere = preview !== null && preview.side === side && visible ? preview : null;
  const items = visibleCards.map(cardItem);

  return (
    <div
      className="hz-workspace-rail-slot"
      data-side={side}
      data-workspace-rail-slot=""
      data-testid={`workspace-rails-slot-${side}`}
    >
      {side === "right" ? (
        <RailHandle
          side={side}
          visible={visible}
          labels={labels}
          onToggle={() => {
            props.onVisibilityChange(side, !visible);
          }}
        />
      ) : null}
      <aside
        className="hz-workspace-rail"
        data-testid={`workspace-rails-rail-${side}`}
        data-side={side}
        data-workspace-rail={side}
        data-visible={visible ? "true" : "false"}
        data-width={width}
        data-resizing={previewWidth !== null ? "true" : undefined}
        style={{ width: visible ? `${width}px` : "0px" }}
        aria-label={railName}
        aria-hidden={!visible}
      >
        {visible ? (
          <div className="hz-workspace-rail__body">
            {visibleCards.length === 0 ? (
              <p className="hz-workspace-rail__empty">{labels.emptyRail}</p>
            ) : null}
            <div className="hz-workspace-rail__cards-wrap">
              <ol className="hz-workspace-rail__cards" data-workspace-rail-list={side}>
                {items}
              </ol>
              {previewHere === null ? null : (
                <DropPreview
                  side={side}
                  index={previewHere.index}
                  top={previewHere.top}
                  className="hz-workspace-rail__drop-preview"
                />
              )}
            </div>
            {hiddenCards.length === 0 ? null : (
              <section
                className="hz-workspace-rail__hidden"
                data-testid={`workspace-rails-hidden-${side}`}
                aria-label={labels.hiddenCards}
              >
                <h3 className="hz-workspace-rail__hidden-title">{labels.hiddenCards}</h3>
                <ul className="hz-workspace-rail__hidden-list">
                  {hiddenCards.map((card) => (
                    <li key={card.id}>
                      <button
                        type="button"
                        className="hz-workspace-rail__hidden-restore"
                        aria-label={workspaceRailLabel(labels.showCard, titleOf(card) ?? card.id)}
                        onClick={() => {
                          restore(card);
                        }}
                      >
                        {titleOf(card) ?? card.id}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        ) : null}
      </aside>
      {!visible && preview !== null && preview.side === side ? (
        <DropPreview
          side={side}
          index={preview.index}
          top={0}
          className="hz-workspace-rail__strip-preview"
        />
      ) : null}
      {visible && props.onResize !== undefined && (
        <WorkspaceRailResize
          side={side}
          width={width}
          label={workspaceRailLabel(labels.resizeRail ?? labels.region, railName)}
          min={WORKSPACE_RAIL_MIN_WIDTH}
          max={WORKSPACE_RAIL_MAX_WIDTH}
          clamp={clampWorkspaceRailWidth}
          preview={setPreviewWidth}
          commit={props.onResize}
        />
      )}
      {side === "left" ? (
        <RailHandle
          side={side}
          visible={visible}
          labels={labels}
          onToggle={() => {
            props.onVisibilityChange(side, !visible);
          }}
        />
      ) : null}
    </div>
  );
}
