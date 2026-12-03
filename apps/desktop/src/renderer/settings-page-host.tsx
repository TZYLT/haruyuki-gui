/**
 * The desktop mount for the shared settings page: its provider, its entry, and
 * the engine-home section it carries.
 *
 * Why the provider is above the frame
 *   `PageProps` is the signed page contract, and the settings page's verbs are
 *   host-owned rather than page props. The provider therefore wraps the frame
 *   once; every settings tab reads the same live pair and the same generation,
 *   and no other page has to carry a settings-shaped field.
 *
 * Why the engine-home section is injected
 *   The shared page owns its surface and its single scroll region. Adding a
 *   second page or a second scroller would make the home picker a different
 *   place from the settings it belongs beside; the page's `extraSection` slot
 *   puts it after the delivered sections, inside the same scroll.
 *
 * Why the pair and generation come from this process
 *   The renderer may not decide which session it is configuring or when the
 *   connection was replaced: the main process authorises every scoped verb
 *   against the pair it actually bound and the generation it is serving. The
 *   renderer's copy exists only to stamp a request the main process will check.
 *
 * Why the page owns its own entry
 *   The top bar can only ask the frame to show a page through the layout
 *   document; the frame's own `openPage` lives inside the component and is not
 *   exposed to a sibling. Opening settings is therefore "add or focus a settings
 *   tab in the document, then publish it", which is the same save path the frame
 *   uses for any other open. Keeping that rule here means the top bar needs one
 *   callback and no knowledge of the document shape.
 */

import { useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";

import {
  SettingsPageProvider,
  createTranslator,
  settingsCopyFor,
  settingsPage as sharedSettingsPage,
  useT,
  type DockPageDefinition,
  type SessionScope,
} from "@haruyuki/ui";
import type { LayoutDoc, LayoutNode, LayoutPanel, LayoutTab } from "@haruyuki/protocol";

import {
  createDesktopSettingsActions,
  readSettingsContext,
  subscribeSettingsGeneration,
  type SettingsActionsBridge,
} from "./settings-actions.js";
import { EngineHomeSection } from "./settings-home-section.js";
import { shellBridge } from "./boot.js";
import { layoutView, publishLayout, publishRuntimeConversation } from "./stores.js";
import type { SettingsScope } from "../shared/bridge.js";

/* ------------------------------------------------------------------------- */
/* The provider host                                                         */
/* ------------------------------------------------------------------------- */

/** What the mount needs from the shell around it. */
export interface SettingsPageHostProps {
  readonly children: ReactNode;
  /** The locale whose settings wording the page draws. */
  readonly locale: string;
  /** The pair this window currently shows, or `null` before one is bound. */
  readonly scope: SessionScope | null;
  /** Called after the main process bound an explicitly chosen agent. */
  readonly onOpenConversation: (pair: SettingsScope) => void;
}

/**
 * Mount the shared settings page's injection above the frame.
 *
 * The generation starts at zero and moves only on the main process's push. A
 * push that arrives before the initial read wins because the state keeps the
 * larger value: a late read of the older value must not make the page stamp a
 * request the main process would refuse.
 *
 * @param props the frame subtree, the live pair and the locale
 * @returns the provider-wrapped subtree
 */
export function SettingsPageHost(props: SettingsPageHostProps): ReactElement {
  const t = useT();
  const [generation, setGeneration] = useState(0);
  const [bindFailure, setBindFailure] = useState<string | null>(null);
  const openRef = useRef(props.onOpenConversation);
  openRef.current = props.onOpenConversation;

  useEffect(() => {
    let live = true;

    void readSettingsContext(shellBridge as SettingsActionsBridge | undefined).then((context) => {
      if (live) setGeneration((current) => Math.max(current, context.generation));
    });

    const unsubscribe = subscribeSettingsGeneration(
      shellBridge as SettingsActionsBridge | undefined,
      (next) => {
        setGeneration((current) => Math.max(current, next));
      },
    );

    return () => {
      live = false;
      unsubscribe();
    };
  }, []);

  const actions = useMemo(
    () =>
      createDesktopSettingsActions(
        shellBridge as SettingsActionsBridge | undefined,
        (pair) => {
          setBindFailure(null);
          openRef.current(pair);
        },
        (detail) => {
          setBindFailure(detail);
        },
      ),
    [],
  );

  const copy = useMemo(() => settingsCopyFor(createTranslator(props.locale)), [props.locale]);

  const value = useMemo(
    () => ({
      actions: {
        main: actions.main,
        recall: actions.recall,
        hidden: actions.hidden,
      },
      copy: copy.copy,
      ...(copy.recallCopy === undefined ? {} : { recallCopy: copy.recallCopy }),
      scope: props.scope,
      generation,
      // The desktop's settings panel is a long column of sections, so the
      // provider section draws unconfigured providers as one row each and opens
      // a single connection form on demand. The editor webview does not pass
      // this and keeps the default presentation.
      providerPresentation: "compact" as const,
      extraSection: <EngineHomeSection />,
    }),
    [actions, copy, generation, props.scope],
  );

  return (
    <SettingsPageProvider value={value}>
      {props.children}
      {bindFailure === null ? null : (
        <p
          role="alert"
          style={{
            position: "fixed",
            right: 16,
            bottom: 16,
            zIndex: 20,
            margin: 0,
            padding: "8px 12px",
            border: "1px solid currentColor",
            borderRadius: 8,
            maxWidth: 420,
          }}
        >
          {t("page.settings.failure.save")} {bindFailure}
        </p>
      )}
    </SettingsPageProvider>
  );
}

/* ------------------------------------------------------------------------- */
/* Opening the pages                                                         */
/* ------------------------------------------------------------------------- */

/** Collect every tab id in the document, so a new one cannot collide. */
function tabIdsOf(node: LayoutNode, into: Set<string>): void {
  if (node.type === "panel") {
    for (const tab of node.tabs) into.add(tab.tabId);

    return;
  }

  for (const child of node.children) tabIdsOf(child, into);
}

/** The first panel that holds a tab for `pageId`, hidden or not. */
function panelWith(node: LayoutNode, pageId: string): LayoutPanel | null {
  if (node.type === "panel") {
    return node.tabs.some((tab) => tab.pageId === pageId) ? node : null;
  }

  for (const child of node.children) {
    const found = panelWith(child, pageId);

    if (found !== null) return found;
  }

  return null;
}

/** The first panel in reading order, used when the document names no active one. */
function firstPanel(node: LayoutNode): LayoutPanel | null {
  return node.type === "panel" ? node : firstPanel(node.children[0]!);
}

/** One panel by its document id. */
function panelById(node: LayoutNode, panelId: string): LayoutPanel | null {
  if (node.type === "panel") return node.id === panelId ? node : null;

  for (const child of node.children) {
    const found = panelById(child, panelId);

    if (found !== null) return found;
  }

  return null;
}

/**
 * Whether the document's focused tab is the settings page.
 *
 * The first-run guide takes the frame's place while no conversation is bound.
 * Without this check the top bar's settings button would update the document and
 * leave the guide covering it, which reads as a dead button.
 *
 * @param doc the authoritative document
 * @returns whether settings is the active tab
 */
export function settingsIsActive(doc: LayoutDoc): boolean {
  const panel =
    (doc.activePanelId === undefined ? null : panelById(doc.root, doc.activePanelId)) ??
    firstPanel(doc.root);
  const tab = panel?.tabs.find((candidate) => candidate.tabId === panel.activeTabId);

  return tab?.pageId === "settings";
}

/** Replace one panel by id, leaving every other node untouched. */
function withPanel(
  node: LayoutNode,
  panelId: string,
  update: (panel: LayoutPanel) => LayoutPanel,
): LayoutNode {
  if (node.type === "panel") {
    return node.id === panelId ? update(node) : node;
  }

  return {
    ...node,
    children: node.children.map((child) => withPanel(child, panelId, update)),
  };
}

/** The unique tab id for a page in a document that already uses its name. */
function uniqueTabId(pageId: string, used: ReadonlySet<string>): string {
  if (!used.has(pageId)) return pageId;

  let suffix = 2;

  while (used.has(`${pageId}-${String(suffix)}`)) suffix += 1;

  return `${pageId}-${String(suffix)}`;
}

/** A document with the settings page focused, or the same document when it already is. */
function withSettingsTab(doc: LayoutDoc): LayoutDoc | null {
  const existing = panelWith(doc.root, "settings");

  if (existing !== null) {
    const tab = existing.tabs.find((candidate) => candidate.pageId === "settings")!;

    if (
      tab.hidden !== true &&
      existing.activeTabId === tab.tabId &&
      doc.activePanelId === existing.id
    ) {
      return doc;
    }

    const { hidden: _hidden, ...visible } = tab;
    const tabs = existing.tabs.map((candidate) =>
      candidate.tabId === tab.tabId ? visible : candidate,
    );

    return {
      ...doc,
      activePanelId: existing.id,
      root: withPanel(doc.root, existing.id, (panel) => ({
        ...panel,
        tabs,
        activeTabId: tab.tabId,
      })),
    };
  }

  const target =
    panelWith(doc.root, "conversation") ??
    panelById(doc.root, "main") ??
    (doc.activePanelId === undefined ? null : panelById(doc.root, doc.activePanelId)) ??
    firstPanel(doc.root);

  if (target === null) return null;

  const used = new Set<string>();
  tabIdsOf(doc.root, used);

  const tab: LayoutTab = { tabId: uniqueTabId("settings", used), pageId: "settings" };

  return {
    ...doc,
    activePanelId: target.id,
    root: withPanel(doc.root, target.id, (panel) => ({
      ...panel,
      tabs: [...panel.tabs, tab],
      activeTabId: tab.tabId,
    })),
  };
}

/**
 * A document showing the conversation for `pair`.
 *
 * An existing tab that follows the window is focused: the runtime store now
 * names `pair`, so that tab's derived params move with it. A tab pinned to a
 * different conversation is left alone and a new tab is opened with the explicit
 * pair, because overwriting the pinned tab would erase the opener's choice.
 *
 * @param doc the authoritative document
 * @param pair the pair the main process just bound
 * @returns the document to publish
 */
function withConversationTab(doc: LayoutDoc, pair: SettingsScope): LayoutDoc | null {
  const existing = panelWith(doc.root, "conversation");

  if (existing !== null) {
    const tab = existing.tabs.find(
      (candidate) =>
        candidate.pageId === "conversation" &&
        (candidate.props?.["conversationId"] === undefined ||
          (candidate.props["conversationId"] === pair.conversationId &&
            candidate.props["agentId"] === pair.agentId)),
    );

    if (tab !== undefined) {
      const { hidden: _hidden, ...visible } = tab;
      const pinned = { ...visible, props: { ...visible.props, ...pair, followsWindow: false } };
      const tabs = existing.tabs.map((candidate) =>
        candidate.tabId === tab.tabId ? pinned : candidate,
      );

      return {
        ...doc,
        activePanelId: existing.id,
        root: withPanel(doc.root, existing.id, (panel) => ({
          ...panel,
          tabs,
          activeTabId: tab.tabId,
        })),
      };
    }
  }

  const target = existing ?? panelById(doc.root, "main") ?? firstPanel(doc.root);

  if (target === null) return null;

  const used = new Set<string>();
  tabIdsOf(doc.root, used);

  const tab: LayoutTab = {
    tabId: uniqueTabId("conversation", used),
    pageId: "conversation",
    props: { ...pair, followsWindow: false },
  };

  return {
    ...doc,
    activePanelId: target.id,
    root: withPanel(doc.root, target.id, (panel) => ({
      ...panel,
      tabs: [...panel.tabs, tab],
      activeTabId: tab.tabId,
    })),
  };
}

/**
 * Show the settings page in this window.
 *
 * @param save the shell's layout save path
 */
export function openSettingsPage(save: (doc: LayoutDoc) => void): void {
  const next = withSettingsTab(layoutView.doc);

  if (next === null || next === layoutView.doc) return;

  publishLayout(next, layoutView.revision);
  save(next);
}

/**
 * Show the conversation the settings page just bound.
 *
 * The runtime store is published first so a tab that follows the window draws
 * the new pair, then the document is focused and saved like any other open.
 *
 * @param save the shell's layout save path
 * @param pair the pair the main process bound
 */
export function openConversationPage(save: (doc: LayoutDoc) => void, pair: SettingsScope): void {
  publishRuntimeConversation(pair);

  const next = withConversationTab(layoutView.doc, pair);

  if (next === null) return;

  publishLayout(next, layoutView.revision);
  save(next);
}

/* ------------------------------------------------------------------------- */
/* Registration                                                              */
/* ------------------------------------------------------------------------- */

/** Registration for the shared settings page, placed in the desktop's main area. */
export const settingsPage: DockPageDefinition = {
  ...sharedSettingsPage,
  // The shared page declares no params, while the frame registry's default is an
  // open record. The component ignores the routing params entirely; the cast
  // states that instead of widening the shared page's signed contract.
  component: sharedSettingsPage.component as DockPageDefinition["component"],
  // One settings page per window. The shared definition's key has the same
  // answer; restating it here with an empty parameter list keeps the frame
  // registry's open-record key type out of the shared page's signed params.
  instanceKey: () => null,
  zone: "main",
  minWidth: 480,
};
