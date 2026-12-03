import { readFileSync } from "node:fs";
import * as vscode from "vscode";
import { FRAME_PROTOCOL_VERSION } from "@haruyuki/protocol";
import { createTranslator, type MessageKey } from "@haruyuki/ui";

import { VIEW_WORKSPACE } from "../shared/channels.js";
import { APP_VERSION, BRIDGE_VERSION } from "../shared/version.js";
import { createWebviewHtml } from "./html.js";
import {
  createWorkspaceSidebarProvider,
  type WorkspaceSidebarProviderOptions,
} from "./workspace-sidebar.js";

type WorkspaceSidebarPorts = Omit<
  WorkspaceSidebarProviderOptions,
  "locale" | "translate" | "copy" | "executeCommand"
>;

export function registerWorkspaceSidebarView(
  extensionUri: vscode.Uri,
  ports: WorkspaceSidebarPorts,
): vscode.Disposable {
  const locale = vscode.env.language;
  const t = createTranslator(locale);
  const viewRoot = vscode.Uri.joinPath(extensionUri, "dist", "webview");
  const provider = createWorkspaceSidebarProvider({
    ...ports,
    locale,
    translate: (key) => t(key as MessageKey),
    copy: {
      navigationLabel: t("page.workspace.navigate"),
      agentLabel: t("page.workspace.agents"),
      statusLabel: t("page.workspace.sidebar.status"),
      permissionLabel: t("page.workspace.sidebar.permission"),
      contextLabel: t("page.workspace.sidebar.context"),
      approvalsLabel: t("page.workspace.sidebar.approvals"),
      concurrencyLabel: t("page.workspace.sidebar.concurrency"),
      pagesLabel: t("page.workspace.sidebar.pages"),
      externalLabel: t("page.workspace.sidebar.external"),
      switchAgent: t("page.workspace.agentSelect"),
      permissionAction: t("page.workspace.sidebar.permissionAction"),
      permissionReadOnly: t("page.workspace.sidebar.permissionReadOnly"),
      permissionNoConnection: t("page.workspace.sidebar.permissionNoConnection"),
      unknown: t("page.workspace.sidebar.unknown"),
      loading: t("page.workspace.agentLoading"),
      empty: t("page.workspace.agentEmpty"),
      errorTitle: t("page.workspace.agentFailed"),
      reconnectTitle: t("page.workspace.sidebar.reconnectFailed"),
      reconnectAction: t("page.workspace.restore.reconnect"),
      unavailable: t("page.workspace.sidebar.unavailable"),
    },
    executeCommand: (id, args) => vscode.commands.executeCommand(id, ...args),
  });

  const registration = vscode.window.registerWebviewViewProvider(VIEW_WORKSPACE, {
    resolveWebviewView(view) {
      view.webview.options = { enableScripts: true, localResourceRoots: [viewRoot] };
      const document = createWebviewHtml({
        template: readFileSync(
          vscode.Uri.joinPath(viewRoot, "workspace-sidebar", "index.html").fsPath,
          "utf8",
        ),
        cspSource: view.webview.cspSource,
        resolveAsset: (path) =>
          view.webview.asWebviewUri(vscode.Uri.joinPath(viewRoot, path)).toString(),
        appVersion: APP_VERSION,
        bridgeVersion: BRIDGE_VERSION,
        frameProtocolVersion: FRAME_PROTOCOL_VERSION,
        pageId: "workspace",
        language: locale,
      });
      const attachment = provider.attach(view);
      view.onDidDispose(() => attachment.dispose());
      view.webview.html = document;

      if (ports.runtime.connection().phase === "inactive") {
        void ports.runtime.connect().catch(() => ports.log?.("WORKSPACE_SIDEBAR_CONNECT_FAILED"));
      }
    },
  });
  return vscode.Disposable.from(registration, provider);
}
