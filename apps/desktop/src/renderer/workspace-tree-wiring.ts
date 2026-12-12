/**
 * The window's workspace reads: installed once, before the first render.
 *
 * ## Why a module for one install
 *
 * The rail card and the middle-area page share one file-tree store per scope, and
 * both are mounted by the frame rather than by this shell's own component tree.
 * The ports therefore cannot be threaded as props: they are installed at module
 * scope from the preload surface, exactly as the terminal's transport is, so the
 * first surface that mounts already reads through a wired source.
 *
 * ## Why two sources, and why neither is a fixed value
 *
 * The project tree is rooted at the home the scope names, so its read is installed
 * once and paired with each scope. The memory repository is addressed per agent and
 * authorized by a pane claim for the conversation the window shows, so its listing
 * is built per scope by a factory. A host with no claim route leaves the factory
 * absent and the tree draws its "not connected" arm rather than a level that can
 * only fail.
 *
 * ## Why the installation is silent when the preload failed
 *
 * A renderer without `window.haruyuki` has no channel at all; the tree then has no
 * source and draws the same "not connected" state, which is the truth. An error at
 * import time would take the whole window down over a source a reader can see is
 * missing.
 */

import type { LayoutNode } from "@haruyuki/protocol";

import { shellBridge } from "./boot.js";
import { createFilesMemoryList } from "./files-memory-source.js";
import { createWorkspaceDirectoryProbe, createWorkspaceTreeRead } from "./files-tree-port.js";
import {
  installFilesMemoryList,
  installFilesProjectProbe,
  installFilesProjectRead,
} from "./files-tree-scope.js";
import { resolveActiveConversationPair } from "./search-page-open.js";
import { layoutView, runtimeConversationIdentity } from "./stores.js";
import { readWorkspaceSelection } from "./workspace-selection.js";

function findVisibleConversationForAgent(node: LayoutNode, agentId: string): string | null {
  if (node.type === "panel") {
    for (const tab of node.tabs) {
      if (tab.pageId !== "conversation" || tab.hidden === true) continue;
      const props = tab.props;
      if (
        props !== undefined &&
        props["agentId"] === agentId &&
        typeof props["conversationId"] === "string" &&
        props["conversationId"] !== ""
      ) {
        return props["conversationId"];
      }
    }

    return null;
  }

  for (const child of node.children) {
    const found = findVisibleConversationForAgent(child, agentId);
    if (found !== null) return found;
  }

  return null;
}

/**
 * Resolve a conversation id scoped to `agentId` for the memory tree source,
 * without requiring the currently focused tab to be a conversation tab.
 */
export function resolveMemoryConversationId(agentId: string): string | null {
  const selection = readWorkspaceSelection();
  if (selection.agentId === agentId && selection.conversationId !== null) {
    return selection.conversationId;
  }

  const activePair = resolveActiveConversationPair();
  if (activePair !== null && activePair.agentId === agentId) {
    return activePair.conversationId;
  }

  const visible = findVisibleConversationForAgent(layoutView.doc.root, agentId);
  if (visible !== null) return visible;

  if (runtimeConversationIdentity != null && runtimeConversationIdentity.agentId === agentId) {
    return runtimeConversationIdentity.conversationId;
  }

  return null;
}

/**
 * Install the workspace reads for the window's lifetime.
 *
 * The listing probe is installed beside the tree read: a folder that answers with
 * no rows is only called empty after the engine's own child count says it holds
 * nothing, and a build whose listing route is missing leaves that verdict
 * unconfirmed instead of guessing.
 *
 * @param bridge the preload surface; omitted for the one the entry captured
 * @returns a disposer that removes every installed port
 */
export function installWorkspaceTreeReads(bridge: typeof shellBridge = shellBridge): () => void {
  if (bridge === undefined) {
    const project = installFilesProjectRead(null);
    const probe = installFilesProjectProbe(null);
    const memory = installFilesMemoryList(null);

    return () => {
      project();
      probe();
      memory();
    };
  }

  const project = installFilesProjectRead(createWorkspaceTreeRead(bridge));
  const probe = installFilesProjectProbe(createWorkspaceDirectoryProbe(bridge));
  const memory = installFilesMemoryList((scope) => {
    if (scope.agentId === null) return null;

    const agentId = scope.agentId;

    return createFilesMemoryList({
      bridge,
      agentId,
      // Read at call time: resolve a conversation scoped to this agent even
      // when the currently focused tab is not a conversation tab.
      conversationId: () => resolveMemoryConversationId(agentId),
    });
  });

  return () => {
    project();
    probe();
    memory();
  };
}

// Installed on import so the frame's first mount already reads through the
// channel; the entry imports this module for that side effect.
installWorkspaceTreeReads();
