/**
 * The panel assembly: every step after a `WebviewPanel` exists.
 *
 * A panel is created in exactly one place (`./panel.ts`, which is the only caller
 * of `createWebviewPanel`), but the document, the two directions to the core and
 * the subscriptions that keep them alive are assembled the same way whether the
 * panel was created by an `open` or handed back by the editor during a restore.
 * This module is that shared assembly, so the two paths cannot drift: a restored
 * panel installs the same replay point, the same document-message subscription
 * and the same visibility reporting as a fresh one.
 *
 * Why the link is installable later
 *   `open` builds its link immediately: the panel it created is showing a
 *   document that is already listening, and a frame posted before the link
 *   exists would reach it with no way back. A restore is the other order: the
 *   editor hands back the panel before the engine behind it has started, and the
 *   skeleton -- document, listeners, disposal hook -- must be in place first so
 *   the tab is honest about existing while the engine is still being waited for.
 *   {@link AssembledPanel.bind} is that later install; it is idempotent and does
 *   nothing on a panel that has already been released.
 *
 * Why a refill can replace the link
 *   A link is built from the params as well as the panel, so the conversation one
 *   document reads for and stamps on its answers is the one the params named when
 *   the link was built. A page this shell shows once per window is revealed and
 *   refilled rather than created again when a later open names it (`./panel.ts`),
 *   and a refill that names another conversation has to replace the directions
 *   with it: keeping them is a page drawing one conversation's agent and graph
 *   under another conversation's tab, with nothing on screen saying so. The
 *   replacement touches the directions only -- the document is already the one
 *   the refill filled -- which is why it is a rebuild of the link and not a
 *   second assembly.
 *
 * Why the assembly does not know about the panel map
 *   The map, the instance slot and the disposal bookkeeping belong to the host
 *   that owns the lifetime; a second copy here would be a second answer to "which
 *   tab is this". This module owns one panel's own resources and releases exactly
 *   them, in the one order that keeps a post from reaching a disposed document.
 */

import * as vscode from "vscode";

import { FRAME_PROTOCOL_VERSION } from "@haruyuki/protocol";
import type { PageId } from "@haruyuki/ui";

import { createFramePath, type FramePath } from "./frame-path.js";
import type {
  PanelRestoreIdentityMessage,
  PanelRestoreState,
} from "../shared/panel-restore-state.js";
import { COMMAND_OPEN_PAGE } from "../shared/channels.js";
import { isPageOpenRequest } from "../shared/page-messages.js";
import { APP_VERSION, BRIDGE_VERSION } from "../shared/version.js";

/** Diagnostic sink: codes and counters, never a document or a payload. */
export type PanelLog = (code: string, detail?: Record<string, unknown>) => void;

/**
 * The two directions between one panel and the core.
 *
 * This module creates the panel and its document; it does not create the core or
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
 * The params members a link can derive the conversation it answers for.
 *
 * A factory is handed the params as well as the panel, and the shipped one reads
 * them only through the target rule in `./page-target.js`: which conversation the
 * page is about, which agent owns it, and the tier the opener asked for. A refill
 * that leaves all three as they were leaves the pair the link answers for as it
 * was; every other member belongs to the document, which the refill replaces.
 */
const LINK_TARGET_MEMBERS = ["agentId", "conversationId", "permissionMode"] as const;

/**
 * Whether two params records name the same conversation to a link.
 *
 * Compared as written rather than as a resolved target: the assembly cannot see
 * the window's served pair, so a record naming only one half is not the assembly's
 * to complete. The comparison errs towards rebuilding, which is the safe side.
 *
 * @param a the params the current link was built from
 * @param b the params the document has just been filled with
 * @returns whether the pair a link derives from them is unchanged
 */
function sameLinkTarget(
  a: Readonly<Record<string, unknown>>,
  b: Readonly<Record<string, unknown>>,
): boolean {
  return LINK_TARGET_MEMBERS.every((member) => a[member] === b[member]);
}

/**
 * The one message this host posts about a panel's own state.
 *
 * Declared structurally, like the `boot` message in `./frame-path.ts`: the
 * document's reader is the authority on the shape, and importing it here would
 * put the renderer into the extension's bundle. The two flags are the page
 * contract's `active` and `visible`, nothing else, because a document that
 * received more would be receiving a layout it cannot use.
 */
interface PanelVisibilityMessage {
  readonly kind: "page.visibility";
  readonly active: boolean;
  readonly visible: boolean;
}

/** What one assembly needs from the host that owns the panel. */
export interface PanelAssemblyInput {
  /** The panel this assembly fills and subscribes to. */
  readonly panel: vscode.WebviewPanel;
  /** The page the document must draw. */
  readonly pageId: PageId;
  /** The params the document is filled with on its first paint. */
  readonly params: Readonly<Record<string, unknown>>;
  /**
   * The instance key this panel's link is filed under.
   *
   * Passed to the link factory so a composition root can keep one link per panel
   * instead of one per page instance; `null` is a page with no instance key.
   */
  readonly instanceKey: string | null;
  /** The engine home this panel belongs to, when it names one. */
  readonly home: string | null;
  /** The page's own instance identity, without the selected-tab suffix. */
  readonly targetKey: string | null;
  /** Diagnostic sink for the lifecycle this module owns. */
  readonly log: PanelLog;
  /**
   * Fill this panel's document with a page and its params.
   *
   * Injected because assembling the HTML needs the panel's own origin, the
   * extension's directory layout and the bundled template -- all of which belong
   * to the module that owns the creation site.
   */
  readonly fillDocument: (
    panel: vscode.WebviewPanel,
    pageId: PageId,
    params: Readonly<Record<string, unknown>>,
  ) => void;
  /**
   * Build the two directions for this panel, when this build has a core behind
   * it. Omitted means the panel renders its document with nothing on the other
   * end; a restore may also defer it with {@link AssembledPanel.bind}.
   */
  readonly createLink?: PanelLinkFactory;
  /**
   * Whether the link must wait for {@link AssembledPanel.bind}.
   *
   * An open builds its link here and now, because the panel it created is
   * already showing a document that is listening. A restore is handed a panel
   * before its engine has started, so it installs the skeleton first and builds
   * the directions only once there is an engine to build them for.
   */
  readonly deferLink?: boolean;
}

/** One assembled panel and everything it owns. */
export interface AssembledPanel {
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
   * {@link AssembledPanel.applyParams}); this field follows that replacement.
   */
  readonly params: Readonly<Record<string, unknown>>;
  readonly framePath: FramePath;
  /** The directions built so far, or `null` before {@link AssembledPanel.bind}. */
  readonly link: PanelLink | null;
  /**
   * Tell this document the versions it is speaking.
   *
   * Separate from {@link AssembledPanel.bind} because a restored panel announces
   * only once its engine is behind it: a `boot` with no listener on the other end
   * would be a `ready` nobody hears.
   */
  activate(): void;
  /**
   * Build and install the two directions now.
   *
   * Idempotent, and a no-op after {@link AssembledPanel.release}: a restore that
   * is cancelled while its engine was starting must not resurrect a disposed
   * panel's subscriptions.
   */
  bind(): void;
  /**
   * Fill this document again with new params; see the input's `params`.
   */
  applyParams(params: Readonly<Record<string, unknown>>): void;
  /**
   * Tell this document the identity the host confirmed.
   *
   * The message is posted now and again on every `ready`, because a document
   * that reloads never saw the first one and must not fall back to its own
   * guess about which home and binding it belongs to.
   *
   * @param state the identity the host verified for this panel
   */
  identify(state: PanelRestoreState): void;
  /**
   * Release the subscriptions one panel installed, in the order they depend on,
   * then the link. Idempotent.
   */
  release(): void;
}

/**
 * Assemble one existing panel: its document first, then the two directions, then
 * the replay point and the two subscriptions.
 *
 * The panel itself is already created by the caller, which is what makes this
 * usable from the restore path; nothing here reaches `createWebviewPanel`.
 *
 * @param input the panel, its page, its params and the host's two callbacks
 * @returns the assembled panel, ready for the host to file in its map
 */
export function assemblePanel(input: PanelAssemblyInput): AssembledPanel {
  const { panel, pageId, log } = input;
  const paramsCell = { current: input.params };
  let link: PanelLink | null = null;
  let inbound: { dispose(): void } | null = null;
  let viewState: { dispose(): void } | null = null;
  let released = false;

  /**
   * The identity this panel was told, when the host has confirmed one.
   *
   * Kept so the document can be told again after a reload: the `ready` that
   * follows every `boot` is the moment a document is certainly listening, and a
   * document that never received the identity would start from its own guess
   * about the home and binding it belongs to.
   */
  let identity: PanelRestoreIdentityMessage | null = null;

  /** Whether one raw message is the document announcing itself. */
  function isReady(raw: unknown): boolean {
    return (
      typeof raw === "object" &&
      raw !== null &&
      (raw as Record<string, unknown>)["kind"] === "ready"
    );
  }

  /** Post the identity this panel was told, when there is one. */
  function postIdentity(): void {
    if (identity === null) return;

    try {
      panel.webview.postMessage(identity);
    } catch {
      log("PANEL_RESTORE_IDENTITY_POST_FAILED", { page: pageId });
    }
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

  /** Tell one panel's document whether it is on screen and in front. */
  function postVisibility(): void {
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

  // The flags the page contract hands a page belong to this panel, and the
  // editor is the only side that can see them change. The last pair this
  // document was told is kept, so an event that did not move either flag -- an
  // active-tab change inside the group, a redundant notification -- does not
  // become a message.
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
    postVisibility();
  };

  // The document first: a message posted to a panel with no document has
  // nothing listening for it, and the announcement is a message.
  input.fillDocument(panel, pageId, paramsCell.current);

  /**
   * Install the two directions, once the caller's factory can build them.
   *
   * The one subscription the document's messages arrive through. Installed
   * before the announcement for the same reason the frame path is: the document
   * posts `ready` as soon as it sees `boot`, and a `ready` nobody subscribed to
   * is a panel that never becomes connected.
   */
  function bind(): void {
    if (released || link !== null) return;
    if (input.createLink === undefined) return;

    let built: PanelLink | null = null;

    try {
      // The params are how an explicit target reaches the link; dropping them
      // on a plain open is what left the conversation page with no feed.
      built = input.createLink(panel, pageId, input.instanceKey, paramsCell.current) ?? null;
    } catch (error) {
      // A link that cannot be built is the same state as a build that ships no
      // core: the panel still opens, and the log says what is missing. Throwing
      // here would leave a created panel with no document and no handle.
      log("PANEL_LINK_FAILED", {
        page: pageId,
        reason: error instanceof Error ? error.name : "unknown",
      });
    }

    if (built === null) return;

    link = built;

    try {
      inbound = panel.webview.onDidReceiveMessage((raw: unknown) => {
        // A document that announces itself is also a document that may have
        // reloaded since it was told which panel it belongs to, so the
        // confirmed identity is sent again here rather than only at creation.
        if (isReady(raw)) postIdentity();

        // A request for another page is this host's, not the link's: it is
        // answered by the editor creating a tab, and the link speaks to the
        // engine. The message is consumed here so a page request never reaches
        // the command path, which would have to refuse a family it does not own.
        if (requestOpenPage(raw)) return;

        link?.receive(raw);
      });

      // A link that was built after the identity was decided still starts with
      // a document that must be told what it is.
      postIdentity();
    } catch (error) {
      log("PANEL_INBOUND_SUBSCRIBE_FAILED", {
        page: pageId,
        reason: error instanceof Error ? error.name : "unknown",
      });
    }
  }

  if (input.createLink !== undefined && input.deferLink !== true) bind();

  /**
   * Replace the directions with ones built from the params the document now has.
   *
   * The old subscription goes first, so a message that arrives during the teardown
   * has nowhere to go and cannot reach a link that has already let go; then the
   * old link, which clears the posters and channel subscriptions it installed. Both
   * are cleared before {@link bind} builds the new pair, which is the state a panel
   * that has never had one is in -- the one state the build is written for.
   */
  function rebind(): void {
    inbound?.dispose();
    link?.dispose();
    inbound = null;
    link = null;

    bind();
  }

  // Then the replay point, immediately: it must exist before the first frame
  // can arrive, and its initial announcement is what tells the document which
  // protocol versions it is speaking.
  const framePath = createFramePath(panel, {
    appVersion: APP_VERSION,
    bridgeVersion: BRIDGE_VERSION,
    frameProtocolVersion: FRAME_PROTOCOL_VERSION,
    log,
  });

  // Subscribed before the caller files the panel, so a panel that is already
  // disposing installs nothing that outlives it.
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

  return {
    pageId,
    instanceKey: input.instanceKey,
    home: input.home,
    targetKey: input.targetKey,
    panel,
    get params() {
      return paramsCell.current;
    },
    framePath,
    get link() {
      return link;
    },
    identify(state: PanelRestoreState): void {
      if (released) return;

      identity = { kind: "panel.restoreIdentity", state };
      postIdentity();
    },
    activate(): void {
      if (released) return;

      framePath.announce();

      // The first snapshot after the versions: the document is a live listener
      // by the time it answers `ready`, and a page that rendered before learning
      // it was in a background tab would draw the wrong state once.
      tellVisibility();
    },
    bind,
    /**
     * Fill this document again with new params.
     *
     * The replacement document starts from scratch: it waits for `boot` before
     * it renders anything, and it assumes it is on screen until told the two
     * flags. Both are sent again because the document that received them is
     * gone with the old html.
     *
     * The directions are rebuilt when the refilled params name another
     * conversation, because the link is derived from those params too: kept as
     * they are, they would keep reading and stamping the conversation the panel
     * was opened for under a document showing a different one. A refill that
     * lands on the same conversation keeps the directions it has, since nothing
     * they answer for has moved.
     */
    applyParams(next: Readonly<Record<string, unknown>>): void {
      if (released) return;

      const previous = paramsCell.current;

      input.fillDocument(panel, pageId, next);
      paramsCell.current = next;
      told = null;

      if (link !== null && !sameLinkTarget(previous, next)) rebind();

      framePath.announce();
      tellVisibility();
    },
    release(): void {
      if (released) return;

      released = true;
      // The visibility subscription goes first: it is the one that would post
      // into a document that is about to be disposed. The replay point goes next
      // so no `boot` can be posted either; then the document's subscription, so a
      // message that arrives during the teardown cannot reach a link that has
      // already let go; the link goes last, because disposing it is what clears
      // the posters the next document will install.
      viewState?.dispose();
      framePath.dispose();
      inbound?.dispose();
      link?.dispose();
      viewState = null;
      inbound = null;
      link = null;
    },
  };
}
