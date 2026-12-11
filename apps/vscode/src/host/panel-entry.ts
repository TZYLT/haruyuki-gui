/**
 * The panel seam: the opener a build installs, and the four verbs that reach it.
 *
 * The panel implementation (its document, its CSP, its frame path, its command
 * path) installs itself here. It is a module-level cell rather than a parameter
 * because `activate` is called by the editor with an argument this shell does not
 * choose, and the panel module is loaded by the extension host, not by the entry.
 *
 * The verbs are the whole of what each command does, and they stay together so
 * the status-bar click, the tree item and the command palette all reach one
 * function rather than three copies of the same lines. Registration order is the
 * entry's business; this module only decides what a click means.
 */

import * as vscode from "vscode";

import type { PageId } from "@haruyuki/ui";

import { APP_VERSION } from "../shared/version.js";
import { currentShellLog, currentStatusBar } from "./extension-state.js";

/**
 * What the entry needs in order to open the panel.
 *
 * Deliberately one required method: an opener that also knew how to close would
 * be a lifetime owner, and the panel's lifetime -- the `WebviewPanel`, its frame
 * path, its command path -- belongs to the module that creates it. `close` is
 * optional for the same reason: a shell that has nothing to tear down at
 * deactivation has nothing to implement.
 */
export interface PanelOpener {
  /** Create the panel, or focus it when it is already there. Must be idempotent. */
  open(): void;
  /**
   * Create one named instance of a page, or focus it when it is already open.
   *
   * Separate from {@link open} because the two answer different requests. `open`
   * is "show me the panel", which every entry point in this shell means and which
   * therefore names no instance: it reveals whatever the page's default view is.
   * This one is "show me *that* view", and the params are what the panel host
   * reads its instance key out of -- so a caller that wants a second view of the
   * same conversation asks for one instead of hoping a bare open will produce it.
   *
   * Optional so a build with a simpler host still satisfies this seam; a caller
   * that finds it absent says so in the log rather than opening the wrong thing.
   *
   * @param pageId the page to show
   * @param params the instance to show, in the page's own vocabulary
   */
  openInstance?(
    pageId: PageId,
    params: Readonly<Record<string, unknown>>,
    column?: number,
    home?: string,
  ): void;
  activeConversation?(): Readonly<Record<string, unknown>> | undefined;
  /** Release the panel and everything it owns. Called once, from `deactivate`. */
  close?(): Promise<void>;
}

/** The installed opener, if a build has installed one. */
let panelOpener: PanelOpener | undefined;

/**
 * Install the panel opener.
 *
 * Passing `undefined` removes the current one, which is what a test does to
 * leave no seam behind between cases. Replacing an opener is allowed: a second
 * activation of the same window is not a case the editor produces.
 *
 * @param opener the panel implementation, or `undefined` to remove it
 */
export function setPanelOpener(opener: PanelOpener | undefined): void {
  panelOpener = opener;
}

/** @returns the installed opener, or `undefined` when this build has none */
export function currentPanelOpener(): PanelOpener | undefined {
  return panelOpener;
}

/** Take the installed opener out of the seam, clearing the cell. */
export function takePanelOpener(): PanelOpener | undefined {
  const taken = panelOpener;

  panelOpener = undefined;

  return taken;
}

/**
 * Open the panel.
 *
 * This is the whole of what the command does. It is a named export so the
 * status-bar click, the tree item and the command palette all reach one
 * function rather than three copies of the same three lines.
 */
export function openPanel(): void {
  const log = currentShellLog();

  // Logged before the seam: when the opener is missing this line is the only
  // thing that tells the user the click was received.
  log?.event("PANEL_OPEN_REQUESTED", { appVersion: APP_VERSION });

  if (panelOpener === undefined) {
    log?.write(
      "the panel is not wired in this build: no panel opener is installed, so the command did nothing",
    );

    return;
  }

  try {
    panelOpener.open();
  } catch (error) {
    // The one call that turns a thrown panel failure into a log line: the
    // summary drops the stack and the redaction still runs before the append.
    log?.failure("PANEL_OPEN_FAILED", error);

    currentStatusBar()?.set("failed");
  }
}

/**
 * Open the settings page through the installed panel opener.
 *
 * The opener's instance verb reaches the controller's `open("settings")`, so
 * this command starts nothing at activation and creates only the one page.
 */
export function openSettingsPanel(): void {
  const log = currentShellLog();

  log?.event("PANEL_SETTINGS_REQUESTED", { appVersion: APP_VERSION });

  if (panelOpener?.openInstance === undefined) {
    log?.write(
      "the settings panel is not wired in this build: no panel opener is installed, so the command did nothing",
    );

    return;
  }

  try {
    panelOpener.openInstance("settings", {});
  } catch (error) {
    log?.failure("PANEL_OPEN_FAILED", error);
    currentStatusBar()?.set("failed");
  }
}

/**
 * Open one named page through the installed panel opener.
 *
 * The one implementation the palette, the page picker, the sidebar row and a
 * page's own request share. The command has already checked that the id is one
 * this build offers; what is left is to say what the click meant and let the
 * seam decide whether that is a new tab or a reveal of the one already open.
 *
 * The params travel with the page because a request can name a place inside it
 * -- the usage section of the context page -- and the panel host reads them for
 * both of its decisions: which instance this is, and what the document is shown
 * with.
 *
 * A build with no instance-aware opener logs the refusal instead of falling back
 * to {@link openPanel}: the default page is the conversation, which would put a
 * different page behind the requested name.
 *
 * @param pageId the page to show
 * @param params the instance and the place inside it, as the page reads them
 */
export function openPanelPage(
  pageId: PageId,
  params: Readonly<Record<string, unknown>> = {},
): void {
  const log = currentShellLog();

  log?.event("PANEL_PAGE_REQUESTED", { page: pageId, appVersion: APP_VERSION });

  if (panelOpener?.openInstance === undefined) {
    log?.write(
      "the page is not wired in this build: no instance-aware panel opener is installed, so the command did nothing",
    );

    return;
  }

  try {
    panelOpener.openInstance(pageId, params);
  } catch (error) {
    log?.failure("PANEL_OPEN_FAILED", error);
    currentStatusBar()?.set("failed");
  }
}

/**
 * The page a second panel shows.
 *
 * The conversation, because that is the only page this shell can show twice: its
 * contracts name an instance key, and the split it declares is exactly "the same
 * conversation, a second view". Any other page is one tab by construction, so
 * asking for a second view of one would focus the tab that is already open.
 */
const BESIDE_PAGE_ID: PageId = "conversation";

/**
 * The split this shell asks for when it opens a second panel.
 *
 * The label is the conversation page's own vocabulary: `split` marks the second
 * view and `splitOf` gives it the stable name that keeps the instance key the
 * same across reopenings. `"right"` is what the desktop frame uses for "the pane
 * on the right", so a reader who learns the mark in one shell finds it in the
 * other. It is not a column index: the editor places the panel in the column
 * this side asks for, and the key is only an identity.
 */
const BESIDE_SPLIT = { split: true, splitOf: "right" } as const;

/**
 * The instance a second panel asks for.
 *
 * The conversation's own id is deliberately NOT named here. Two panels of the
 * same conversation must share it, and the pair the shell resolved is the only
 * answer to "which conversation" this process has -- but reaching into the feed
 * from the entry would make it a second reader of the resolution rule. A view
 * that names no conversation follows the window's, which is the same
 * conversation the first panel shows, so {@link BESIDE_SPLIT} is the whole
 * difference and the two panels agree on everything else.
 *
 * @param pageId the page being opened beside
 * @returns the params for that page's second view
 */
function besideParams(pageId: PageId): Readonly<Record<string, unknown>> {
  return pageId === BESIDE_PAGE_ID ? { ...BESIDE_SPLIT } : {};
}

/**
 * Open a second panel of the conversation, in a column of its own.
 *
 * The editor's own split command creates the column: `createWebviewPanel` is
 * always called with `ViewColumn.Active`, and a panel host that guessed a column
 * number would be wrong as soon as the user rearranged theirs. Splitting the
 * active group first makes the newly created panel land beside the first one
 * instead of on top of it, which is the whole point of the command.
 *
 * The split command is awaited before the panel is asked for, because the order
 * is the feature: opening first and splitting afterwards would create the panel
 * in the old group and then move the reader's focus away from it.
 */
export async function openPanelBeside(): Promise<void> {
  const log = currentShellLog();

  log?.event("PANEL_BESIDE_REQUESTED", { appVersion: APP_VERSION });

  if (panelOpener?.openInstance === undefined) {
    log?.write(
      "the panel cannot open beside itself in this build: no instance-aware panel opener is installed, so the command did nothing",
    );

    return;
  }

  try {
    const selected = panelOpener.activeConversation?.();

    if (selected === undefined) {
      await vscode.commands.executeCommand("workbench.action.splitEditorRight");
      panelOpener.openInstance(BESIDE_PAGE_ID, besideParams(BESIDE_PAGE_ID));
    } else {
      await vscode.commands.executeCommand("workbench.action.newGroupRight");
      panelOpener.openInstance(
        BESIDE_PAGE_ID,
        { ...selected, ...BESIDE_SPLIT },
        vscode.window.tabGroups.activeTabGroup.viewColumn,
      );
    }
  } catch (error) {
    log?.failure("PANEL_BESIDE_FAILED", error);
  }
}
