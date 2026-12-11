import * as vscode from "vscode";
import { createTranslator, type MessageKey } from "@haruyuki/ui";

import type { WorkspaceController } from "./controller-contract.js";
import type { ShellLog } from "./log.js";
import {
  PAGE_UNAVAILABLE_REASONS,
  workspacePageEntries,
  type WorkspaceNormalOpenResult,
} from "./workspace-commands.js";
import { createConversationActions } from "./workspace-conversation-actions.js";
import {
  createPrefsWorkspacePinStorage,
  createWorkspaceConversationPins,
} from "./workspace-conversation-pins.js";
import { createWorkspaceConversationReader } from "./workspace-conversation-reader.js";
import { registerWorkspacePanelRestore } from "./workspace-panel-restore.js";
import { createWorkspaceScope } from "./workspace-scope.js";
import { registerWorkspaceSidebarView } from "./workspace-sidebar-view.js";
import { createWorkspaceStatusFacts } from "./workspace-status-facts.js";
import { createWorkspaceStatusSource } from "./workspace-status-source.js";

/** Wire the workspace views to the existing controller and child. */
export function createWorkspaceFeature(
  extensionUri: vscode.Uri,
  controller: WorkspaceController,
  log: ShellLog,
) {
  const runtime = controller.workspace;
  const t = createTranslator(vscode.env.language);
  const report = (code: string, detail?: Record<string, unknown>) => log.event(code, detail);
  const scopes = createWorkspaceScope(controller, log, PAGE_UNAVAILABLE_REASONS.search.reasonKey);
  const pins = createWorkspaceConversationPins({
    storage: createPrefsWorkspacePinStorage(controller.prefs),
    log: report,
  });
  const actions = createConversationActions({ runtime, log: report });
  const readConversation = createWorkspaceConversationReader(runtime);
  const session = createWorkspaceStatusSource({ runtime, log: report });
  const facts = createWorkspaceStatusFacts({
    connection: runtime.connection,
    onConnectionChanged: runtime.onConnectionChanged,
    selection: () => {
      const { agentId, conversationId } = scopes.current();
      return { agentId, conversationId };
    },
    session,
    log: report,
  });

  const subscriptions = vscode.Disposable.from(
    registerWorkspacePanelRestore(controller, readConversation, log),
    registerWorkspaceSidebarView(extensionUri, {
      runtime: {
        connection: runtime.connection,
        onConnectionChanged: runtime.onConnectionChanged,
        async connect(retry) {
          const before = runtime.connection();
          const connection = await runtime.connect(retry);
          if (retry && before.phase === "connected" && connection.phase === "connected") {
            await scopes.selection.refresh();
          }
          return connection;
        },
      },
      selection: scopes,
      status: {
        read() {
          const current = facts.facts();
          const active = scopes.focused();
          const concurrency =
            current.concurrency.state === "known" ? current.concurrency.value : null;
          return {
            permissionMode:
              current.permission.state === "known" ? current.permission.value.mode : null,
            permissionWritable: current.connection === "connected" && active !== null,
            // A disconnected engine is the reachable non-focused cause the band can
            // explain: no tier is reported, so the sentence names the connection.
            permissionReasonKey:
              current.connection === "connected"
                ? null
                : "page.workspace.sidebar.permissionNoConnection",
            context: current.context.state === "known" ? current.context.value : null,
            pendingApprovals:
              current.approvals.state === "known" ? current.approvals.value.count : null,
            concurrency:
              concurrency?.runningTurns != null && concurrency.runningSubagents != null
                ? concurrency.runningTurns + concurrency.runningSubagents
                : null,
          };
        },
        subscribe: facts.onFactsChanged,
      },
      pages: workspacePageEntries,
      switchAgent: scopes.pickAgent,
      openPermission: ({ home, agentId, conversationId }) => {
        controller.openConversationSettings(home, agentId, conversationId);
      },
      log: report,
    }),
    { dispose: scopes.subscribe(facts.refresh) },
  );

  function showUnavailable(reason: { readonly reasonKey: string }): void {
    void vscode.window.showInformationMessage(t(reason.reasonKey as MessageKey));
  }

  async function normalOpen(): Promise<WorkspaceNormalOpenResult> {
    const active = scopes.focused();
    if (active !== null) {
      return { kind: "opened", target: active };
    }

    const start = await runtime.connect();
    if (start.phase !== "connected") {
      controller.open();
      return { kind: "handled" };
    }

    if (scopes.current().phase === "loading") await scopes.selection.refresh();
    const scope = scopes.scope();
    if (scope === null) {
      if (scopes.current().phase === "empty") {
        controller.open("settings");
        return { kind: "handled" };
      }
      return {
        kind: "unavailable",
        reason: { code: "WORKSPACE_AGENT_UNAVAILABLE", reasonKey: "page.workspace.agentFailed" },
      };
    }

    const stamp = scopes.selection.stamp();
    const rows = scopes.navigation.state().rows;
    if (rows.length === 0) {
      return { kind: "opened", target: { ...scope, conversationId: "default" } };
    }

    const choice = await vscode.window.showQuickPick(
      rows.map((row) => ({
        label:
          row.title ??
          (row.conversationId === "default"
            ? t("page.frame.conversations.primary")
            : t("page.workspace.untitled")),
        row,
      })),
      { placeHolder: t("page.frame.conversations.title") },
    );
    if (choice === undefined || stamp === null || !scopes.selection.isCurrent(stamp)) {
      return { kind: "handled" };
    }
    return {
      kind: "opened",
      target: {
        home: scope.home,
        agentId: choice.row.agentId,
        conversationId: choice.row.conversationId,
        ...(choice.row.title === null ? {} : { title: choice.row.title }),
      },
    };
  }

  return {
    scopes,
    pins,
    actions,
    live: session.live,
    readConversation,
    // The four facts the sidebar draws, exposed so the notification half can
    // follow the approvals reading instead of re-reading the same store. One
    // owner of the discipline, two readers.
    statusFacts: facts,
    normalOpen,
    showUnavailable,
    dispose() {
      subscriptions.dispose();
      facts.dispose();
      scopes.dispose();
      pins.dispose();
    },
  };
}
