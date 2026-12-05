/**
 * The workspace sidebar's message family, shared by the extension host and the
 * document.
 *
 * The sidebar is a webview view, not a panel page: it draws the current agent,
 * a four-cell status band and the entries that open pages, so the facts it needs
 * arrive as one state message rather than as the frame traffic a panel receives.
 * This module is the only spelling of that family. The host builds the messages,
 * the document reads them, and the two must agree on every field or the view
 * silently draws nothing.
 *
 * Why the readers are strict and return `null`
 *   The document is a browser context and its `message` event is a public door:
 *   any script in that document could post a shape that looks like a state. A
 *   reader that trusted a field would put `undefined` on screen, and one that
 *   threw would turn a malformed message into a broken sidebar. So every reader
 *   validates the whole shape it hands back and answers `null` for anything it
 *   cannot fully vouch for; the caller drops that message.
 *
 * Why the labels travel in the message
 *   The host is the layer that knows the editor's language and owns the
 *   catalogue. Sending resolved labels keeps `@haruyuki/ui`'s catalogue out of
 *   this document's import graph and keeps one translation of each sentence:
 *   the host translates, the document draws. The page titles and unavailable
 *   reasons are resolved the same way, from the entries the command layer
 *   publishes.
 *
 * Why the four band cells are nullable rather than defaulted
 *   "Unknown" is a fact a reader must be able to see: a permission tier nobody
 *   reported is not `standard`, and a context figure nobody measured is not
 *   zero. The state therefore carries `null` for an unreported cell and the
 *   document renders the catalogue's unknown word, never a made-up value.
 */

import type { ContextView } from "@haruyuki/protocol";
import type { IconName } from "@haruyuki/ui";

/** Webview to host: the document is mounted and can receive a state. */
export const WORKSPACE_SIDEBAR_READY = "workspace.sidebar.ready";

/** Webview to host: the reader asked for one entry, a switch, or a retry. */
export const WORKSPACE_SIDEBAR_COMMAND = "workspace.sidebar.command";

/** Host to webview: everything this document draws, in one message. */
export const WORKSPACE_SIDEBAR_STATE = "workspace.sidebar.state";

/** Host to webview: what one permission request did. */
export const WORKSPACE_SIDEBAR_RECEIPT = "workspace.sidebar.receipt";

/** The four layouts the document distinguishes. */
export const WORKSPACE_SIDEBAR_PHASES = ["loading", "ready", "empty", "error"] as const;

/** One layout of the sidebar. */
export type WorkspaceSidebarPhase = (typeof WORKSPACE_SIDEBAR_PHASES)[number];

/**
 * Every word the document shows that is not a page title.
 *
 * One object rather than a dozen loose strings: a provider that supplied half a
 * translation would produce a sidebar in two languages, and the shape makes that
 * impossible to do by accident.
 */
export interface WorkspaceSidebarCopy {
  /** Accessible name of the whole sidebar landmark. */
  readonly navigationLabel: string;
  /** Accessible name of the agent section and its switch button's group. */
  readonly agentLabel: string;
  /** Accessible name of the status band. */
  readonly statusLabel: string;
  /** Visible label of the permission-tier cell. */
  readonly permissionLabel: string;
  /** Visible label of the context cell. */
  readonly contextLabel: string;
  /** Visible label of the pending-approval cell. */
  readonly approvalsLabel: string;
  /** Visible label of the concurrency cell. */
  readonly concurrencyLabel: string;
  /** Accessible name of the page-entry navigation. */
  readonly pagesLabel: string;
  /** Visible heading of the external-action area. */
  readonly externalLabel: string;
  /** Accessible name of the button that opens the agent switcher. */
  readonly switchAgent: string;
  /** Accessible name of the permission-tier button. */
  readonly permissionAction: string;
  /** Why the permission tier cannot be changed from this view. */
  readonly permissionReadOnly: string;
  /** Why an unreported tier cannot be read or changed: the engine is not connected. */
  readonly permissionNoConnection: string;
  /** Word shown for a band cell nobody reported. */
  readonly unknown: string;
  /** Word shown while the host is still reading. */
  readonly loading: string;
  /** Sentence shown when there is no agent at all. */
  readonly empty: string;
  /** Heading of the failure layout. */
  readonly errorTitle: string;
  /** Heading of the failure layout when the reader can only reconnect. */
  readonly reconnectTitle: string;
  /** Visible label of the control that asks the engine to connect again. */
  readonly reconnectAction: string;
  /** Chip text on an entry this build cannot open. */
  readonly unavailable: string;
}

/** One entry the sidebar draws, already resolved to visible words. */
export interface WorkspaceSidebarPageView {
  /** Stable id; the command message names it back and nothing else. */
  readonly id: string;
  /** Resolved title, from the command layer's catalogue key. */
  readonly title: string;
  /** A name from the shared icon layer; the document never invents one. */
  readonly icon: IconName;
  /** Whether the entry can be opened in this build. */
  readonly available: boolean;
  /** Why it cannot, for an unavailable entry; `null` for an available one. */
  readonly reason: string | null;
}

/**
 * What the command layer knows about one entry's availability.
 *
 * The shape is frozen here because the sidebar and the command layer read the
 * same rows: a second spelling would let one surface offer an entry the other
 * refuses. An available row carries no reason; an unavailable one carries the
 * catalogue key for its sentence and the machine code for logs and tests.
 */
export type WorkspaceSidebarEntryAvailability =
  | { readonly status: "available" }
  | {
      readonly status: "unavailable";
      readonly reasonKey: string;
      readonly reasonCode: string;
    };

/**
 * One entry the command layer publishes, before its words are resolved.
 *
 * The provider is handed these through `pages`; the command module imports this
 * type rather than declaring a twin, and the provider never keeps a second table
 * of entries or reasons. The available arm requires its command, so an entry
 * that looks openable but has nothing to run cannot be written down.
 */
export type WorkspaceSidebarPageEntry =
  | {
      /** Stable id: a page id, or another row the command layer names. */
      readonly id: string;
      /** Catalogue key for the visible title. */
      readonly titleKey: string;
      /** This row can be opened. */
      readonly availability: { readonly status: "available" };
      /** The command a click runs. */
      readonly command: {
        readonly command: string;
        readonly arguments?: readonly unknown[];
      };
      /** Placement hint; a row marked external is drawn apart from the pages. */
      readonly kind?: "page" | "external";
    }
  | {
      /** Stable id of a row this build keeps but cannot open. */
      readonly id: string;
      /** Catalogue key for the visible title. */
      readonly titleKey: string;
      /** Why it cannot be opened. */
      readonly availability: {
        readonly status: "unavailable";
        readonly reasonKey: string;
        /** Machine code for logs and tests; never shown. */
        readonly reasonCode: string;
      };
      /** Placement hint; a row marked external is drawn apart from the pages. */
      readonly kind?: "page" | "external";
    };

/** What a non-ready selection state says the reader can do. */
export const WORKSPACE_SIDEBAR_RECOVERIES = [
  "retry",
  "reselect",
  "reconnect",
  "create-agent",
] as const;

/** One recovery action a selection state may carry. */
export type WorkspaceSidebarRecovery = (typeof WORKSPACE_SIDEBAR_RECOVERIES)[number];

/**
 * One complete state.
 *
 * `revision` is monotonic per provider. The document keeps the highest revision
 * it has seen, so a state that was already superseded cannot paint stale facts
 * over a newer one after a reload race.
 */
export interface WorkspaceSidebarState {
  readonly kind: typeof WORKSPACE_SIDEBAR_STATE;
  readonly revision: number;
  readonly phase: WorkspaceSidebarPhase;
  /** Editor language tag, so shared components format figures the same way. */
  readonly locale: string;
  readonly copy: WorkspaceSidebarCopy;
  /** The current agent, or `null` while loading, empty or failed. */
  readonly agent: { readonly name: string; readonly description: string | null } | null;
  readonly band: {
    /** The engine's permission tier, or `null` when nobody reported one. */
    readonly permissionMode: string | null;
    /**
     * Whether the tier can be changed from this view.
     *
     * Distinct from the tier being unknown: an unknown tier is "nobody has
     * reported one", while an unwritable tier is "there is one, and this build
     * cannot change it here". The document draws them differently and never
     * turns one into the other.
     */
    readonly permissionWritable: boolean;
    /** Why the tier cannot be changed, when it cannot; otherwise `null`. */
    readonly permissionReason: string | null;
    /** The conversation's context reading, or `null` when there is none. */
    readonly context: ContextView | null;
    /** Waiting approval count, or `null` when nobody reported one. */
    readonly pendingApprovals: number | null;
    /** Concurrent work the engine reports, or `null` when nobody reported it. */
    readonly concurrency: number | null;
  };
  /** The page entries, in drawing order. */
  readonly pages: readonly WorkspaceSidebarPageView[];
  /**
   * A row the command layer marks external, drawn apart from the pages.
   *
   * `null` when it publishes none, which is what this build does: every entry it
   * offers, memory included, is a page row.
   */
  readonly external: WorkspaceSidebarPageView | null;
  /** The host's failure detail, when the connection failed. */
  readonly error: string | null;
  /** What a non-ready selection state says the reader can do, or `null`. */
  readonly recovery: WorkspaceSidebarRecovery | null;
}

/** Webview to host: open one entry by id. */
export interface WorkspaceSidebarActivateCommand {
  readonly kind: typeof WORKSPACE_SIDEBAR_COMMAND;
  readonly command: "activate-entry";
  readonly entryId: string;
}

/** Webview to host: open the agent switcher. */
export interface WorkspaceSidebarSwitchCommand {
  readonly kind: typeof WORKSPACE_SIDEBAR_COMMAND;
  readonly command: "switch-agent";
}

/** Webview to host: open the permission tier's real settings target. */
export interface WorkspaceSidebarPermissionCommand {
  readonly kind: typeof WORKSPACE_SIDEBAR_COMMAND;
  readonly command: "open-permission";
}

/** Webview to host: ask the runtime to connect again. */
export interface WorkspaceSidebarRetryCommand {
  readonly kind: typeof WORKSPACE_SIDEBAR_COMMAND;
  readonly command: "retry";
}

/** Every command this document may send. */
export type WorkspaceSidebarCommandMessage =
  | WorkspaceSidebarActivateCommand
  | WorkspaceSidebarSwitchCommand
  | WorkspaceSidebarPermissionCommand
  | WorkspaceSidebarRetryCommand;

/**
 * The host's answer to one permission request.
 *
 * The request names no target, so the receipt names none either: it says only
 * whether the host's own settings target opened, and carries the host's reason
 * when it did not. The document draws that reason at the permission cell; it
 * never invents one.
 */
export interface WorkspaceSidebarPermissionReceipt {
  readonly kind: typeof WORKSPACE_SIDEBAR_RECEIPT;
  readonly command: "open-permission";
  readonly status: "opened" | "unavailable";
  /** Why the target did not open, when it did not; otherwise `null`. */
  readonly reason: string | null;
}

/** The names a command may carry. */
const COMMAND_NAMES = new Set(["activate-entry", "switch-agent", "open-permission", "retry"]);

/**
 * A record, or `null` for every other value.
 *
 * Arrays are excluded: a JSON array is an object to `typeof`, and accepting one
 * as a message would make an unrelated array of strings look like a state.
 *
 * @param value one untrusted value
 * @returns the value as a record, when it is one
 */
function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * A non-empty string, or `null`.
 *
 * @param value one untrusted field
 * @returns the string, when it carries text
 */
function asText(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * A string or `null`, without turning an absent value into an empty one.
 *
 * @param value one untrusted field
 * @returns the string, `null`, or `undefined` when the field has another type
 */
function asOptionalText(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null;

  return typeof value === "string" ? value : undefined;
}

/**
 * A finite, non-negative count, or `null` for a value that is not one.
 *
 * @param value one untrusted field
 * @returns the count, or `null`
 */
function asCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/**
 * A finite number, or `null`.
 *
 * The context share is a fraction (`65.6`), not a count, so it cannot go through
 * {@link asCount}: rounding it to an integer would print a different figure from
 * the one the context page shows for the same reading.
 *
 * @param value one untrusted field
 * @returns the number, or `null`
 */
function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * A count that may legitimately be absent.
 *
 * @param value one untrusted field
 * @param read how to read a present value
 * @returns the value, `null`, or `undefined` when it is present but unusable
 */
function asOptionalCount<T>(
  value: unknown,
  read: (present: unknown) => T | null,
): T | null | undefined {
  if (value === null || value === undefined) return null;

  return read(value) ?? undefined;
}

/**
 * Whether a value is one of the four layouts.
 *
 * @param value one untrusted field
 * @returns whether it names a layout
 */
function isPhase(value: unknown): value is WorkspaceSidebarPhase {
  return (
    typeof value === "string" && (WORKSPACE_SIDEBAR_PHASES as readonly string[]).includes(value)
  );
}

/**
 * Whether a value is one of the context reading's sources.
 *
 * @param value one untrusted field
 * @returns whether it is a known source
 */
function isContextSource(value: unknown): boolean {
  return (
    value === "conversation-override" ||
    value === "agent-config" ||
    value === "model-catalog" ||
    value === "none"
  );
}

/**
 * Whether a value is a usable three-way context estimate.
 *
 * @param value one untrusted field
 * @returns whether all three figures are counts
 */
function isContextParts(value: unknown): boolean {
  const record = asRecord(value);

  if (record === null) return false;

  return (
    asCount(record["system"]) !== null &&
    asCount(record["tools"]) !== null &&
    asCount(record["messages"]) !== null
  );
}

/**
 * Whether a value is a context reading this document can draw.
 *
 * The fields are the protocol's own `ContextView`, checked one by one. A total
 * that is not a count is not a reading: `null` is "not reported", and a string
 * or a negative number is a malformed payload rather than an unknown figure.
 *
 * @param value one untrusted field
 * @returns whether the value is a reading or `null`
 */
function isContextView(value: unknown): value is ContextView | null {
  if (value === null) return true;

  const record = asRecord(value);

  if (record === null) return false;

  if (asOptionalCount(record["tokens"], asCount) === undefined) return false;
  if (asOptionalCount(record["limit"], asCount) === undefined) return false;
  if (asOptionalCount(record["percentage"], asFiniteNumber) === undefined) return false;

  const parts = record["parts"];

  if (parts !== null && !isContextParts(parts)) return false;

  return isContextSource(record["source"]) && typeof record["estimated"] === "boolean";
}

/**
 * Read the copy object.
 *
 * @param value one untrusted field
 * @returns the copy, when every sentence is a string
 */
function readCopy(value: unknown): WorkspaceSidebarCopy | null {
  const record = asRecord(value);

  if (record === null) return null;

  const keys = [
    "navigationLabel",
    "agentLabel",
    "statusLabel",
    "permissionLabel",
    "contextLabel",
    "approvalsLabel",
    "concurrencyLabel",
    "pagesLabel",
    "externalLabel",
    "switchAgent",
    "permissionAction",
    "permissionReadOnly",
    "permissionNoConnection",
    "unknown",
    "loading",
    "empty",
    "errorTitle",
    "reconnectTitle",
    "reconnectAction",
    "unavailable",
  ] as const;

  const copy: Record<string, string> = {};

  for (const key of keys) {
    const text = record[key];

    if (typeof text !== "string") return null;

    copy[key] = text;
  }

  return copy as unknown as WorkspaceSidebarCopy;
}

/**
 * Read one page view.
 *
 * @param value one untrusted field
 * @returns the entry, when it carries everything the document draws
 */
function readPageView(value: unknown): WorkspaceSidebarPageView | null {
  const record = asRecord(value);

  if (record === null) return null;

  const id = asText(record["id"]);
  const title = asText(record["title"]);
  const icon = asText(record["icon"]);
  const reason = asOptionalText(record["reason"]);

  if (id === null || title === null || icon === null) return null;
  if (reason === undefined) return null;
  if (typeof record["available"] !== "boolean") return null;

  return {
    id,
    title,
    icon: icon as IconName,
    available: record["available"],
    reason,
  };
}

/**
 * Read one complete state message.
 *
 * @param raw whatever the host posted
 * @returns the state, or `null` when any part of it is not what this document
 *   can draw
 */
export function readWorkspaceSidebarState(raw: unknown): WorkspaceSidebarState | null {
  try {
    const record = asRecord(raw);

    if (record === null || record["kind"] !== WORKSPACE_SIDEBAR_STATE) return null;

    const revision = record["revision"];

    if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) {
      return null;
    }

    if (!isPhase(record["phase"])) return null;

    const locale = asText(record["locale"]);

    if (locale === null) return null;

    const copy = readCopy(record["copy"]);

    if (copy === null) return null;

    const agentRecord = record["agent"];
    let agent: WorkspaceSidebarState["agent"] = null;

    if (agentRecord !== null && agentRecord !== undefined) {
      const entry = asRecord(agentRecord);

      if (entry === null) return null;

      const name = asText(entry["name"]);
      const description = asOptionalText(entry["description"]);

      if (name === null || description === undefined) return null;

      agent = { name, description };
    }

    const band = asRecord(record["band"]);

    if (band === null) return null;

    const permissionMode = asOptionalText(band["permissionMode"]);

    if (permissionMode === undefined) return null;

    if (typeof band["permissionWritable"] !== "boolean") return null;

    const permissionReason = asOptionalText(band["permissionReason"]);

    if (permissionReason === undefined) return null;

    if (!isContextView(band["context"])) return null;

    const pendingApprovals = asOptionalCount(band["pendingApprovals"], asCount);

    if (pendingApprovals === undefined) return null;

    const concurrency = asOptionalCount(band["concurrency"], asCount);

    if (concurrency === undefined) return null;

    const pagesValue = record["pages"];

    if (!Array.isArray(pagesValue)) return null;

    const pages: WorkspaceSidebarPageView[] = [];

    for (const candidate of pagesValue) {
      const entry = readPageView(candidate);

      if (entry === null) return null;

      pages.push(entry);
    }

    const externalValue = record["external"];
    let external: WorkspaceSidebarPageView | null = null;

    if (externalValue !== null && externalValue !== undefined) {
      const entry = readPageView(externalValue);

      if (entry === null) return null;

      external = entry;
    }

    const error = asOptionalText(record["error"]);

    if (error === undefined) return null;

    const recovery = record["recovery"];

    if (
      recovery !== null &&
      recovery !== undefined &&
      (typeof recovery !== "string" ||
        !(WORKSPACE_SIDEBAR_RECOVERIES as readonly string[]).includes(recovery))
    ) {
      return null;
    }

    return {
      kind: WORKSPACE_SIDEBAR_STATE,
      revision,
      phase: record["phase"],
      locale,
      copy,
      agent,
      band: {
        permissionMode,
        permissionWritable: band["permissionWritable"],
        permissionReason,
        context: band["context"],
        pendingApprovals,
        concurrency,
      },
      pages,
      external,
      error,
      recovery: (recovery ?? null) as WorkspaceSidebarRecovery | null,
    };
  } catch {
    // A hostile object can throw from a property access. A read path must not.
    return null;
  }
}

/**
 * Read one command message.
 *
 * @param raw whatever the document posted
 * @returns the command, or `null` when the message is not one this family carries
 */
export function readWorkspaceSidebarCommand(raw: unknown): WorkspaceSidebarCommandMessage | null {
  try {
    const record = asRecord(raw);

    if (record === null || record["kind"] !== WORKSPACE_SIDEBAR_COMMAND) return null;

    const command = record["command"];

    if (typeof command !== "string" || !COMMAND_NAMES.has(command)) return null;

    if (command === "activate-entry") {
      const entryId = asText(record["entryId"]);

      if (entryId === null) return null;

      return { kind: WORKSPACE_SIDEBAR_COMMAND, command, entryId };
    }

    if (command === "switch-agent") {
      return { kind: WORKSPACE_SIDEBAR_COMMAND, command };
    }

    if (command === "open-permission") {
      return { kind: WORKSPACE_SIDEBAR_COMMAND, command };
    }

    return { kind: WORKSPACE_SIDEBAR_COMMAND, command: "retry" };
  } catch {
    return null;
  }
}

/**
 * Read one permission receipt.
 *
 * @param raw whatever the host posted
 * @returns the receipt, or `null` when the message is not one
 */
export function readWorkspaceSidebarReceipt(
  raw: unknown,
): WorkspaceSidebarPermissionReceipt | null {
  try {
    const record = asRecord(raw);

    if (record === null || record["kind"] !== WORKSPACE_SIDEBAR_RECEIPT) return null;
    if (record["command"] !== "open-permission") return null;

    const status = record["status"];

    if (status !== "opened" && status !== "unavailable") return null;

    const reason = asOptionalText(record["reason"]);

    if (reason === undefined) return null;

    return { kind: WORKSPACE_SIDEBAR_RECEIPT, command: "open-permission", status, reason };
  } catch {
    return null;
  }
}

/**
 * Whether a message is the document's announcement.
 *
 * @param raw whatever the document posted
 * @returns whether it is the ready message
 */
export function isWorkspaceSidebarReady(raw: unknown): boolean {
  try {
    const record = asRecord(raw);

    return record !== null && record["kind"] === WORKSPACE_SIDEBAR_READY;
  } catch {
    return false;
  }
}
