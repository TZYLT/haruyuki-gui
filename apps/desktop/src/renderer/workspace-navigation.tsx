import { useEffect, useId, useRef, useState, type ReactElement } from "react";
import { Alert, useT, type MessageKey, type WorkspaceSlots } from "@haruyuki/ui";

import { BRIDGE_CHANNEL_NAMES } from "../shared/bridge.js";
import { shellBridge } from "./boot.js";
import { createDesktopSettingsActions, subscribeSettingsGeneration } from "./settings-actions.js";
import { WorkspaceAgentHeader } from "./workspace-agent-header.js";
import {
  createAgentSelectionStore,
  type AgentSelectionSnapshot,
} from "./workspace-agent-selection.js";
import {
  WorkspaceConversationList,
  type ConversationOpenChoice,
} from "./workspace-conversation-list.js";
import {
  createWorkspaceConversationListStore,
  createWorkspaceConversationListTransport,
  type ConversationListReading,
  type ConversationOpenTarget,
  type LegacyConversationReading,
} from "./workspace-conversation-list-state.js";

type WorkspaceActions = Parameters<WorkspaceSlots["renderRail"]>[1];

interface CreateReceipt {
  readonly ok?: unknown;
  readonly conversationId?: unknown;
  /** The main process's own log sentence; it is never drawn in a translated page. */
  readonly detail?: unknown;
  /** The closed refusal code the page maps to catalogue copy. */
  readonly code?: unknown;
}

const NO_AGENT: AgentSelectionSnapshot = { state: { status: "loading" }, currentAgentId: null };
const IDLE: ConversationListReading = { status: "idle" };
const ABSENT: LegacyConversationReading = { status: "absent" };

/**
 * The conversation id of an agent's direct conversation.
 *
 * The listing omits it, so it reaches the frame from the rail's separate legacy
 * entry instead of a row; it is the one conversation whose id is not a name.
 */
const DEFAULT_CONVERSATION_ID = "default";

/**
 * The catalogue sentence that draws one conversation-create refusal.
 *
 * A create receipt carries a closed refusal code and the main process's own
 * English log sentence. A translated window draws catalogue copy for the code and
 * never that sentence: the sentence exists for the log, and putting it in a
 * Chinese alert would be an internal detail leaking into the page. Every entry
 * named here already exists in both catalogues, so this surface adds no wording
 * of its own. The literals are the arguments of `t()` here rather than a table
 * elsewhere, because the catalogue gate reads references from those calls.
 *
 * @param t the translator of the running locale
 * @param code the receipt's refusal code, or anything else when it sent none
 * @returns the translated sentence for that outcome
 */
export function createFailureMessage(t: (key: MessageKey) => string, code: unknown): string {
  if (code === "uncertain") return t("page.settings.failure.effectUnconfirmed");
  if (code === "locked") return t("page.settings.failure.save");

  return t("page.workspace.createFailed");
}

export function useWorkspaceNavigation(initialAgentId: string | null) {
  const t = useT();
  const [directory, setDirectory] = useState(NO_AGENT);
  const [reading, setReading] = useState<ConversationListReading>(IDLE);
  const [legacy, setLegacy] = useState<LegacyConversationReading>(ABSENT);
  const [creationFailureCode, setCreationFailureCode] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const agentStore = useRef<ReturnType<typeof createAgentSelectionStore> | null>(null);
  const sessionStore = useRef<ReturnType<typeof createWorkspaceConversationListStore> | null>(null);
  const selectionEpoch = useRef(0);
  const pending = useRef(new Map<string, Promise<unknown>>());
  const refused = useRef(new Set<string>());
  const selection = useRef<string | null>(null);
  const instanceId = useId();

  useEffect(() => {
    const settings = createDesktopSettingsActions(shellBridge, () => undefined);
    const agents = createAgentSelectionStore({
      readAgents: settings.main.readAgents,
      currentAgentId: initialAgentId,
    });
    const sessions = createWorkspaceConversationListStore({
      instanceId: `desktop-workspace-${instanceId}-${String(++selectionEpoch.current)}`,
      transport: createWorkspaceConversationListTransport(shellBridge ?? null),
    });
    agentStore.current = agents;
    sessionStore.current = sessions;

    const offSessions = sessions.subscribe(() => {
      setReading(sessions.get());
      setLegacy(sessions.getLegacy());
    });
    const offFrames = shellBridge?.on(BRIDGE_CHANNEL_NAMES.frameDeliver.control, (value) => {
      if (typeof value === "string") sessions.receive(value);
    });
    const offAgents = agents.subscribe(() => {
      const result = agents.snapshot();
      setDirectory(result);
      if (selection.current === result.currentAgentId) return;
      selection.current = result.currentAgentId;
      selectionEpoch.current += 1;
      setCreationFailureCode(null);
      sessions.watch(result.currentAgentId);
    });
    const offGeneration = subscribeSettingsGeneration(shellBridge, agents.refresh);
    agents.refresh();
    return () => {
      selection.current = null;
      selectionEpoch.current += 1;
      offAgents();
      offFrames?.();
      offSessions();
      offGeneration();
      agents.dispose();
      sessions.dispose();
      agentStore.current = null;
      sessionStore.current = null;
    };
    // A later settings generation refreshes the directory without replacing the user's explicit choice.
  }, [instanceId, initialAgentId]);

  async function create(agentId: string | null, onOpen: (scope: ConversationOpenTarget) => void) {
    if (agentId === null || shellBridge === undefined || pending.current.has(agentId)) return;
    const epoch = selectionEpoch.current;
    const request = shellBridge.invoke(BRIDGE_CHANNEL_NAMES.conversationCreate, {
      agentId,
      retry: refused.current.has(agentId),
    });
    pending.current.set(agentId, request);
    setCreating(true);
    setCreationFailureCode(null);
    try {
      const result = (await request) as CreateReceipt | undefined;
      if (result?.code === "uncertain") refused.current.add(agentId);
      else if (result?.ok === true) refused.current.delete(agentId);
      if (selectionEpoch.current !== epoch) return;
      if (
        result?.ok === true &&
        typeof result.conversationId === "string" &&
        result.conversationId !== ""
      ) {
        onOpen({ agentId, conversationId: result.conversationId });
        sessionStore.current?.refresh();
      } else {
        setCreationFailureCode(typeof result?.code === "string" ? result.code : "failed");
      }
    } catch {
      if (selectionEpoch.current === epoch) setCreationFailureCode("failed");
    } finally {
      pending.current.delete(agentId);
      if (sessionStore.current !== null) setCreating(pending.current.size > 0);
    }
  }

  /**
   * The label an agent's direct conversation is drawn under.
   *
   * The engine's reported name is what a reader recognises; an agent the
   * directory has not reported yet falls back to its id, which is still a fact
   * about the conversation rather than a guessed name.
   *
   * @param agentId the agent the conversation belongs to
   * @returns its reported name, or the id when the engine reported none
   */
  function agentTabLabel(agentId: string): string {
    if (directory.state.status === "ready") {
      const row = directory.state.agents.find((agent) => agent.id === agentId);
      const name = row?.name?.trim() ?? "";

      if (name !== "") return name;
    }

    return agentId;
  }

  /**
   * The title one rail press puts on its tab, or `null` to leave it unnamed.
   *
   * A named conversation keeps the engine's own title. An agent's direct
   * conversation has no listing row and therefore no title, so it keeps the
   * catalogue's existing "primary conversation" name and adds the agent it
   * belongs to -- the two agents' `default` conversations would otherwise be two
   * tabs reading exactly the same words. Any other untitled conversation stays
   * unnamed: the page's short-id label is the honest state, and giving it a name
   * here would be a title nobody reported.
   *
   * @param choice the conversation the rail asked to open, and the title it draws
   * @returns the tab title, or `null` when the conversation has no name yet
   */
  function tabTitle(choice: ConversationOpenChoice): string | null {
    const reported = choice.title?.trim() ?? "";

    if (reported !== "") return reported;

    return choice.conversationId === DEFAULT_CONVERSATION_ID
      ? `${t("page.frame.conversations.primary")} (${agentTabLabel(choice.agentId)})`
      : null;
  }

  /**
   * Hand one rail press to the frame, carrying the name its tab should draw.
   *
   * @param actions the frame's own open verb
   * @param choice the conversation the rail asked to open
   */
  function openRailConversation(actions: WorkspaceActions, choice: ConversationOpenChoice): void {
    const title = tabTitle(choice);

    if (title === null) {
      actions.openConversation({
        agentId: choice.agentId,
        conversationId: choice.conversationId,
      });

      return;
    }

    actions.openConversation({
      agentId: choice.agentId,
      conversationId: choice.conversationId,
      title,
    });
  }

  function render(actions: WorkspaceActions): ReactElement {
    const agentId = directory.currentAgentId;
    const displayed =
      reading.status === "ready"
        ? {
            ...reading,
            rows: reading.rows.map((row) => ({ ...row, open: actions.isConversationOpen(row) })),
          }
        : reading;
    return (
      <>
        <WorkspaceAgentHeader
          snapshot={directory}
          copy={{
            title: t("page.workspace.agents"),
            loading: t("page.workspace.agentLoading"),
            empty: t("page.workspace.agentEmpty"),
            failure: t("page.workspace.agentFailed"),
            retry: t("page.frame.conversations.retry"),
          }}
          onRetry={() => agentStore.current?.refresh()}
        />
        <WorkspaceConversationList
          reading={displayed}
          legacy={legacy}
          creating={creating}
          copy={{
            label: t("page.workspace.conversations"),
            untitled: t("page.workspace.untitled"),
            open: t("page.workspace.open"),
            badge: t("page.workspace.unread"),
            activity: t("page.workspace.active"),
            empty: t("page.frame.conversations.empty"),
            loading: t("page.frame.conversations.loading"),
            retry: t("page.frame.conversations.retry"),
            loadMore: t("page.frame.conversations.more"),
            create: t("page.workspace.newConversation"),
            legacy: t("page.workspace.legacy"),
            legacyRetry: t("page.frame.conversations.retry"),
          }}
          onOpen={(choice) => openRailConversation(actions, choice)}
          onOpenLegacy={() => {
            if (agentId === null) return;

            openRailConversation(actions, {
              agentId,
              conversationId: DEFAULT_CONVERSATION_ID,
              title: null,
            });
          }}
          onRetry={() => sessionStore.current?.retry()}
          onRetryLegacy={() => sessionStore.current?.retryLegacy()}
          onLoadMore={() => sessionStore.current?.loadMore()}
          {...(agentId === null
            ? {}
            : { onCreate: () => void create(agentId, actions.openConversation) })}
        />
        {/* The in-flight and refused outcomes are drawn from the catalogue, never
            from the receipt's log sentence. */}
        {creating ? <Alert tone="info" title={t("page.settings.agent.creating")} /> : null}
        {creationFailureCode === null ? null : (
          <Alert tone="warning" title={createFailureMessage(t, creationFailureCode)} />
        )}
      </>
    );
  }

  return {
    agentId: directory.currentAgentId,
    snapshot: directory,
    creating,
    create,
    render,
    /** Point the workspace at one agent; the store announces it and binds nothing. */
    select: (agentId: string) => {
      agentStore.current?.select(agentId);
    },
    /** Ask the directory again, for a failed read or a retry button. */
    refreshAgents: () => {
      agentStore.current?.refresh();
    },
  };
}
