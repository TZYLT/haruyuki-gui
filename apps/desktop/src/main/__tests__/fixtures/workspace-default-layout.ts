/**
 * The legacy documents the sample classification is written against, and the
 * constructor that makes them.
 *
 * The constructor lives here rather than in `shared/` because it exists for the
 * tests: the app never builds a document in the old shape, it only reads one a
 * user already has on disk. Keeping it beside the fixtures keeps the frozen old
 * shape next to the assertions that pin it, and keeps the production module to
 * what the running shell needs.
 *
 * Each fixture is a document an older build could have written, not a reduced
 * shape invented for the test: the untouched old first-run tree, a workspace the
 * user has worked in, one that names a page this build does not ship, one that has
 * the same tab id twice, and one that carries fields no version defines. Between
 * them they cover the cases the classifier has to get right, so a future migration
 * can reuse them instead of re-deriving what an old document looked like.
 *
 * The old three-column tree is a document to classify, not a layout to restore: a
 * workspace that brings a legacy document is read from it, and nothing here turns
 * the seed's tabs back into middle-area pages.
 */

import { LAYOUT_DOC_VERSION } from "@haruyuki/protocol";
import type { LayoutDoc, LayoutNode, LayoutPanel } from "@haruyuki/protocol";

import { WORKSPACE_MAIN_PANEL_ID } from "../../../shared/workspace-default-layout.js";

/** What a legacy document may override in {@link createLegacyLayoutDoc}. */
export interface LegacyLayoutOptions {
  /** The tree to store. The frozen old first-run tree when omitted. */
  readonly root?: LayoutNode;
  /** The panel that was active when the document was saved. */
  readonly activePanelId?: string;
  /** The protocol's preserved bag, stored exactly as given. */
  readonly extras?: Record<string, unknown>;
  /** Fields no version defines, stored exactly as given; named keys always win. */
  readonly unknownFields?: Record<string, unknown>;
}

/** A legacy document, plus whatever unknown top-level fields a fixture kept. */
export type LegacyLayoutDoc = LayoutDoc & { readonly [field: string]: unknown };

/** One panel in the shape the old first-run seed wrote it. */
function seededPanel(panelId: string, pageId: string): LayoutPanel {
  return {
    type: "panel",
    id: panelId,
    tabs: [{ tabId: pageId, pageId }],
    activeTabId: pageId,
  };
}

/** The frozen old first-run tree: navigation | conversation | tree. */
function seededRoot(): LayoutNode {
  return {
    type: "split",
    orientation: "horizontal",
    sizes: [0.2, 0.6, 0.2],
    children: [
      seededPanel("nav", "nav"),
      seededPanel("main", "conversation"),
      seededPanel("tree", "tree"),
    ],
  };
}

/**
 * Build a document in the shape an older build stored it.
 *
 * The default root is the frozen old first-run tree -- navigation | conversation |
 * tree at the three column widths that seed used -- because that tree is the
 * document a user upgrading from that build actually has on disk. A fixture that
 * needs a different shape, a real tab beside a sample one, an unknown page or an
 * unknown field passes it in.
 *
 * Every call builds fresh objects, so one fixture cannot mutate another. The
 * version is always what the protocol defines: v1 is the only version the store
 * reads, and a document that said anything else would be replaced before it could
 * be classified, which is not a case this builder should be able to fake.
 *
 * @param options what to override; the frozen old tree when omitted
 * @returns a document with the fields an older build would have written
 */
export function createLegacyLayoutDoc(options: LegacyLayoutOptions = {}): LegacyLayoutDoc {
  return {
    ...options.unknownFields,
    version: LAYOUT_DOC_VERSION,
    activePanelId: options.activePanelId ?? WORKSPACE_MAIN_PANEL_ID,
    ...(options.extras === undefined ? {} : { extras: options.extras }),
    root: options.root ?? seededRoot(),
  };
}

/**
 * The untouched old first-run document: navigation | conversation | tree at the
 * widths that seed used, every tab still exactly as it was written.
 */
export const PURE_SAMPLE_LAYOUT = createLegacyLayoutDoc();

/**
 * A workspace the user has worked in: the seed's three tabs are still there, and
 * beside them a second conversation, a gallery tab and a settings tab that the
 * user opened, each carrying the params it was opened with.
 */
export const MIXED_LAYOUT = createLegacyLayoutDoc({
  extras: { writtenBy: "0.3.0", lastSavedAt: null },
  unknownFields: { viewport: { zoom: 1, scroll: 0 } },
  root: {
    type: "split",
    orientation: "horizontal",
    sizes: [0.25, 0.5, 0.25],
    children: [
      {
        type: "panel",
        id: "left",
        tabs: [{ tabId: "nav", pageId: "nav" }],
        activeTabId: "nav",
      },
      {
        type: "panel",
        id: "center",
        tabs: [
          { tabId: "conversation", pageId: "conversation" },
          {
            tabId: "conversation-2",
            pageId: "conversation",
            props: { conversationId: "conv-42", agentId: "agent-7", followsWindow: true },
          },
          { tabId: "patterns-1", pageId: "patterns", props: { sheet: "states" } },
        ],
        activeTabId: "conversation-2",
      },
      {
        type: "panel",
        id: "right",
        tabs: [
          { tabId: "tree", pageId: "tree" },
          { tabId: "settings-1", pageId: "settings" },
        ],
        activeTabId: "settings-1",
      },
    ],
  },
});

/**
 * A document naming a page this build does not ship, twice, with its params and
 * its per-tab bag intact. The page id is no sample id either, so the tab can only
 * be "unknown", never "a sample to retire".
 */
export const UNKNOWN_PAGE_LAYOUT = createLegacyLayoutDoc({
  root: {
    type: "panel",
    id: "main",
    tabs: [
      { tabId: "conversation", pageId: "conversation" },
      {
        tabId: "future-1",
        pageId: "vendor.future",
        props: { seed: 7, renames: ["a", "b"] },
        extras: { addedBy: "0.2.0" },
      },
      { tabId: "future-2", pageId: "vendor.future", props: { seed: 8 } },
      { tabId: "memory-1", pageId: "memory" },
    ],
    activeTabId: "future-1",
  },
});

/**
 * A document with the same tab id in two panels: the seed's conversation tab is
 * still in the upper panel and the user's second one landed on the same id below.
 * The current validator refuses such a document, which is exactly why the
 * classifier has to report it instead of quietly keeping one copy.
 */
export const DUPLICATE_TAB_ID_LAYOUT = createLegacyLayoutDoc({
  root: {
    type: "split",
    orientation: "vertical",
    children: [
      {
        type: "panel",
        id: "top",
        tabs: [
          { tabId: "conversation", pageId: "conversation" },
          { tabId: "settings-1", pageId: "settings" },
        ],
        activeTabId: "conversation",
      },
      {
        type: "panel",
        id: "bottom",
        tabs: [
          { tabId: "conversation", pageId: "conversation", props: { conversationId: "conv-9" } },
        ],
        activeTabId: "conversation",
      },
    ],
  },
});

/**
 * A document whose unknown fields sit at every level: the document's preserved bag
 * and an unknown top-level field, one panel's bag, and one tab's bag. The per-tab
 * bag is also what makes the conversation tab real -- a tab that carries fields is
 * not the untouched seed.
 */
export const PRESERVED_LAYOUT = createLegacyLayoutDoc({
  extras: { writtenBy: "0.4.0", note: "kept verbatim" },
  unknownFields: { futureTopLevel: { enabled: true }, activeTabHistory: ["conversation"] },
  root: {
    type: "panel",
    id: "main",
    extras: { writtenBy: "0.4.0" },
    tabs: [
      { tabId: "conversation", pageId: "conversation", extras: { pinned: true } },
      { tabId: "nav", pageId: "nav" },
    ],
    activeTabId: "conversation",
  },
});
