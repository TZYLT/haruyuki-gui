/**
 * Where a dragged rail card would land, from pointer geometry alone.
 *
 * Why this is a pure module
 *   The drop decision is the one part of the rails that is easy to get subtly
 *   wrong and hard to exercise through a DOM: edges, midlines, a tie on the
 *   centre line, a rail with no cards. Taking the numbers in and returning the
 *   answer makes every one of those a unit test instead of a click-through, and
 *   it keeps the component to reading boxes and calling this.
 *
 * Why the preview never feeds back into the decision
 *   The preview is painted out of flow (absolutely positioned inside the card
 *   list, see the component's stylesheet), so it cannot move a card's box, and
 *   this module never receives the previous preview in the first place: the
 *   position comes from the cards' own boxes and the pointer. That is what makes
 *   the same pointer coordinate resolve to the same target whichever preview was
 *   drawn just before it.
 *
 * Why the side is a distance
 *   The workspace is the span between the two rail slots, and the pointer may be
 *   over the page area in the middle of it. Left half or right half is decided by
 *   which edge is nearer. An exact tie -- the pointer on the centre line -- keeps
 *   the side the drag started on: either side is one pixel from flipping, so the
 *   gesture that arrived there decides, and a hand that is not moving cannot make
 *   the target flicker.
 *
 * Why the position is a midline count
 *   The dragged card is taken out of the target side first, then the pointer is
 *   compared against what is left. The card goes before the first card whose
 *   middle it has not passed and after the last one it has, so a card never jumps
 *   across its own slot while the pointer is still over it.
 */

import type { WorkspaceRailSide } from "./workspace-rail-layout.js";

/** The height of the one drop hint a drag draws, in CSS pixels. */
export const WORKSPACE_RAIL_DROP_PREVIEW_HEIGHT = 24;

/** Where a release would put the dragged card. */
export interface WorkspaceRailDropPreview {
  /** The rail the card would join. */
  readonly side: WorkspaceRailSide;
  /** Its position on that side once the dragged card is taken out of the list. */
  readonly index: number;
  /**
   * Where to paint the band inside the rail's card list, in CSS pixels.
   *
   * Measured from the list's own top edge; ignored by a collapsed rail, whose
   * band sits on the strip.
   */
  readonly top: number;
}

/** The rectangle a drag is measured inside: the span of the two rail slots. */
export interface WorkspaceRailDropBounds {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

/** One visible card's vertical box, as the pointer comparison needs it. */
export interface WorkspaceRailDropCard {
  readonly id: string;
  readonly top: number;
  readonly bottom: number;
}

/** Everything the plan is decided from; no preview state is part of it. */
export interface WorkspaceRailDropInput {
  /** The rail the pointer is over. */
  readonly side: WorkspaceRailSide;
  /** The card being dragged. */
  readonly sourceId: string;
  /** The target side's model order, source card included. */
  readonly model: readonly { readonly id: string }[];
  /** The target side's visible cards, in display order, source card included. */
  readonly cards: readonly WorkspaceRailDropCard[];
  /** The top edge of the card list the band is painted in, in viewport pixels. */
  readonly listTop: number;
  readonly pointerY: number;
}

/**
 * Which side a pointer is on, by its distance to the workspace's two edges.
 *
 * @param input the pointer's x, the workspace edges and the drag's own side
 * @returns the side the pointer is over
 */
export function workspaceRailDropSide(input: {
  readonly pointerX: number;
  readonly left: number;
  readonly right: number;
  readonly sourceSide: WorkspaceRailSide;
}): WorkspaceRailSide {
  const toLeft = input.pointerX - input.left;
  const toRight = input.right - input.pointerX;

  if (!(input.right > input.left)) return input.sourceSide;
  if (toLeft < toRight) return "left";
  if (toRight < toLeft) return "right";

  return input.sourceSide;
}

/**
 * How many card midlines a pointer has passed.
 *
 * @param midlines each card's centre y, in display order
 * @param pointerY the pointer's y
 * @returns the insertion position: 0 before the first card, the count after the last
 */
export function workspaceRailDropIndex(midlines: readonly number[], pointerY: number): number {
  let index = 0;

  for (const middle of midlines) {
    if (!(pointerY > middle)) break;
    index += 1;
  }

  return index;
}

/**
 * The band's offset inside the card list.
 *
 * Before a card it centres on that card's own gap; after the last one it sits at
 * the list's end. A list with no cards starts at its own top edge. The value is
 * never negative, so a list whose first card is already at the top edge still
 * paints its band inside the scroll container.
 *
 * @param cards the visible cards, in display order, source card already removed
 * @param at the insertion position among them
 * @param listTop the card list's top edge in viewport pixels
 * @returns the band's top offset in CSS pixels
 */
function bandTop(cards: readonly WorkspaceRailDropCard[], at: number, listTop: number): number {
  const anchor = cards[at];

  if (anchor !== undefined) {
    return Math.max(0, anchor.top - listTop - WORKSPACE_RAIL_DROP_PREVIEW_HEIGHT / 2);
  }

  const last = cards[cards.length - 1];

  return last === undefined ? 0 : Math.max(0, last.bottom - listTop);
}

/**
 * Read where a release at this pointer position would put the dragged card.
 *
 * The index is a position on the target side *without* the dragged card, which
 * is the index `moveWorkspaceRailCard` takes. A collapsed rail renders no card
 * positions, so its card list is empty and the card is appended; its band is
 * drawn on the strip and the offset is unused.
 *
 * @param input the side, the model order, the measured cards and the pointer
 * @returns the preview to publish; never null, because a side always takes a card
 */
export function workspaceRailDropPlan(input: WorkspaceRailDropInput): WorkspaceRailDropPreview {
  const model = input.model.filter((card) => card.id !== input.sourceId);
  const cards = input.cards.filter((card) => card.id !== input.sourceId);
  const midlines = cards.map((card) => (card.top + card.bottom) / 2);
  const at = workspaceRailDropIndex(midlines, input.pointerY);
  const top = bandTop(cards, at, input.listTop);

  const reference = cards[at];
  if (reference === undefined) return { side: input.side, index: model.length, top };

  const index = model.findIndex((card) => card.id === reference.id);

  return { side: input.side, index: index < 0 ? model.length : index, top };
}
