/**
 * The page picker behind `haruyuki.openPage`, and the way one page is opened.
 *
 * Why one command for the palette and the sidebar
 *   The palette asks "which page?" and has no row to click; a sidebar row already
 *   names its page. Both end in the same place, so they are one command with one
 *   optional argument: no argument draws the picker, a page id opens that page.
 *   Two commands would be two spellings of the same action, and the one the
 *   sidebar used could be renamed without the picker noticing.
 *
 * Why the rows come from the shared declarations
 *   The pages this shell can draw are decided once, in `../shared/panel-pages.js`,
 *   because the extension host may not import the React registry. A picker built
 *   from its own list here would offer pages the registry does not register --
 *   exactly the entry that opens a tab drawing the unknown-page placeholder.
 *
 * Why the argument is validated instead of trusted
 *   A command is reachable from other extensions and from a keybinding, so the
 *   value arriving here is not necessarily one this shell wrote. An id outside
 *   the list is refused with one log line: the honest answer to "open this" is
 *   not a tab that cannot draw it.
 */

import * as vscode from "vscode";

import { createTranslator, type PageId } from "@haruyuki/ui";

import { COMMAND_OPEN_PAGE } from "../shared/channels.js";
import { PANEL_PAGE_DECLARATIONS, type PanelPageDeclaration } from "../shared/panel-pages.js";
import type { ShellLog } from "./log.js";

/** One picker row, carrying the page it opens so the answer needs no lookup. */
type PagePickItem = vscode.QuickPickItem & { readonly pageId: PageId };

/** What the command needs from the shell that registers it. */
export interface OpenPageCommandOptions {
  /** `vscode.env.language`, exactly as the editor spells it. */
  readonly locale: string;
  /** Show one page. The entry maps this to the panel opener. */
  readonly open: (pageId: PageId) => void;
  /** Diagnostic sink; a refusal is logged rather than thrown. */
  readonly log?: ShellLog;
}

/**
 * Read one page id from an untrusted command argument.
 *
 * @param value whatever the command was invoked with
 * @returns the declaration it names, or `undefined` when it names no offered page
 */
function readDeclaration(value: unknown): PanelPageDeclaration | undefined {
  if (typeof value !== "string") return undefined;

  return PANEL_PAGE_DECLARATIONS.find((page) => page.id === value);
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

    return picked === undefined ? undefined : readDeclaration(picked.pageId);
  }

  return vscode.commands.registerCommand(COMMAND_OPEN_PAGE, async (requested?: unknown) => {
    const named = requested === undefined ? undefined : readDeclaration(requested);

    // An argument that names no offered page is a refusal, not a reason to fall
    // back to the picker: the caller asked for a page and silently offering a
    // different one would hide the mistake.
    if (requested !== undefined && named === undefined) {
      options.log?.event("OPEN_PAGE_REFUSED", {
        page: typeof requested === "string" ? requested : typeof requested,
      });

      return;
    }

    const page = named ?? (await pick());

    if (page === undefined) return;

    options.open(page.id);
  });
}
