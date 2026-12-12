/**
 * The mounted shell: the providers every route shares, the three routes, and the
 * frame with its top bar.
 *
 * Why this is a module of its own
 *   The entry point's job is to mount this once and wrap it in the display
 *   preferences; the shell's job is the tree inside. Keeping the tree here means a
 *   route change is one file, and adding a provider cannot silently land in the
 *   bootstrap sequence.
 */

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from "react";

import type { ConversationListPage } from "@haruyuki/core";
import type { LayoutDoc, LayoutErrorCode, LayoutSaveAck, LayoutState } from "@haruyuki/protocol";
import { LocaleProvider } from "@haruyuki/ui";

import { BRIDGE_CHANNEL_NAMES, type SettingsScope } from "../shared/bridge.js";
import { createAutostartTransport } from "./autostart-transport.js";
import { boot, shellBridge } from "./boot.js";
import { CommandSample } from "./CommandSample.js";
import type { ConversationIdentity } from "./conversation-feed-host.js";
import { CrashPage } from "./crash-page.js";
import { DiagnosticsPanel } from "./diagnostics-panel.js";
import { ErrorBoundary, RendererErrorPage } from "./error-page.js";
import { SettingsPageHost } from "./settings-page-host.js";
import {
  fillConversationParams,
  layoutView,
  installLayoutReceiver,
  installWorkspaceAgentLayoutSave,
  publishLayout,
  receiveLayout,
  runtimeConversationHome,
  runtimeConversationIdentity,
  activeWorkspaceAgentHome,
  activeWorkspaceAgentId,
  stripDerivedConversationParams,
  subscribeLayout,
  subscribeRuntimeConversation,
} from "./stores.js";
import { RuntimeGate } from "./runtime-gate-view.js";
import { WorkspaceWindow, type WorkspaceStartRequest } from "./workspace-window.js";
import { createWorkspaceLayoutWriter } from "./workspace-layout-writer.js";

/**
 * The engine's id for an agent's direct conversation.
 *
 * The engine keys that conversation per agent and the listing never returns it,
 * so an agent-only bind answers with this id before any real conversation exists.
 * It is a first-bind placeholder, not a conversation the reader can name.
 */
const AGENT_DIRECT_CONVERSATION_ID = "default";

/**
 * Turn the pair an explicit bind returned into the workspace's request.
 *
 * A real conversation id names something that exists, so the window opens that
 * pair and never creates a replacement. The agent-direct `default` id is only
 * opened when the window is already bound to the same agent; otherwise it is the
 * empty placeholder an agent-only bind creates -- the first launch of a
 * workspace, or an agent created during this run -- and the workspace has to
 * resolve the real new conversation a send must use instead of adopting the
 * placeholder.
 *
 * @param pair the pair the main process bound
 * @param conversation the pair the window is already showing, or `null` before one exists
 * @returns the request the workspace acts on
 */
export function startRequestFor(
  pair: SettingsScope,
  conversation: ConversationIdentity | null,
): WorkspaceStartRequest {
  const namesRealConversation = pair.conversationId !== AGENT_DIRECT_CONVERSATION_ID;
  const sameAgent = conversation !== null && conversation.agentId === pair.agentId;

  return namesRealConversation || sameAgent
    ? { agentId: pair.agentId, conversationId: pair.conversationId }
    : { agentId: pair.agentId };
}

async function loadConversations(after: string | null): Promise<ConversationListPage> {
  if (shellBridge === undefined) return { ok: false, reason: "The engine is unavailable." };

  return (await shellBridge.invoke(
    BRIDGE_CHANNEL_NAMES.conversationList,
    after,
  )) as ConversationListPage;
}

/**
 * The mounted shell.
 *
 * Three routes: the sample page proves the component library renders inside the
 * sandbox, the diagnostics panel is the first real surface, and the crash page is
 * what main reloads the window into when a process dies. All sit under the same
 * providers so a route cannot quietly opt out of the theme or the catalogue.
 *
 * The crash route also mounts the panel hidden: its export button sends `open` on the
 * same channel the menu uses, so the panel has to be listening before the user clicks.
 *
 * @returns the routed page inside its providers
 */
export function Shell(): ReactElement {
  const [locale] = useState(boot.locale);
  const [startRequest, setStartRequest] = useState<WorkspaceStartRequest | null>(null);
  const layout = useSyncExternalStore(subscribeLayout, () => layoutView);
  const [layoutFailure, setLayoutFailure] = useState<string | null>(null);
  const layoutHydratedRef = useRef(false);
  const [layoutWriter] = useState(() =>
    createWorkspaceLayoutWriter(layoutView, {
      show: publishLayout,
      onFailure: setLayoutFailure,
      async save(doc, baseRevision) {
        const result = (await shellBridge?.invoke(BRIDGE_CHANNEL_NAMES.layoutSave, {
          doc,
          baseRevision,
        })) as (Partial<LayoutSaveAck> & { readonly code?: string }) | undefined;
        if (typeof result?.revision === "number") {
          return result as LayoutSaveAck;
        }
        return {
          ok: false,
          code: (typeof result?.code === "string"
            ? result.code
            : "LAYOUT_IO_ERROR") as LayoutErrorCode,
          revision: baseRevision,
        };
      },
    }),
  );
  useEffect(() => installLayoutReceiver(layoutWriter.receive), [layoutWriter]);
  // An activation or a legacy adoption is a document write of its own: the
  // layout it moved away from has to reach the file before the window can crash,
  // or the next launch would show the agent it switched *to* twice.
  useEffect(
    () =>
      installWorkspaceAgentLayoutSave((doc) => {
        if (!layoutHydratedRef.current) return;
        void layoutWriter.save(stripDerivedConversationParams(doc));
      }),
    [layoutWriter],
  );

  // The settings page's autostart verbs, built over the one bridge this window
  // received. The transport owns the channel payload and the reply
  // classification; the page owns the drawing. A shell mounted without a bridge
  // (a bare test window) passes nothing, and the page then draws no autostart
  // block at all -- an entry point that could do nothing is not an entry point.
  const [autostart] = useState(() => {
    const bridge = shellBridge;

    if (bridge === undefined) return undefined;

    return createAutostartTransport({
      invoke: (channel, payload) => bridge.invoke(channel, payload),
    });
  });

  // The pair the window is bound to: the status channel's answer once one has
  // arrived, the boot URL's before that. It is the same resolution the feed and
  // the scoped hosts use, so a tab stamped from it shows the conversation its
  // neighbours do.
  const liveConversation = useSyncExternalStore(
    subscribeRuntimeConversation,
    () => runtimeConversationIdentity,
  );
  const conversation = liveConversation === undefined ? boot.identity : liveConversation;

  // The document the frame gets is the saved one plus the window's pair on the
  // default conversation tab. Memoized on its two inputs so the frame does not
  // see a new document on every render and re-apply it.
  //
  // The pair a previous window left in the file is dropped first: this window
  // resolves its own, and a restored copy would pin the tab to a conversation the
  // window is not bound to. That only holds while the visible layout *is* the
  // window's agent: when the reader is looking at another agent's workspace, the
  // pair here belongs to somebody else, and filling it into their tabs is exactly
  // the cross-agent leak the per-agent layouts exist to stop. The one-shot
  // request props are kept on every path: they belong to the live document the
  // page answers from, and only the save path drops them.
  const activeAgent = activeWorkspaceAgentId();
  const activeHome = activeWorkspaceAgentHome();
  const windowPair =
    conversation !== null &&
    (activeAgent === null ||
      (conversation.agentId === activeAgent &&
        (activeHome === null ||
          runtimeConversationHome === null ||
          runtimeConversationHome === activeHome)))
      ? conversation
      : null;
  const doc = useMemo(() => {
    const strip = windowPair !== null || conversation === null;

    return fillConversationParams(
      strip ? stripDerivedConversationParams(layout.doc, { keepTransient: true }) : layout.doc,
      windowPair,
    );
  }, [layout.doc, windowPair, conversation]);

  useEffect(() => {
    if (shellBridge === undefined) {
      layoutHydratedRef.current = true;
      return;
    }

    void shellBridge
      .invoke(BRIDGE_CHANNEL_NAMES.layoutState)
      .then((value) => {
        const state = value as LayoutState | undefined;

        layoutHydratedRef.current = true;
        if (state !== undefined && state.doc !== undefined)
          receiveLayout(state.doc, state.revision);
      })
      .catch((error: unknown) => {
        layoutHydratedRef.current = true;
        console.error("layout state failed", error);
      });
  }, []);

  const saveLayout = (doc: LayoutDoc) => {
    if (!layoutHydratedRef.current) return Promise.resolve(true);
    return layoutWriter.save(stripDerivedConversationParams(doc));
  };

  // The document's own `lang` follows the resolved locale: a screen reader picks its
  // voice from this attribute, and a page that says `en` while showing Chinese is read
  // aloud in the wrong language.
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  return (
    <LocaleProvider locale={locale}>
      <ErrorBoundary
        fallback={(error, reset) => <RendererErrorPage error={error} onRetry={reset} />}
      >
        <RuntimeGate showWorkspaceStatus={false}>
          {boot.crash !== null ? (
            <>
              <CrashPage />
              <DiagnosticsPanel initialOpen={false} />
            </>
          ) : boot.panel === "diagnostics" ? (
            <>
              <DiagnosticsPanel initialOpen />
              {/*
               * The command sample shares the diagnostics route because it is a
               * direct-load surface: it exercises the one shape the terminal page
               * does not (a request/response capability whose answer is rendered).
               */}
              <CommandSample />
            </>
          ) : (
            <>
              {/*
               * The feed wraps the frame, not the whole window: history belongs to
               * the pages inside the frame, and the diagnostics and crash routes do
               * not read it. The pair comes from the runtime -- the boot URL when the
               * window was created after it was known, the status channel when the
               * engine became ready while this window was already open -- and when
               * there is none the publisher says `unavailable` and the page says so
               * instead of asking about a conversation nobody named.
               */}
              <SettingsPageHost
                locale={locale}
                scope={conversation ?? null}
                onOpenConversation={(pair) => setStartRequest(startRequestFor(pair, conversation))}
                {...(autostart === undefined ? {} : { autostart })}
              >
                <WorkspaceWindow
                  doc={doc}
                  revision={layout.revision}
                  initialAgentId={activeAgent ?? conversation?.agentId ?? null}
                  startRequest={startRequest}
                  save={saveLayout}
                  saveFailed={layoutFailure !== null}
                  retrySave={layoutWriter.retry}
                  loadConversations={loadConversations}
                />
              </SettingsPageHost>
              {/*
               * Mounted hidden on the default route so the menu's `open` message has a
               * listener without reloading the page. The panel renders nothing until
               * that message arrives (`initialOpen` is false).
               */}
              <DiagnosticsPanel initialOpen={false} />
            </>
          )}
        </RuntimeGate>
      </ErrorBoundary>
    </LocaleProvider>
  );
}
