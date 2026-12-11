/**
 * The rail layout's structure-card rule at the model boundary.
 *
 * `agent-sessions` is the Agent header and the conversation list in one unit,
 * so a layout must never be able to hide it: losing it removes the whole group
 * from the rail and leaves the "Hidden cards" list as the only way back. These
 * cases pin the rule where the shell reads and writes the stored value; the
 * component half lives beside the component's own tests.
 */

import { describe, expect, it } from "vitest";

import {
  STRUCTURE_CARD_ID,
  WORKSPACE_RAIL_EXTRAS_KEY,
  WORKSPACE_RAIL_LAYOUT_VERSION,
  defaultWorkspaceRailLayout,
  readWorkspaceRailLayout,
  setWorkspaceRailCardHidden,
  writeWorkspaceRailLayout,
  type WorkspaceRailCard,
  type WorkspaceRailLayout,
} from "../workspace-rail-layout.js";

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

/** @param left the left side @param right the right side @returns a version-1 layout */
function layout(left: WorkspaceRailCard[], right: WorkspaceRailCard[] = []): WorkspaceRailLayout {
  return { version: WORKSPACE_RAIL_LAYOUT_VERSION, left, right, extras: {} };
}

/** @param extras a written bag @returns the stored structure card as plain JSON */
function storedStructure(extras: Record<string, unknown>): Record<string, unknown> {
  const value = extras[WORKSPACE_RAIL_EXTRAS_KEY] as Record<string, unknown>;
  const left = value["left"] as Array<Record<string, unknown>>;

  return left.find((card) => card["id"] === STRUCTURE_CARD_ID) ?? {};
}

describe("the structure card's hidden state", () => {
  it("is refused by the card mutator and leaves the layout untouched", () => {
    const start = defaultWorkspaceRailLayout(["usage"]);

    expect(setWorkspaceRailCardHidden(start, STRUCTURE_CARD_ID, true)).toBe(start);
    expect(setWorkspaceRailCardHidden(start, STRUCTURE_CARD_ID, true).left[0]?.hidden).toBe(false);

    const infoHidden = setWorkspaceRailCardHidden(start, "usage", true);
    expect(infoHidden.left[1]?.hidden).toBe(true);
    expect(infoHidden.left[0]?.hidden).toBe(false);
  });

  it("is persisted visible even when a caller hands the writer a hidden one", () => {
    const written = writeWorkspaceRailLayout(
      {},
      layout([structure({ hidden: true }), info("usage")]),
    );
    expect(written.status).toBe("written");
    if (written.status !== "written") return;

    expect(storedStructure(written.extras)["hidden"]).toBe(false);

    const read = readWorkspaceRailLayout(written.extras);
    expect(read.status).toBe("ok");
    if (read.status !== "ok") return;
    expect(read.layout.left[0]?.hidden).toBe(false);
  });

  it("is corrected to visible when an older value stored it hidden", () => {
    const older = {
      [WORKSPACE_RAIL_EXTRAS_KEY]: {
        version: WORKSPACE_RAIL_LAYOUT_VERSION,
        left: [{ id: STRUCTURE_CARD_ID, kind: "structure", hidden: true }, { id: "usage" }],
        right: [],
      },
    };

    const read = readWorkspaceRailLayout(older);
    expect(read.status).toBe("ok");
    if (read.status !== "ok") return;
    expect(read.layout.left[0]?.hidden).toBe(false);

    const written = writeWorkspaceRailLayout(older, read.layout);
    expect(written.status).toBe("written");
    if (written.status !== "written") return;
    expect(storedStructure(written.extras)["hidden"]).toBe(false);
  });

  it("still hides and restores an info card", () => {
    const hidden = setWorkspaceRailCardHidden(defaultWorkspaceRailLayout(["usage"]), "usage", true);

    const written = writeWorkspaceRailLayout({}, hidden);
    expect(written.status).toBe("written");
    if (written.status !== "written") return;

    const read = readWorkspaceRailLayout(written.extras);
    expect(read.status).toBe("ok");
    if (read.status !== "ok") return;
    expect(read.layout.left[1]?.hidden).toBe(true);

    expect(setWorkspaceRailCardHidden(read.layout, "usage", false).left[1]?.hidden).toBe(false);
  });
});

describe("where an info card starts", () => {
  it("places the file tree on the right and the conversation cards on the left", () => {
    const start = defaultWorkspaceRailLayout(["context", "files", "usage"]);

    expect(start.left.map((card) => card.id)).toEqual([STRUCTURE_CARD_ID, "context", "usage"]);
    expect(start.right.map((card) => card.id)).toEqual(["files"]);
  });

  it("completes an older document with the new card on its default side", () => {
    // A layout written before the file tree existed names only the older cards.
    // Reading it completes the known set, and the new card lands on the right
    // rather than being appended to the navigation column.
    const written = writeWorkspaceRailLayout({}, layout([structure(), info("usage")]));
    expect(written.status).toBe("written");
    if (written.status !== "written") return;

    const read = readWorkspaceRailLayout(written.extras, ["usage", "files"]);
    expect(read.status).toBe("ok");
    if (read.status !== "ok") return;

    expect(read.layout.left.map((card) => card.id)).toEqual([STRUCTURE_CARD_ID, "usage"]);
    expect(read.layout.right.map((card) => card.id)).toEqual(["files"]);
  });
});
