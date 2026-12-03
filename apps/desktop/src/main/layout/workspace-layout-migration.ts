/**
 * The startup migration for a layout document an older build wrote.
 *
 * What this module is for
 *   The workspace used to start with three seeded columns -- navigation, a
 *   conversation, a tree -- and the first run wrote those tabs into the saved
 *   document. The workspace now starts as one empty main area whose side rails
 *   the shell draws itself, so a document from the older build would paint
 *   columns nothing has a page for. This module is the one place that turns such
 *   a document into the current shape, and it does so under one rule: only what
 *   the document itself proves is removed.
 *
 * The evidence, and nothing else
 *   An untouched tab from the old first-run seed is exactly the tab the seed
 *   wrote, and `shared/workspace-default-layout.ts` owns that test: its page is a
 *   sample page, its id is that page id, it carries no page props and no per-tab
 *   fields, and it is not hidden. A tab that merely looks like a sample -- the
 *   same page under another id, page props, a hidden flag -- is the user's tab
 *   and is kept exactly as stored, parameters included. Where the evidence is not
 *   conclusive the document is left alone, because keeping a tab the user may
 *   have opened is a nuisance while removing one they did open is data loss.
 *
 *   Two consequences follow, and they are the whole transformation:
 *
 *   - the seed's own tabs are dropped from every panel;
 *   - a panel that held nothing but the seed's side-rail tabs is a legacy rail
 *     container rather than user content. The shell draws those rails, so the
 *     empty container is removed and the split above it drops the share the
 *     container used. A panel that carries any field this version does not name
 *     is never removed: an unknown field belongs to somebody, and the layout
 *     layer's contract is to preserve it.
 *
 *   Everything else stays: real tabs and their props, unknown page ids (the
 *   layout store still reports them and never drops them), unknown fields at
 *   every level, and every panel that held anything else. An empty panel is a
 *   legal document, so a panel that was already empty is not "tidied away".
 *
 * The shape the result takes
 *   The panels and the nesting are kept, whether or not anything is left in
 *   them: an empty panel is a legal document, and the tree a user has is theirs
 *   even when the seed was all it held. Only the shares of a split that lost a
 *   child are recomputed, so a split's sizes still add up to one and no share is
 *   written as zero; a split left with one child becomes that child. The one
 *   exception is a tree with no panel worth keeping at all -- every node was a
 *   legacy rail container -- because a document needs a root: that document
 *   becomes the current workspace default, one empty `main` panel.
 *
 *   Selections are repaired, never refused: an `activePanelId` or panel
 *   `activeTabId` that names something no longer there falls back to `main` when
 *   that panel exists and to the first panel in document order otherwise, and a
 *   panel with no tabs loses the selection rather than pointing at nothing.
 *
 * Rail visibility
 *   A document of this version can carry a field nothing here names only inside
 *   its preserved `extras` bag, which is exactly where an older build's own
 *   field lives after this version read the file and kept it verbatim. The one
 *   such field this migration consumes is `extras.rails`, whose optional
 *   `leftHidden`/`rightHidden` booleans are the side-rail visibility the
 *   preferences file now owns.
 *
 *   Three rules keep that honest:
 *
 *   - no field, no call: a document without the field, or with members that are
 *     not booleans, writes no preference and is not given one. A visibility
 *     invented from nothing would silently open or close a rail the user never
 *     touched;
 *   - the field is cleared only after the values reached the preferences file.
 *     A refused or throwing write keeps the document exactly as it was, reports
 *     `recoverable` and leaves the next start to try again;
 *   - a member that is not a boolean is not evidence and is not consumed. It is
 *     preserved for the build that understands it.
 *
 * Purity
 *   `planWorkspaceLayoutMigration` is the whole transformation and touches
 *   nothing: no clock, no disk, no global. `migrateWorkspaceLayout` is that plan
 *   plus one injected call -- the caller's preference write -- so this module
 *   performs no I/O of its own and the document is written by the layout store,
 *   which is the only writer. A document this build cannot read (a version it
 *   does not know) is handed back untouched: the store owns the "unknown version
 *   is never overwritten" rule, and nothing here may consume a field from a file
 *   that will not be written.
 */

import { LAYOUT_DOC_VERSION } from "@haruyuki/protocol";
import type {
  LayoutDoc,
  LayoutNode,
  LayoutPanel,
  LayoutSplit,
  LayoutTab,
} from "@haruyuki/protocol";

import {
  isSeededSampleTab,
  WORKSPACE_MAIN_PANEL_ID,
} from "../../shared/workspace-default-layout.js";

/**
 * The sample pages the shell draws as side rails. A panel that held only these
 * as untouched seeds was the old build's rail container, not a page container.
 *
 * The two ids are the only sample placements the frame registers with zone
 * "side"; the test beside this module reads that table and fails if the two
 * lists ever disagree, so this copy cannot drift into removing a panel it should
 * have kept.
 */
const LEGACY_SIDE_RAIL_PAGE_IDS: ReadonlySet<string> = new Set(["nav", "tree"]);

/**
 * The document-level field this migration consumes: side-rail visibility an
 * older build left in the preserved `extras` bag.
 */
const LEGACY_RAIL_FIELD = "rails";

/** The rail visibility fields, in the order they are reported and consumed. */
const RAIL_FIELDS = ["leftHidden", "rightHidden"] as const;

/** One rail visibility field, as the injected preference write receives it. */
export type RailPreferenceField = (typeof RAIL_FIELDS)[number];

/** The fields a panel may carry and still be a container of nothing but the seed. */
const PANEL_KEYS: ReadonlySet<string> = new Set(["type", "id", "tabs", "activeTabId"]);

/** Diagnostic codes; a log sink never receives document text. */
export const LAYOUT_MIGRATION_APPLIED = "LAYOUT_MIGRATION_APPLIED";
export const LAYOUT_MIGRATION_SKIPPED = "LAYOUT_MIGRATION_SKIPPED";
export const LAYOUT_MIGRATION_RAILS_MIGRATED = "LAYOUT_MIGRATION_RAILS_MIGRATED";
export const LAYOUT_MIGRATION_RAILS_FAILED = "LAYOUT_MIGRATION_RAILS_FAILED";
export const LAYOUT_MIGRATION_RAILS_UNWIRED = "LAYOUT_MIGRATION_RAILS_UNWIRED";

/** Rail visibility read from a legacy document, in the vocabulary the write takes. */
export interface LegacyRailVisibility {
  /** The fields the document actually proves, in {@link RAIL_FIELDS} order. */
  readonly keys: readonly RailPreferenceField[];
  /** The values to persist; only the proven fields are present. */
  readonly value: { readonly leftHidden?: boolean; readonly rightHidden?: boolean };
}

/** What one walk found and changed, as counts: a diagnostic, never document text. */
export interface WorkspaceLayoutMigrationCounts {
  /** Untouched seed tabs removed. */
  readonly removedTabs: number;
  /** Legacy rail containers removed once they held nothing else. */
  readonly removedPanels: number;
  /** Splits that ended up with one child and were replaced by it. */
  readonly collapsedSplits: number;
  /** Selections moved off something that no longer exists. */
  readonly repairedSelections: number;
}

/** What the pure transformation found, after it ran. */
export interface WorkspaceLayoutMigrationPlan {
  /**
   * False when the document is not the version this build writes. Nothing is
   * transformed and no rail field is offered for consumption.
   */
  readonly supported: boolean;
  /** The document to write. The input itself when {@link changed} is false. */
  readonly doc: LayoutDoc;
  readonly changed: boolean;
  /** The rail visibility the document proves, or null when it proves none. */
  readonly railEvidence: LegacyRailVisibility | null;
  /** How much was removed and repaired, for the caller's log. */
  readonly counts: WorkspaceLayoutMigrationCounts;
}

/** The caller's preference write: true once the values are on disk. */
export type MigrateRailPreferences = (value: {
  readonly leftHidden?: boolean;
  readonly rightHidden?: boolean;
}) => Promise<boolean>;

/** Everything the migration may reach outside itself. */
export interface WorkspaceLayoutMigrationDeps {
  /**
   * Persist rail visibility. Absent means this build has no preference file
   * wired: the field stays in the document and the result is recoverable.
   */
  readonly migrateRailPreferences?: MigrateRailPreferences;
  /** Diagnostic sink: codes and counts, never document text. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** What the caller gets back. */
export interface WorkspaceLayoutMigrationResult {
  /** The document to write; the input object itself when nothing changed. */
  readonly doc: LayoutDoc;
  readonly changed: boolean;
  /** The rail fields removed after their values were persisted, in order. */
  readonly consumedRailKeys: readonly RailPreferenceField[];
  /**
   * True when the migration found work it could not finish and left the state
   * in place, so a later run can finish it without losing anything.
   */
  readonly recoverable: boolean;
}

/** What one walk has seen, so the top of the tree can decide the selections. */
interface WalkState {
  changed: boolean;
  tabsRemoved: number;
  panelsRemoved: number;
  splitsCollapsed: number;
  selectionsRepaired: number;
}

/** A JSON object, as `JSON.parse` produces them. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether the document is one this build may transform.
 *
 * The layout store already refuses a newer version and returns a valid document
 * for everything it accepts, so this is a guard against being handed something
 * else -- the wiring prefers a wasted check to a rewrite of a file it cannot
 * read.
 */
function isSupportedDocument(doc: LayoutDoc): boolean {
  if (!isRecord(doc) || doc.version !== LAYOUT_DOC_VERSION) return false;

  return isSupportedNode((doc as { root?: unknown }).root);
}

/** Whether one node is a panel or split shaped as the validator accepts. */
function isSupportedNode(node: unknown): node is LayoutNode {
  if (!isRecord(node)) return false;

  if (node["type"] === "panel") {
    return typeof node["id"] === "string" && Array.isArray(node["tabs"]);
  }

  return node["type"] === "split" && Array.isArray(node["children"]);
}

/** The document as a record, for the one read of the preserved bag. */
function extrasOf(doc: LayoutDoc): Record<string, unknown> | null {
  const extras = (doc as { extras?: unknown }).extras;

  return isRecord(extras) ? extras : null;
}

/**
 * Read the side-rail visibility the document proves.
 *
 * Only booleans count: a member of another type is a field a build this one does
 * not know wrote, and treating it as a visibility would be a guess. A document
 * with no member of the right type has no evidence at all, which is why this
 * returns null rather than a pair of defaults.
 */
function readLegacyRailVisibility(doc: LayoutDoc): LegacyRailVisibility | null {
  const extras = extrasOf(doc);

  if (extras === null) return null;

  const rails = extras[LEGACY_RAIL_FIELD];

  if (!isRecord(rails)) return null;

  const keys: RailPreferenceField[] = [];
  const value: { leftHidden?: boolean; rightHidden?: boolean } = {};

  for (const field of RAIL_FIELDS) {
    const stored = rails[field];

    if (typeof stored !== "boolean") continue;

    keys.push(field);
    value[field] = stored;
  }

  return keys.length === 0 ? null : { keys, value };
}

/**
 * Remove the consumed rail fields, and the bag that held them once it is empty.
 *
 * The bag is copied rather than mutated so the document handed in stays the
 * document the caller can compare against, and every other key -- including
 * members of `rails` that were not evidence -- keeps its value and its position.
 */
function consumeLegacyRailVisibility(
  doc: LayoutDoc,
  keys: readonly RailPreferenceField[],
): LayoutDoc {
  const extras = extrasOf(doc);
  const rails = extras === null ? null : extras[LEGACY_RAIL_FIELD];

  if (extras === null || !isRecord(rails)) return doc;

  const remainingRails: Record<string, unknown> = { ...rails };

  for (const key of keys) delete remainingRails[key];

  const remainingExtras: Record<string, unknown> = { ...extras };

  if (Object.keys(remainingRails).length === 0) delete remainingExtras[LEGACY_RAIL_FIELD];
  else remainingExtras[LEGACY_RAIL_FIELD] = remainingRails;

  const next: LayoutDoc = { ...doc };

  if (Object.keys(remainingExtras).length === 0) delete next.extras;
  else next.extras = remainingExtras;

  return next;
}

/** Whether a panel carries nothing but the fields this version names. */
function carriesOnlyPanelKeys(panel: LayoutPanel): boolean {
  return Object.keys(panel).every((key) => PANEL_KEYS.has(key));
}

/** The number of integer ticks one whole share is divided into. */
const SHARE_TICKS = 1_000_000;

/**
 * The shares of the surviving children, adding up to one.
 *
 * The numbers written are integer millionths, which is what makes "every share is
 * greater than zero" a property of the arithmetic rather than of the input: a
 * proportional weight of 1e-9 would round to zero, the validator refuses a zero
 * size, and the migrated document would then fail to save on every start. Every
 * child therefore keeps at least one tick, the surviving weights decide the rest,
 * and the largest child absorbs the rounding so the written shares add up to
 * exactly one -- the sum the renderer's proportion math reads. A split with no
 * usable weight falls back to equal shares, which is what the renderer would have
 * drawn anyway.
 */
function normalizeShares(values: readonly number[]): number[] {
  const count = values.length;

  if (count === 0) return [];

  const total = values.reduce((sum, value) => sum + value, 0);
  const weights =
    Number.isFinite(total) && total > 0 ? values : Array.from({ length: count }, () => 1);
  const weightedTotal = weights.reduce((sum, weight) => sum + weight, 0);
  const ticks = weights.map((weight) =>
    Math.max(1, Math.round((weight / weightedTotal) * SHARE_TICKS)),
  );
  const drift = SHARE_TICKS - ticks.reduce((sum, tick) => sum + tick, 0);

  if (drift !== 0) {
    let largest = 0;

    for (let index = 1; index < ticks.length; index += 1) {
      if ((ticks[index] ?? 0) > (ticks[largest] ?? 0)) largest = index;
    }

    const adjusted = (ticks[largest] ?? SHARE_TICKS) + drift;

    // A document with more children than there are ticks cannot give each of
    // them a positive share adding up to one. The panel limit makes that
    // unreachable; the equal split keeps the result well formed if it is not.
    if (adjusted < 1) {
      return Array.from({ length: count }, () => 1 / count);
    }

    ticks[largest] = adjusted;
  }

  return ticks.map((tick) => tick / SHARE_TICKS);
}

/** Equal shares for `count` children. */
function defaultShares(count: number): number[] {
  return normalizeShares(Array.from({ length: count }, () => 1));
}

/**
 * Recompute a split's `sizes` after children were removed.
 *
 * The evidence is the split's own `sizes`: the surviving shares keep their
 * relative weight and are rescaled to one. When the array is missing, the wrong
 * length, or holds a value that is not a positive number there is no evidence to
 * scale, so the split gets the default equal shares instead of an invented
 * ratio.
 */
function rescaleShares(
  original: readonly number[] | undefined,
  keptIndexes: readonly number[],
  originalCount: number,
  count: number,
): number[] {
  if (Array.isArray(original) && original.length === originalCount) {
    const kept: number[] = [];

    for (const index of keptIndexes) {
      const share = original[index];

      if (typeof share !== "number" || !Number.isFinite(share) || share <= 0) {
        return defaultShares(count);
      }

      kept.push(share);
    }

    if (kept.length === count && kept.length > 0) return normalizeShares(kept);
  }

  return defaultShares(count);
}

/** The panel's selection after the removal, or `undefined` for "no tab to name". */
function activeTabAfter(panel: LayoutPanel, kept: readonly LayoutTab[]): string | undefined {
  const current = panel.activeTabId;

  // Absent stays absent: a panel that never named a tab is not given one.
  if (current === undefined) return undefined;

  if (kept.some((tab) => tab.tabId === current)) return current;

  return kept[0]?.tabId;
}

/**
 * Migrate one panel: drop its untouched seeds, then repair its selection.
 *
 * The panel is returned unchanged -- the same object -- when neither happened,
 * so a document with nothing to migrate is reported as unchanged without a deep
 * comparison and no tab object is copied for nothing.
 */
function migratePanel(panel: LayoutPanel, state: WalkState): LayoutPanel | null {
  const kept: LayoutTab[] = [];
  let removed = 0;
  let seedOnly = panel.tabs.length > 0;
  let railOnly = panel.tabs.length > 0;

  for (const tab of panel.tabs) {
    if (isSeededSampleTab(tab)) {
      removed += 1;

      if (!LEGACY_SIDE_RAIL_PAGE_IDS.has(tab.pageId)) railOnly = false;

      continue;
    }

    seedOnly = false;
    kept.push(tab);
  }

  if (removed > 0) {
    state.tabsRemoved += removed;
    state.changed = true;
  }

  // A container of nothing but the old side-rail seeds is the old layout's rail,
  // not the user's panel. It goes only when it carries no field beyond the four
  // this version names, so an unknown field keeps its panel.
  if (removed > 0 && seedOnly && railOnly && carriesOnlyPanelKeys(panel)) {
    state.panelsRemoved += 1;

    return null;
  }

  const activeTabId = activeTabAfter(panel, kept);

  if (removed === 0 && activeTabId === panel.activeTabId) return panel;

  if (activeTabId !== panel.activeTabId) {
    state.selectionsRepaired += 1;
    state.changed = true;
  }

  const next: LayoutPanel = { ...panel, tabs: kept };

  if (activeTabId === undefined) delete next.activeTabId;
  else next.activeTabId = activeTabId;

  return next;
}

/**
 * Migrate one split: migrate its children, then account for the ones removed.
 *
 * A split with no children left disappears, and one that ends up with a single
 * child is replaced by it -- the validator refuses a one-child split, and a
 * two-way split of one panel is not a layout. Only a split that actually lost a
 * child has its shares recomputed; an untouched split keeps its stored sizes,
 * which is what makes a second run of this migration a no-op.
 */
function migrateSplit(split: LayoutSplit, state: WalkState): LayoutNode | null {
  const children: LayoutNode[] = [];
  const keptIndexes: number[] = [];

  split.children.forEach((child, index) => {
    const migrated = migrateNode(child, state);

    if (migrated === null) return;

    children.push(migrated);
    keptIndexes.push(index);
  });

  if (children.length === 0) {
    state.changed = true;

    return null;
  }

  if (children.length === 1) {
    state.splitsCollapsed += 1;
    state.changed = true;

    return children[0] ?? null;
  }

  const lost = children.length !== split.children.length;

  // A descendant can be rewritten (a panel lost a tab, a selection was repaired)
  // without any child disappearing; the split then has to point at the new
  // objects while keeping its own sizes.
  const rebuilt = children.some(
    (child, index) => child !== split.children[keptIndexes[index] ?? -1],
  );

  if (!lost && !rebuilt) return split;

  const next: LayoutSplit = { ...split, children };

  if (lost) {
    next.sizes = rescaleShares(split.sizes, keptIndexes, split.children.length, children.length);
  }

  return next;
}

/** Migrate one node, with `null` meaning "this node is gone". */
function migrateNode(node: LayoutNode, state: WalkState): LayoutNode | null {
  return node.type === "panel" ? migratePanel(node, state) : migrateSplit(node, state);
}

/** Every panel id in document order. */
function panelIdsOf(node: LayoutNode, into: string[] = []): string[] {
  if (node.type === "panel") {
    into.push(node.id);

    return into;
  }

  for (const child of node.children) panelIdsOf(child, into);

  return into;
}

/** The empty main area the current workspace starts from. */
function emptyMainPanel(): LayoutPanel {
  return { type: "panel", id: WORKSPACE_MAIN_PANEL_ID, tabs: [] };
}

/** The counts a plan reports, from the walk that produced them. */
function countsOf(state: WalkState | null): WorkspaceLayoutMigrationCounts {
  return {
    removedTabs: state?.tabsRemoved ?? 0,
    removedPanels: state?.panelsRemoved ?? 0,
    collapsedSplits: state?.splitsCollapsed ?? 0,
    repairedSelections: state?.selectionsRepaired ?? 0,
  };
}

/**
 * The plan: the whole transformation, with no I/O and no dependency.
 *
 * This is the half the tests can drive without a store, a preference file or a
 * clock. {@link migrateWorkspaceLayout} adds the one injected write and the
 * consumption rule that depends on it.
 *
 * @param doc the document as the layout store loaded it
 * @returns the document to write, whether it differs, and the rail evidence
 */
export function planWorkspaceLayoutMigration(doc: LayoutDoc): WorkspaceLayoutMigrationPlan {
  if (!isSupportedDocument(doc)) {
    return { supported: false, doc, changed: false, railEvidence: null, counts: countsOf(null) };
  }

  const railEvidence = readLegacyRailVisibility(doc);
  const state: WalkState = {
    changed: false,
    tabsRemoved: 0,
    panelsRemoved: 0,
    splitsCollapsed: 0,
    selectionsRepaired: 0,
  };

  const migrated = migrateNode(doc.root, state);

  // A document needs a root node, so a tree whose every node was a legacy rail
  // container gets the current workspace default's panel as its root. That is
  // the only case in which the tree is not kept: a panel left empty after its
  // seed tabs were cleared is a legal document, and a panel-level field this
  // version does not name belongs to somebody.
  const root: LayoutNode = migrated ?? emptyMainPanel();

  if (migrated === null) state.changed = true;

  let activePanelId = doc.activePanelId;

  if (migrated === null) {
    activePanelId = WORKSPACE_MAIN_PANEL_ID;
  } else if (activePanelId !== undefined) {
    const ids = panelIdsOf(root);

    if (!ids.includes(activePanelId)) {
      activePanelId = ids.includes(WORKSPACE_MAIN_PANEL_ID)
        ? WORKSPACE_MAIN_PANEL_ID
        : (ids[0] ?? WORKSPACE_MAIN_PANEL_ID);
      state.selectionsRepaired += 1;
      state.changed = true;
    }
  }

  const changed = state.changed || activePanelId !== doc.activePanelId || root !== doc.root;
  const counts = countsOf(state);

  if (!changed) return { supported: true, doc, changed: false, railEvidence, counts };

  const next: LayoutDoc = { ...doc, root };

  if (activePanelId === undefined) delete next.activePanelId;
  else next.activePanelId = activePanelId;

  return { supported: true, doc: next, changed: true, railEvidence, counts };
}

/** The error's `code` when it has one, for logs; never the message. */
function errorCode(error: unknown): string {
  if (isRecord(error) && typeof error["code"] === "string") return error["code"];

  return "unknown";
}

/**
 * Migrate a document, persisting the rail visibility it proves first.
 *
 * The order is the whole point: the rail field is removed from the document only
 * once the preference write answered true. A refusal or a throw leaves the field
 * where it was -- the document handed back is the one that will be written --
 * and reports `recoverable`, so the next start (or the caller's retry) can finish
 * the job with nothing lost.
 *
 * The document is not written here. The layout store owns the write, its backup
 * rule and its refusal to touch a version it does not know, so a caller that
 * cannot write yet still gets the plan and the evidence it needs to decide.
 *
 * @param doc the document as the layout store loaded it
 * @param deps the preference write, when this build has one
 * @returns the document to write, what changed, what was consumed, and whether
 *   a later run can finish something this one could not
 */
export async function migrateWorkspaceLayout(
  doc: LayoutDoc,
  deps: WorkspaceLayoutMigrationDeps = {},
): Promise<WorkspaceLayoutMigrationResult> {
  const log = deps.log ?? ((): void => undefined);
  const plan = planWorkspaceLayoutMigration(doc);

  if (!plan.supported) {
    log(LAYOUT_MIGRATION_SKIPPED, { reason: "unsupported-document" });

    return { doc, changed: false, consumedRailKeys: [], recoverable: false };
  }

  let next = plan.doc;
  let changed = plan.changed;
  let consumedRailKeys: readonly RailPreferenceField[] = [];
  let recoverable = false;

  const evidence = plan.railEvidence;

  if (evidence !== null) {
    const migrate = deps.migrateRailPreferences;

    if (migrate === undefined) {
      // No preference file is wired into this build. The evidence stays where it
      // is: consuming it without persisting the values would lose the only copy.
      recoverable = true;
      log(LAYOUT_MIGRATION_RAILS_UNWIRED, { fields: evidence.keys });
    } else {
      let persisted = false;

      try {
        persisted = await migrate(evidence.value);
      } catch (error) {
        persisted = false;
        log(LAYOUT_MIGRATION_RAILS_FAILED, { fields: evidence.keys, reason: errorCode(error) });
      }

      if (persisted) {
        consumedRailKeys = evidence.keys;
        changed = true;
        log(LAYOUT_MIGRATION_RAILS_MIGRATED, { fields: evidence.keys });
      } else {
        recoverable = true;
      }
    }

    if (consumedRailKeys.length > 0) {
      next = consumeLegacyRailVisibility(next, consumedRailKeys);
    }
  }

  if (changed) {
    log(LAYOUT_MIGRATION_APPLIED, { ...plan.counts, consumedRailKeys: consumedRailKeys.length });
  }

  return {
    doc: changed ? next : doc,
    changed,
    consumedRailKeys,
    recoverable,
  };
}
