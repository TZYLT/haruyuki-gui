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

import { shellBridge } from "./boot.js";
import { createFilesMemoryList } from "./files-memory-source.js";
import { createWorkspaceDirectoryProbe, createWorkspaceTreeRead } from "./files-tree-port.js";
import {
  installFilesMemoryList,
  installFilesProjectProbe,
  installFilesProjectRead,
} from "./files-tree-scope.js";
import { readWorkspaceSelection } from "./workspace-selection.js";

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
  const memory = installFilesMemoryList((scope) =>
    scope.agentId === null
      ? null
      : createFilesMemoryList({
          bridge,
          agentId: scope.agentId,
          // Read at call time: a window that has moved on presents the conversation
          // its reader is looking at now, and the claim follows it.
          conversationId: () => readWorkspaceSelection().conversationId,
        }),
  );

  return () => {
    project();
    probe();
    memory();
  };
}

// Installed on import so the frame's first mount already reads through the
// channel; the entry imports this module for that side effect.
installWorkspaceTreeReads();
