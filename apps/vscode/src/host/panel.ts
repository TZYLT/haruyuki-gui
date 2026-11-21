/**
 * The panel host: the one place this shell creates `WebviewPanel`s.
 *
 * Opening a panel is four decisions that only make sense together, and this
 * module is the only place that can make them:
 *
 * 1. **One panel per page.** A page is what a tab is, so the page id is the key
 *    every decision is made by: the command, the tree item and the status bar
 *    all name a page, and the panel for that page is revealed when it already
 *    exists. Two panels for one page would be two documents of one page -- two
 *    drafts of the same reply, two scroll positions, two answers to the same
 *    question -- and no way for the user to say which one the core is talking
 *    to. A closed panel drops its entry, so the next open for that page builds a
 *    genuinely fresh document rather than revealing a disposed one.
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
 *
 * The handle is a map keyed by page id rather than a single slot, because every
 * later question is asked in the page's vocabulary -- "is this page open",
 * "reveal that page", "the user closed this page" -- and a positional handle
 * would have to be translated back into a page at each of those points.
 *
 * The titles are a map instead of a constant for the same reason: two panels side
 * by side under one title are two identically named tabs, and picking the right
 * one is guesswork. Every page is called the same string today; keeping the
 * source a map means naming them later is data rather than a second code path.
 *
 * The resource roots are deliberately two directories and not the workspace:
 * this panel ships its own bundle (`dist/webview`) and its own icon (`media`),
 * and nothing it renders is read from the user's files. A root it does not need
 * is a file it could be tricked into loading.
 *
 * Everything except the panels themselves is injected -- the extension root, the
 * editor's language, the diagnostic sink, the title map and the template reader
 * -- so the lifetime rules above are exercised against a recording double rather
 * than a running editor.
 */

import { readFileSync } from "node:fs";

import * as vscode from "vscode";

import { FRAME_PROTOCOL_VERSION } from "@haruyuki/protocol";
import type { PageId } from "@haruyuki/ui";

import { createFramePath, type FramePath } from "./frame-path.js";
import { createWebviewHtml } from "./html.js";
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
   * Create the page's panel, or reveal it when that page already has one.
   *
   * No argument means {@link DEFAULT_PAGE_ID}, which is what every caller in this
   * shell means: they are entry points to the conversation, not to a particular
   * editor tab.
   *
   * @param pageId the page the panel should show
   */
  open(pageId?: PageId): void;
  /** Dispose every page's panel and everything they own. Idempotent. */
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

/** @param panel the panel just created @returns its link, or `null` for a panel-only build */
/**
 * Build the two directions for one page's panel.
 *
 * The page id is passed rather than captured because one factory serves every
 * page: a caller that kept its own id would have to be rebuilt per page, and
 * there would then be as many factories as pages.
 */
export type PanelLinkFactory = (panel: vscode.WebviewPanel, pageId: PageId) => PanelLink;

/**
 * One open panel and everything it owns.
 *
 * The page id travels with the panel because every teardown needs the key back:
 * the disposal listener and `close` both have to remove exactly the entry they
 * released, and a panel cannot tell you which page it is.
 */
type Live = {
  readonly pageId: PageId;
  readonly panel: vscode.WebviewPanel;
  readonly framePath: FramePath;
  readonly link: PanelLink | null;
  readonly inbound: { dispose(): void } | null;
};

/**
 * Release the subscriptions one panel installed, in the order they depend on.
 *
 * The replay point goes first so no `boot` can be posted into a panel that is
 * about to be disposed; the document's subscription goes next, so a message that
 * arrives during the teardown cannot reach a link that has already let go; the
 * link goes last, because disposing it is what clears the posters the next
 * document will install. Both teardown paths share this function so the order
 * cannot drift between the two places that release a panel.
 *
 * @param live the panel being released
 */
function releasePanel(live: Live): void {
  live.framePath.dispose();
  live.inbound?.dispose();
  live.link?.dispose();
}

/**
 * Build the panel host.
 *
 * The handle owns a map of panels and no module-level state, so two hosts in one
 * process cannot reach each other's documents. Nothing is created here and
 * nothing is read: a host that is never opened costs one closure and nothing
 * else.
 *
 * @param options the extension root, the language, the titles and the sink
 * @returns the opener the extension entry installs
 */
export function createPanelHost(options: PanelHostOptions): PanelHost {
  const log = options.log ?? ((): void => undefined);
  const readTemplate = options.readTemplate ?? defaultReadTemplate;

  /** The open panels, one per page: exactly those whose `onDidDispose` has not fired. */
  const panels = new Map<PageId, Live>();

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
   * Fill one panel's document.
   *
   * @param panel the panel to fill
   */
  function showDocument(panel: vscode.WebviewPanel): void {
    const { webview } = resolveRoots();

    panel.webview.html = createWebviewHtml({
      template: loadTemplate(),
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
    open(pageId: PageId = DEFAULT_PAGE_ID): void {
      const existing = panels.get(pageId);

      if (existing !== undefined) {
        // Revealing is the whole of a second open of one page: the document, its
        // frame path and its pending commands are the ones already running. A
        // second document would be a second answer to the same question, with
        // nothing on screen to say which one the core is talking to.
        existing.panel.reveal();

        log("PANEL_REVEALED", { page: pageId });

        return;
      }

      const panel = vscode.window.createWebviewPanel(
        PANEL_VIEW_TYPE,
        titleFor(pageId),
        vscode.ViewColumn.Active,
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
      showDocument(panel);

      // Then the two directions, before anything can be posted: a frame that
      // arrives while no outbox exists is a frame the document cannot receive,
      // and the panel would look connected while rendering nothing.
      let link: PanelLink | null = null;

      try {
        link = options.createLink?.(panel, pageId) ?? null;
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
            link.receive(raw);
          });
        } catch (error) {
          log("PANEL_INBOUND_SUBSCRIBE_FAILED", {
            page: pageId,
            reason: error instanceof Error ? error.name : "unknown",
          });
        }
      }

      panels.set(pageId, { pageId, panel, framePath, link, inbound });

      framePath.announce();

      // One subscription, and it removes this page's entry rather than only the
      // frame path: the next open of this page must build a new document, not
      // reveal this one. The entry is looked up by page id and then compared to
      // this panel, so a listener left over from a replaced panel frees nothing
      // on behalf of the one now holding that page.
      panel.onDidDispose(() => {
        const current = panels.get(pageId);

        if (current?.panel !== panel) return;

        panels.delete(pageId);
        releasePanel(current);

        log("PANEL_DISPOSED", { page: pageId });
      });

      log("PANEL_OPENED", { page: pageId });
    },

    async close(): Promise<void> {
      if (panels.size === 0) return;

      // A snapshot: disposing a panel runs the listeners installed above, and a
      // loop over a map those listeners mutate skips entries.
      const open = [...panels.values()];

      for (const live of open) {
        // Cleared first, so the panel's own listener finds no entry and cannot
        // free the frame path a second time.
        panels.delete(live.pageId);

        // Released before the disposal for the same reason as above: the frame
        // path goes first so no replay can be posted into a panel that is about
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
