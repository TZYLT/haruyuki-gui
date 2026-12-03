import * as vscode from "vscode";

import type { WorkspaceController } from "./controller-contract.js";
import type { ShellLog } from "./log.js";
import { createPanelRestore, sameHome } from "./panel-restore.js";
import { PANEL_VIEW_TYPE } from "./panel.js";
import type { WorkspacePinRowReader } from "./workspace-conversation-pins.js";

export function registerWorkspacePanelRestore(
  controller: WorkspaceController,
  readConversation: WorkspacePinRowReader,
  log: ShellLog,
): vscode.Disposable {
  const { workspace } = controller;
  const restore = createPanelRestore({
    host: { adopt: (panel, target) => controller.panelHost().adopt?.(panel, target) ?? null },
    currentHome: controller.loadedHomePath,
    onConnectionChanged: workspace.onConnectionChanged,
    async waitForEngine(signal, retry) {
      if (signal.aborted) return { kind: "unavailable" };
      const connection = await workspace.connect(retry);
      return {
        kind: !signal.aborted && connection.phase === "connected" ? "connected" : "unavailable",
      };
    },
    async verifyTarget(saved, signal) {
      if (saved.target === null) return { kind: "ok" };
      if (signal.aborted) return { kind: "disconnected" };

      const current = workspace.connection();
      if (current.phase !== "connected") return { kind: "disconnected" };
      if (!sameHome(saved.home, current.home)) return { kind: "home-mismatch" };

      const answer = await readConversation(current.home, saved.target);
      const after = workspace.connection();
      if (
        signal.aborted ||
        after.phase !== "connected" ||
        after.generation !== current.generation
      ) {
        return { kind: "disconnected" };
      }
      if (after.home !== current.home) return { kind: "home-mismatch" };

      if (answer.kind === "found") return { kind: "ok" };
      if (answer.kind === "missing") return { kind: answer.hidden ? "hidden" : "missing" };
      return { kind: "disconnected" };
    },
    log: (code, detail) => log.event(code, detail),
  });
  return vscode.window.registerWebviewPanelSerializer(PANEL_VIEW_TYPE, restore.serializer);
}
