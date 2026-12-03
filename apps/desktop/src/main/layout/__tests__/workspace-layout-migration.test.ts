/**
 * The startup layout migration: the transformation itself, the rail field it
 * consumes, and the path through the wiring's real store.
 *
 * Why the plan is tested without a store
 *   `planWorkspaceLayoutMigration` is the whole transformation and touches
 *   nothing, so every rule about what is removed and what is kept is asserted
 *   against documents a user can actually have on disk -- the untouched old
 *   first-run tree, a workspace the user worked in, an unknown page id, and
 *   documents carrying fields no version names. Asserting those through the
 *   store instead would hide which rule made a tab disappear behind a save.
 *
 * Why the wiring cases use a real directory
 *   The claim the shell makes at startup is "the file on disk was migrated before
 *   anything read it", and only the real store can prove it: a refused write, a
 *   version this build does not know, and the second launch that has nothing left
 *   to do are all facts about the file. The cases therefore write the legacy
 *   document themselves, drive `createLayoutWiring` over a temporary `userData`,
 *   and read the file back.
 *
 * What a passing suite here means
 *   Every case can be made to fail by removing the rule it names: dropping the
 *   seed test lets a user's conversation tab be deleted, dropping the selection
 *   repair leaves a dangling id, dropping the consumption order leaves the rail
 *   field cleared after a write that never landed, and dropping the "no write
 *   when nothing changed" rule rewrites the file on every launch.
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { layoutPath, validateLayoutDoc } from "@haruyuki/core";
import type {
  Frame,
  LayoutDoc,
  LayoutNode,
  LayoutPanel,
  LayoutSnapshotBody,
  LayoutTab,
} from "@haruyuki/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  WORKSPACE_DEFAULT_LAYOUT,
  WORKSPACE_MAIN_PANEL_ID,
} from "../../../shared/workspace-default-layout.js";
import {
  createLegacyLayoutDoc,
  MIXED_LAYOUT,
  PRESERVED_LAYOUT,
  PURE_SAMPLE_LAYOUT,
  UNKNOWN_PAGE_LAYOUT,
} from "../../__tests__/fixtures/workspace-default-layout.js";
import { PAGE_IDS } from "../catalog.js";
import {
  LAYOUT_MIGRATION_RAILS_FAILED,
  migrateWorkspaceLayout,
  planWorkspaceLayoutMigration,
} from "../workspace-layout-migration.js";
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

/** A field the version does not name, as the preserved document carries it. */
function unknownField(doc: LayoutDoc, field: string): unknown {
  return (doc as unknown as Record<string, unknown>)[field];
}

/** One legacy document carrying rail visibility in the preserved bag. */
function legacyWithRails(
  rails: Record<string, unknown>,
  extras: Record<string, unknown> = { writtenBy: "0.3.0" },
): LayoutDoc {
  return { ...PURE_SAMPLE_LAYOUT, extras: { ...extras, rails } };
}

const dirs: string[] = [];

/** A `userData` directory this test removes afterwards. */
function temporaryUserData(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "haruyuki-layout-migration-"));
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
function readLayout(userData: string): LayoutDoc & { readonly [field: string]: unknown } {
  return JSON.parse(readFileSync(layoutPath(userData, "desktop"), "utf8")) as LayoutDoc & {
    readonly [field: string]: unknown;
  };
}

/** A host that records the frames the wiring sends. */
function recordingHost(frames: Frame[]): { send(frame: Frame): void } {
  return { send: (frame) => frames.push(frame) };
}

describe("planWorkspaceLayoutMigration", () => {
  it("turns the untouched first-run tree into the empty main workspace", () => {
    const plan = planWorkspaceLayoutMigration(PURE_SAMPLE_LAYOUT);

    expect(plan.supported).toBe(true);
    expect(plan.changed).toBe(true);
    // Not "the same tree with three empty columns": the document a fresh
    // workspace starts from, which is what the old tree was standing in for.
    expect(plan.doc).toEqual(WORKSPACE_DEFAULT_LAYOUT);
    expect(validateLayoutDoc(plan.doc, PAGE_IDS).ok).toBe(true);
    expect(plan.counts).toEqual({
      removedTabs: 3,
      removedPanels: 2,
      collapsedSplits: 1,
      // The emptied main panel loses the selection that named the seed's tab.
      repairedSelections: 1,
    });
  });

  it("keeps the tabs the user opened beside the ones it retires", () => {
    const plan = planWorkspaceLayoutMigration(MIXED_LAYOUT);

    expect(tabIdsOf(plan.doc.root)).toEqual(["conversation-2", "patterns-1", "settings-1"]);
    expect(validateLayoutDoc(plan.doc, PAGE_IDS).ok).toBe(true);

    // The named conversation is the same tab object, so a prop it carries cannot
    // be lost by a copy that happens to be equal.
    const stored = tabsOf(MIXED_LAYOUT.root).find((tab) => tab.tabId === "conversation-2");
    const kept = tabsOf(plan.doc.root).find((tab) => tab.tabId === "conversation-2");

    expect(kept).toBe(stored);
    expect(kept).toEqual({
      tabId: "conversation-2",
      pageId: "conversation",
      props: { conversationId: "conv-42", agentId: "agent-7", followsWindow: true },
    });

    // The left column held nothing but the old navigation seed, so it was the
    // legacy rail container and is gone; its share went to the columns that hold
    // a page.
    expect(panelIdsOf(plan.doc.root)).toEqual(["center", "right"]);
    expect(plan.doc.activePanelId).toBe("center");
    expect(plan.counts).toEqual({
      removedTabs: 3,
      removedPanels: 1,
      collapsedSplits: 0,
      repairedSelections: 1,
    });
  });

  it("clears an untouched conversation seed and keeps its empty panel", () => {
    const legacy = createLegacyLayoutDoc({
      root: {
        type: "panel",
        id: "chat",
        tabs: [{ tabId: "conversation", pageId: "conversation" }],
        activeTabId: "conversation",
      },
    });

    const plan = planWorkspaceLayoutMigration(legacy);

    expect(plan.changed).toBe(true);
    // Only the seed goes. Replacing the whole tree with the default document
    // would drop a panel the user has -- and any field on it this build does not
    // name -- so the panel stays, empty, and the selection follows it.
    expect(plan.doc.root).toEqual({ type: "panel", id: "chat", tabs: [] });
    expect(plan.doc.activePanelId).toBe("chat");
    expect(validateLayoutDoc(plan.doc, PAGE_IDS).ok).toBe(true);
  });

  it("keeps a conversation tab that was opened with a conversation", () => {
    const named: LayoutTab = {
      tabId: "conversation",
      pageId: "conversation",
      props: { conversationId: "conv-9" },
    };
    const legacy = createLegacyLayoutDoc({
      root: {
        type: "split",
        orientation: "vertical",
        sizes: [0.5, 0.5],
        children: [
          { type: "panel", id: "top", tabs: [{ tabId: "conversation", pageId: "conversation" }] },
          { type: "panel", id: "bottom", tabs: [named] },
        ],
      },
    });

    const plan = planWorkspaceLayoutMigration(legacy);

    expect(tabIdsOf(plan.doc.root)).toEqual(["conversation"]);
    expect(tabsOf(plan.doc.root)[0]).toBe(named);
    expect(validateLayoutDoc(plan.doc, PAGE_IDS).ok).toBe(true);
  });

  it("preserves unknown fields at every level and the tab they belong to", () => {
    const plan = planWorkspaceLayoutMigration(PRESERVED_LAYOUT);

    expect(plan.doc.extras).toEqual({ writtenBy: "0.4.0", note: "kept verbatim" });
    expect(unknownField(plan.doc, "futureTopLevel")).toEqual({ enabled: true });
    expect(unknownField(plan.doc, "activeTabHistory")).toEqual(["conversation"]);

    const panel = panelById(plan.doc.root, "main");

    expect(panel?.extras).toEqual({ writtenBy: "0.4.0" });
    // The navigation seed goes; the conversation tab stays, with the per-tab bag
    // that made it a real tab in the first place.
    expect(tabIdsOf(plan.doc.root)).toEqual(["conversation"]);
    expect(tabsOf(plan.doc.root)[0]).toBe(tabsOf(PRESERVED_LAYOUT.root)[0]);
  });

  it("reports an unknown page id without removing its tab", () => {
    const plan = planWorkspaceLayoutMigration(UNKNOWN_PAGE_LAYOUT);

    expect(tabIdsOf(plan.doc.root)).toEqual(["future-1", "future-2", "memory-1"]);
    expect(plan.doc.activePanelId).toBe("main");
    expect(validateLayoutDoc(plan.doc, PAGE_IDS).ok).toBe(true);
  });

  it("repairs a dangling panel and tab selection instead of refusing the document", () => {
    const legacy = createLegacyLayoutDoc({
      activePanelId: "gone",
      root: {
        type: "split",
        orientation: "horizontal",
        sizes: [0.5, 0.5],
        children: [
          {
            type: "panel",
            id: "alpha",
            tabs: [
              { tabId: "conversation", pageId: "conversation" },
              { tabId: "settings-1", pageId: "settings", props: { section: "general" } },
            ],
            activeTabId: "conversation",
          },
          {
            type: "panel",
            id: "beta",
            tabs: [{ tabId: "patterns-1", pageId: "patterns", props: { sheet: "a" } }],
            activeTabId: "patterns-1",
          },
        ],
      },
    });

    const plan = planWorkspaceLayoutMigration(legacy);

    expect(plan.changed).toBe(true);
    // No "main" panel exists, so the fallback is the first panel in document order.
    expect(plan.doc.activePanelId).toBe("alpha");
    expect(panelById(plan.doc.root, "alpha")?.activeTabId).toBe("settings-1");
    expect(validateLayoutDoc(plan.doc, PAGE_IDS).ok).toBe(true);
  });

  it("leaves an emptied panel empty, with no selection pointing at nothing", () => {
    const legacy = createLegacyLayoutDoc({
      root: {
        type: "split",
        orientation: "horizontal",
        children: [
          {
            type: "panel",
            id: "empty",
            tabs: [{ tabId: "conversation", pageId: "conversation" }],
            activeTabId: "conversation",
          },
          {
            type: "panel",
            id: "work",
            tabs: [{ tabId: "settings-1", pageId: "settings", props: { section: "general" } }],
            activeTabId: "settings-1",
          },
        ],
      },
    });

    const plan = planWorkspaceLayoutMigration(legacy);

    expect(panelById(plan.doc.root, "empty")).toStrictEqual({
      type: "panel",
      id: "empty",
      tabs: [],
    });
    expect(panelById(plan.doc.root, "work")?.activeTabId).toBe("settings-1");
    expect(validateLayoutDoc(plan.doc, PAGE_IDS).ok).toBe(true);
  });

  it("recomputes the shares of a split that lost a child, keeping the total at one", () => {
    const plan = planWorkspaceLayoutMigration(MIXED_LAYOUT);
    const root = plan.doc.root;

    if (root.type !== "split")
      throw new Error("the mixed document migrates to a split of two panels");

    const sizes = root.sizes ?? [];

    expect(sizes).toHaveLength(2);
    expect(sizes.reduce((sum, share) => sum + share, 0)).toBeCloseTo(1, 6);
    expect(sizes[0]).toBeCloseTo(0.666667, 5);
    expect(sizes[1]).toBeCloseTo(0.333333, 5);
  });

  it("falls back to equal shares when the split had no sizes to scale", () => {
    const legacy = createLegacyLayoutDoc({
      root: {
        type: "split",
        orientation: "horizontal",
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

    expect(panelIdsOf(root)).toEqual(["first", "second"]);
    expect(root.sizes).toEqual([0.5, 0.5]);
  });

  it("treats exactly the frame's side pages as legacy rail containers", () => {
    // The frame's placement table is the authority for which sample pages are
    // rails; reading it as text keeps React out of this process, the same way the
    // default-layout test reads it.
    const registry = readFileSync(
      path.join(
        import.meta.dirname,
        "..",
        "..",
        "..",
        "..",
        "..",
        "..",
        "packages",
        "ui",
        "src",
        "frame",
        "registry.ts",
      ),
      "utf8",
    );
    const from = registry.indexOf("export const SAMPLE_PLACEMENTS");
    const to = registry.indexOf("\n);", from);

    expect(from).toBeGreaterThanOrEqual(0);
    expect(to).toBeGreaterThan(from);

    const side = [
      ...registry.slice(from, to).matchAll(/\["([a-z][a-z0-9-]+)", \{ zone: "side"/g),
    ].map((match) => match[1] as string);

    expect(side.sort()).toEqual(["nav", "tree"]);

    // A container of nothing but that seed is removed; a container of another
    // sample page is not, because that page is the middle area's own.
    for (const pageId of side) {
      const removed = planWorkspaceLayoutMigration(
        createLegacyLayoutDoc({
          root: { type: "panel", id: `legacy-${pageId}`, tabs: [{ tabId: pageId, pageId }] },
        }),
      );

      expect(removed.doc).toEqual(WORKSPACE_DEFAULT_LAYOUT);
    }

    const kept = planWorkspaceLayoutMigration(
      createLegacyLayoutDoc({
        root: {
          type: "split",
          orientation: "horizontal",
          children: [
            {
              type: "panel",
              id: "legacy-sample",
              tabs: [{ tabId: "patterns", pageId: "patterns" }],
            },
            {
              type: "panel",
              id: "work",
              tabs: [{ tabId: "settings-1", pageId: "settings", props: { section: "general" } }],
            },
          ],
        },
      }),
    );

    expect(panelIdsOf(kept.doc.root)).toEqual(["legacy-sample", "work"]);
  });

  it("leaves a document with nothing to migrate exactly as it was", () => {
    const plan = planWorkspaceLayoutMigration(WORKSPACE_DEFAULT_LAYOUT);

    expect(plan.supported).toBe(true);
    expect(plan.changed).toBe(false);
    // The same object, not a copy: "unchanged" is a fact about identity here.
    expect(plan.doc).toBe(WORKSPACE_DEFAULT_LAYOUT);

    const alreadyEmpty = createLegacyLayoutDoc({
      root: { type: "panel", id: WORKSPACE_MAIN_PANEL_ID, tabs: [] },
    });

    expect(planWorkspaceLayoutMigration(alreadyEmpty).doc).toBe(alreadyEmpty);
  });

  it("hands back a document of a version it does not know", () => {
    const future = { ...PURE_SAMPLE_LAYOUT, version: 2 } as unknown as LayoutDoc;
    const plan = planWorkspaceLayoutMigration(future);

    expect(plan.supported).toBe(false);
    expect(plan.changed).toBe(false);
    expect(plan.doc).toBe(future);
    expect(plan.railEvidence).toBeNull();
  });

  it("is stable on a second run", () => {
    const first = planWorkspaceLayoutMigration(MIXED_LAYOUT);
    const second = planWorkspaceLayoutMigration(first.doc);

    expect(second.changed).toBe(false);
    expect(second.doc).toBe(first.doc);
  });
});

describe("the rail visibility a legacy document carries", () => {
  it("persists both values, then clears the field that carried them", async () => {
    const legacy = legacyWithRails({ leftHidden: true, rightHidden: false });
    const migrateRailPreferences = vi.fn(async () => true);

    const result = await migrateWorkspaceLayout(legacy, { migrateRailPreferences });

    expect(migrateRailPreferences).toHaveBeenCalledTimes(1);
    expect(migrateRailPreferences).toHaveBeenCalledWith({ leftHidden: true, rightHidden: false });
    expect(result.consumedRailKeys).toEqual(["leftHidden", "rightHidden"]);
    expect(result.recoverable).toBe(false);
    expect(result.changed).toBe(true);
    expect(result.doc.extras).toEqual({ writtenBy: "0.3.0" });
  });

  it("keeps the field when the write refuses, and says the run is recoverable", async () => {
    const legacy = legacyWithRails({ leftHidden: true, rightHidden: false });
    const migrateRailPreferences = vi.fn(async () => false);

    const result = await migrateWorkspaceLayout(legacy, { migrateRailPreferences });

    expect(result.consumedRailKeys).toEqual([]);
    expect(result.recoverable).toBe(true);
    expect(result.doc.extras).toEqual({
      writtenBy: "0.3.0",
      rails: { leftHidden: true, rightHidden: false },
    });
  });

  it("keeps the field when the write throws, and names the reason", async () => {
    const log = vi.fn();
    const legacy = legacyWithRails({ leftHidden: false });
    const migrateRailPreferences = vi.fn(async () => {
      throw Object.assign(new Error("disk full"), { code: "PREFS_IO_ERROR" });
    });

    const result = await migrateWorkspaceLayout(legacy, { migrateRailPreferences, log });

    expect(result.consumedRailKeys).toEqual([]);
    expect(result.recoverable).toBe(true);
    expect(result.doc.extras).toEqual({ writtenBy: "0.3.0", rails: { leftHidden: false } });
    expect(log).toHaveBeenCalledWith(LAYOUT_MIGRATION_RAILS_FAILED, {
      fields: ["leftHidden"],
      reason: "PREFS_IO_ERROR",
    });
  });

  it("consumes nothing when no preference write is wired in", async () => {
    const legacy = { ...WORKSPACE_DEFAULT_LAYOUT, extras: { rails: { leftHidden: true } } };

    const result = await migrateWorkspaceLayout(legacy);

    expect(result.changed).toBe(false);
    expect(result.doc).toBe(legacy);
    expect(result.consumedRailKeys).toEqual([]);
    expect(result.recoverable).toBe(true);
  });

  it("writes no preference for a document that proves none", async () => {
    const migrateRailPreferences = vi.fn(async () => true);
    const legacy = createLegacyLayoutDoc({ extras: { writtenBy: "0.3.0" } });

    const result = await migrateWorkspaceLayout(legacy, { migrateRailPreferences });

    expect(migrateRailPreferences).not.toHaveBeenCalled();
    expect(result.consumedRailKeys).toEqual([]);
    expect(result.recoverable).toBe(false);
    expect(result.doc.extras).toEqual({ writtenBy: "0.3.0" });
  });

  it("takes only booleans as evidence and leaves the other members alone", async () => {
    const legacy = { ...WORKSPACE_DEFAULT_LAYOUT, extras: { rails: { rightHidden: "yes" } } };
    const migrateRailPreferences = vi.fn(async () => true);

    const withoutBoolean = await migrateWorkspaceLayout(legacy, { migrateRailPreferences });

    expect(migrateRailPreferences).not.toHaveBeenCalled();
    expect(withoutBoolean.doc).toBe(legacy);

    const mixed = {
      ...WORKSPACE_DEFAULT_LAYOUT,
      extras: { rails: { leftHidden: true, rightHidden: "yes" } },
    };
    const result = await migrateWorkspaceLayout(mixed, { migrateRailPreferences });

    expect(migrateRailPreferences).toHaveBeenCalledWith({ leftHidden: true });
    expect(result.consumedRailKeys).toEqual(["leftHidden"]);
    // The member this build cannot interpret is not evidence and stays for the
    // build that wrote it.
    expect(result.doc.extras).toEqual({ rails: { rightHidden: "yes" } });
  });

  it("does not offer the field when the document itself is not one this build reads", async () => {
    const future = {
      ...legacyWithRails({ leftHidden: true }),
      version: 2,
    } as unknown as LayoutDoc;
    const migrateRailPreferences = vi.fn(async () => true);

    const result = await migrateWorkspaceLayout(future, { migrateRailPreferences });

    expect(migrateRailPreferences).not.toHaveBeenCalled();
    expect(result.doc).toBe(future);
    expect(result.changed).toBe(false);
    expect(result.recoverable).toBe(false);
  });
});

describe("the migration through the wiring's store", () => {
  it("rewrites a legacy document before the channel reads it", async () => {
    const userData = temporaryUserData();
    const frames: Frame[] = [];

    writeLayout(userData, PURE_SAMPLE_LAYOUT);

    const wiring = await createLayoutWiring({
      userData,
      host: recordingHost(frames),
      knownPageIds: PAGE_IDS,
      defaultDoc: WORKSPACE_DEFAULT_LAYOUT,
    });

    expect(wiring.migration.state).toBe("migrated");
    expect(wiring.migration.failure).toBeNull();
    expect(readLayout(userData)).toEqual(WORKSPACE_DEFAULT_LAYOUT);

    wiring.publish();

    const body = frames[0]?.body as LayoutSnapshotBody;

    expect(frames).toHaveLength(1);
    expect(body.outcome).toBe("ok");
    expect(body.revision).toBe(1);
    expect(body.items).toEqual([WORKSPACE_DEFAULT_LAYOUT]);

    await wiring.close();
  });

  it("persists the rail values before it clears the field, and reports both", async () => {
    const userData = temporaryUserData();
    const frames: Frame[] = [];
    const seen: Array<LayoutDoc & { readonly [field: string]: unknown }> = [];

    writeLayout(userData, legacyWithRails({ leftHidden: true, rightHidden: false }));

    // The claim under test is the order: at the moment the preferences are
    // written, the document on disk still carries the field, so a crash between
    // the two steps loses nothing.
    const migrateRailPreferences = vi.fn(async () => {
      seen.push(readLayout(userData));

      return true;
    });

    const wiring = await createLayoutWiring({
      userData,
      host: recordingHost(frames),
      knownPageIds: PAGE_IDS,
      defaultDoc: WORKSPACE_DEFAULT_LAYOUT,
      migrateRailPreferences,
    });

    expect(seen).toHaveLength(1);
    expect(seen[0]?.extras).toEqual({
      writtenBy: "0.3.0",
      rails: { leftHidden: true, rightHidden: false },
    });
    expect(wiring.migration.state).toBe("migrated");
    expect(wiring.migration.consumedRailKeys).toEqual(["leftHidden", "rightHidden"]);
    expect(readLayout(userData).extras).toEqual({ writtenBy: "0.3.0" });

    await wiring.close();
  });

  it("reports a refused rail write as recoverable and finishes it on retry", async () => {
    const userData = temporaryUserData();
    const frames: Frame[] = [];
    let attempts = 0;

    writeLayout(userData, legacyWithRails({ leftHidden: true }));

    const wiring = await createLayoutWiring({
      userData,
      host: recordingHost(frames),
      knownPageIds: PAGE_IDS,
      defaultDoc: WORKSPACE_DEFAULT_LAYOUT,
      migrateRailPreferences: async () => {
        attempts += 1;

        return attempts > 1;
      },
    });

    // The structural part landed, the rail field did not: the report says which
    // step is outstanding and that another attempt can finish it.
    expect(wiring.migration.state).toBe("deferred");
    expect(wiring.migration.failure).toMatchObject({
      code: "LAYOUT_MIGRATION_PREFS_FAILED",
      phase: "preferences",
      recoverable: true,
    });
    expect(readLayout(userData).extras).toEqual({
      writtenBy: "0.3.0",
      rails: { leftHidden: true },
    });
    expect(readLayout(userData).root).toEqual(WORKSPACE_DEFAULT_LAYOUT.root);

    const retried = await wiring.migration.retry();

    expect(retried.state).toBe("migrated");
    expect(retried.consumedRailKeys).toEqual(["leftHidden"]);
    expect(readLayout(userData).extras).toEqual({ writtenBy: "0.3.0" });
    expect(wiring.migration.state).toBe("migrated");

    await wiring.close();
  });

  it("reports an unwired preference store instead of inventing a value", async () => {
    const userData = temporaryUserData();
    const frames: Frame[] = [];

    writeLayout(userData, legacyWithRails({ rightHidden: true }));

    const wiring = await createLayoutWiring({
      userData,
      host: recordingHost(frames),
      knownPageIds: PAGE_IDS,
      defaultDoc: WORKSPACE_DEFAULT_LAYOUT,
    });

    expect(wiring.migration.state).toBe("deferred");
    expect(wiring.migration.failure).toMatchObject({
      code: "LAYOUT_MIGRATION_PREFS_UNWIRED",
      phase: "preferences",
      recoverable: true,
    });
    expect(wiring.migration.consumedRailKeys).toEqual([]);
    expect(readLayout(userData).extras).toEqual({
      writtenBy: "0.3.0",
      rails: { rightHidden: true },
    });

    await wiring.close();
  });

  it("reports a refused write, keeps what it loaded, and writes on retry", async () => {
    const userData = temporaryUserData();
    const frames: Frame[] = [];
    const file = writeLayout(userData, legacyWithRails({ leftHidden: true }));
    let sabotaged = false;

    // The preference write runs after the load and before the document write, so
    // it is the one point where the test can make the save fail. Replacing the
    // layout path with a directory refuses the store's rename on every platform
    // this shell ships to -- a rename onto a directory is an error everywhere --
    // which keeps this case off a platform's own permission rules.
    const migrateRailPreferences = vi.fn(async () => {
      if (!sabotaged) {
        sabotaged = true;
        rmSync(file);
        mkdirSync(file);
      }

      return true;
    });

    const wiring = await createLayoutWiring({
      userData,
      host: recordingHost(frames),
      knownPageIds: PAGE_IDS,
      defaultDoc: WORKSPACE_DEFAULT_LAYOUT,
      migrateRailPreferences,
    });

    expect(wiring.migration.state).toBe("failed");
    expect(wiring.migration.failure).toMatchObject({
      code: "LAYOUT_IO_ERROR",
      phase: "save",
      recoverable: true,
    });
    // The document the store loaded was not replaced, and the atomic write
    // removed its own temporary sibling rather than leaving it behind.
    expect(readdirSync(path.dirname(file))).toEqual([path.basename(file)]);
    expect(readdirSync(file)).toEqual([]);

    rmSync(file, { recursive: true });

    const retried = await wiring.migration.retry();

    expect(retried.state).toBe("migrated");
    expect(retried.consumedRailKeys).toEqual(["leftHidden"]);
    expect(readLayout(userData)).toMatchObject({
      activePanelId: WORKSPACE_MAIN_PANEL_ID,
      extras: { writtenBy: "0.3.0" },
      root: WORKSPACE_DEFAULT_LAYOUT.root,
    });

    await wiring.close();
  });

  it("never overwrites a version it does not know", async () => {
    const userData = temporaryUserData();
    const frames: Frame[] = [];
    const future = { ...PURE_SAMPLE_LAYOUT, version: 2 };

    const file = writeLayout(userData, future);

    const wiring = await createLayoutWiring({
      userData,
      host: recordingHost(frames),
      knownPageIds: PAGE_IDS,
      defaultDoc: WORKSPACE_DEFAULT_LAYOUT,
    });

    expect(wiring.migration.state).toBe("deferred");
    expect(wiring.migration.failure).toMatchObject({
      code: "LAYOUT_UNSUPPORTED_VERSION",
      phase: "store",
      recoverable: false,
    });
    expect(readLayout(userData)).toEqual(future);
    // The bytes are still the newer build's document, including its version.
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ version: 2 });

    await wiring.close();
  });

  it("leaves a workspace with nothing to migrate without writing a file", async () => {
    const userData = temporaryUserData();
    const frames: Frame[] = [];

    const wiring = await createLayoutWiring({
      userData,
      host: recordingHost(frames),
      knownPageIds: PAGE_IDS,
      defaultDoc: WORKSPACE_DEFAULT_LAYOUT,
    });

    expect(wiring.migration.state).toBe("unchanged");
    expect(existsSync(layoutPath(userData, "desktop"))).toBe(false);

    await wiring.close();
  });

  it("finds nothing to do on the launch after a migration", async () => {
    const userData = temporaryUserData();
    const frames: Frame[] = [];

    writeLayout(userData, MIXED_LAYOUT);

    const migrateRailPreferences = vi.fn(async () => true);
    const first = await createLayoutWiring({
      userData,
      host: recordingHost(frames),
      knownPageIds: PAGE_IDS,
      defaultDoc: WORKSPACE_DEFAULT_LAYOUT,
      migrateRailPreferences,
    });

    expect(first.migration.state).toBe("migrated");

    const written = readFileSync(layoutPath(userData, "desktop"), "utf8");

    await first.close();

    const second = await createLayoutWiring({
      userData,
      host: recordingHost(frames),
      knownPageIds: PAGE_IDS,
      defaultDoc: WORKSPACE_DEFAULT_LAYOUT,
      migrateRailPreferences,
    });

    expect(second.migration.state).toBe("unchanged");
    // The same bytes: a launch with nothing to do does not rewrite the document,
    // and a second read does not reach for a preference that no longer exists.
    expect(readFileSync(layoutPath(userData, "desktop"), "utf8")).toBe(written);
    expect(migrateRailPreferences).not.toHaveBeenCalled();

    await second.close();
  });

  it("refuses to retry after the subsystem is closed", async () => {
    const userData = temporaryUserData();
    const frames: Frame[] = [];

    const wiring = await createLayoutWiring({
      userData,
      host: recordingHost(frames),
      knownPageIds: PAGE_IDS,
      defaultDoc: WORKSPACE_DEFAULT_LAYOUT,
    });

    await wiring.close();

    await expect(wiring.migration.retry()).rejects.toThrow(/after close/);
  });
});

describe("what the emptied tree keeps", () => {
  it("keeps an empty panel and the fields nobody here names once the seed is gone", () => {
    const legacy = createLegacyLayoutDoc({
      root: {
        type: "split",
        orientation: "horizontal",
        sizes: [0.25, 0.5, 0.25],
        children: [
          { type: "panel", id: "nav", tabs: [{ tabId: "nav", pageId: "nav" }] },
          {
            type: "panel",
            id: "empty",
            tabs: [],
            extras: { writtenBy: "0.3.0" },
            "x-panel": { pinned: true },
          },
          {
            type: "panel",
            id: "chat",
            tabs: [{ tabId: "conversation", pageId: "conversation" }],
            activeTabId: "conversation",
          },
        ],
      } as unknown as LayoutNode,
    });

    const plan = planWorkspaceLayoutMigration(legacy);
    const root = plan.doc.root;

    // The old three-column shell is not replaced with a new document when its
    // seed was all it held: the panels this build did not write stay where they
    // are, empty ones included, and the document remains valid.
    if (root.type !== "split") throw new Error("the two surviving panels keep the split");

    expect(panelIdsOf(root)).toEqual(["empty", "chat"]);

    const empty = panelById(root, "empty");

    expect(empty).toStrictEqual({
      type: "panel",
      id: "empty",
      tabs: [],
      extras: { writtenBy: "0.3.0" },
      "x-panel": { pinned: true },
    });
    expect(panelById(root, "chat")).toStrictEqual({ type: "panel", id: "chat", tabs: [] });

    const sizes = root.sizes ?? [];

    expect(sizes).toHaveLength(2);
    expect(sizes.every((size) => size > 0)).toBe(true);
    expect(sizes.reduce((sum, size) => sum + size, 0)).toBeCloseTo(1, 6);
    expect(plan.doc.activePanelId).toBe("empty");
    expect(validateLayoutDoc(plan.doc, PAGE_IDS).ok).toBe(true);
  });
});

describe("a legacy rail panel that carries a field nobody here names", () => {
  it("keeps the panel and its fields instead of removing a container of seeds", () => {
    const legacy = createLegacyLayoutDoc({
      root: {
        type: "panel",
        id: "legacy-rail",
        tabs: [{ tabId: "nav", pageId: "nav" }],
        extras: { writtenBy: "0.3.0" },
        "x-panel": { pinned: true },
      } as unknown as LayoutNode,
    });

    const plan = planWorkspaceLayoutMigration(legacy);

    // The seed tab is still retired, but only a container whose keys are all
    // known is a legacy rail this build can drop. A field this version does not
    // name belongs to somebody, so the panel and its fields stay -- empty, and
    // the selection follows it.
    expect(plan.changed).toBe(true);
    expect(panelIdsOf(plan.doc.root)).toEqual(["legacy-rail"]);
    expect(panelById(plan.doc.root, "legacy-rail")).toStrictEqual({
      type: "panel",
      id: "legacy-rail",
      tabs: [],
      extras: { writtenBy: "0.3.0" },
      "x-panel": { pinned: true },
    });
    expect(plan.counts.removedPanels).toBe(0);
    expect(plan.doc.activePanelId).toBe("legacy-rail");
    expect(validateLayoutDoc(plan.doc, PAGE_IDS).ok).toBe(true);
  });
});
