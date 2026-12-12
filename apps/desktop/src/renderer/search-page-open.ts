/**
 * Opening the conversation-search page from the window's own controls.
 *
 * Why this is a document write
 *   The frame's own `openPage` lives inside `AppFrame` and is handed only to the
 *   slots that render inside it -- the page tray and the rails -- and to the pages
 *   themselves. The command palette is drawn by the window above the frame, so it
 *   cannot call that verb. The settings page reached the same wall and answered it
 *   the same way: add or focus a tab in the layout document, publish that document
 *   and ask the shell to save it (see the opening of `settings-page-host.tsx`,
 *   "Why the page owns its own entry"). This module is the search page's copy of
 *   that shape. It adds no second way to move the frame -- the frame still draws
 *   whatever the document says, and the save is the call the frame makes for any
 *   other open.
 *
 * Why the tab carries no props
 *   The page's scope is the page's own decision: it reads the agents it may search
 *   and never infers a wider set from the opener. Pinning a conversation here would
 *   be a second answer to a question the page already asks itself, so the tab this
 *   module asks for names the page and nothing else.
 *
 * Why the target panel is chosen here
 *   The settings page opens beside the conversation when one is open and in the
 *   main panel otherwise, and this module keeps that rule: the palette entry is
 *   the same kind of request as the settings entry, so it lands where a reader
 *   expects a page to appear. The helpers below mirror `withSettingsTab` one for
 *   one, because that host does not publish its opener and page placement in two
 *   files is worse than one copy. Folding both into a shared helper belongs to
 *   the settings host's owner; this module then shrinks to the call.
 */

import type { LayoutDoc, LayoutNode, LayoutPanel, LayoutTab } from "@haruyuki/protocol";

import {
  activeWorkspaceAgentId,
  layoutView,
  publishLayout,
  runtimeConversationIdentity,
} from "./stores.js";
import { readWorkspaceSelection } from "./workspace-selection.js";

/** The domain page ids opened from the desktop tray and command palette. */
export type DesktopDomainPageId = "search" | "schedule" | "memory" | "topics" | "dream";

/** An agent/conversation pair pinned onto a domain page tab. */
export interface ConversationPair {
  readonly agentId: string;
  readonly conversationId: string;
}

/** Collect every tab id in the document, so a new one cannot collide. */
function tabIdsOf(node: LayoutNode, into: Set<string>): void {
  if (node.type === "panel") {
    for (const tab of node.tabs) into.add(tab.tabId);

    return;
  }

  for (const child of node.children) tabIdsOf(child, into);
}

/** The first panel that holds a tab for `pageId`, hidden or not. */
function panelWith(node: LayoutNode, pageId: string): LayoutPanel | null {
  if (node.type === "panel") {
    return node.tabs.some((tab) => tab.pageId === pageId) ? node : null;
  }

  for (const child of node.children) {
    const found = panelWith(child, pageId);

    if (found !== null) return found;
  }

  return null;
}

/** The first panel in reading order, used when the document names no active one. */
function firstPanel(node: LayoutNode): LayoutPanel | null {
  return node.type === "panel" ? node : firstPanel(node.children[0]!);
}

/** One panel by its document id. */
function panelById(node: LayoutNode, panelId: string): LayoutPanel | null {
  if (node.type === "panel") return node.id === panelId ? node : null;

  for (const child of node.children) {
    const found = panelById(child, panelId);

    if (found !== null) return found;
  }

  return null;
}

/** Replace one panel by id, leaving every other node untouched. */
function withPanel(
  node: LayoutNode,
  panelId: string,
  update: (panel: LayoutPanel) => LayoutPanel,
): LayoutNode {
  if (node.type === "panel") {
    return node.id === panelId ? update(node) : node;
  }

  return {
    ...node,
    children: node.children.map((child) => withPanel(child, panelId, update)),
  };
}

/** The unique tab id for a page in a document that already uses its name. */
function uniqueTabId(pageId: string, used: ReadonlySet<string>): string {
  if (!used.has(pageId)) return pageId;

  let suffix = 2;

  while (used.has(`${pageId}-${String(suffix)}`)) suffix += 1;

  return `${pageId}-${String(suffix)}`;
}

/** Collect every visible conversation tab in reading order. */
function visibleConversationTabsOf(node: LayoutNode, into: LayoutTab[]): void {
  if (node.type === "panel") {
    for (const tab of node.tabs) {
      if (tab.pageId === "conversation" && tab.hidden !== true) into.push(tab);
    }

    return;
  }

  for (const child of node.children) visibleConversationTabsOf(child, into);
}

/**
 * Resolve the conversation pair the reader is currently looking at, or one visible
 * conversation in the current agent's layout when a non-conversation tab is active.
 *
 * Returns `null` when no active or open conversation belongs to the active agent;
 * never invents an id or borrows another agent's conversation.
 */
export function resolveActiveConversationPair(
  doc: LayoutDoc = layoutView.doc,
): ConversationPair | null {
  const selected = readWorkspaceSelection(doc);
  if (selected.agentId !== null && selected.conversationId !== null) {
    return { agentId: selected.agentId, conversationId: selected.conversationId };
  }

  const owner = activeWorkspaceAgentId();
  const openTabs: LayoutTab[] = [];
  visibleConversationTabsOf(doc.root, openTabs);

  for (const tab of openTabs) {
    const props = tab.props ?? {};
    const follows = props["followsWindow"] !== false;

    if (
      follows &&
      runtimeConversationIdentity != null &&
      (owner === null || owner === runtimeConversationIdentity.agentId)
    ) {
      return {
        agentId: runtimeConversationIdentity.agentId,
        conversationId: runtimeConversationIdentity.conversationId,
      };
    }

    const agentId = props["agentId"];
    const conversationId = props["conversationId"];
    if (
      typeof agentId === "string" &&
      agentId !== "" &&
      typeof conversationId === "string" &&
      conversationId !== "" &&
      (owner === null || owner === agentId)
    ) {
      return { agentId, conversationId };
    }
  }

  if (
    runtimeConversationIdentity != null &&
    (owner === null || owner === runtimeConversationIdentity.agentId)
  ) {
    return {
      agentId: runtimeConversationIdentity.agentId,
      conversationId: runtimeConversationIdentity.conversationId,
    };
  }

  return null;
}

/**
 * Build a document with the requested domain page focused (or the same document
 * when it is already focused with the same pinned pair).
 */
function withDomainTab(
  doc: LayoutDoc,
  pageId: DesktopDomainPageId,
  pinPair?: ConversationPair | null,
): LayoutDoc | null {
  const pinnedProps: ConversationPair | undefined =
    pinPair !== undefined && pinPair !== null
      ? { agentId: pinPair.agentId, conversationId: pinPair.conversationId }
      : undefined;

  const existing = panelWith(doc.root, pageId);

  if (existing !== null) {
    const tab = existing.tabs.find((candidate) => candidate.pageId === pageId);

    if (tab === undefined) return null;

    const { hidden: _hidden, ...visible } = tab;
    const propsNeedUpdate =
      pinnedProps !== undefined &&
      (visible.props?.["agentId"] !== pinnedProps.agentId ||
        visible.props?.["conversationId"] !== pinnedProps.conversationId);

    if (
      tab.hidden !== true &&
      existing.activeTabId === tab.tabId &&
      doc.activePanelId === existing.id &&
      !propsNeedUpdate
    ) {
      return doc;
    }

    const updatedTab: LayoutTab = propsNeedUpdate
      ? { ...visible, props: { ...(visible.props ?? {}), ...pinnedProps } }
      : visible;
    const tabs = existing.tabs.map((candidate) =>
      candidate.tabId === tab.tabId ? updatedTab : candidate,
    );

    return {
      ...doc,
      activePanelId: existing.id,
      root: withPanel(doc.root, existing.id, (panel) => ({
        ...panel,
        tabs,
        activeTabId: tab.tabId,
      })),
    };
  }

  const target =
    panelWith(doc.root, "conversation") ??
    panelById(doc.root, "main") ??
    (doc.activePanelId === undefined ? null : panelById(doc.root, doc.activePanelId)) ??
    firstPanel(doc.root);

  if (target === null) return null;

  const used = new Set<string>();
  tabIdsOf(doc.root, used);

  const tab: LayoutTab =
    pinnedProps === undefined
      ? { tabId: uniqueTabId(pageId, used), pageId }
      : { tabId: uniqueTabId(pageId, used), pageId, props: { ...pinnedProps } };

  return {
    ...doc,
    activePanelId: target.id,
    root: withPanel(doc.root, target.id, (panel) => ({
      ...panel,
      tabs: [...panel.tabs, tab],
      activeTabId: tab.tabId,
    })),
  };
}

/**
 * Show a domain page in this window, pinning the active conversation pair when
 * applicable so switching away from a conversation tab preserves its claim.
 *
 * @param pageId the domain page to show
 * @param save the shell's layout save path
 * @param options optional pinning override (ignored for `search`)
 */
export function openDomainPage(
  pageId: DesktopDomainPageId,
  save: (doc: LayoutDoc) => void,
  options?: { readonly pinPair?: ConversationPair | null },
): void {
  const next = withDomainTab(layoutView.doc, pageId, options?.pinPair);

  if (next === null || next === layoutView.doc) return;

  publishLayout(next, layoutView.revision);
  save(next);
}

/**
 * Show the search page in this window.
 *
 * @param save the shell's layout save path
 */
export function openSearchPage(
  save: (doc: LayoutDoc) => void,
  options?: { readonly pinPair?: ConversationPair | null },
): void {
  openDomainPage("search", save, options);
}
