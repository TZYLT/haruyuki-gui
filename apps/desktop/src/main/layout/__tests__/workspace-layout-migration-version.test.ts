/**
 * The migration's version guard follows the protocol's document version.
 *
 * Why this file mocks the protocol constant
 *   The guard is the line that decides whether a document on disk may be
 *   rewritten, so it must read `LAYOUT_DOC_VERSION` rather than a literal `1`.
 *   With the real constant those two spellings are indistinguishable, which is
 *   exactly how the hardcoded comparison survives review. The mock moves the
 *   current version to 2: a guard that follows the constant accepts it, and a
 *   literal `1` does not.
 *
 * What the mock does not change
 *   The layout store's own version ladder is tested with the real constant in
 *   core. This file only pins the migration's guard, which runs on a document the
 *   store has already accepted.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@haruyuki/protocol", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@haruyuki/protocol")>();

  return { ...actual, LAYOUT_DOC_VERSION: 2 };
});

import { LAYOUT_DOC_VERSION } from "@haruyuki/protocol";
import type { LayoutDoc } from "@haruyuki/protocol";

import { WORKSPACE_DEFAULT_LAYOUT } from "../../../shared/workspace-default-layout.js";
import { planWorkspaceLayoutMigration } from "../workspace-layout-migration.js";

describe("the document version the migration accepts", () => {
  it("takes the current version from the protocol instead of a literal", () => {
    expect(LAYOUT_DOC_VERSION).toBe(2);

    // The default document is written at the protocol's version; the migration
    // has to accept it wherever that version moves.
    expect(planWorkspaceLayoutMigration(WORKSPACE_DEFAULT_LAYOUT).supported).toBe(true);

    // Anything else is a document this build must not rewrite.
    const older = { ...WORKSPACE_DEFAULT_LAYOUT, version: 1 } as unknown as LayoutDoc;
    const olderPlan = planWorkspaceLayoutMigration(older);

    expect(olderPlan.supported).toBe(false);
    expect(olderPlan.changed).toBe(false);
    expect(olderPlan.doc).toBe(older);
  });
});
