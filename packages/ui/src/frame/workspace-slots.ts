import type { LayoutDoc } from "@haruyuki/protocol";
import type { ReactNode } from "react";
import type { DockviewApi, IDockviewPanel } from "dockview-react";

import { resolveConversationTarget, type ConversationScope } from "./layout/conversation-target.js";
import type { OpenTarget } from "./types.js";
import { pageIdOfPanel, pageParamsOf } from "./instance.js";

/**
 * One conversation a shell surface asks to open.
 *
 * The pair is the identity. `title` is display data the opener may already know
 * -- the engine's own name for the conversation -- and it is written into the
 * tab's params so the page can draw it instead of the tail of the id. It stays
 * out of every comparison in this module: two requests that name the same pair
 * are the same conversation even when one of them carries no name, which is what
 * keeps one named conversation shared across two panes.
 */
export interface ConversationOpenScope extends ConversationScope {
  /** The title the listing reported; absent when the engine reported none. */
  readonly title?: string;
}

interface WorkspaceActions {
  openConversation(scope: ConversationOpenScope): void;
  closeConversation?(scope: ConversationScope): void;
  isConversationOpen(scope: ConversationScope): boolean;
  openPage(pageId: string): void;
}

export interface WorkspaceSlots {
  renderTray(openPage: WorkspaceActions["openPage"]): ReactNode;
  renderRail(side: "left" | "right", actions: WorkspaceActions): ReactNode;
  renderEmpty(actions: WorkspaceActions): ReactNode;
}

export function conversationKey(scope: ConversationScope): string {
  return JSON.stringify([scope.agentId, scope.conversationId]);
}

export function openConversationKeys(panels: readonly IDockviewPanel[]): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const panel of panels) {
    if (pageIdOfPanel(panel) !== "conversation") continue;
    const params = pageParamsOf(panel.params);
    const { agentId, conversationId } = params;
    if (params["followsWindow"] === true) continue;
    if (typeof agentId === "string" && typeof conversationId === "string") {
      keys.add(conversationKey({ agentId, conversationId }));
    }
  }
  return keys;
}

export function withoutLayoutExtras(doc: LayoutDoc): LayoutDoc {
  const result = { ...doc };
  delete result.extras;
  return result;
}

function workspaceConversationTarget(
  api: DockviewApi,
  groupId: string | null,
  scope: ConversationScope,
) {
  return resolveConversationTarget(
    {
      groups: api.groups.map((group) => ({ groupId: group.id, main: true })),
      tabs: api.panels.flatMap((panel) =>
        panel.group === undefined
          ? []
          : [
              {
                panelId: panel.id,
                groupId: panel.group.id,
                pageId: pageIdOfPanel(panel),
                params: pageParamsOf(panel.params),
              },
            ],
      ),
      lastMainGroupId: groupId,
      defaultMainGroupId: (api.getGroup("main") ?? api.groups[0])?.id ?? null,
    },
    scope,
  );
}

/**
 * The panel params one open request writes onto its tab.
 *
 * Only the identity pair and the name the listing reported are written: a
 * missing or empty title is left out rather than stored as `null`, so a page
 * that knows the "not named yet" state keeps its own documented fallback and no
 * later reader has to tell an absent title from an empty one.
 *
 * @param scope the conversation to open, with or without its title
 * @returns the params the new panel carries
 */
function conversationParams(scope: ConversationOpenScope): Record<string, unknown> {
  const params: Record<string, unknown> = {
    agentId: scope.agentId,
    conversationId: scope.conversationId,
    followsWindow: false,
  };
  const title = scope.title;

  if (typeof title === "string" && title !== "") params["title"] = title;

  return params;
}

export function openWorkspaceConversation(
  api: DockviewApi | null,
  groupId: string | null,
  scope: ConversationOpenScope,
  add: (
    pageId: string,
    params: Record<string, unknown>,
    target: OpenTarget,
    findExisting: boolean,
  ) => string,
): void {
  if (api === null) return;
  const plan = workspaceConversationTarget(api, groupId, scope);
  if (plan.kind === "focus") api.getPanel(plan.panelId)?.api.setActive();
  else
    add(
      "conversation",
      conversationParams(scope),
      plan.groupId === null
        ? "focused"
        : {
            referenceGroup: plan.groupId,
            direction: "within",
          },
      false,
    );
}

export function closeWorkspaceConversation(
  api: DockviewApi | null,
  scope: ConversationScope,
): void {
  if (api === null) return;
  for (const panel of [...api.panels]) {
    if (pageIdOfPanel(panel) !== "conversation") continue;
    const params = pageParamsOf(panel.params);
    if (params["agentId"] === scope.agentId && params["conversationId"] === scope.conversationId) {
      panel.api.close();
    }
  }
}

export function createWorkspaceActions(
  apiRef: { readonly current: DockviewApi | null },
  groupIdRef: { readonly current: string | null },
  openConversations: ReadonlySet<string>,
  add: (
    pageId: string,
    params: Record<string, unknown>,
    target: OpenTarget,
    findExisting: boolean,
  ) => string,
  openPage: (pageId: string) => void,
): WorkspaceActions {
  return {
    openConversation: (scope) =>
      openWorkspaceConversation(apiRef.current, groupIdRef.current, scope, add),
    closeConversation: (scope) => closeWorkspaceConversation(apiRef.current, scope),
    isConversationOpen: (scope) => openConversations.has(conversationKey(scope)),
    openPage,
  };
}
