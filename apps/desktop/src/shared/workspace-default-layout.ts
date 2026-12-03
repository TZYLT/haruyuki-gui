/**
 * The default workspace layout, and the reading of the sample tabs an older
 * build left inside a saved document.
 *
 * Why one module owns the default
 *   Two processes need that document and neither can wait for the other: the main
 *   process needs it before a renderer exists, because it is what the layout store
 *   serves while the user has no file, and the renderer needs it for its first
 *   paint, because a frame with no document has nothing to draw. Those used to be
 *   two literals kept equal by review alone, and a change to one would have shown
 *   up as "the window redrew into a different layout" with no failing test between
 *   the cause and the symptom. One constant, imported by both, removes the class of
 *   mistake instead of documenting it.
 *
 * The default is an empty main area
 *   One panel, `main`, with no tabs and no active tab: the middle of a fresh
 *   workspace, before the user has chosen a conversation. The left structure rail
 *   (agents and their conversations) is a desktop navigation surface that the
 *   shell supplies; it is not a page placed inside the layout, so pretending it is
 *   one here would put a host-owned rail into a document the frame also owns. The
 *   right rail is on demand, so nothing opens it by default. A one-panel document
 *   is the smallest shape that says all of that, and it is still v1 -- this changes
 *   which document a new workspace gets, not what a stored document may contain.
 *
 *   The empty tab list is deliberate, not an omission. A conversation tab that
 *   named no conversation would not stay unnamed: the desktop fills such a tab
 *   from the runtime's current conversation, which turns "the user has not chosen
 *   one" into an implicit choice made on their behalf. The middle of a new
 *   workspace is where the shell draws its own empty state and offers to create
 *   the first conversation, so the default hands it an empty panel rather than a
 *   tab with a page id and no params. Nothing here stands in for that state with a
 *   sample page either.
 *
 * Telling sample tabs from the user's own
 *   A document written before this change can carry the tabs the old first-run
 *   seed created. The seed wrote `tabId === pageId` and no props, while a page the
 *   user opens gets `${pageId}-${n}` from the frame's `openPage`; so the sample page
 *   id together with the seed's tab id identifies an untouched sample, and the page
 *   id alone does not. That distinction is the reason `conversation` cannot be
 *   dropped with the rest of the samples: it is a sample *and* the page a real
 *   conversation is shown in, and only a tab no one has touched is a candidate.
 *
 *   A conversation tab the user did open, with the params it was opened with, is
 *   the user's tab: it is reported as real and kept exactly as it was stored.
 *   Where the user reaches the old layout itself is another surface's decision;
 *   this module does not rebuild it as a middle-area tab.
 *
 *   This module reads and reports. It never rewrites the document: a caller that
 *   keeps a legacy document gets back the same object, and every tab it classified
 *   is the tab that was in it, params included. Deciding what to do with an unknown
 *   page id or a duplicate tab id belongs to the registry or to a migration step,
 *   which is why both are reported here and neither is removed.
 */

import { LAYOUT_DOC_VERSION } from "@haruyuki/protocol";
import type { LayoutDoc, LayoutNode, LayoutTab } from "@haruyuki/protocol";

/** The panel the default opens as active, and the one the shell treats as the main area. */
export const WORKSPACE_MAIN_PANEL_ID = "main";

/**
 * The page ids the shared page package ships as samples: the left rail's
 * navigation, the conversation, the right rail's tree, and the gallery.
 *
 * A copy of `SAMPLE_PAGES` in `@haruyuki/ui`, and a copy for the same reason
 * `PAGE_IDS` is one: the main process must make this judgement before a renderer
 * exists, and importing the page package there would pull React into the main
 * bundle. The sample table in the frame's registry is the source this is checked
 * against, so the two cannot drift without a test noticing.
 */
export const SAMPLE_PAGE_IDS: ReadonlySet<string> = new Set([
  "nav",
  "conversation",
  "tree",
  "patterns",
]);

/**
 * Whether a page id names one of the shared sample pages.
 *
 * @param pageId the page id to test
 * @returns true when the shared page package ships it as a sample
 */
export function isSamplePageId(pageId: string): boolean {
  return SAMPLE_PAGE_IDS.has(pageId);
}

/**
 * The document a workspace starts with: one empty main panel.
 *
 * A first paint built from this needs no bridge answer, no conversation, and no
 * page to look complete, which is what makes the no-session case safe. The main
 * process hands it to the layout store as the default, and the renderer stores it
 * as its own first value.
 */
export const WORKSPACE_DEFAULT_LAYOUT: LayoutDoc = {
  version: LAYOUT_DOC_VERSION,
  activePanelId: WORKSPACE_MAIN_PANEL_ID,
  root: {
    type: "panel",
    id: WORKSPACE_MAIN_PANEL_ID,
    tabs: [],
  },
};

/**
 * Whether a tab is an untouched tab from the old first-run seed.
 *
 * The test is on the tab, not on the page, because the same sample page can also
 * be something the user opened. A tab is the seed's when all four hold:
 *
 * - its page is a sample page;
 * - its id is the page id, the only id the seed ever wrote;
 * - it carries no page props, which the seed never wrote and an opened instance
 *   usually does;
 * - it is not hidden, because hiding a tab is a user action and a closed tab is
 *   the user's state, not the seed's.
 *
 * Anything else is the caller's tab and is preserved as it stands.
 *
 * @param tab the tab to test
 * @returns true when the tab matches the seed's shape exactly
 */
export function isSeededSampleTab(tab: LayoutTab): boolean {
  return (
    isSamplePageId(tab.pageId) &&
    tab.tabId === tab.pageId &&
    tab.props === undefined &&
    tab.extras === undefined &&
    tab.hidden !== true
  );
}

/** What a legacy document's tabs are, and which of them the current build could not place. */
export interface LayoutTabClassification {
  /** The document that was read. The same object, never a rewritten copy. */
  readonly doc: LayoutDoc;
  /** Untouched tabs from the old first-run seed, in document order. */
  readonly samples: readonly LayoutTab[];
  /** Every other tab, in document order and exactly as it was stored. */
  readonly real: readonly LayoutTab[];
  /** Page ids no known-page set names, in first-seen order and deduplicated. */
  readonly unknownPageIds: readonly string[];
  /** Tab ids that appear more than once, in first-repeat order and deduplicated. */
  readonly duplicateTabIds: readonly string[];
}

/** Visit the tabs of a node in document order: the panel's tabs, or its children in order. */
function visitTabs(node: LayoutNode, visit: (tab: LayoutTab) => void): void {
  if (node.type === "panel") {
    for (const tab of node.tabs) visit(tab);

    return;
  }

  for (const child of node.children) visitTabs(child, visit);
}

/**
 * Read a document and report which tabs are samples, which are real, and which
 * the current build cannot resolve.
 *
 * A duplicate tab id is reported rather than collapsed: the validator now refuses
 * a document that has one, so the copies only exist in files written before that
 * rule, and silently keeping one of them would be exactly the drop this exists to
 * prevent. Unknown page ids are reported for the same reason -- the frame's
 * registry decides whether they get a placeholder, and this module never decides
 * that a tab is not there.
 *
 * @param doc the document to read
 * @param knownPageIds every page id the caller can render
 * @returns the tab classification and the same document
 */
export function classifyLayoutTabs(
  doc: LayoutDoc,
  knownPageIds: ReadonlySet<string>,
): LayoutTabClassification {
  const samples: LayoutTab[] = [];
  const real: LayoutTab[] = [];
  const unknownPageIds: string[] = [];
  const unknownPages = new Set<string>();
  const duplicateTabIds: string[] = [];
  const seenTabIds = new Set<string>();

  visitTabs(doc.root, (tab) => {
    if (seenTabIds.has(tab.tabId)) {
      if (!duplicateTabIds.includes(tab.tabId)) duplicateTabIds.push(tab.tabId);
    } else {
      seenTabIds.add(tab.tabId);
    }

    if (!knownPageIds.has(tab.pageId) && !unknownPages.has(tab.pageId)) {
      unknownPages.add(tab.pageId);
      unknownPageIds.push(tab.pageId);
    }

    if (isSeededSampleTab(tab)) {
      samples.push(tab);
    } else {
      real.push(tab);
    }
  });

  return { doc, samples, real, unknownPageIds, duplicateTabIds };
}
