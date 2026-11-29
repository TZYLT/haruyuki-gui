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

import { useEffect, useMemo, useState, useSyncExternalStore, type ReactElement } from "react";

import type { ConversationListPage } from "@haruyuki/core";
import type { LayoutDoc, LayoutState } from "@haruyuki/protocol";
import { AppFrame, LocaleProvider, SettingsFirstRunSurface, TopBar } from "@haruyuki/ui";

import { BRIDGE_CHANNEL_NAMES, DIAGNOSTICS_CHANNELS } from "../shared/bridge.js";
import { DesktopPageScope, DraftShareBoundary } from "./boundaries.js";
import { boot, shellBridge } from "./boot.js";
import { CommandSample } from "./CommandSample.js";
import { CrashPage } from "./crash-page.js";
import { DEFAULT_LAYOUT } from "./default-layout.js";
import { DiagnosticsPanel } from "./diagnostics-panel.js";
import { ErrorBoundary, RendererErrorPage } from "./error-page.js";
import { frameRegistry } from "./frame-registry.js";
import {
  openConversationPage,
  openSettingsPage,
  SettingsPageHost,
  settingsIsActive,
} from "./settings-page-host.js";
import {
  fillConversationParams,
  layoutView,
  publishLayout,
  runtimeConversationIdentity,
  stripDerivedConversationParams,
  subscribeLayout,
  subscribeRuntimeConversation,
} from "./stores.js";
import { RuntimeGate } from "./runtime-gate-view.js";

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
  const layout = useSyncExternalStore(subscribeLayout, () => layoutView);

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
  // window is not bound to.
  const doc = useMemo(
    () => fillConversationParams(stripDerivedConversationParams(layout.doc), conversation),
    [layout.doc, conversation],
  );

  useEffect(() => {
    if (shellBridge === undefined) return;

    void shellBridge
      .invoke(BRIDGE_CHANNEL_NAMES.layoutState)
      .then((value) => {
        const state = value as LayoutState | undefined;

        if (state !== undefined && state.doc !== undefined)
          publishLayout(state.doc, state.revision);
      })
      .catch((error: unknown) => console.error("layout state failed", error));
  }, []);

  const saveLayout = (doc: LayoutDoc): void => {
    if (shellBridge === undefined) return;

    void shellBridge
      .invoke(BRIDGE_CHANNEL_NAMES.layoutSave, {
        baseRevision: layoutView.revision,
        // The frame hands back the document it drew, which carries the window's
        // pair on the tabs that follow it. That pair is derived, not chosen, so it
        // must not reach the file.
        doc: stripDerivedConversationParams(doc),
      })
      .then((value) => {
        const ack = value as { ok?: boolean; revision?: number } | undefined;

        if (ack?.ok === true && typeof ack.revision === "number") {
          // Keep the document identity: only the revision moved, so the frame
          // must not re-apply its own save.
          publishLayout(layoutView.doc, ack.revision);
        }
      })
      .catch((error: unknown) => console.error("layout save failed", error));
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
        <RuntimeGate>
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
                onOpenConversation={(pair) => openConversationPage(saveLayout, pair)}
              >
                <div style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
                  <TopBar
                    hasSettings={frameRegistry.get("settings") !== undefined}
                    hasUpdates={false}
                    onOpenSettings={() => openSettingsPage(saveLayout)}
                    onExportDiagnostics={() => {
                      if (shellBridge === undefined) return;

                      void shellBridge
                        .invoke(DIAGNOSTICS_CHANNELS.export, {
                          kind: "open",
                          sessionAvailable: false,
                        })
                        .catch((error: unknown) => console.error("diagnostics open failed", error));
                    }}
                    onResetLayout={() => {
                      publishLayout(DEFAULT_LAYOUT, layoutView.revision);
                      saveLayout(DEFAULT_LAYOUT);
                    }}
                  />
                  {/* Same-conversation tabs share drafts within this window. */}
                  {liveConversation === null && !settingsIsActive(layout.doc) ? (
                    <div style={{ flex: "1 1 auto", minHeight: 0 }}>
                      <SettingsFirstRunSurface />
                    </div>
                  ) : (
                    <DraftShareBoundary>
                      <AppFrame
                        registry={frameRegistry}
                        doc={doc}
                        revision={layout.revision}
                        onLayoutChange={saveLayout}
                        pageScope={DesktopPageScope}
                        loadConversations={loadConversations}
                      />
                    </DraftShareBoundary>
                  )}
                </div>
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
