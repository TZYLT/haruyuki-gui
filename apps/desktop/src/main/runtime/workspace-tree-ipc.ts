/**
 * The workspace data plane's main-process routes: one subtree read, one file read.
 *
 * ## Why the main process answers
 *
 * The engine connection lives here, and the reader that turns its answers into a
 * decoded subtree, a truncation verdict and a classified failure is the core's
 * own (`createWorkspaceTreeActions`). This module contributes only the route: two
 * channels, an untrusted request each, and the reply the renderer's bridge carries.
 *
 * ## Why the truncation verdict is not recomputed here
 *
 * `none`, `depth` and `entries` are drawn from the engine's flag, its entry
 * ceiling and a probe the client spends on large reads. Re-deciding that in this
 * shell would put one rule in two places; the route therefore forwards the
 * client's result unchanged.
 *
 * ## Why a missing command client is "no route"
 *
 * Nothing was read, so there is no refusal to report. The renderer's tree treats
 * that arm as its "not connected" source, which is the truthful sentence for a
 * shell whose engine link has not been created yet.
 */

import { createWorkspaceTreeActions } from "@haruyuki/core";

import {
  WORKSPACE_FILE_BAD_REQUEST,
  WORKSPACE_TREE_BAD_REQUEST,
  WORKSPACE_TREE_CHANNELS,
  readWorkspaceFileRequest,
  readWorkspaceTreeRequest,
  type WorkspaceFileReadReply,
  type WorkspaceTreeReadReply,
} from "../../shared/channels/workspace-tree.js";
import { callOf, resultOf } from "../services/command-port.js";
import type { ConversationCommandInvoker } from "./conversation.js";

/** The slice of `ipcMain` the registrar needs, so a test can pass a fake. */
export interface WorkspaceTreeIpcMain {
  handle(
    channel: string,
    listener: (event: unknown, request?: unknown) => Promise<unknown> | unknown,
  ): void;
  removeHandler(channel: string): void;
}

/** What the registrar takes. */
export interface WorkspaceTreeIpcDeps {
  readonly ipc: WorkspaceTreeIpcMain;
  /** The one command client the shell has, or `undefined` before it exists. */
  readonly invoke: ConversationCommandInvoker | undefined;
}

/**
 * Register the two workspace channels.
 *
 * Registered beside the other command-backed routes because both answer from the
 * same provider: the command client the runtime already holds. A request that
 * arrives while the engine is still starting therefore comes back as a classified
 * failure the tree can draw, not as a missing handler.
 *
 * @param deps the IPC registry and the command client
 * @returns an idempotent disposer; a second call removes nothing
 */
export function registerWorkspaceTreeIpc(deps: WorkspaceTreeIpcDeps): () => void {
  const actions =
    deps.invoke === undefined
      ? null
      : createWorkspaceTreeActions({
          send: async (request) => resultOf(await deps.invoke!(callOf(request))),
        });

  deps.ipc.handle(
    WORKSPACE_TREE_CHANNELS.tree,
    async (_event, raw): Promise<WorkspaceTreeReadReply> => {
      const request = readWorkspaceTreeRequest(raw);

      if (request === null) {
        return {
          ok: false,
          kind: "failure",
          failure: { code: "invalid-request", message: WORKSPACE_TREE_BAD_REQUEST },
        };
      }

      if (actions === null) return { ok: false, kind: "no-route" };

      const settled = await actions.readTree(request);

      return settled.ok
        ? { ok: true, result: settled.value }
        : { ok: false, kind: "failure", failure: settled.failure };
    },
  );

  deps.ipc.handle(
    WORKSPACE_TREE_CHANNELS.file,
    async (_event, raw): Promise<WorkspaceFileReadReply> => {
      const request = readWorkspaceFileRequest(raw);

      if (request === null) {
        return {
          ok: false,
          kind: "failure",
          failure: { code: "invalid-request", message: WORKSPACE_FILE_BAD_REQUEST },
        };
      }

      if (actions === null) return { ok: false, kind: "no-route" };

      const settled = await actions.readFile(request);

      return settled.ok
        ? { ok: true, reading: settled.value }
        : { ok: false, kind: "failure", failure: settled.failure };
    },
  );

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    deps.ipc.removeHandler(WORKSPACE_TREE_CHANNELS.tree);
    deps.ipc.removeHandler(WORKSPACE_TREE_CHANNELS.file);
  };
}
