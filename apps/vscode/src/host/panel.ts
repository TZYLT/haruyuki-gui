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

import { createFramePath, type FramePath } from "./frame-path.js";
import { createWebviewHtml } from "./html.js";
import { COMMAND_OPEN_PAGE } from "../shared/channels.js";
import { isPageOpenRequest } from "../shared/page-messages.js";
import { APP_VERSION, BRIDGE_VERSION } from "../shared/version.js";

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

/** Diagnostic sink: codes and counters, never a document or a payload. */
export type PanelLog = (code: string, detail?: Record<string, unknown>) => void;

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
  /** The selected conversation in the front panel, when there is one. */
  activeConversation?(): Readonly<Record<string, unknown>> | undefined;
  /**
   * Dispose every open panel of one page, leaving the other pages alone.
   *
   * Used before a home trial starts: a conversation tab from the old home must
   * not receive the candidate child's frames.
   */
  closePage?(pageId: PageId): void;
  /** Dispose every panel and everything they own. Idempotent. */
  close(): Promise<void>;
}

/**
 * The two directions between one panel and the core.
 *
 * This host creates the panel and its document; it does not create the core or
 * the paths to it. The composition root builds those and hands one link back for
 * the panel it just created, so the module that owns the pipe is also the module
 * that knows a panel exists to speak through it.
 */
export interface PanelLink {
  /** Take one raw message from the document. Never throws. */
  receive(raw: unknown): void;
  /** Release both directions. Idempotent. */
  dispose(): void;
}

/**
 * Build the two directions for one panel.
 *
 * The page id and its instance key are passed rather than captured because one
 * factory serves every panel: a caller that kept its own id would have to be
 * rebuilt per page, and there would then be as many factories as pages. The key
 * is what lets a composition root keep one link per *panel* rather than one per
 * page -- two tabs of one page are two documents, and a single link between them
 * would let the second tab's link silence the first.
 */
export type PanelLinkFactory = (
  panel: vscode.WebviewPanel,
  pageId: PageId,
  instanceKey: string | null,
  params?: Readonly<Record<string, unknown>>,
) => PanelLink;

/**
 * The one message this host posts about a panel's own state.
 *
 * Declared structurally, like the `boot` message in `./frame-path.ts`: the
 * document's reader (`../webview/page-host.ts`) is the authority on the shape,
 * and importing it here would put the renderer into the extension's bundle. The
 * two flags are the page contract's `active` and `visible`, nothing else, because
 * a document that received more would be receiving a layout it cannot use.
 */
interface PanelVisibilityMessage {
  readonly kind: "page.visibility";
  readonly active: boolean;
  readonly visible: boolean;
}

/**
 * One open panel and everything it owns.
 *
 * The page id and the instance key travel with the panel because every teardown
 * needs both back: the disposal listener and `close` both have to remove exactly
 * the entry they released, and a panel cannot tell you which instance it is.
 */
type Live = {
  readonly pageId: PageId;
  /** The instance this panel holds, or `null` for the page's only one. */
  readonly instanceKey: string | null;
  /** The engine home this panel was opened against, when it names one. */
  readonly home: string | null;
  /** The page's own instance identity, without the selected-tab suffix. */
  readonly targetKey: string | null;
  readonly panel: vscode.WebviewPanel;
  /**
   * The params the document currently carries.
   *
   * A reveal may name new ones, and the document reads them once, on mount, so
   * delivering a later open's params means filling the document again (see
   * {@link Live.applyParams}); this field follows that replacement.
   */
  readonly params: Readonly<Record<string, unknown>>;
  readonly framePath: FramePath;
  readonly link: PanelLink | null;
  readonly inbound: { dispose(): void } | null;
  /** The subscription that reports this panel's visibility into its document. */
  readonly viewState: { dispose(): void } | null;
  /**
   * Fill this panel's document again with new params.
   *
   * Revealing an open tab is the whole of a second open of one instance, and the
   * document it reveals was filled with the params of the first one. A request
   * that names a place inside the page -- the usage section of the context page
   * -- would otherwise only bring the tab forward and leave the reader where the
   * earlier open put them.
   *
   * @param params the params the document is filled with
   */
  readonly applyParams: (params: Readonly<Record<string, unknown>>) => void;
};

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
 * Release the subscriptions one panel installed, in the order they depend on.
 *
 * The visibility subscription goes first: it is the one that would post into a
 * document that is about to be disposed. The replay point goes next so no `boot`
 * can be posted either; then the document's subscription, so a message that
 * arrives during the teardown cannot reach a link that has already let go; the
 * link goes last, because disposing it is what clears the posters the next
 * document will install. Both teardown paths share this function so the order
 * cannot drift between the two places that release a panel.
 *
 * @param live the panel being released
 */
function releasePanel(live: Live): void {
  live.viewState?.dispose();
  live.framePath.dispose();
  live.inbound?.dispose();
  live.link?.dispose();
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
  const panels = new Map<PageId, Map<string, Live>>();
  let nextSelected = 0;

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
   * Tell one panel's document whether it is on screen and in front.
   *
   * The two flags a page receives are properties of the panel, and the document
   * cannot read them: inside a webview `document.visibilityState` stays
   * `"visible"` even while the tab is hidden. The host therefore posts them
   * whenever the editor reports a change, and once at creation, because a panel
   * can be created in a column that is not the front one.
   *
   * @param panel the panel whose document is being told
   * @param pageId the page it shows, for the diagnostic
   */
  function postVisibility(panel: vscode.WebviewPanel, pageId: PageId): void {
    const message: PanelVisibilityMessage = {
      kind: "page.visibility",
      active: panel.active,
      visible: panel.visible,
    };

    try {
      // Not awaited: the answer only says whether the message reached a document,
      // and a hidden panel's document is still the one that has to hear it.
      panel.webview.postMessage(message);
    } catch {
      // A disposed panel refuses the message; there is nothing to retry.
      log("PANEL_VISIBILITY_POST_FAILED", { page: pageId });
    }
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

  /**
   * Run the page command for one request a document posted.
   *
   * A document cannot create an editor tab, so "open this page" is a request the
   * extension side answers -- and it answers it with the command the palette and
   * the sidebar row already use, rather than with a second opener that would
   * have its own idea of which pages exist. The command is where an id this
   * build cannot draw is refused and logged, so this hands over the message as
   * it arrived instead of pre-judging it.
   *
   * @param raw one message from the document
   * @returns whether the message was this request, and is therefore answered
   */
  function requestOpenPage(raw: unknown): boolean {
    if (!isPageOpenRequest(raw)) return false;

    /**
     * Report a request that could not even be handed to the command.
     *
     * The command's own refusals are logged where they happen; this is the one
     * failure with no other witness, because nothing was opened.
     *
     * @param error what the command registry answered with
     */
    const failed = (error: unknown): void => {
      log("PANEL_OPEN_PAGE_FAILED", {
        reason: error instanceof Error ? error.name : "unknown",
      });
    };

    try {
      void Promise.resolve(vscode.commands.executeCommand(COMMAND_OPEN_PAGE, raw)).catch(failed);
    } catch (error) {
      // A registry that throws rather than rejecting still must not take the
      // document's message handler down with it: every later message would be
      // lost with it.
      failed(error);
    }

    return true;
  }

  return {
    activeConversation() {
      const active = [...(panels.get(DEFAULT_PAGE_ID)?.values() ?? [])].find(
        (live) => live.panel.active,
      );
      return active?.params["conversationId"] === undefined ? undefined : active.params;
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
      const existing = selection
        ? [...(byPage?.values() ?? [])].find(
            (live) =>
              live.home === homeKey &&
              live.targetKey === targetKey &&
              (column === undefined || live.panel.viewColumn === column) &&
              live.params["agentId"] === params["agentId"] &&
              live.params["conversationId"] === params["conversationId"],
          )
        : byPage?.get(slot);

      if (existing !== undefined) {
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
        if (!sameParams(existing.params, params)) {
          existing.applyParams(params);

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

      // The document first: a message posted to a panel with no document has
      // nothing listening for it, and the announcement below is a message.
      showDocument(panel, pageId, params);

      // Then the two directions, before anything can be posted: a frame that
      // arrives while no outbox exists is a frame the document cannot receive,
      // and the panel would look connected while rendering nothing.
      let link: PanelLink | null = null;

      try {
        // The params are how an explicit target reaches the link; dropping them
        // on a plain open is what left the conversation page with no feed.
        link = options.createLink?.(panel, pageId, instanceKey, params) ?? null;
      } catch (error) {
        // A link that cannot be built is the same state as a build that ships no
        // core: the panel still opens, and the log says what is missing. Throwing
        // here would leave a created panel with no document and no handle.
        log("PANEL_LINK_FAILED", {
          page: pageId,
          reason: error instanceof Error ? error.name : "unknown",
        });
      }

      // Then the replay point, immediately: it must exist before the first frame
      // can arrive, and its initial announcement is what tells the document which
      // protocol versions it is speaking. Constructed before the entry is written
      // so a failure here leaves no half-built handle behind.
      const framePath = createFramePath(panel, {
        appVersion: APP_VERSION,
        bridgeVersion: BRIDGE_VERSION,
        frameProtocolVersion: FRAME_PROTOCOL_VERSION,
        log,
      });

      // The one subscription the document's messages arrive through. Installed
      // before the announcement for the same reason the frame path is: the
      // document posts `ready` as soon as it sees `boot`, and a `ready` nobody
      // subscribed to is a panel that never becomes connected.
      let inbound: { dispose(): void } | null = null;

      if (link !== null) {
        try {
          inbound = panel.webview.onDidReceiveMessage((raw: unknown) => {
            // A request for another page is this host's, not the link's: it is
            // answered by the editor creating a tab, and the link speaks to the
            // engine. The message is consumed here so a page request never
            // reaches the command path, which would have to refuse a family it
            // does not own.
            if (requestOpenPage(raw)) return;

            link.receive(raw);
          });
        } catch (error) {
          log("PANEL_INBOUND_SUBSCRIBE_FAILED", {
            page: pageId,
            reason: error instanceof Error ? error.name : "unknown",
          });
        }
      }

      // The flags the page contract hands a page belong to this panel, and the
      // editor is the only side that can see them change. The last pair this
      // document was told is kept, so an event that did not move either flag --
      // an active-tab change inside the group, a redundant notification -- does
      // not become a message.
      let told: { readonly active: boolean; readonly visible: boolean } | null = null;

      /**
       * Tell this document the flags it now has.
       *
       * Read from the panel at call time rather than from the event: the panel is
       * the state, and the event's payload carries only the visibility edge.
       */
      const tellVisibility = (): void => {
        const next = { active: panel.active, visible: panel.visible };

        if (told !== null && told.active === next.active && told.visible === next.visible) return;

        told = next;
        postVisibility(panel, pageId);
      };

      /**
       * Fill this document again with new params; see {@link Live.applyParams}.
       *
       * The replacement document starts from scratch: it waits for `boot` before
       * it renders anything, and it assumes it is on screen until told the two
       * flags. Both are sent again because the document that received them is
       * gone with the old html.
       */
      const paramsCell = { current: params };

      const applyParams = (next: Readonly<Record<string, unknown>>): void => {
        showDocument(panel, pageId, next);
        paramsCell.current = next;
        told = null;
        framePath.announce();
        tellVisibility();
      };

      // Subscribed before the entry is written, so a panel that is already
      // disposing installs nothing that outlives it.
      let viewState: { dispose(): void } | null = null;

      try {
        viewState = panel.onDidChangeViewState(() => {
          tellVisibility();
        });
      } catch (error) {
        // A panel with no view-state event still opens; its page then keeps the
        // two flags it started with, which is the state before the first change.
        log("PANEL_VIEW_STATE_SUBSCRIBE_FAILED", {
          page: pageId,
          reason: error instanceof Error ? error.name : "unknown",
        });
      }

      const byInstance = panels.get(pageId) ?? new Map<string, Live>();

      byInstance.set(slot, {
        pageId,
        instanceKey,
        home: homeKey,
        targetKey,
        panel,
        // A getter, because a reveal may fill this document again with a new
        // record; see `applyParams` above.
        get params() {
          return paramsCell.current;
        },
        framePath,
        link,
        inbound,
        viewState,
        applyParams,
      });
      panels.set(pageId, byInstance);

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

        releasePanel(current);

        log("PANEL_DISPOSED", { page: pageId });
      });

      framePath.announce();

      // The first snapshot after the versions: the document is a live listener by
      // the time it answers `ready`, and a page that rendered before learning it
      // was in a background tab would draw the wrong state once.
      tellVisibility();

      log("PANEL_OPENED", { page: pageId });
    },

    closePage(pageId: PageId): void {
      const byInstance = panels.get(pageId);

      if (byInstance === undefined) return;

      for (const live of [...byInstance.values()]) {
        byInstance.delete(live.instanceKey ?? SINGLE_INSTANCE);
        releasePanel(live);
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
        releasePanel(live);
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
