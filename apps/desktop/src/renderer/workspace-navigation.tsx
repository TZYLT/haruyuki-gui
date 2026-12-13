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
import {
  createWorkspaceSessionCommands,
  type WorkspaceCreateOutcome,
  type WorkspaceSessionCommands,
  type WorkspaceResumeOutcome,
} from "./workspace-session-commands.js";

type WorkspaceActions = Parameters<WorkspaceSlots["renderRail"]>[1];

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
 * The shared session action carries the main process's closed refusal code and
 * its own English log sentence. A translated window draws catalogue copy for the
 * code and never that sentence: the sentence exists for the log, and putting it in
 * a Chinese alert would be an internal detail leaking into the page. Every entry
 * named here already exists in both catalogues, so this surface adds no wording
 * of its own. The literals are the arguments of `t()` here rather than a table
 * elsewhere, because the catalogue gate reads references from those calls.
 *
 * @param t the translator of the running locale
 * @param code the closed refusal code, or anything else when it sent none
 * @returns the translated sentence for that outcome
 */
export function createFailureMessage(t: (key: MessageKey) => string, code: unknown): string {
  if (code === "uncertain") return t("page.settings.failure.effectUnconfirmed");
  if (code === "locked") return t("page.settings.failure.save");

  return t("page.workspace.createFailed");
}

export function useWorkspaceNavigation(initialAgentId: string | null, ready = true) {
  const t = useT();
  const [directory, setDirectory] = useState(NO_AGENT);
  const [reading, setReading] = useState<ConversationListReading>(IDLE);
  const [legacy, setLegacy] = useState<LegacyConversationReading>(ABSENT);
  const [creationFailureCode, setCreationFailureCode] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteFailed, setDeleteFailed] = useState(false);
  const agentStore = useRef<ReturnType<typeof createAgentSelectionStore> | null>(null);
  const sessionStore = useRef<ReturnType<typeof createWorkspaceConversationListStore> | null>(null);
  const selectionEpoch = useRef(0);
  const selection = useRef<string | null>(null);
  const userSelectedRef = useRef(false);
  const initialAgentIdRef = useRef(initialAgentId);
  initialAgentIdRef.current = initialAgentId;
  /** The one session-action handle this window's rail and command entry share. */
  const commands = useRef<WorkspaceSessionCommands | null>(null);
  const instanceId = useId();

  useEffect(() => {
    if (!ready) return;
    const settings = createDesktopSettingsActions(shellBridge, () => undefined);
    const agents = createAgentSelectionStore({
      readAgents: settings.main.readAgents,
      currentAgentId: initialAgentIdRef.current,
    });
    const transport = createWorkspaceConversationListTransport(shellBridge ?? null);
    const sessions = createWorkspaceConversationListStore({
      instanceId: `desktop-workspace-${instanceId}-${String(++selectionEpoch.current)}`,
      transport,
    });
    const sessionCommands = createWorkspaceSessionCommands({
      available: () => shellBridge !== undefined,
      createConversation: (request) =>
        shellBridge === undefined
          ? Promise.reject(new Error("the shell bridge is unavailable"))
          : shellBridge.invoke(BRIDGE_CHANNEL_NAMES.conversationCreate, request),
      readConversations: (request) => transport.readPage(request),
      currentAgentId: () => selection.current,
      generation: () => selectionEpoch.current,
      onBusyChange: (busy) => setCreating(busy),
    });
    agentStore.current = agents;
    sessionStore.current = sessions;
    commands.current = sessionCommands;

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
      setDeleteFailed(false);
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
      sessionCommands.dispose();
      agentStore.current = null;
      sessionStore.current = null;
      commands.current = null;
    };
    // A later settings generation refreshes the directory without replacing the user's explicit choice.
  }, [instanceId, ready]);

  useEffect(() => {
    if (!userSelectedRef.current && initialAgentId !== null) {
      agentStore.current?.setCurrentAgentId(initialAgentId);
    }
  }, [initialAgentId]);

  /**
   * Map one create outcome to the catalogue code this page draws, or `null` when
   * the outcome has nothing for this surface to say.
   *
   * `uncertain` is the one question a reader has to see: the create may have
   * happened, so the page shows the existing "effect unconfirmed" copy and the
   * next press asks the main process to forget it. A request that stopped for a
   * reason this surface cannot repair -- a duplicate while one is travelling, no
   * agent, a released bridge -- draws nothing here; a command entry reports those
   * in its own place.
   *
   * @param outcome what the shared session action answered
   * @returns the closed code `createFailureMessage` maps, or `null`
   */
  function createFailureCode(outcome: WorkspaceCreateOutcome): string | null {
    if (outcome.status === "refused") {
      if (outcome.code === "locked") return "locked";
      if (outcome.code === "failed") return "failed";
      return null;
    }

    if (outcome.status === "unknown") {
      if (outcome.code === "uncertain") return "uncertain";
      if (outcome.code === "transport" || outcome.code === "malformed") return "failed";
    }

    return null;
  }

  /**
   * Ask for one agent's conversation through the shared session action.
   *
   * The action owns the single flight and the target guard; this wrapper only
   * turns a created conversation into the frame's open request and a refusal into
   * the page's one alert. The command entry calls this same function, so the two
   * entries cannot drift into different bookkeeping.
   *
   * @param agentId the agent the request belongs to, or `null` when none is shown
   * @param onOpen where a created conversation is handed to the frame
   * @returns what the request did
   */
  async function create(
    agentId: string | null,
    onOpen: (scope: ConversationOpenTarget) => void,
  ): Promise<WorkspaceCreateOutcome> {
    const action = commands.current;

    if (agentId === null || action === null) {
      return { status: "refused", agentId, code: agentId === null ? "no-agent" : "unavailable" };
    }

    setCreationFailureCode(null);
    setDeleteFailed(false);

    const outcome = await action.create(agentId);

    if (outcome.status === "created") {
      onOpen({ agentId: outcome.agentId, conversationId: outcome.conversationId });
      sessionStore.current?.refresh();

      return outcome;
    }

    // An answer that outlived its target says nothing about the one on screen:
    // clearing here would erase a newer attempt's alert.
    if (outcome.status === "unknown" && outcome.code === "target-changed") return outcome;

    setCreationFailureCode(createFailureCode(outcome));

    return outcome;
  }

  async function deleteConversation(
    target: ConversationOpenChoice,
    onClosed?: (scope: ConversationOpenTarget) => void,
  ): Promise<boolean> {
    if (
      target.conversationId === DEFAULT_CONVERSATION_ID ||
      shellBridge === undefined ||
      deletingId !== null
    ) {
      return false;
    }

    const title = target.title?.trim() || t("page.workspace.untitled");
    if (
      typeof globalThis.confirm === "function" &&
      !globalThis.confirm(t("page.workspace.deleteConversationConfirm", { title }))
    ) {
      return false;
    }

    setDeleteFailed(false);
    setDeletingId(target.conversationId);
    try {
      const reply = (await shellBridge.invoke(BRIDGE_CHANNEL_NAMES.conversationDelete, {
        conversationId: target.conversationId,
      })) as { readonly ok?: boolean } | null | undefined;
      if (reply?.ok === true) {
        onClosed?.({ agentId: target.agentId, conversationId: target.conversationId });
        sessionStore.current?.refresh();
        return true;
      }
      setDeleteFailed(true);
      return false;
    } catch {
      setDeleteFailed(true);
      return false;
    } finally {
      setDeletingId(null);
    }
  }

  /**
   * Resolve the conversation a resume argument names, against the listing read
   * for the agent the caller is bound to.
   *
   * The owner is the pane's own confirmed binding when a command surface passes
   * it: a pinned pane resolves inside its own agent even while the window's rail
   * shows another one. A caller that names no owner keeps the window's agent, so
   * the rail's own entries and the window keep one resolution rule.
   *
   * Opening the target stays the caller's decision -- a command surface and the
   * rail's row both hand a pair to the frame -- so this returns the confirmed
   * owner-and-conversation pair and nothing else. A bare request returns the
   * first page as choices, which is the list a surface already draws.
   *
   * @param query the conversation id the input carried, already tokenised
   * @param agentId the pane binding's confirmed owner, or `null` for the window's
   * @returns the target, the choices, or why neither could be produced
   */
  function resume(
    query: string | null = null,
    agentId: string | null = null,
  ): Promise<WorkspaceResumeOutcome> {
    const action = commands.current;

    if (action === null) {
      return Promise.resolve({
        status: "refused",
        agentId: null,
        code: "unavailable",
        reason: null,
      });
    }

    return action.resolveResume(query, agentId);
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
            deleteAction: t("page.workspace.deleteConversation"),
          }}
          deletingConversationId={deletingId}
          onDelete={(choice) => {
            void deleteConversation(choice, actions.closeConversation);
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
        {deleteFailed ? (
          <Alert tone="warning" title={t("page.workspace.deleteConversationFailed")} />
        ) : null}
      </>
    );
  }

  return {
    agentId: directory.currentAgentId,
    snapshot: directory,
    creating,
    create,
    deleteConversation,
    /** Resolve a resume argument against the listing this rail already reads. */
    resume,
    render,
    /** Point the workspace at one agent; the store announces it and binds nothing. */
    select: (agentId: string) => {
      userSelectedRef.current = true;
      agentStore.current?.select(agentId);
    },
    /** Ask the directory again, for a failed read or a retry button. */
    refreshAgents: () => {
      agentStore.current?.refresh();
    },
  };
}
