/**
 * The sidebar's pure presentation mapping: command-layer rows to drawn rows.
 *
 * The command layer names catalogue keys and commands; the document draws
 * titles, icons, availability and reasons. This module is the one translation
 * between the two, kept out of the provider so the provider owns facts and
 * messages rather than a table of icons and a drawing order.
 *
 * Nothing here reads a runtime, a store or a message: the inputs are the rows,
 * a translator and the two words the mapping needs. That is what makes the
 * mapping testable on its own and keeps a second copy of the page order or an
 * icon table from growing in the provider.
 */

import type { IconName } from "@haruyuki/ui";

import type {
  WorkspaceSidebarPageEntry,
  WorkspaceSidebarPageView,
} from "../shared/workspace-sidebar.js";

/** The order the page entries are drawn in. */
const PAGE_ORDER = [
  "conversation",
  "context",
  "search",
  "schedule",
  "settings",
  "memory",
  "topics",
  "dream",
] as const;

/** The icon layer's name for each known entry. */
const ENTRY_ICONS: Readonly<Record<string, IconName>> = {
  conversation: "info",
  context: "info",
  search: "search",
  schedule: "calendar",
  settings: "settings",
  memory: "file",
  topics: "file",
  dream: "clock",
};

/** The icon for an entry whose id the table does not know. */
const FALLBACK_ICON: IconName = "file";

/** One runnable command, after the mapping decided the row can run it. */
export interface WorkspaceSidebarRunnable {
  readonly id: string;
  readonly command: string;
  readonly arguments: readonly unknown[];
}

/** The rows and commands one input produces. */
export interface WorkspaceSidebarPresentation {
  /** The page entries, in drawing order. */
  readonly pages: readonly WorkspaceSidebarPageView[];
  /**
   * A row the table marks external, drawn apart from the pages.
   *
   * `null` when the table publishes none, which is what this build does: memory
   * opens as a page beside the others instead of a desktop-shell action.
   */
  readonly external: WorkspaceSidebarPageView | null;
  /** The command each available entry runs, keyed by entry id. */
  readonly commands: ReadonlyMap<string, WorkspaceSidebarRunnable>;
}

/** What the mapping reads. */
export interface WorkspaceSidebarPresentationInput {
  /** The command layer's rows. */
  readonly entries: readonly WorkspaceSidebarPageEntry[];
  /** Resolve one catalogue key to a visible sentence. */
  readonly resolve: (key: string) => string;
  /** The word shown on an unavailable entry that carries no reason. */
  readonly unavailable: string;
}

/**
 * A non-empty string, or `null`.
 *
 * @param value an untrusted field
 * @returns the trimmed text, when it has some
 */
function textOf(value: unknown): string | null {
  if (typeof value !== "string") return null;

  const trimmed = value.trim();

  return trimmed === "" ? null : trimmed;
}

/**
 * The icon for one entry.
 *
 * @param id the entry's stable id
 * @returns a name from the shared icon layer
 */
function iconFor(id: string): IconName {
  return ENTRY_ICONS[id] ?? FALLBACK_ICON;
}

/**
 * Draw one command-layer row.
 *
 * @param entry the row
 * @param input the translator and the fallback word
 * @returns the view and the command it can run
 */
function viewOf(
  entry: WorkspaceSidebarPageEntry,
  input: WorkspaceSidebarPresentationInput,
): { view: WorkspaceSidebarPageView; runnable: WorkspaceSidebarRunnable | null } {
  const command = "command" in entry ? entry.command : undefined;
  const runnable =
    entry.availability.status !== "available" || textOf(command?.command) === null
      ? null
      : {
          command: textOf(command?.command) as string,
          arguments: command?.arguments ?? [],
        };

  const available = entry.availability.status === "available" && runnable !== null;

  let reason: string | null = null;

  if (!available) {
    if (entry.availability.status === "unavailable") {
      reason =
        textOf(input.resolve(entry.availability.reasonKey)) ??
        textOf(entry.availability.reasonCode);
    } else {
      reason = textOf(input.unavailable);
    }
  }

  return {
    view: {
      id: entry.id,
      title: textOf(input.resolve(entry.titleKey)) ?? entry.id,
      icon: iconFor(entry.id),
      available,
      reason,
    },
    runnable: available && runnable !== null ? { id: entry.id, ...runnable } : null,
  };
}

/**
 * Map the command layer's rows to the rows the document draws.
 *
 * The page order is this module's, not the input array's: the command layer may
 * append or reorder rows, and the page entries keep one reading order. An id
 * outside the known set is appended in input order rather than dropped, so a
 * future page is visible without editing this table.
 *
 * @param input the rows, the translator and the fallback word
 * @returns the views, the external action and the runnable commands
 */
export function presentWorkspaceSidebar(
  input: WorkspaceSidebarPresentationInput,
): WorkspaceSidebarPresentation {
  const byId = new Map<string, WorkspaceSidebarPageEntry>();

  for (const entry of input.entries) {
    if (textOf(entry.id) !== null && !byId.has(entry.id)) byId.set(entry.id, entry);
  }

  const externalEntry = [...byId.values()].find((entry) => entry.kind === "external") ?? null;

  const commands = new Map<string, WorkspaceSidebarRunnable>();
  const pages: WorkspaceSidebarPageView[] = [];

  const external = externalEntry === null ? null : viewOf(externalEntry, input);

  if (external?.runnable != null) commands.set(external.runnable.id, external.runnable);

  for (const id of PAGE_ORDER) {
    const entry = byId.get(id);

    if (entry === undefined || entry === externalEntry) continue;

    const drawn = viewOf(entry, input);

    pages.push(drawn.view);

    if (drawn.runnable !== null) commands.set(drawn.runnable.id, drawn.runnable);
  }

  for (const entry of byId.values()) {
    if (entry === externalEntry) continue;
    if ((PAGE_ORDER as readonly string[]).includes(entry.id)) continue;

    const drawn = viewOf(entry, input);

    pages.push(drawn.view);

    if (drawn.runnable !== null) commands.set(drawn.runnable.id, drawn.runnable);
  }

  return { pages, external: external?.view ?? null, commands };
}
