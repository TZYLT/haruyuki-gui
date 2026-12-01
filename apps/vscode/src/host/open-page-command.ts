/**
 * The page picker behind `haruyuki.openPage`, and the way one page is opened.
 *
 * Why one command for the palette, the sidebar and a page's own request
 *   The palette asks "which page?" and has no row to click; a sidebar row already
 *   names its page; a document asks for one through a message. All three end in
 *   the same place, so they are one command with one optional argument: no
 *   argument draws the picker, a page id -- or a request carrying params -- opens
 *   that page. Two commands would be two spellings of the same action, and the
 *   one the sidebar used could be renamed without the picker noticing.
 *
 * Why the rows come from the shared declarations
 *   The pages this shell can draw are decided once, in `../shared/panel-pages.js`,
 *   because the extension host may not import the React registry. A picker built
 *   from its own list here would offer pages the registry does not register --
 *   exactly the entry that opens a tab drawing the unknown-page placeholder. The
 *   lookup itself is shared with the request reader for the same reason: one
 *   answer to "is this a page we offer", whichever door the id came through.
 *
 * Why the argument is validated instead of trusted
 *   A command is reachable from other extensions and from a keybinding, and a
 *   document's message is not trusted either, so the value arriving here is not
 *   necessarily one this shell wrote. An id outside the list is refused with one
 *   log line: the honest answer to "open this" is not a tab that cannot draw it.
 *
 * Why the params travel with the open
 *   A page is opened at a place inside itself -- the usage section, a named view
 *   -- and the params record is how the page contract says so. Dropping it here
 *   would open the page and land the reader at its first view, which is the one
 *   thing a command naming a section exists to avoid.
 */

import * as vscode from "vscode";

import { createTranslator, type PageId } from "@haruyuki/ui";

import { COMMAND_OPEN_PAGE } from "../shared/channels.js";
import { isPageParams, readOpenPageRequest } from "../shared/page-messages.js";
import {
  declarationOf,
  PANEL_PAGE_DECLARATIONS,
  type PanelPageDeclaration,
} from "../shared/panel-pages.js";
import type { ShellLog } from "./log.js";

/** One picker row, carrying the page it opens so the answer needs no lookup. */
type PagePickItem = vscode.QuickPickItem & { readonly pageId: PageId };

/** What the command needs from the shell that registers it. */
export interface OpenPageCommandOptions {
  /** `vscode.env.language`, exactly as the editor spells it. */
  readonly locale: string;
  /** Show one page, at the place its params name. The entry maps this to the panel opener. */
  readonly open: (pageId: PageId, params: Readonly<Record<string, unknown>>) => void;
  /** Diagnostic sink; a refusal is logged rather than thrown. */
  readonly log?: ShellLog;
}

/**
 * The page name to report for a refused argument.
 *
 * The id when the caller named one, and the type of what it named otherwise: a
 * log line that says `object` still tells a maintainer the argument was not a
 * page, while printing an untrusted object would put a payload in the log.
 *
 * @param requested whatever the command was invoked with
 * @returns the name to log
 */
function refusedNameOf(requested: unknown): string {
  if (typeof requested === "string") return requested;

  const pageId = (requested as { readonly pageId?: unknown } | null)?.pageId;

  return typeof pageId === "string" ? pageId : typeof requested;
}

/**
 * The log code one refused argument is reported under.
 *
 * A params record JSON cannot carry is a different mistake from an id outside the
 * list: the panel would have thrown while writing the document, and the reader
 * would see a caught serialization failure rather than a refusal naming the page.
 * Reporting it separately is what makes that log line diagnostic.
 *
 * @param requested whatever the command was invoked with
 * @returns the code to log
 */
function refusalCodeOf(requested: unknown): string {
  const params =
    typeof requested === "object" && requested !== null
      ? (requested as { readonly params?: unknown }).params
      : undefined;

  // Only a record that JSON cannot carry is the distinct case. An array, a
  // string or a number is simply not a params record, which the ordinary refusal
  // already describes.
  const isRecord = typeof params === "object" && params !== null && !Array.isArray(params);

  return isRecord && !isPageParams(params) ? "OPEN_PAGE_PARAMS_UNSERIALIZABLE" : "OPEN_PAGE_REFUSED";
}

/**
 * Register the page command.
 *
 * @param options the shell's locale, its opener and its log
 * @returns the command's disposable
 */
export function createOpenPageCommand(options: OpenPageCommandOptions): vscode.Disposable {
  const t = createTranslator(options.locale);

  /** @returns the page the user picked, or `undefined` when the picker was dismissed */
  async function pick(): Promise<PanelPageDeclaration | undefined> {
    const items: PagePickItem[] = PANEL_PAGE_DECLARATIONS.map((page) => ({
      label: t(page.titleKey),
      description: page.id,
      pageId: page.id,
    }));

    // The two sentences are the catalogue's, not new copy: the frame already
    // names this list in the tray's own vocabulary, and a second wording for one
    // list would be a second name for it.
    const picked = await vscode.window.showQuickPick(items, {
      title: t("page.frame.tray.label"),
      placeHolder: t("page.frame.empty.open"),
    });

    return picked === undefined ? undefined : declarationOf(picked.pageId);
  }

  return vscode.commands.registerCommand(COMMAND_OPEN_PAGE, async (requested?: unknown) => {
    // No argument is the palette's question, and its answer names no params: a
    // pick is "this page", not "this page at this place".
    if (requested === undefined) {
      const picked = await pick();

      if (picked === undefined) return;

      options.open(picked.id, {});

      return;
    }

    const request = readOpenPageRequest(requested);

    // An argument that names no offered page is a refusal, not a reason to fall
    // back to the picker: the caller asked for a page and silently offering a
    // different one would hide the mistake.
    if (request === null) {
      options.log?.event(refusalCodeOf(requested), { page: refusedNameOf(requested) });

      return;
    }

    options.open(request.pageId, request.params);
  });
}
