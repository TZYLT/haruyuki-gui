import * as vscode from "vscode";
import type { ConversationListRow } from "@haruyuki/core";
import { createTranslator } from "@haruyuki/ui";

import type { Controller } from "./controller-contract.js";
import { COMMAND_OPEN_PAGE, CONTEXT_PAGE_DECLARATION } from "../shared/panel-pages.js";
import { VIEW_LAUNCHER } from "../shared/channels.js";

const OPEN_CONVERSATION = "haruyuki.selectConversation";
const LOAD_CONVERSATIONS = "haruyuki.loadConversations";

/** The conversation list and target selection both use native editor controls. */
export function createConversationTree(
  controller: Controller,
  launcher: () => vscode.TreeItem,
): vscode.Disposable[] {
  const t = createTranslator(vscode.env.language);
  const changes = new vscode.EventEmitter<void>();
  let rows: readonly ConversationListRow[] = [];
  let next: string | null = null;
  let lastRequest: string | null = null;
  let pending = false;
  let loaded = false;
  let failure: string | null = null;

  async function load(after: string | null, retry = false): Promise<void> {
    if (pending) return;

    pending = true;
    failure = null;
    lastRequest = after;
    changes.fire();

    try {
      const result = await controller.listConversations(after, retry);

      if (result.ok) {
        rows =
          after === null
            ? result.rows
            : [
                ...rows,
                ...result.rows.filter(
                  (row) => !rows.some((known) => known.conversationId === row.conversationId),
                ),
              ];
        next = result.next;
      } else {
        failure = result.reason;
      }
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    } finally {
      loaded = true;
      pending = false;
      changes.fire();
    }
  }

  function item(label: string): vscode.TreeItem {
    return new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
  }

  /**
   * The one page entry the launcher view contributes.
   *
   * A tree row rather than a second webview: the editor's own tree gives a row a
   * label, a tooltip, a keyboard path and a click command for free, and this
   * build's sidebar is the conversation list, not the dock. The row is always
   * present -- unlike a conversation row it does not wait for the engine -- so
   * the page is reachable when the engine is down, which is exactly when its
   * "unavailable" reading is what the reader needs to see.
   *
   * The command arguments carry the page id, so the click and the palette open
   * the page through the one command and one list.
   *
   * @returns the context page's row
   */
  function contextEntry(): vscode.TreeItem {
    const title = t(CONTEXT_PAGE_DECLARATION.titleKey);
    const entry = item(title);

    // An id of its own, because the row is not a conversation: `TreeView` keys
    // expansion and selection by it, and a collision with a conversation's JSON
    // id would make one row stand in for the other.
    entry.id = `page:${CONTEXT_PAGE_DECLARATION.id}`;
    entry.tooltip = title;
    entry.command = {
      command: COMMAND_OPEN_PAGE,
      title,
      arguments: [CONTEXT_PAGE_DECLARATION.id],
    };

    return entry;
  }

  const open = vscode.commands.registerCommand(
    OPEN_CONVERSATION,
    async (row: ConversationListRow) => {
      const columns = vscode.window.tabGroups.all.map((group) => ({
        label: t("page.frame.conversations.column", { number: group.viewColumn }),
        column: group.viewColumn,
        ...(group.activeTab === undefined ? {} : { description: group.activeTab.label }),
      }));
      const target = await vscode.window.showQuickPick(
        [
          ...columns,
          { label: t("page.frame.conversations.newColumn"), column: vscode.ViewColumn.Beside },
        ],
        { placeHolder: t("page.frame.conversations.target") },
      );

      if (target === undefined) return;

      if (target.column === vscode.ViewColumn.Beside) {
        await vscode.commands.executeCommand("workbench.action.newGroupRight");
        controller.open(
          "conversation",
          { ...row },
          vscode.window.tabGroups.activeTabGroup.viewColumn,
        );
      } else {
        controller.open("conversation", { ...row }, target.column);
      }
    },
  );

  const more = vscode.commands.registerCommand(
    LOAD_CONVERSATIONS,
    (after: string | null, retry = false) => load(after, retry),
  );

  const view = vscode.window.createTreeView(VIEW_LAUNCHER, {
    treeDataProvider: {
      onDidChangeTreeData: changes.event,
      getTreeItem: (element: vscode.TreeItem) => element,
      getChildren(element: vscode.TreeItem | undefined): vscode.TreeItem[] {
        if (element !== undefined) return [];

        const items = [launcher(), contextEntry()];

        for (const row of rows) {
          const title =
            row.title ??
            (row.conversationId === "default"
              ? t("page.frame.conversations.primary")
              : row.conversationId);
          const conversation = item(title);
          conversation.id = JSON.stringify([row.agentId, row.conversationId]);
          conversation.command = {
            command: OPEN_CONVERSATION,
            title: t("page.frame.conversations.title"),
            arguments: [row],
          };
          items.push(conversation);
        }

        if (pending) {
          items.push(item(t("page.frame.conversations.loading")));
        } else if (failure !== null) {
          const retry = item(t("page.frame.conversations.retry"));
          retry.description = failure;
          retry.tooltip = failure;
          retry.command = {
            command: LOAD_CONVERSATIONS,
            title: t("page.frame.conversations.retry"),
            arguments: [lastRequest, true],
          };
          items.push(retry);
        } else if (loaded && rows.length === 0) {
          items.push(item(t("page.frame.conversations.empty")));
        } else if (next !== null) {
          const more = item(t("page.frame.conversations.more"));
          more.command = {
            command: LOAD_CONVERSATIONS,
            title: t("page.frame.conversations.more"),
            arguments: [next],
          };
          items.push(more);
        }

        return items;
      },
    },
  });

  function enter(): void {
    if (view.visible && !loaded) void load(null);
  }

  const visibility = view.onDidChangeVisibility(enter);
  const identity = controller.onConversationChanged(() => {
    if (view.visible && loaded && rows.length === 0 && failure === null) void load(null);
  });
  enter();

  return [view, visibility, changes, open, more, { dispose: identity }];
}
