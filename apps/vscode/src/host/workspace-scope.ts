import * as vscode from "vscode";
import { createTranslator } from "@haruyuki/ui";

import type { WorkspaceController } from "./controller-contract.js";
import type { ShellLog } from "./log.js";
import { canonicalHomeKey } from "./settings-first-tier.js";
import {
  createWorkspaceAgentSelection,
  type AgentScopeSnapshot,
} from "./workspace-agent-selection.js";
import {
  createWorkspaceConversationNavigation,
  type WorkspaceConversationScope,
} from "./workspace-conversation-navigation.js";
import type { WorkspaceSidebarSelectionReading } from "./workspace-sidebar.js";

/** Assemble the single Agent selection and its navigation state. */
export function createWorkspaceScope(
  controller: WorkspaceController,
  log: ShellLog,
  searchReasonKey: string,
) {
  const t = createTranslator(vscode.env.language);
  const runtime = controller.workspace;
  const selection = createWorkspaceAgentSelection({
    source: runtime,
    log: (code, detail) => log.event(code, detail),
  });
  const navigation = createWorkspaceConversationNavigation({ runtime, searchReasonKey });
  const listeners = new Set<(reading: WorkspaceSidebarSelectionReading) => void>();

  function scope(): WorkspaceConversationScope | null {
    const connection = runtime.connection();
    const snapshot = selection.snapshot();
    if (
      connection.phase !== "connected" ||
      snapshot.state.status !== "ready" ||
      snapshot.scope.agentId === null
    ) {
      return null;
    }
    return { home: connection.home, agentId: snapshot.scope.agentId };
  }

  function focused() {
    const selected = scope();
    if (selected === null) return null;
    const active = controller.panelHost().activeConversationScope?.();
    return active &&
      selected.home === canonicalHomeKey(active.home) &&
      selected.agentId === active.agentId
      ? active
      : null;
  }

  function publish(): void {
    const reading = current();
    for (const listener of [...listeners]) {
      try {
        listener(reading);
      } catch (error) {
        log.failure("WORKSPACE_SCOPE_LISTENER_FAILED", error);
      }
    }
  }

  function updateNavigation(): void {
    const next = scope();
    const current = navigation.state().scope;
    if (next === null) navigation.setScope(null);
    else if (current?.home !== next.home || current.agentId !== next.agentId) {
      void navigation.enter(next);
    }
    publish();
  }

  function current(): WorkspaceSidebarSelectionReading {
    const snapshot: AgentScopeSnapshot = selection.snapshot();
    const state = snapshot.state;
    const selected =
      state.status === "ready"
        ? state.agents.find((row) => row.id === snapshot.scope.agentId)
        : undefined;
    const phase =
      state.status === "idle" || state.status === "resolving"
        ? "loading"
        : state.status === "ready" || state.status === "empty"
          ? state.status
          : "error";
    return {
      phase,
      ...("detail" in state ? { detail: state.detail, recovery: state.recovery } : {}),
      agent:
        selected === undefined ? null : { ...selected, description: selected.description ?? null },
      agentId: snapshot.scope.agentId,
      conversationId: focused()?.conversationId ?? null,
    };
  }

  const disposed = vscode.Disposable.from(
    { dispose: selection.subscribe(updateNavigation) },
    {
      dispose: runtime.onAgentCreated((agentId) => {
        void selection.choose(agentId);
      }),
    },
    vscode.window.tabGroups.onDidChangeTabs(publish),
    vscode.window.tabGroups.onDidChangeTabGroups(publish),
  );

  return {
    selection,
    navigation,
    scope,
    focused,
    current,
    subscribe(listener: (reading: WorkspaceSidebarSelectionReading) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async pickAgent() {
      await selection.pick(async (items) =>
        vscode.window.showQuickPick(items, {
          placeHolder: t("page.workspace.agentSelect"),
        }),
      );
    },
    dispose() {
      disposed.dispose();
      selection.dispose();
      navigation.dispose();
      listeners.clear();
    },
  };
}
