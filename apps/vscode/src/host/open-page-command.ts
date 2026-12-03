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
 * Why the offered table can be injected
 *   The picker, the argument reader and the sidebar have to agree on which entries
 *   this shell offers, and the workspace shell offers one the shared panel
 *   declarations deliberately leave out: settings, which has a command of its own.
 *   It also keeps three entries it cannot draw yet, each carrying the reason it
 *   cannot. The command therefore takes the table it offers, while the default
 *   stays the shared declarations -- a build that knows nothing about the
 *   workspace keeps exactly the list and the refusals it had.
 *
 * Why an unavailable entry is refused instead of opened
 *   The entry exists so a reader can see why a feature is missing; opening it
 *   would show the unknown-page placeholder, or a demo page standing in for the
 *   real one. The refusal carries the entry's own reason object, which is also
 *   what the sidebar row and a later search offer read, so the sentence has one
 *   source instead of one copy per surface.
 *
 * Why the argument is validated instead of trusted
 *   A command is reachable from other extensions and from a keybinding, and a
 *   document's message is not trusted either, so the value arriving here is not
 *   necessarily one this shell wrote. An id outside the table is refused with one
 *   log line: the honest answer to "open this" is not a tab that cannot draw it.
 *
 * Why the params travel with the open
 *   A page is opened at a place inside itself -- the usage section, a named view
 *   -- and the params record is how the page contract says so. Dropping it here
 *   would open the page and land the reader at its first view, which is the one
 *   thing a command naming a section exists to avoid.
 */

import * as vscode from "vscode";

import { createTranslator, type MessageKey, type PageId } from "@haruyuki/ui";

import { COMMAND_OPEN_PAGE } from "../shared/channels.js";
import { isPageParams, PAGE_OPEN_KIND } from "../shared/page-messages.js";
import { PANEL_PAGE_DECLARATIONS } from "../shared/panel-pages.js";
import type { ShellLog } from "./log.js";

/**
 * Why one entry cannot be opened in this build.
 *
 * The two halves are deliberately separate. `code` is stable machine vocabulary
 * for the log and for a test; `reasonKey` names the one catalogue sentence a
 * surface draws. Neither is a sentence, so the module that shows the reason
 * decides how to say it and no second copy of the wording can drift.
 */
export interface UnavailableReason {
  /** Stable machine code, for the log and for tests. */
  readonly code: string;
  /** Catalogue key the one reason sentence is translated from. */
  readonly reasonKey: string;
}

/** One page this build can draw, and the row name it is offered under. */
export interface AvailablePageEntry {
  /** The page id, as the catalogue and the registry spell it. */
  readonly id: PageId;
  /** The catalogue key the picker row is translated from. */
  readonly titleKey: MessageKey;
  readonly available: true;
}

/**
 * One entry this build keeps but cannot draw.
 *
 * The id is a plain string rather than a catalogue id because the entry may name
 * something the frozen catalogue does not define yet; the reason is what makes
 * the entry honest rather than a dead row.
 */
export interface UnavailablePageEntry {
  /** The stable entry id. */
  readonly id: string;
  /** The catalogue key the row name is translated from. */
  readonly titleKey: string;
  readonly available: false;
  /** The one reason object every surface drawing this entry reads. */
  readonly reason: UnavailableReason;
}

/** One row the command may offer or refuse. */
export type OpenPageEntry = AvailablePageEntry | UnavailablePageEntry;

/** One picker row, carrying the page it opens so the answer needs no lookup. */
type PagePickItem = vscode.QuickPickItem & { readonly pageId: PageId };

/** One entry the picker may list. */
function isAvailable(entry: OpenPageEntry): entry is AvailablePageEntry {
  return entry.available;
}

/**
 * The entries a build that names none offers.
 *
 * The shared declarations are the unconditional registry entries, so this list is
 * the same one the panel itself registers. Every one of them is drawable, which
 * is why the default build never reaches the unavailable half of the reader.
 */
const DEFAULT_ENTRIES: readonly OpenPageEntry[] = PANEL_PAGE_DECLARATIONS.map((page) => ({
  id: page.id,
  titleKey: page.titleKey,
  available: true,
}));

/** What the command needs from the shell that registers it. */
export interface OpenPageCommandOptions {
  /** `vscode.env.language`, exactly as the editor spells it. */
  readonly locale: string;
  /** Show one page, at the place its params name. The entry maps this to the panel opener. */
  readonly open: (pageId: PageId, params: Readonly<Record<string, unknown>>) => void;
  /** The entries this shell offers; defaults to the shared page declarations. */
  readonly pages?: readonly OpenPageEntry[];
  /**
   * Called when an argument names an entry this build keeps but cannot draw.
   *
   * A caller that wants the reason in front of the reader passes a notifier; a
   * caller that only shows it in its own row can leave this out. The command
   * still logs the refusal either way.
   */
  readonly unavailable?: (pageId: string, reason: UnavailableReason) => void;
  /** Diagnostic sink; a refusal is logged rather than thrown. */
  readonly log?: ShellLog;
}

/** The outcome of reading one command argument. */
type ReadOutcome =
  /** An offered page at some params. */
  | {
      readonly kind: "open";
      readonly pageId: PageId;
      readonly params: Readonly<Record<string, unknown>>;
    }
  /** An entry this build keeps but cannot draw. */
  | { readonly kind: "unavailable"; readonly pageId: string; readonly reason: UnavailableReason }
  /** An argument that names nothing this build offers. */
  | {
      readonly kind: "refused";
      readonly code: "OPEN_PAGE_REFUSED" | "OPEN_PAGE_PARAMS_UNSERIALIZABLE";
      readonly page: string;
    };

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
 * Read one untrusted argument against the entries this build offers.
 *
 * The shape is the one a bare id and a document request already share, and it is
 * checked against the injected table rather than the shared declarations: that is
 * the whole offer, so a page the sidebar lists must not be refused here because
 * it is absent from a second list.
 *
 * @param raw whatever the command was invoked with
 * @param entries the entries this build offers
 * @returns the page to open, the reason it cannot be, or the refusal
 */
function readOfferedPage(raw: unknown, entries: readonly OpenPageEntry[]): ReadOutcome {
  const record: unknown = typeof raw === "string" ? { pageId: raw } : raw;

  if (typeof record !== "object" || record === null) {
    return { kind: "refused", code: "OPEN_PAGE_REFUSED", page: refusedNameOf(raw) };
  }

  const candidate = record as {
    readonly kind?: unknown;
    readonly pageId?: unknown;
    readonly params?: unknown;
  };

  // A bare id carries no kind; a message must carry this one, or it belongs to
  // another family and reading its `pageId` would be a second vocabulary.
  if (candidate.kind !== undefined && candidate.kind !== PAGE_OPEN_KIND) {
    return { kind: "refused", code: "OPEN_PAGE_REFUSED", page: refusedNameOf(raw) };
  }

  const entry = entries.find((page) => page.id === candidate.pageId);

  // An argument that names no offered entry is a refusal, not a reason to fall
  // back to the picker: the caller asked for a page and silently offering a
  // different one would hide the mistake.
  if (entry === undefined) {
    return { kind: "refused", code: "OPEN_PAGE_REFUSED", page: refusedNameOf(raw) };
  }

  if (!entry.available) {
    return { kind: "unavailable", pageId: entry.id, reason: entry.reason };
  }

  const params = candidate.params;

  // A params list is not a params record: reading it as one would hand the page a
  // shape its contract never promised. A record JSON cannot carry is a different
  // mistake from an id outside the table, because the panel would have thrown
  // while writing the document.
  if (params !== undefined) {
    if (typeof params !== "object" || params === null || Array.isArray(params)) {
      return { kind: "refused", code: "OPEN_PAGE_REFUSED", page: entry.id };
    }

    if (!isPageParams(params)) {
      return { kind: "refused", code: "OPEN_PAGE_PARAMS_UNSERIALIZABLE", page: entry.id };
    }
  }

  return { kind: "open", pageId: entry.id, params: params ?? {} };
}

/**
 * Build the handler behind the page command.
 *
 * Exposed as its own function so a caller that registers several commands can own
 * one registration table while still driving the exact path the palette reaches.
 * Registering the command twice would make the second registration win silently,
 * so the command factory below uses this and a workspace shell uses it directly.
 *
 * @param options the shell's locale, its opener, the entries it offers and its log
 * @returns the command handler
 */
export function createOpenPageHandler(
  options: OpenPageCommandOptions,
): (requested?: unknown) => Promise<void> {
  const t = createTranslator(options.locale);
  const entries = options.pages ?? DEFAULT_ENTRIES;

  /** @returns the entry the user picked, or `undefined` when the picker was dismissed */
  async function pick(): Promise<AvailablePageEntry | undefined> {
    const items: PagePickItem[] = entries
      .filter(isAvailable)
      .map((page) => ({ label: t(page.titleKey), description: page.id, pageId: page.id }));

    // The two sentences are the catalogue's, not new copy: the frame already
    // names this list in the tray's own vocabulary, and a second wording for one
    // list would be a second name for it.
    const picked = await vscode.window.showQuickPick(items, {
      title: t("page.frame.tray.label"),
      placeHolder: t("page.frame.empty.open"),
    });

    if (picked === undefined) return undefined;

    return entries.find((page): page is AvailablePageEntry => {
      return page.available && page.id === picked.pageId;
    });
  }

  return async (requested?: unknown): Promise<void> => {
    // No argument is the palette's question, and its answer names no params: a
    // pick is "this page", not "this page at this place".
    if (requested === undefined) {
      const picked = await pick();

      if (picked === undefined) return;

      options.open(picked.id, {});

      return;
    }

    const outcome = readOfferedPage(requested, entries);

    if (outcome.kind === "refused") {
      options.log?.event(outcome.code, { page: outcome.page });

      return;
    }

    if (outcome.kind === "unavailable") {
      options.log?.event("OPEN_PAGE_UNAVAILABLE", {
        page: outcome.pageId,
        reason: outcome.reason.code,
      });
      options.unavailable?.(outcome.pageId, outcome.reason);

      return;
    }

    options.open(outcome.pageId, outcome.params);
  };
}

/**
 * Register the page command.
 *
 * @param options the shell's locale, its opener, the entries it offers and its log
 * @returns the command's disposable
 */
export function createOpenPageCommand(options: OpenPageCommandOptions): vscode.Disposable {
  return vscode.commands.registerCommand(COMMAND_OPEN_PAGE, createOpenPageHandler(options));
}
