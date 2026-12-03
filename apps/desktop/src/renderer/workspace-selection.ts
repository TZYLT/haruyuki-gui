/**
 * The workspace's current selection, as one value the settings page can bind.
 *
 * Why this is a module and not a prop on the settings page
 *   The settings page is shared with the editor shell, and the desktop's own
 *   window is the only place that knows which agent and which conversation the
 *   workspace is showing. The page needs that pair to open the conversation its
 *   surface was asked about; a host that passed a stale boot pair would bind a
 *   conversation the reader is not looking at. This module is the one place the
 *   desktop composes the answer, and it reads the same stores the window paints
 *   from rather than a second copy.
 *
 * Why a missing conversation is `null` and not a fallback
 *   "No conversation selected" is a real state: a fresh agent has an empty
 *   workspace, and the settings page must not bind the previous agent's
 *   conversation because none is showing. `null` is that statement; guessing one
 *   would be the cross-agent leak this selection exists to prevent.
 *
 * Why the active tab is the source, not the runtime pair alone
 *   The runtime pair names what the engine last bound. The document names what
 *   the reader has selected. When the workspace shows a pinned tab for another
 *   conversation, the tab is the truth; when the tab follows the window, the
 *   runtime pair is.
 */

import { useSyncExternalStore } from "react";
import type { LayoutDoc, LayoutNode, LayoutTab } from "@haruyuki/protocol";

import {
  activeWorkspaceAgentHome,
  activeWorkspaceAgentId,
  layoutView,
  runtimeConversationIdentity,
  runtimeDraftHome,
  subscribeLayout,
  subscribeRuntimeConversation,
  subscribeRuntimeDraftHome,
} from "./stores.js";

/** The agent and conversation the workspace is showing, or the empty halves. */
export interface WorkspaceSelection {
  /** The canonical home of the running engine, when one has been activated. */
  readonly home: string | null;
  /** The agent whose layout is shown, or null before one is chosen. */
  readonly agentId: string | null;
  /** The conversation in the active tab, or null when the workspace shows none. */
  readonly conversationId: string | null;
}

/** @param node a layout tree @returns its first panel in document order, if any */
function firstPanel(node: LayoutNode): LayoutNode | null {
  if (node.type === "panel") return node;

  for (const child of node.children) {
    const found = firstPanel(child);

    if (found !== null) return found;
  }

  return null;
}

/** @param node a layout tree @param panelId the panel to find @returns it, if it exists */
function panelById(node: LayoutNode, panelId: string): LayoutNode | null {
  if (node.type === "panel") return node.id === panelId ? node : null;

  for (const child of node.children) {
    const found = panelById(child, panelId);

    if (found !== null) return found;
  }

  return null;
}

/** @param node the layout @returns the tab the workspace has focused, if any */
function activeTab(node: LayoutNode, panelId: string | undefined): LayoutTab | null {
  const panel = panelId === undefined ? null : panelById(node, panelId);
  const target = panel ?? firstPanel(node);

  if (target === null || target.type !== "panel") return null;

  const tabId = target.activeTabId;

  if (tabId === undefined) return null;

  return target.tabs.find((tab) => tab.tabId === tabId) ?? null;
}

/**
 * Read the selected pair from a document and the runtime's own answer.
 *
 * @param doc the layout document the window is painting (defaults to the view)
 * @returns the home, agent and conversation the workspace shows
 */
export function readWorkspaceSelection(
  doc: LayoutDoc = layoutView.doc,
  runtime = runtimeConversationIdentity,
): WorkspaceSelection {
  const tab = activeTab(doc.root, doc.activePanelId);
  const home = activeWorkspaceAgentHome() ?? runtimeDraftHome?.home ?? null;
  const owner = activeWorkspaceAgentId();
  const empty = { home, agentId: owner ?? runtime?.agentId ?? null, conversationId: null };
  if (tab === null || tab.pageId !== "conversation" || tab.hidden === true) return empty;

  const { agentId, conversationId, followsWindow } = tab.props ?? {};
  if (followsWindow !== false) {
    return runtime != null && (owner === null || owner === runtime.agentId)
      ? { home, agentId: runtime.agentId, conversationId: runtime.conversationId }
      : empty;
  }

  return typeof agentId === "string" &&
    agentId !== "" &&
    typeof conversationId === "string" &&
    conversationId !== "" &&
    (owner === null || owner === agentId)
    ? { home, agentId, conversationId }
    : empty;
}

/**
 * Observe the selection.
 *
 * The three stores publish independently -- a layout write, a runtime pair and a
 * home activation -- so one listener is registered with each and the products
 * are folded into the same answer a reader would get.
 *
 * @param listener called after any of the sources changes
 * @returns the function that stops observing
 */
export function subscribeWorkspaceSelection(listener: () => void): () => void {
  const offLayout = subscribeLayout(listener);
  const offConversation = subscribeRuntimeConversation(listener);
  const offHome = subscribeRuntimeDraftHome(listener);

  return () => {
    offLayout();
    offConversation();
    offHome();
  };
}

let previous: WorkspaceSelection | undefined;

function selectionSnapshot(): WorkspaceSelection {
  const next = readWorkspaceSelection();
  if (
    previous !== undefined &&
    previous.home === next.home &&
    previous.agentId === next.agentId &&
    previous.conversationId === next.conversationId
  ) {
    return previous;
  }
  previous = next;
  return next;
}

/**
 * Observe the selected pair from a component.
 *
 * @returns the current selection, re-read after any source changes
 */
export function useWorkspaceSelection(): WorkspaceSelection {
  return useSyncExternalStore(subscribeWorkspaceSelection, selectionSnapshot, selectionSnapshot);
}
