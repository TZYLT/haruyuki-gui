/**
 * The window shares its draft store. Each conversation tab gets its own
 * history, transport, approvals and session facts.
 */

import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react";

import type { ContentUpdateBody } from "@haruyuki/protocol";
import {
  createDraftShare,
  DraftShareProvider,
  LiveFeedProvider,
  useFrameHost,
  useOptionalDraftShare,
  type FramePageScopeProps,
  type LiveFeedValue,
} from "@haruyuki/ui";

import { draftUnconnectedSlots } from "../shared/draft-home.js";
import { workspaceDraftKey } from "../shared/workspace-draft-key.js";
import { ApprovalsHost } from "./approvals-host.js";
import { createApprovalsStore } from "./approvals.js";
import { AvailableSkillsProvider } from "./available-skills-transport.js";
import { createWorkspaceAvailableSkills } from "./workspace-available-skills.js";
import { ContextPageBoundary } from "./context-page-host.js";
import { createAgentDirectoryStore, createContextViewStore } from "./context-view.js";
import { ContextViewHost } from "./context-view-host.js";
import { ConversationFeedHost } from "./conversation-feed-host.js";
import { ConversationTransportHost } from "./conversation-transport-host.js";
import { useSessionCommandPorts } from "./workspace-session-command-transport.js";
import { boot, shellBridge } from "./boot.js";
import { reportDiagnostic } from "./diagnostics.js";
import { registerMaintenanceRecordsNavigation } from "./maintenance-records-navigation-sink.js";
import { engineReady } from "./runtime-wiring.js";
import type { createLiveFeedStore } from "./live-feed-store.js";
import { QueueCountHost } from "./queue-count-host.js";
import { createQueueCountStore } from "./queue-count.js";
import { createReloadAvailabilityStore } from "./reload-availability.js";
import { createWorkspaceSupportedCommands } from "./workspace-supported-commands.js";
import { SessionFactsHost } from "./session-facts-host.js";
import { createSubagentsStore } from "./subagents.js";
import { createTopicBoundariesStore, notifyTopicBoundariesChanged } from "./topics.js";
import {
  createWorkspaceModCommandWiring,
  WorkspaceModCommandsProvider,
} from "./workspace-mod-command-wiring.js";
import {
  liveFeed,
  runtimeConversationIdentity,
  runtimeDraftHome,
  subscribeConversationFrames,
  subscribeRuntimeConversation,
  subscribeRuntimeDraftHome,
} from "./stores.js";

/** Validate a pushed failure instead of trusting a channel payload. */
/**
 * Hand the conversation feed the pair that is known right now.
 *
 * It sits inside `RuntimeGate`, next to the frame it wraps, because the pair is
 * published only after the status arrives: subscribing here re-renders the feed and
 * not the frame. The boot URL's pair is the starting value, so a window created after
 * the runtime already resolved the pair paints history on its first page instead of
 * waiting for a status round-trip for a fact the URL carried.
 *
 * @param props the subtree that may read history
 * @returns the feed provider
 */
export function DesktopPageScope(props: FramePageScopeProps): ReactElement {
  if (props.pageId === "context") return <ContextPageBoundary {...props} />;

  if (props.pageId !== "conversation") return <Fragment>{props.children}</Fragment>;

  return <ConversationFeedBoundary {...props} />;
}

function ConversationFeedBoundary({
  children,
  instanceId,
  params,
}: FramePageScopeProps): ReactElement {
  const live = useSyncExternalStore(
    subscribeRuntimeConversation,
    () => runtimeConversationIdentity,
  );

  const ready = useSyncExternalStore(engineReady.subscribe, engineReady.get, engineReady.get);
  const draftHome = useSyncExternalStore(subscribeRuntimeDraftHome, () => runtimeDraftHome);
  // The window's session-command verbs, offered to the page as the transport's
  // `commands`. A window mounted without them (a bare page in a test) simply
  // offers no session command, and the page draws its own "not wired" sentence.
  const sessionCommands = useSessionCommandPorts();
  // The pane's own reading of the skills its runtime stated. Created beside the
  // other stores for the same reason: the frame reader below and the transport
  // seam above both need this one instance, and a second reading of the selector
  // would be a second answer to "what did this runtime state".
  const [skills] = useState(() => {
    const bridge = shellBridge ?? null;

    return createWorkspaceAvailableSkills({
      invoke: bridge === null ? null : (channel, payload) => bridge.invoke(channel, payload),
      instanceId: `${instanceId}:available-skills`,
      log: reportDiagnostic,
    });
  });
  const fallback = live === undefined ? boot.identity : live;
  const { agentId, conversationId, followsWindow } = params;
  const selected = followsWindow === false;
  const resolved = !selected
    ? fallback
    : typeof agentId === "string" &&
        agentId !== "" &&
        typeof conversationId === "string" &&
        conversationId !== ""
      ? { agentId, conversationId }
      : null;
  const [
    {
      approvals,
      contextView,
      agentDirectory,
      queueCount,
      subagents,
      topics,
      reload,
      modCommands,
      supportedCommands,
    },
  ] = useState(() => {
    const bridge = shellBridge ?? null;

    // The chip draws the conversation this pane shows, which can be the
    // implicit `default` two agents share. The directory is the proof that id
    // needs; the context store judges its own reading with it, so the chip is
    // handed an answer that can no longer belong to another agent.
    const directory = createAgentDirectoryStore({
      bridge,
      instanceId: `${instanceId}:context-agents`,
      log: reportDiagnostic,
    });

    return {
      approvals: createApprovalsStore({ bridge, instanceId: `${instanceId}:approvals` }),
      // The same `view.context` subscription the context page draws from, read
      // for this tab's own conversation: the chip and that page must print the
      // same figure for the same reading, so this is the one store module both
      // mount rather than a second reading of the selector.
      contextView: createContextViewStore({
        bridge,
        instanceId: `${instanceId}:context-view`,
        log: reportDiagnostic,
        directory,
        scopeAgentId: resolved?.agentId ?? null,
      }),
      agentDirectory: directory,
      queueCount: createQueueCountStore({ bridge, instanceId: `${instanceId}:queue` }),
      subagents: createSubagentsStore({
        bridge,
        instanceId: `${instanceId}:subagents`,
        log: reportDiagnostic,
      }),
      topics: createTopicBoundariesStore({ bridge }),
      // One subscription for this pane's reload advertisement. The instance id is
      // the pane's own, not the window's: two panes follow two agents, and one
      // instance answering for both would leave one frame overwriting the other's
      // reading.
      reload: createReloadAvailabilityStore({
        bridge,
        instanceId: `${instanceId}:reload`,
        log: reportDiagnostic,
      }),
      // The pane's own runtime-declared mod commands. Created here, beside the
      // other stores, because the frame reader below and the transport seam
      // above both need the one instance this pane holds.
      modCommands: createWorkspaceModCommandWiring({
        bridge,
        instanceId: `${instanceId}:mod-commands`,
        log: reportDiagnostic,
      }),
      // The pane's own reading of the remote commands its runtime advertised.
      // Created beside the other stores because the frame reader below and the
      // maintenance wiring above both need this one instance, and a second
      // reading of the selector would be a second answer to the same question.
      supportedCommands: createWorkspaceSupportedCommands({
        bridge,
        instanceId: `${instanceId}:supported-commands`,
        log: reportDiagnostic,
      }),
    };
  });

  useLayoutEffect(
    () =>
      subscribeConversationFrames((payload) => {
        approvals.receive(payload);
        contextView.receive(payload);
        agentDirectory.receive(payload);
        queueCount.receive(payload);
        subagents.receive(payload);
        reload.receive(payload);
        modCommands.receive(payload);
        supportedCommands.receive(payload);
        skills.receive(payload);
      }),
    [
      approvals,
      contextView,
      agentDirectory,
      queueCount,
      subagents,
      reload,
      modCommands,
      supportedCommands,
      skills,
    ],
  );

  // The window can move the pair under a mounted pane. The reading the chip is
  // drawing must be withdrawn when the pair it was attributed to is no longer
  // this page's.
  useEffect(() => {
    contextView.setScopeAgentId(resolved?.agentId ?? null);
  }, [contextView, resolved?.agentId]);

  // The runtime-declared mod commands follow the pair this pane shows. A pane
  // that switches conversation withdraws the old subscription before the new
  // one is asked for, so a declaration read for one target cannot be offered for
  // another.
  useEffect(() => {
    modCommands.watch(
      resolved === null
        ? null
        : { agentId: resolved.agentId, conversationId: resolved.conversationId },
    );
  }, [modCommands, resolved?.agentId, resolved?.conversationId]);

  // The connection behind those declarations can be replaced without the pair
  // moving -- a runtime restart, or a home switch that resolves the same ids on a
  // new link. The activation string is the window's own name for that fact. The
  // first mount only records it; a later change drops the projection and asks
  // for the pair again, because the old declarations were stated on a link that
  // no longer exists.
  const modCommandActivation = `${ready ? "up" : "down"}:${draftHome?.home ?? ""}:${draftHome?.generation ?? ""}`;
  useEffect(() => {
    modCommands.reconnect(modCommandActivation);
  }, [modCommands, modCommandActivation]);

  /**
   * The binding the pane's skill reading is filed under.
   *
   * The pair is the conversation the page draws; the activation is this window's
   * own name for the connection behind it. A reading filed without one could
   * outlive the connection that stated it, so a pane with no ready runtime is
   * bound to nothing and the surface words its own absence.
   */
  const skillsBinding = useMemo(
    () =>
      !ready || resolved === null || draftHome === null
        ? null
        : {
            agentId: resolved.agentId,
            conversationId: resolved.conversationId,
            homeId: draftHome.home === "" ? null : draftHome.home,
            connectionGeneration: String(draftHome.generation),
          },
    [ready, resolved?.agentId, resolved?.conversationId, draftHome?.home, draftHome?.generation],
  );

  // The declared skills follow the pair and the activation. A change to either
  // withdraws the old subscription and empties the list before the new one is
  // asked for, so a skill read on one connection is never offered on another.
  useEffect(() => {
    if (skillsBinding === null) {
      skills.clear();
      skills.unwatch();
      return;
    }

    skills.watch(skillsBinding);
  }, [skills, skillsBinding]);

  // A closed pane keeps no subscription to a conversation nobody shows.
  useEffect(() => () => skills.unwatch(), [skills]);

  /**
   * The conversation this page is showing, as the page itself resolves it.
   *
   * The page prefers a conversation id in its params over the window's pair
   * (`ConversationPageParams`), and a second pane may pin one. The chip must
   * report that conversation's pressure rather than the window's, so the same
   * rule is applied here -- the one the context page already applies to its own
   * pinned tab -- and the pin is the first term, not a fallback after the
   * window.
   */
  const shownConversation =
    typeof conversationId === "string" && conversationId !== ""
      ? conversationId
      : (resolved?.conversationId ?? null);

  // The frame's own navigation, for the one agent command that opens a control
  // rather than writing: a bare `/agent toolset` focuses the settings page.
  const frameHost = useFrameHost();

  const focusToolset = useCallback(() => {
    frameHost.openPage("settings", { section: "execution", field: "toolset" });
  }, [frameHost]);

  /**
   * The maintenance section's navigation: `/maintenance sessions` opens the
   * settings page at its read-only record list.
   *
   * A registration rather than a prop because the section is built by the command
   * slot, which does not receive the frame host. It is read when the command is
   * pressed, so a re-render of this boundary cannot leave a stale action behind;
   * the request token is what makes a second entry move the reader rather than
   * counting as the same landing drawn again.
   */
  const recordsRequest = useRef(0);

  useEffect(
    () =>
      registerMaintenanceRecordsNavigation(() => {
        const id = frameHost.openPage("settings", {
          section: "records",
          request: JSON.stringify([instanceId, ++recordsRequest.current]),
        });

        return typeof id === "string" && id !== "";
      }),
    [frameHost, instanceId],
  );

  // The window's subagent reading, projected as the agent section's reader. The
  // store follows the conversation this pane shows, so a command reads the same
  // published table the transcript draws instead of opening a second one.
  const readSubagents = useCallback(() => subagents.get(), [subagents]);

  // The window's topic index, re-read on demand. A successful `/topic mark` is a
  // write to the engine's own index, and the page draws that index rather than its
  // own copy, so the store has to be asked again for the new block to exist.
  const refreshTopics = useCallback(() => {
    if (resolved?.conversationId !== undefined) {
      notifyTopicBoundariesChanged(resolved.conversationId);
    } else {
      topics.refresh();
    }
  }, [topics, resolved?.conversationId]);

  return (
    <ConversationFeedHost bridge={shellBridge ?? null} identity={ready ? resolved : undefined}>
      {/* Inside the feed, so both read the same resolved identity: a page whose
          history shows one conversation and whose sends go to another would be
          reading its own answer. The approval set is scoped by the agent, and
          the queue count by the conversation. */}
      <ApprovalsHost
        store={approvals}
        agentId={resolved?.agentId ?? null}
        conversationId={resolved?.conversationId ?? null}
      >
        <QueueCountHost store={queueCount} conversationId={resolved?.conversationId ?? null}>
          {/* The chip's reading is the conversation this page shows, which is
              not always the window's: a pane that pins one reports the pinned
              conversation's pressure. */}
          <ContextViewHost store={contextView} conversationId={shownConversation}>
            <WorkspaceModCommandsProvider wiring={modCommands}>
              <AvailableSkillsProvider wiring={skills}>
                <ConversationTransportHost
                  bridge={shellBridge ?? null}
                  selected={selected}
                  conversationId={resolved?.conversationId ?? null}
                  agentId={resolved?.agentId ?? null}
                  draftHome={draftHome}
                  tabId={instanceId}
                  reload={reload}
                  sessionCommands={sessionCommands}
                  supportedCommands={supportedCommands}
                  subagents={readSubagents}
                  refreshTopics={refreshTopics}
                  focusToolset={focusToolset}
                >
                  <DraftScopeSweep agentId={resolved?.agentId ?? null} />
                  {/* The live half, inside both, so a frame and a send agree about
                      which conversation the page is showing. The session facts sit
                      inside it for the same reason and one of their own: the turn-end
                      edge they re-read on is the live feed's own `streaming` flag. */}
                  <LiveFeedBoundary live={liveFeed} identity={resolved ?? null}>
                    <SessionFactsHost
                      bridge={shellBridge ?? null}
                      subagents={subagents}
                      topics={topics}
                      agentId={resolved?.agentId ?? null}
                      conversationId={resolved?.conversationId ?? null}
                    >
                      {children}
                    </SessionFactsHost>
                  </LiveFeedBoundary>
                </ConversationTransportHost>
              </AvailableSkillsProvider>
            </WorkspaceModCommandsProvider>
          </ContextViewHost>
        </QueueCountHost>
      </ApprovalsHost>
    </ConversationFeedHost>
  );
}

/**
 * Revoke the pre-conversation drafts when the engine home changes.
 *
 * A page that is not showing a conversation keeps its text in a placeholder slot
 * that names no home. Text typed there before a switch was typed into an identity
 * that is gone, so the switch clears it instead of letting the next conversation
 * of the new home adopt somebody else's sentence. The first scope to arrive is
 * not a change (`previous` is `null`): the text typed while the engine was still
 * starting belongs to the home that is about to be published.
 *
 * @param props the owner the page knows, when it knows one
 * @returns nothing
 */
function DraftScopeSweep({ agentId }: { readonly agentId: string | null }): null {
  const share = useOptionalDraftShare();
  const scope = useSyncExternalStore(subscribeRuntimeDraftHome, () => runtimeDraftHome);
  const previous = useRef<typeof scope>(null);

  useEffect(() => {
    const before = previous.current;

    previous.current = scope;

    if (share === null || share === undefined || before === null || before.home === scope?.home)
      return;

    for (const slot of draftUnconnectedSlots(agentId)) share.clear(slot);
  }, [agentId, scope, share]);

  return null;
}

/**
 * Give every page in the frame one draft store.
 *
 * Why the store is created here rather than by a page
 *   The window has one draft per conversation, not one per panel: two panes of
 *   the same conversation must show the same unsent sentence, and a page-local
 *   store is exactly the silence that breaks when the second pane opens. The
 *   boundary is mounted once for the window, so the lazy initialiser below runs
 *   once and every page under it reads the same object.
 *
 * Why the boundary wraps the frame rather than the whole window
 *   The frame is the only place a page is mounted: its dock renders one page
 *   host per tab and keeps every pane of a split in that same React tree, while
 *   the crash and diagnostics routes render no pages at all. The frame's own
 *   props expose no slot between the frame and its pages, so this is the
 *   innermost shell-side position that contains every page instance.
 *
 * Why the share is not disposed on unmount
 *   StrictMode runs the cleanup and then mounts again with the same refs; a
 *   dispose there would leave the second mount reading a dead store, and the
 *   draft typed in that window would be unrecoverable. The store holds memory
 *   only -- writing it to disk is the page transport's debounced job -- so the
 *   window closing takes it with the JavaScript context, and there is nothing to
 *   flush or release here.
 *
 * What must change before `FrameCapabilities.popout` becomes true
 *   A popped-out panel can be rendered into another window, which is another
 *   React root: context does not cross that boundary, so the page would silently
 *   fall back to its private share and the two panes would stop agreeing while
 *   both still looked correct. The share would have to move to a layer both
 *   roots share, or reach the page through props, before popout is enabled.
 *
 * When two panes seem not to share a draft, check what they are showing
 *   A restored tab takes its conversation from the layout the shell fills; if
 *   that pair is stale, the two panes are drawing two different conversations
 *   and their drafts are supposed to differ. That is a page-parameter question,
 *   not a provider one, so check the pair before suspecting this boundary.
 *
 * @param props the frame that contains every page instance
 * @returns the frame inside one draft store
 */
export function DraftShareBoundary({ children }: { children: ReactNode }): ReactElement {
  // A lazy initialiser, not `useRef(createDraftShare())`: the ref form builds a
  // share on every render and throws all but the first away, and `useMemo` is
  // not a place to own a store React is free to drop. `useState`'s value
  // survives StrictMode's cleanup/setup pair, which is why it is not disposed.
  const [share] = useState(createDraftShare);

  return <DraftShareProvider share={share}>{children}</DraftShareProvider>;
}

/**
 * Provide the live conversation to the page.
 *
 * A boundary rather than a value threaded through props: the page reads it with a
 * hook, and the frames arrive on a store the composition root owns, so the two
 * have no component in common to pass it through.
 *
 * @param props the store and the subtree
 * @returns the provider element
 */
function LiveFeedBoundary({
  live,
  identity,
  children,
}: {
  readonly live: ReturnType<typeof createLiveFeedStore>;
  readonly identity: { readonly agentId: string; readonly conversationId: string } | null;
  readonly children: ReactNode;
}): ReactElement {
  const key = identity === null ? null : workspaceDraftKey(identity);
  const snapshot = useSyncExternalStore(live.subscribe, () => live.getSnapshot(key));

  const value = useMemo<LiveFeedValue>(
    () => ({
      blocks: snapshot.blocks,
      streaming: snapshot.streaming,
      late: snapshot.late,
      // The flat fields above answer for the conversation the window shows,
      // because a page with no instance key of its own reads them. A page that
      // does know its conversation -- a second pane, or a tab restored with a
      // pair -- reads its own bucket through here, so the two panes draw two
      // turns instead of the same one twice.
      read: () => live.getSnapshot(key),
      subscribe: live.subscribe,
      apply: (body: ContentUpdateBody) => live.apply(body),
      // Naming the conversation keeps one pane's reset from wiping the other's.
      reset: () => live.reset(key),
    }),
    [key, live, snapshot],
  );

  return <LiveFeedProvider value={value}>{children}</LiveFeedProvider>;
}
