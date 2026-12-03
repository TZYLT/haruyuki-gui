// @vitest-environment node
/**
 * The rail drop rule: side by distance, position by midlines, and the band's
 * offset.
 *
 * The component only measures boxes; every decision is here, so every edge case
 * is a plain function call: a pointer on the centre line, a rail with no cards,
 * the dragged card's own midline, and the band's offset with no preview state
 * anywhere in the input. The repeated-call cases are the preview-independence
 * guarantee stated as a test: the same numbers answer the same thing however
 * many times they are asked.
 */

import { describe, expect, it } from "vitest";

import {
  WORKSPACE_RAIL_DROP_PREVIEW_HEIGHT,
  workspaceRailDropIndex,
  workspaceRailDropPlan,
  workspaceRailDropSide,
  type WorkspaceRailDropCard,
} from "../workspace-rail-drop.js";

/** @param id the card id @param top its box's top @param bottom its box's bottom @returns a measured card */
function card(id: string, top: number, bottom: number): WorkspaceRailDropCard {
  return { id, top, bottom };
}

describe("workspaceRailDropSide", () => {
  it("puts the pointer on the side it is nearer to", () => {
    const edges = { left: 0, right: 1000 };

    expect(workspaceRailDropSide({ ...edges, pointerX: 10, sourceSide: "right" })).toBe("left");
    expect(workspaceRailDropSide({ ...edges, pointerX: 999, sourceSide: "left" })).toBe("right");
    expect(workspaceRailDropSide({ ...edges, pointerX: 499, sourceSide: "right" })).toBe("left");
    expect(workspaceRailDropSide({ ...edges, pointerX: 501, sourceSide: "left" })).toBe("right");
  });

  it("keeps the drag's own side on the exact centre line, whichever side that is", () => {
    const edges = { left: 0, right: 1000 };

    expect(workspaceRailDropSide({ ...edges, pointerX: 500, sourceSide: "left" })).toBe("left");
    expect(workspaceRailDropSide({ ...edges, pointerX: 500, sourceSide: "right" })).toBe("right");
  });

  it("falls back to the drag's own side when the workspace has no width", () => {
    expect(workspaceRailDropSide({ pointerX: 4, left: 4, right: 4, sourceSide: "right" })).toBe(
      "right",
    );
  });
});

describe("workspaceRailDropIndex", () => {
  it("counts the midlines a pointer has passed, and stops at the end", () => {
    const midlines = [70, 190, 310];

    expect(workspaceRailDropIndex(midlines, 10)).toBe(0);
    expect(workspaceRailDropIndex(midlines, 70)).toBe(0);
    expect(workspaceRailDropIndex(midlines, 130)).toBe(1);
    expect(workspaceRailDropIndex(midlines, 250)).toBe(2);
    expect(workspaceRailDropIndex(midlines, 900)).toBe(3);
    expect(workspaceRailDropIndex([], 300)).toBe(0);
  });
});

describe("workspaceRailDropPlan", () => {
  const model = [{ id: "a" }, { id: "b" }, { id: "c" }];
  const cards = [card("a", 0, 100), card("b", 120, 220), card("c", 240, 340)];

  it("inserts at the head, between cards and at the tail by the pointer's midline", () => {
    const at = (pointerY: number): number =>
      workspaceRailDropPlan({
        side: "left",
        sourceId: "b",
        model,
        cards,
        listTop: 0,
        pointerY,
      }).index;

    expect(at(10)).toBe(0);
    expect(at(110)).toBe(1);
    expect(at(300)).toBe(2);
    expect(at(400)).toBe(2);
  });

  it("removes the dragged card from both the model and the measured cards", () => {
    // The dragged card (b) spans 120-220, so c's midline (290) is below it and
    // b's own midline is 170. Both probes below are past b's midline -- the
    // region where an implementation that kept the source card in the list
    // would anchor on b itself and answer one position too far:
    //
    //   180: kept   -> b's midline passed, c's not -> index 2 (after c)
    //        removed -> a's midline passed, c's not -> index 1 (between a and c)
    //   250: kept   -> index 2; removed -> index 1
    //
    // The earlier probe at the exact midline (170) could not tell the two apart:
    // `pointerY > middle` is false for the source card's own midline, so the
    // guarded and unguarded answers coincide there. These two do not.
    const planAt = (pointerY: number): number =>
      workspaceRailDropPlan({ side: "left", sourceId: "b", model, cards, listTop: 0, pointerY })
        .index;

    // Only a and c remain; the pointer has passed a's midline (50) but not c's
    // (290), so the card goes between them -- model index 1 after b is taken out
    // of [a, b, c].
    expect(planAt(180)).toBe(1);
    expect(planAt(250)).toBe(1);
  });

  it("appends in a rail with no measured cards", () => {
    const plan = workspaceRailDropPlan({
      side: "right",
      sourceId: "a",
      model: [{ id: "x" }, { id: "y" }],
      cards: [],
      listTop: 0,
      pointerY: 300,
    });

    expect(plan).toMatchObject({ side: "right", index: 2, top: 0 });
  });

  it("paints the band in the list, out of the way of the head and the cards", () => {
    // The dragged card is not one of the measured cards here, so every midline
    // in `cards` is an anchor.
    const head = workspaceRailDropPlan({
      side: "left",
      sourceId: "z",
      model,
      cards,
      listTop: 20,
      pointerY: 10,
    });
    expect(head.top).toBe(0);

    const middle = workspaceRailDropPlan({
      side: "left",
      sourceId: "z",
      model,
      cards,
      listTop: 20,
      pointerY: 150,
    });
    expect(middle.index).toBe(1);
    expect(middle.top).toBe(cards[1]!.top - 20 - WORKSPACE_RAIL_DROP_PREVIEW_HEIGHT / 2);

    const tail = workspaceRailDropPlan({
      side: "left",
      sourceId: "z",
      model,
      cards,
      listTop: 20,
      pointerY: 900,
    });
    expect(tail.index).toBe(3);
    expect(tail.top).toBe(cards[2]!.bottom - 20);
  });

  it("answers the same thing however many times it is asked", () => {
    // No preview state is part of the input, so a drawn band cannot change the
    // next answer. The test states that as repeatability rather than as a
    // comment: the same box in, the same plan out.
    const input = { side: "left" as const, sourceId: "b", model, cards, listTop: 0, pointerY: 170 };
    const first = workspaceRailDropPlan(input);

    for (let repeat = 0; repeat < 5; repeat += 1) {
      expect(workspaceRailDropPlan(input)).toEqual(first);
    }
  });
});
