/**
 * The repair half of the startup migration: the duplicate-tab-id document a load
 * had to fix, and the shares a split writes.
 *
 * Why this is a file of its own
 *   `workspace-layout-migration.test.ts` owns what the migration does to a
 *   document that is structurally sound -- retiring the old seed, keeping the
 *   user's panels, the rail field it consumes. The cases here are about the two
 *   places where the write could still fail: a document the validator refused
 *   because two tabs share an id, which the store repairs before the migration
 *   sees it, and a split whose surviving shares round to zero. Keeping them
 *   apart keeps each suite readable and keeps both files inside the source-size
 *   limit without dropping a case.
 *
 * Why the wiring cases use a real directory
 *   "The original was backed up and the user's tab survived the write" is a fact
 *   about the file on disk, so these cases write the legacy document themselves,
 *   drive `createLayoutWiring` over a temporary `userData`, and read the bytes
 *   back. The share cases are pure: `planWorkspaceLayoutMigration` touches
 *   nothing, and the assertion is that the document it returns is one the
 *   validator and the store both accept.
 */

import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { backupPrefix, layoutPath, validateLayoutDoc } from "@haruyuki/core";
import type { Frame, LayoutDoc, LayoutNode, LayoutPanel, LayoutTab } from "@haruyuki/protocol";
import { afterEach, describe, expect, it } from "vitest";

import { WORKSPACE_DEFAULT_LAYOUT } from "../../../shared/workspace-default-layout.js";
import {
  createLegacyLayoutDoc,
  DUPLICATE_TAB_ID_LAYOUT,
} from "../../__tests__/fixtures/workspace-default-layout.js";
import { PAGE_IDS } from "../catalog.js";
import { planWorkspaceLayoutMigration } from "../workspace-layout-migration.js";
import { createLayoutWiring } from "../wiring.js";

/** Every tab in the document, in document order. */
function tabsOf(node: LayoutNode): LayoutTab[] {
  if (node.type === "panel") return [...node.tabs];

  return node.children.flatMap((child) => tabsOf(child));
}

/** The document's tabs as ids, in document order. */
function tabIdsOf(node: LayoutNode): string[] {
  return tabsOf(node).map((tab) => tab.tabId);
}

/** Every panel id in document order. */
function panelIdsOf(node: LayoutNode): string[] {
  if (node.type === "panel") return [node.id];

  return node.children.flatMap((child) => panelIdsOf(child));
}

/** The panel with this id, or undefined when the document no longer has it. */
function panelById(node: LayoutNode, id: string): LayoutPanel | undefined {
  if (node.type === "panel") return node.id === id ? node : undefined;

  for (const child of node.children) {
    const found = panelById(child, id);

    if (found !== undefined) return found;
  }

  return undefined;
}

const dirs: string[] = [];

/** A `userData` directory this test removes afterwards. */
function temporaryUserData(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "haruyuki-layout-migration-repair-"));
  dirs.push(dir);

  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Write a layout document where the store will look for it. */
function writeLayout(userData: string, doc: unknown): string {
  const file = layoutPath(userData, "desktop");

  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(doc));

  return file;
}

/** The layout document on disk, as the next launch would read it. */
function readLayout(userData: string): LayoutDoc {
  return JSON.parse(readFileSync(layoutPath(userData, "desktop"), "utf8")) as LayoutDoc;
}

/** A host that records the frames the wiring sends. */
function recordingHost(frames: Frame[]): { send(frame: Frame): void } {
  return { send: (frame) => frames.push(frame) };
}

describe("the shares a migrated split writes", () => {
  it("keeps every surviving share above zero when one weight is tiny", () => {
    const legacy = createLegacyLayoutDoc({
      root: {
        type: "split",
        orientation: "horizontal",
        sizes: [0.5, 0.5, 1e-9],
        children: [
          { type: "panel", id: "nav", tabs: [{ tabId: "nav", pageId: "nav" }] },
          {
            type: "panel",
            id: "first",
            tabs: [{ tabId: "settings-1", pageId: "settings", props: { section: "general" } }],
          },
          {
            type: "panel",
            id: "second",
            tabs: [{ tabId: "patterns-1", pageId: "patterns", props: { sheet: "b" } }],
          },
        ],
      },
    });

    const plan = planWorkspaceLayoutMigration(legacy);
    const root = plan.doc.root;

    if (root.type !== "split") throw new Error("two panels remain, so the split remains");

    const sizes = root.sizes ?? [];

    expect(sizes).toHaveLength(2);
    // Proportionality survives the rounding, but the validator's rule that a
    // share is positive does not: a zero share makes the document unloadable and
    // the migration would fail on every start.
    expect(sizes.every((size) => size > 0)).toBe(true);
    expect(sizes[0]).toBeGreaterThan(sizes[1] as number);
    expect(sizes.reduce((sum, size) => sum + size, 0)).toBeCloseTo(1, 6);
    expect(validateLayoutDoc(plan.doc, PAGE_IDS).ok).toBe(true);
  });
});

describe("a document with a repeated tab id through the wiring", () => {
  it("keeps the user's tab, retires the seed and backs the original up", async () => {
    const userData = temporaryUserData();
    const frames: Frame[] = [];
    const file = writeLayout(userData, DUPLICATE_TAB_ID_LAYOUT);
    const original = readFileSync(file, "utf8");

    const wiring = await createLayoutWiring({
      userData,
      host: recordingHost(frames),
      knownPageIds: PAGE_IDS,
      defaultDoc: WORKSPACE_DEFAULT_LAYOUT,
    });

    // The load repaired the collision instead of falling back, so the migration
    // has the document to work on and writes it.
    expect(wiring.migration.state).toBe("migrated");
    expect(wiring.migration.failure).toBeNull();

    const onDisk = readLayout(userData);

    expect(validateLayoutDoc(onDisk, PAGE_IDS).ok).toBe(true);
    expect(panelIdsOf(onDisk.root)).toEqual(["top", "bottom"]);
    // The untouched conversation seed is gone; the user's copy is still there,
    // with the params it was opened with. Only the id of the later copy moved.
    expect(tabIdsOf(onDisk.root)).toEqual(["settings-1", "conversation-2"]);
    expect(panelById(onDisk.root, "bottom")?.activeTabId).toBe("conversation-2");
    expect(tabsOf(onDisk.root).find((tab) => tab.tabId === "conversation-2")?.props).toEqual({
      conversationId: "conv-9",
    });

    // The bytes the load found are still readable in a corruption backup.
    const backups = readdirSync(path.dirname(file)).filter((name) =>
      name.startsWith(backupPrefix("desktop")),
    );

    expect(backups).toHaveLength(1);
    expect(readFileSync(path.join(path.dirname(file), backups[0] as string), "utf8")).toBe(
      original,
    );

    const written = readFileSync(file, "utf8");

    await wiring.close();

    // Second start: nothing to migrate, and the document is not rewritten.
    const second = await createLayoutWiring({
      userData,
      host: recordingHost(frames),
      knownPageIds: PAGE_IDS,
      defaultDoc: WORKSPACE_DEFAULT_LAYOUT,
    });

    expect(second.migration.state).toBe("unchanged");
    expect(readFileSync(file, "utf8")).toBe(written);

    await second.close();
  });

  it("does not fail every start on a split whose surviving share is tiny", async () => {
    const userData = temporaryUserData();
    const frames: Frame[] = [];

    writeLayout(
      userData,
      createLegacyLayoutDoc({
        root: {
          type: "split",
          orientation: "horizontal",
          sizes: [0.5, 0.5, 1e-9],
          children: [
            { type: "panel", id: "nav", tabs: [{ tabId: "nav", pageId: "nav" }] },
            {
              type: "panel",
              id: "first",
              tabs: [{ tabId: "settings-1", pageId: "settings", props: { section: "general" } }],
            },
            {
              type: "panel",
              id: "second",
              tabs: [{ tabId: "patterns-1", pageId: "patterns", props: { sheet: "b" } }],
            },
          ],
        },
      }),
    );

    const wiring = await createLayoutWiring({
      userData,
      host: recordingHost(frames),
      knownPageIds: PAGE_IDS,
      defaultDoc: WORKSPACE_DEFAULT_LAYOUT,
    });

    // The store refuses a document with a zero share, so before the fix this
    // report read `failed` with `recoverable: false` on every start.
    expect(wiring.migration.state).toBe("migrated");

    const onDisk = readLayout(userData);

    expect(validateLayoutDoc(onDisk, PAGE_IDS).ok).toBe(true);

    if (onDisk.root.type !== "split") throw new Error("two panels remain, so the split remains");

    expect((onDisk.root.sizes ?? []).every((size) => size > 0)).toBe(true);

    await wiring.close();
  });
});
