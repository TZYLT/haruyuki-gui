/**
 * The panel host: the one place this shell creates `WebviewPanel`s.
 *
 * Opening a panel is six decisions that only make sense together, and this
 * module is the only place that can make them:
 *
 * 1. **One panel per page instance.** A page id names a page; the contract says
 *    how many instances of that page may exist and which instance a set of
 *    params names. A page declaring `allowMultiple: false` exists once, a page
 *    with an `instanceKey` exists once per key (one conversation per thread), and
 *    params that name no instance are not a second one. The key every later
 *    decision is made by is therefore the page id plus that instance key: two
 *    conversations are two tabs because they are two instances, and opening an
 *    instance that is already on screen reveals its tab, which is the right
 *    answer to a reader who asked for what they already have. A page that names
 *    no instance key -- the rest of the catalogue -- is one tab here, because
 *    this shell has no dock to place a second view of it in. An instance a closed
 *    tab held drops out of the map, so the next open of it builds a genuinely
 *    fresh document rather than revealing a disposed one.
 *
 *    A reveal still has to deliver the request's params: a page reads them once,
 *    from its document, so a second open naming a place inside the page has to
 *    fill the document again with them. That is the one case where a reveal
 *    reloads the document, and it is why the params are compared rather than
 *    assumed: re-opening the same instance at the same place is a pure reveal.
 *
 *    A restored tab is filed under a key of its own -- two restored views of one
 *    scope are two documents -- so a page this shell shows once would otherwise
 *    be opened a second time: the request for it names no instance key, while
 *    the restored tab it should reveal sits under the restore's own key. The
 *    open path therefore also looks for that restored instance on a page that
 *    may exist once, and reveals it exactly like any other instance of the page.
 * 2. **A retained context.** The panel holds a live document with its own state;
 *    the editor's default is to tear that context down when the panel goes to a
 *    background tab. Restoring it on every return would be a reload the user
 *    sees. The cost is memory, and it is paid only while a panel is open.
 * 3. **Its own document, assets and policy.** The HTML is assembled by
 *    `./html.ts` with the panel's own origin, because `asWebviewUri` and the CSP
 *    source belong to this instance and no other.
 * 4. **A replay point, created immediately.** The frame path must exist before
 *    the first frame can arrive, and its initial announcement is what tells the
 *    document which protocol versions it is speaking; it is also the only thing
 *    that puts the panel back in sync after a return to visibility.
 * 5. **Two directions, created with the document.** The document's messages
 *    arrive through one subscription and leave through the link the composition
 *    root builds; both are installed before the announcement, because `boot` is
 *    what makes the document send `ready` and a `ready` nobody listens to is a
 *    panel that never connects.
 * 6. **The panel's own flags, said to its document.** `active` and `visible` are
 *    properties of the tab, and the document cannot read them -- inside a webview
 *    `document.visibilityState` stays `"visible"` while the tab is hidden -- so
 *    the host posts them at creation and on every view-state change. Without that
 *    a page would have to assume it stays on screen and in front for as long as
 *    it lives, which is false the moment the user switches tabs.
 *
 * The handle is a map of maps -- page id, then instance key -- rather than a
 * single slot, because every later question is asked in that vocabulary: "is
 * this instance open", "reveal it", "the user closed it". An instance key alone
 * would not do, because a key is only unique within its page: two pages can name
 * the same conversation without being the same tab.
 *
 * The identity rule itself is a small table rather than a call into the page
 * layer. A definition carries its component, so reaching one from the extension
 * host would pull React and every page body into a bundle that only talks to the
 * editor. The table therefore mirrors the conversation page's own `instanceKey`,
 * and a test beside this module compares the two functions, so the copy cannot
 * drift without a failure. A page the table has no entry for is treated as
 * single-instance, which is the behaviour this shell had for every page.
 *
 * The titles are a map instead of a constant because a title is a property of the
 * page, not of the moment it was opened: two tabs of one page therefore carry one
 * name. Naming them apart would mean putting an instance key -- an engine id the
 * reader never chose -- into the tab strip, which is worse than two tabs of the
 * same page reading alike; the editor shows which one is in front, and each tab
 * shows which conversation it holds.
 *
 * The resource roots are deliberately two directories and not the workspace:
 * this panel ships its own bundle (`dist/webview`) and its own icon (`media`),
 * and nothing it renders is read from the user's files. A root it does not need
 * is a file it could be tricked into loading.
 *
 * Everything except the panels themselves is injected -- the extension root, the
 * editor's language, the diagnostic sink, the title map, the page identity rules
 * and the template reader -- so the lifetime rules above are exercised against a
 * recording double rather than a running editor.
 */

import { readFileSync } from "node:fs";

import * as vscode from "vscode";

import { FRAME_PROTOCOL_VERSION } from "@haruyuki/protocol";
import type { PageId } from "@haruyuki/ui";

import { assemblePanel, type AssembledPanel } from "./panel-assembly.js";
import { createWebviewHtml } from "./html.js";
import {
  adoptRestoredPanel,
  openedIdentity,
  retainConversationRefusal,
  type PanelAdoptTarget,
  type PanelAdoption,
  type PanelConversationScope,
} from "./panel-recovery-view.js";
import { canonicalHomeKey } from "./settings-first-tier.js";
import type { PanelRestoreState } from "../shared/panel-restore-state.js";
import { APP_VERSION, BRIDGE_VERSION } from "../shared/version.js";

export type { PanelLink, PanelLinkFactory, PanelLog } from "./panel-assembly.js";
export type {
  PanelAdoptTarget,
  PanelAdoption,
  PanelConversationScope,
} from "./panel-recovery-view.js";
import type { PanelLink, PanelLinkFactory, PanelLog } from "./panel-assembly.js";

/**
 * The panel type the editor registers this document under.
 *
 * One type for every page, because the type is only an identity string here: a
 * per-page type would be the key the editor restores a panel by, and this shell
 * restores no panel at all (there is no serializer, and every document is built
 * from a template read at creation). A type that promised a restore path nothing
 * implements would be worse than the shared one.
 */
export const PANEL_VIEW_TYPE = "haruyuki.panel";

/**
 * The title of a page that has none of its own.
 *
 * A page id is a machine name (`conversation`, `tree`), so the tab cannot show it
 * until somebody writes the human one. Until then every tab reads as the product
 * name rather than as its page id.
 */
export const PANEL_TITLE = "Haruyuki";

/**
 * The page a caller means when it names none.
 *
 * The entry points this shell has -- the command, the tree item, the status bar --
 * all open the panel to talk to the engine, and the conversation is the page that
 * does that. Keeping the default here rather than in each caller means the four
 * entry points cannot disagree about which page a bare `open` means.
 */
const DEFAULT_PAGE_ID: PageId = "conversation";

/** Subdirectory of the extension root that holds the bundled document. */
const WEBVIEW_DIRECTORY = "dist/webview";

/** Subdirectory of the extension root that holds the assets VS Code contributes. */
const MEDIA_DIRECTORY = "media";

/** The template file, relative to the bundled document's own directory. */
const TEMPLATE_FILE = "index.html";

/**
 * The slot a page with one instance occupies in its map.
 *
 * The empty string rather than a keyword because a page's own keys are non-empty
 * by construction (the conversation's window key is NUL-prefixed, and an engine
 * id is never empty), so "no instance key" cannot collide with a real one.
 */
const SINGLE_INSTANCE = "";

/**
 * The identity rule of one page, as much of it as this host needs.
 *
 * The shape of the page contract's own fields: `allowMultiple` says whether a
 * second instance may exist at all, and `instanceKey` answers which instance a
 * set of params names, or `null` when it names none.
 */
export interface PageInstanceRule {
  /** Whether the page may exist more than once. Defaults to true. */
  readonly allowMultiple?: boolean;
  /**
   * The instance key for a set of params, or `null` when those params name no
   * instance.
   *
   * A rule with no `instanceKey` is one this shell opens once, whatever params
   * it is handed, because nothing in them can tell two instances apart.
   */
  readonly instanceKey?: (params: Readonly<Record<string, unknown>>) => string | null;
}

/**
 * The identity rule of each page, by page id.
 *
 * Partial on purpose: a page with no entry is one this shell opens once. Injected
 * into the host the same way the titles are, so a composition root that knows the
 * catalogue can answer for a page this module has never heard of.
 */
export type PanelPageRules = { readonly [Page in PageId]?: PageInstanceRule };

/**
 * The window's own conversation, as an instance key.
 *
 * The NUL prefix is the page layer's way of keeping this key from colliding with
 * an engine id, and it is repeated verbatim because the two keys have to be
 * comparable: a panel opened with no conversation named and one opened for the
 * window's view are the same instance.
 */
const WINDOW_INSTANCE_KEY = "\u0000window";

/**
 * The instance key the conversation page derives from its params.
 *
 * A mirror of that page's own `instanceKey`, not a second opinion: the page's
 * definition carries its component, so reaching it from the extension host would
 * pull the renderer into this bundle. `apps/vscode/src/host/__tests__` holds a
 * case that compares this function with the page's, so the two cannot drift
 * without a failure.
 *
 * @param params the page's own params
 * @returns the key of the instance they name; never null
 */
export function conversationInstanceKey(params: Readonly<Record<string, unknown>>): string {
  const conversationId = params["conversationId"];
  const named = typeof conversationId === "string" && conversationId !== "" ? conversationId : null;
  const base = params["followsWindow"] === true || named === null ? WINDOW_INSTANCE_KEY : named;

  const splitOfValue = params["splitOf"];
  const splitOf =
    params["split"] === true && typeof splitOfValue === "string" && splitOfValue !== ""
      ? splitOfValue
      : null;

  return splitOf === null ? base : `${base}#split-${splitOf}`;
}

/**
 * The instance key the context page derives from its params.
 *
 * A mirror of that page's own `instanceKey`, for the same reason as the
 * conversation's: reading the page's definition from the extension host would
 * pull the renderer into this bundle, so the rule is restated here and
 * `apps/vscode/src/host/__tests__` compares the two. A tab that names no
 * conversation follows the window, and the page marks that key so it cannot
 * collide with an engine-provided id.
 *
 * @param params the page's own params
 * @returns the key of the instance they name; never null
 */
export function contextInstanceKey(params: Readonly<Record<string, unknown>>): string {
  const conversationId = params["conversationId"];

  return typeof conversationId === "string" && conversationId !== ""
    ? conversationId
    : "\u0000window#context";
}

/**
 * The identity rules this shell ships with.
 *
 * Only the pages that read one conversation name instances: the conversation
 * page itself and the context page, which reports one conversation's pressure
 * and cost. A context tab opened for one conversation must not be revealed by a
 * request for another -- the document reads its params once, so revealing would
 * leave the second reader looking at the first conversation's numbers. The
 * remaining pages are either declared single-instance (`nav`, `patterns`) or
 * carry no key, which here means one tab revealed rather than a second one
 * opened.
 */
const DEFAULT_PAGE_RULES: PanelPageRules = {
  context: { allowMultiple: true, instanceKey: contextInstanceKey },
  conversation: { allowMultiple: true, instanceKey: conversationInstanceKey },
};

/**
 * The tab title of each page, by page id.
 *
 * A map rather than a table with a fallback function, because a title is a
 * property of the page and not of the moment it was opened: two panels of one
 * page should never be able to differ, and a function would allow exactly that.
 * Every entry is optional so a page that has no name yet still opens.
 */
export type PanelTitles = { readonly [Page in PageId]?: string };

/** Everything the host needs from the shell that creates it. */
export interface PanelHostOptions {
  /** `context.extensionUri`: the package root the two resource roots hang off. */
  readonly extensionUri: vscode.Uri;
  /**
   * `vscode.env.language`, exactly as the editor spells it.
   *
   * Passed through to the document verbatim: resolving it to a supported locale
   * is the panel's job and is answered in one place, so a second normalization
   * here would be a second table that can disagree with the first.
   */
  readonly language: string;
  /**
   * The tab title to use for each page, when this build has a name for it.
   *
   * Omitted entries open under {@link PANEL_TITLE}. Injected rather than owned
   * because the page names belong to the page catalogue and its translation, not
   * to the module that creates a tab.
   */
  readonly titles?: PanelTitles;
  /** Diagnostic sink for the lifecycle this module owns. */
  readonly log?: PanelLog;
  /**
   * Read the document template.
   *
   * Injected so a test can supply a template without a build tree. Defaults to a
   * synchronous local read: the template ships inside the installed extension,
   * so it is a small local file rather than anything that could be slow.
   */
  readonly readTemplate?: (absolutePath: string) => string;
  /**
   * How many instances of each page this shell may show, and what names one.
   *
   * Merged over the rules this module ships with, page by page: a composition
   * root that knows the catalogue can correct one page without restating the
   * rest. Omitted entries keep the shipped rule, and a page with neither is a
   * single tab.
   */
  readonly pageRules?: PanelPageRules;
  /**
   * Build the two directions between a panel and the core.
   *
   * Called once per created panel, immediately after its document is filled and
   * before the first announcement: the document is a live listener at that
   * point, so a frame posted before the link exists would reach it with no way
   * back. Omitted means this build has no core behind the panels, and each panel
   * then renders its own document with nothing on the other end.
   */
  readonly createLink?: PanelLinkFactory;
}

/** The handle the extension entry keeps, and the one `deactivate` calls. */
export interface PanelHost {
  /**
   * Create the instance's panel, or reveal it when that instance is already on
   * screen.
   *
   * No argument means {@link DEFAULT_PAGE_ID} with no params, which is what every
   * entry point in this shell means: they are entry points to the conversation,
   * not to a particular tab. A caller that names params asks for a particular
   * instance -- one conversation, one named split -- and gets a second panel when
   * that instance is not open yet.
   *
   * @param pageId the page the panel should show
   * @param params the instance the caller means; empty means the page's own
   *   default instance
   */
  open(
    pageId?: PageId,
    params?: Readonly<Record<string, unknown>>,
    column?: number,
    home?: string,
  ): void;
  /**
   * The selected conversation in the front panel, when there is one.
   *
   * Kept for the callers that read the params record itself; the scope below is
   * the one a reader must use to decide what the window is showing now.
   */
  activeConversation?(): Readonly<Record<string, unknown>> | undefined;
  /**
   * The confirmed binding of the front conversation panel, when there is one.
   *
   * Only an explicit pair qualifies, and only together with the home it was
   * opened in: a panel that follows the window has no binding of its own, and a
   * home switch can leave a panel on screen whose conversation id (`default` is
   * the usual one) also exists in the new engine. A reader that took that id as
   * current would be reading another home's conversation.
   */
  activeConversationScope?(): PanelConversationScope | null;
  /**
   * The confirmed pair of a page whose panel is on screen right now.
   *
   * The dream notification's rule is that a completion the reader is looking at
   * is recorded and not announced, and the background poller asks that question
   * without a document having just read anything -- so the answer has to come
   * from the panel's own visibility flag rather than from a page's read. Only a
   * panel that is both visible and carrying a confirmed pair answers; a page that
   * follows the window, a hidden tab and a page this build does not show all
   * answer `null`, which the caller treats as "not on screen".
   *
   * @param pageId the page to ask about
   * @returns the visible panel's scope, or `null`
   */
  visiblePageScope?(pageId: PageId): PanelConversationScope | null;
  /**
   * Mark the panels of one conversation as no longer readable, without closing
   * them.
   *
   * Used when a read after the conversation was deleted or hidden says so: the
   * tabs stay where the user put them, their engine subscriptions are released,
   * and each document is told an identity it refuses, which is the recovery
   * notice it already draws for a refused restore. Removing the tab would hide
   * where the reader was; showing another conversation would be a different one.
   *
   * @param scope the home and pair the conversation belonged to
   * @param detail the read's own sentence, for the caller's log
   */
  invalidateConversation?(scope: PanelConversationScope, detail: string): void;
  /**
   * Dispose every open panel of one page, leaving the other pages alone.
   *
   * Used before a home trial starts: a conversation tab from the old home must
   * not receive the candidate child's frames.
   */
  closePage?(pageId: PageId): void;
  /**
   * Adopt a panel the editor handed back, without creating one.
   *
   * A restore is the only caller: the editor builds the panel from its own
   * memory of the window and gives it back with the state it kept, so the host
   * must not call `createWebviewPanel` again. The assembly is the same one
   * {@link open} uses -- document, replay point, disposal hook -- except that the
   * link is deferred until {@link PanelAdoption.bind}, because the engine behind
   * a restored panel has not started yet.
   *
   * @param panel the panel the editor restored
   * @param target the page, params, home and instance the state named
   * @returns the adoption, or `null` when the state cannot be honoured
   */
  adopt?(panel: vscode.WebviewPanel, target: PanelAdoptTarget): PanelAdoption | null;
  /** Dispose every panel and everything they own. Idempotent. */
  close(): Promise<void>;
}

/**
 * Whether two params records say the same thing.
 *
 * The keys are sorted first: the host hands the document a fresh record on every
 * open, and a re-open that names the same instance and the same place must
 * reveal the tab without rebuilding the document. JSON is the comparison the
 * document itself uses to carry these values, so a value this cannot represent
 * was never one the document could have read.
 *
 * @param a one params record
 * @param b another params record
 * @returns whether they carry the same values
 */
function sameParams(
  a: Readonly<Record<string, unknown>>,
  b: Readonly<Record<string, unknown>>,
): boolean {
  const key = (params: Readonly<Record<string, unknown>>): string =>
    JSON.stringify(
      Object.keys(params)
        .sort()
        .map((name) => [name, params[name]]),
    );

  return key(a) === key(b);
}

/**
 * Build the panel host.
 *
 * The handle owns a map of instances and no module-level state, so two hosts in
 * one process cannot reach each other's documents. Nothing is created here and
 * nothing is read: a host that is never opened costs one closure and nothing
 * else.
 *
 * @param options the extension root, the language, the titles, the rules and the sink
 * @returns the opener the extension entry installs
 */
export function createPanelHost(options: PanelHostOptions): PanelHost {
  const log = options.log ?? ((): void => undefined);
  const readTemplate = options.readTemplate ?? defaultReadTemplate;

  /**
   * The rules, page by page: the shipped mirror, corrected by whatever the
   * caller knows. A map rather than a function so an injected rule for a page
   * this build has never opened still applies, and so a lookup cannot fail late.
   */
  const rules: PanelPageRules = { ...DEFAULT_PAGE_RULES, ...options.pageRules };

  /**
   * The open panels: page id, then instance key -- exactly those whose
   * `onDidDispose` has not fired.
   *
   * Two levels rather than one composite string because an instance key is only
   * unique within its page: two pages may name the same conversation without
   * being the same tab, and a joined key would have to be un-joined at every
   * lookup.
   */
  const panels = new Map<PageId, Map<string, AssembledPanel>>();
  let nextSelected = 0;
  /** Mints the instance id of a panel this host created rather than restored. */
  let nextInstance = 0;

  /** The two roots, resolved on first use so activation joins nothing. */
  let roots: { readonly webview: vscode.Uri; readonly media: vscode.Uri } | null = null;

  /** The template, read once per host: it cannot change while this one lives. */
  let template: string | null = null;

  /** Resolve the two directories a panel is allowed to read. */
  function resolveRoots(): { readonly webview: vscode.Uri; readonly media: vscode.Uri } {
    roots ??= {
      webview: vscode.Uri.joinPath(options.extensionUri, WEBVIEW_DIRECTORY),
      media: vscode.Uri.joinPath(options.extensionUri, MEDIA_DIRECTORY),
    };

    return roots;
  }

  /**
   * Read the document template on first use.
   *
   * @returns the bundled template
   */
  function loadTemplate(): string {
    if (template === null) {
      template = readTemplate(vscode.Uri.joinPath(resolveRoots().webview, TEMPLATE_FILE).fsPath);
    }

    return template;
  }

  /**
   * The tab title for a page.
   *
   * @param pageId the page about to be shown
   * @returns its configured title, or the product name
   */
  function titleFor(pageId: PageId): string {
    return options.titles?.[pageId] ?? PANEL_TITLE;
  }

  /**
   * The instance one request names, or `null` when it names none.
   *
   * A page that may exist once answers `null` whatever it was opened with, and so
   * does one whose rule cannot derive a key from these params: neither case may
   * produce a second tab, because nothing on screen would tell them apart.
   *
   * @param pageId the page being opened
   * @param params the instance the caller means
   * @returns its key, or `null` for the page's only instance
   */
  function instanceKeyOf(pageId: PageId, params: Readonly<Record<string, unknown>>): string | null {
    const rule = rules[pageId];

    if (rule === undefined || rule.allowMultiple === false) return null;

    return rule.instanceKey?.(params) ?? null;
  }

  /**
   * Whether this shell shows the page at most once.
   *
   * A page with no rule is one tab, and one whose rule refuses a second instance
   * is the same answer. A page whose rule allows more than one is not: a
   * restored view of it is an instance of its own even when these params name
   * none, and choosing one of several would be a guess.
   *
   * @param pageId the page being opened
   * @returns whether the page has only one instance
   */
  function showsOnce(pageId: PageId): boolean {
    const rule = rules[pageId];

    return rule === undefined || rule.allowMultiple === false;
  }

  /**
   * The restored panel of a page this shell shows once, when one is on screen.
   *
   * A restore files its panel under a key of its own, because two restored views
   * of one scope are two documents and the second must not replace the first. An
   * open of a page that exists once names no instance key and would look only in
   * the page's single slot, so without this lookup it would build a second
   * document of a page that has no second instance -- which the reader sees as
   * the same tab twice.
   *
   * Only a request that names no instance is answered here: an instance a
   * request does name is looked up by its own key, and a page that may exist
   * more than once keeps the instances its restore filed.
   *
   * @param byInstance the page's open panels, when it has any
   * @param pageId the page being opened
   * @param targetKey the instance the request named, or `null` for none
   * @param home the engine home the request was opened against, when it names one
   * @returns the restored panel to reveal, or `undefined` when there is none
   */
  function restoredSingleton(
    byInstance: Map<string, AssembledPanel> | undefined,
    pageId: PageId,
    targetKey: string | null,
    home: string | null,
  ): AssembledPanel | undefined {
    if (targetKey !== null || !showsOnce(pageId) || byInstance === undefined) return undefined;

    for (const live of byInstance.values()) {
      if (live.home !== home) continue;
      if (live.targetKey !== null) continue;
      if (live.instanceKey === null) continue;

      return live;
    }

    return undefined;
  }

  /**
   * Fill one panel's document.
   *
   * The params go in beside the page id because they are the other half of what
   * the page draws: a request that named a section lands there on the first
   * paint instead of drawing the top of the page and then moving the reader.
   *
   * @param panel the panel to fill
   * @param pageId the page this document must draw
   * @param params the params it is shown with
   */
  function showDocument(
    panel: vscode.WebviewPanel,
    pageId: PageId,
    params: Readonly<Record<string, unknown>>,
  ): void {
    const { webview } = resolveRoots();

    panel.webview.html = createWebviewHtml({
      template: loadTemplate(),
      pageId,
      params,
      cspSource: panel.webview.cspSource,
      // Bound to this panel: a URI resolved against another instance's origin
      // would be refused by this one's policy.
      resolveAsset: (relativePath: string) => {
        return panel.webview.asWebviewUri(vscode.Uri.joinPath(webview, relativePath)).toString();
      },
      appVersion: APP_VERSION,
      bridgeVersion: BRIDGE_VERSION,
      frameProtocolVersion: FRAME_PROTOCOL_VERSION,
      language: options.language,
    });
  }

  return {
    activeConversation() {
      const active = [...(panels.get(DEFAULT_PAGE_ID)?.values() ?? [])].find(
        (live) => live.panel.active,
      );
      return active?.params["conversationId"] === undefined ? undefined : active.params;
    },

    activeConversationScope(): PanelConversationScope | null {
      const active = [...(panels.get(DEFAULT_PAGE_ID)?.values() ?? [])].find(
        (live) => live.panel.active,
      );

      if (active === undefined || active.home === null) return null;

      const agentId = active.params["agentId"];
      const conversationId = active.params["conversationId"];

      // Only a confirmed pair is a fact about the window; a panel that follows
      // the window has none, and answering with the pair beside it would claim a
      // binding nobody made.
      if (
        typeof agentId !== "string" ||
        agentId === "" ||
        typeof conversationId !== "string" ||
        conversationId === ""
      ) {
        return null;
      }

      return { home: active.home, agentId, conversationId };
    },

    visiblePageScope(pageId: PageId): PanelConversationScope | null {
      const shown = [...(panels.get(pageId)?.values() ?? [])].find((live) => live.panel.visible);

      if (shown === undefined || shown.home === null) return null;

      const agentId = shown.params["agentId"];
      const conversationId = shown.params["conversationId"];

      // A page on screen with no confirmed pair is still not something a notice
      // can be suppressed against: "the reader is looking at a dream panel for
      // this pair" is the fact the caller needs, and half of it is not that fact.
      if (
        typeof agentId !== "string" ||
        agentId === "" ||
        typeof conversationId !== "string" ||
        conversationId === ""
      ) {
        return null;
      }

      return { home: shown.home, agentId, conversationId };
    },

    invalidateConversation(scope: PanelConversationScope, detail: string): void {
      const home = canonicalHomeKey(scope.home);
      let invalidated = 0;

      for (const [pageId, byInstance] of panels) {
        for (const [slot, live] of byInstance) {
          if (live.home === null || canonicalHomeKey(live.home) !== home) continue;
          if (live.params["agentId"] !== scope.agentId) continue;
          if (live.params["conversationId"] !== scope.conversationId) continue;

          byInstance.delete(slot);
          live.release();
          retainConversationRefusal(live.panel, detail === "hidden" ? "hidden" : "missing", log);
          invalidated += 1;
        }
        if (byInstance.size === 0) panels.delete(pageId);
      }

      if (invalidated > 0) log("PANEL_CONVERSATION_INVALIDATED", { panels: invalidated });
    },

    open(
      pageId: PageId = DEFAULT_PAGE_ID,
      params: Readonly<Record<string, unknown>> = {},
      column?: number,
      home?: string,
    ): void {
      const homeKey = home ?? null;
      const explicitTarget =
        pageId === DEFAULT_PAGE_ID &&
        typeof params["agentId"] === "string" &&
        params["agentId"] !== "" &&
        typeof params["conversationId"] === "string" &&
        params["conversationId"] !== "";
      const selection = explicitTarget;
      const byPage = panels.get(pageId);
      const targetKey = instanceKeyOf(pageId, params);
      const instanceKey = selection
        ? `${targetKey ?? ""}:selected:${String(++nextSelected)}`
        : targetKey;
      const slot = instanceKey ?? SINGLE_INSTANCE;
      const filed = selection ? undefined : byPage?.get(slot);
      // A page this shell shows once may already be on screen as the tab the
      // editor restored; that tab is filed under the restore's own key, not
      // under this page's slot, so it is looked up beside the slot.
      const restored =
        filed === undefined ? restoredSingleton(byPage, pageId, targetKey, homeKey) : undefined;
      const existing = selection
        ? [...(byPage?.values() ?? [])].find(
            (live) =>
              live.home === homeKey &&
              live.targetKey === targetKey &&
              (column === undefined || live.panel.viewColumn === column) &&
              live.params["agentId"] === params["agentId"] &&
              live.params["conversationId"] === params["conversationId"],
          )
        : (filed ?? restored);

      if (existing !== undefined) {
        if (restored !== undefined) log("PANEL_RESTORED_REUSED", { page: pageId });

        // Revealing is the whole of a second open of one instance: the document,
        // its frame path and its pending commands are the ones already running,
        // and a second document of that instance would be a second answer to the
        // same question with nothing on screen to say which one the core is
        // talking to.
        existing.panel.reveal();

        // Unless the request names a place the open document was not filled with.
        // The document reads its params once, so the only way to land the reader
        // there is to fill it again; an identical set is a pure reveal and does
        // not reload a page nobody asked to move.
        const knownTitle = existing.params["title"];
        const nextParams =
          selection && params["title"] === undefined && typeof knownTitle === "string"
            ? { ...params, title: knownTitle }
            : params;
        if (!sameParams(existing.params, nextParams)) {
          existing.applyParams(nextParams);

          log("PANEL_PARAMS_REWRITTEN", { page: pageId });
        }

        log("PANEL_REVEALED", { page: pageId });

        return;
      }

      const panel = vscode.window.createWebviewPanel(
        PANEL_VIEW_TYPE,
        typeof params["title"] === "string"
          ? params["title"]
          : selection && column !== undefined && typeof params["conversationId"] === "string"
            ? `${titleFor(pageId)} · ${params["conversationId"]}`
            : titleFor(pageId),
        column ?? vscode.ViewColumn.Active,
        {
          // The document must be allowed to run its own bundle; without this the
          // panel renders an empty frame and no error.
          enableScripts: true,
          // The document carries live state (a scroll position, a selection, a
          // composer draft). Rebuilding it on every return to the tab would be a
          // reload the user sees, so the context is retained.
          retainContextWhenHidden: true,
          // Two directories, not the workspace: this panel reads only what it
          // ships, and a root it does not need is a file it could load.
          localResourceRoots: [resolveRoots().webview, resolveRoots().media],
        },
      );

      const byInstance = panels.get(pageId) ?? new Map<string, AssembledPanel>();
      const live = assemblePanel({
        panel,
        pageId,
        params,
        instanceKey,
        home: homeKey,
        targetKey,
        log,
        fillDocument: showDocument,
        ...(options.createLink === undefined ? {} : { createLink: options.createLink }),
      });

      byInstance.set(slot, live);
      panels.set(pageId, byInstance);

      // A panel this host created has no saved identity to restore, but its
      // document still needs the one fact the host can confirm about it: the
      // page, the home it was opened in, and the binding it was opened on. The
      // settings page carries no binding, which is a real answer and not an
      // absence.
      const identity = openedIdentity({
        pageId,
        params,
        home: homeKey,
        instanceKey,
        mintedInstanceId: `open-${String(++nextInstance)}`,
      });

      if (identity !== null) live.identify(identity);

      // One subscription, and it removes this instance's entry rather than only
      // the frame path: the next open of this instance must build a new document,
      // not reveal this one. The entry is looked up by page and instance key and
      // then compared to this panel, so a listener left over from a replaced
      // panel frees nothing on behalf of the one now holding the instance.
      panel.onDidDispose(() => {
        const open = panels.get(pageId);
        const current = open?.get(slot);

        if (current?.panel !== panel) return;

        open?.delete(slot);

        if (open !== undefined && open.size === 0) panels.delete(pageId);

        current.release();

        log("PANEL_DISPOSED", { page: pageId });
      });

      live.activate();

      log("PANEL_OPENED", { page: pageId });
    },

    adopt(panel: vscode.WebviewPanel, target: PanelAdoptTarget): PanelAdoption | null {
      return adoptRestoredPanel(
        {
          panels,
          assemble: (input) => assemblePanel(input),
          instanceKeyOf,
          fillDocument: showDocument,
          ...(options.createLink === undefined ? {} : { createLink: options.createLink }),
          log,
        },
        panel,
        target,
      );
    },

    closePage(pageId: PageId): void {
      const byInstance = panels.get(pageId);

      if (byInstance === undefined) return;

      for (const live of [...byInstance.values()]) {
        byInstance.delete(live.instanceKey ?? SINGLE_INSTANCE);
        live.release();
        live.panel.dispose();
        log("PANEL_CLOSED", { page: pageId });
      }

      panels.delete(pageId);
    },

    async close(): Promise<void> {
      if (panels.size === 0) return;

      // A snapshot: disposing a panel runs the listeners installed above, and a
      // loop over a map those listeners mutate skips entries.
      const open = [...panels.values()].flatMap((byInstance) => [...byInstance.values()]);

      for (const live of open) {
        // Cleared first, so the panel's own listener finds no entry and cannot
        // free the frame path a second time.
        const byInstance = panels.get(live.pageId);

        byInstance?.delete(live.instanceKey ?? SINGLE_INSTANCE);

        if (byInstance !== undefined && byInstance.size === 0) panels.delete(live.pageId);

        // Released before the disposal for the same reason as above: the
        // subscriptions go first so nothing is posted into a panel that is about
        // to be disposed, and the disposal itself is what tears the document
        // down.
        live.release();
        live.panel.dispose();

        log("PANEL_CLOSED", { page: live.pageId });
      }
    },
  };
}

/**
 * Read the bundled template from the installed extension.
 *
 * @param absolutePath the template's path
 * @returns its contents
 */
function defaultReadTemplate(absolutePath: string): string {
  return readFileSync(absolutePath, "utf8");
}
