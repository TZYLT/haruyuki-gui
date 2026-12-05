export const PANEL_RESTORE_VERSION = 1;

/**
 * The pages whose saved identity is the page alone.
 *
 * A page here carries no engine home and no conversation, so its state is the
 * page id and the instance id that keeps the tab's identity across a reload. The
 * settings page never binds a conversation because it is about the shell rather
 * than about an agent's work; the search, scheduled-task, memory, topics and
 * dream pages are declared with no params reading yet, so there is no binding to
 * save either: their definitions draw the build's own statement until a transport
 * supplies a scope. Adding a page to this list widens what a restore may draw, so
 * it belongs next to the page's registration. When one of these pages starts
 * reading a conversation its identity moves to the conversation arm below, not to
 * a second whitelist.
 */
export const PAGE_ONLY_RESTORE_IDS = [
  "settings",
  "search",
  "schedule",
  "memory",
  "topics",
  "dream",
] as const;

/** One page whose saved identity is the page itself. */
export type PageOnlyRestorePageId = (typeof PAGE_ONLY_RESTORE_IDS)[number];

export interface PanelConversationTarget {
  readonly agentId: string;
  readonly conversationId: string;
}

interface PanelRestoreBase {
  readonly version: typeof PANEL_RESTORE_VERSION;
  readonly instanceId: string;
}

/** The saved identity of a page that carries no engine home and no binding. */
export interface PageOnlyPanelRestoreState extends PanelRestoreBase {
  readonly pageId: PageOnlyRestorePageId;
  readonly home: null;
  readonly target: null;
}

/** The saved identity of a page opened against an engine home and a conversation. */
export interface ConversationPanelRestoreState extends PanelRestoreBase {
  readonly pageId: "conversation" | "context";
  readonly home: string;
  readonly target: PanelConversationTarget;
}

export type PanelRestoreState = ConversationPanelRestoreState | PageOnlyPanelRestoreState;

export interface PanelRestoreIdentityMessage {
  readonly kind: "panel.restoreIdentity";
  readonly state: PanelRestoreState;
}

export const PANEL_RESTORE_REFUSED_KIND = "panel.restoreRefused";
export const PANEL_RESTORE_ACTIONS = ["reconnect", "newConversation"] as const;
export const PANEL_RESTORE_REASONS = [
  "engine",
  "disconnected",
  "missing",
  "hidden",
  "home",
  "unknown",
] as const;

export type PanelRestoreAction = (typeof PANEL_RESTORE_ACTIONS)[number];
export type PanelRestoreRefusalReason = (typeof PANEL_RESTORE_REASONS)[number];

export interface PanelRestoreRefusedMessage {
  readonly kind: typeof PANEL_RESTORE_REFUSED_KIND;
  readonly reason: PanelRestoreRefusalReason;
  readonly actions: readonly PanelRestoreAction[];
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function present(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && !value.includes("\0");
}

function absoluteHome(value: unknown): value is string {
  return present(value) && /^(?:\/|[a-z]:[\\/]|\\\\[^\\/])/i.test(value);
}

/** @param value one untrusted page id @returns whether the page saves itself alone */
export function isPageOnlyRestorePageId(value: unknown): value is PageOnlyRestorePageId {
  return (PAGE_ONLY_RESTORE_IDS as readonly unknown[]).includes(value);
}

/**
 * Whether one decoded identity names a page that carries no home and no binding.
 *
 * The argument is the state rather than its id because a reader that drops this
 * arm has to narrow the object as well: a check on `state.pageId` alone would
 * leave the target nullable on every page that remains.
 *
 * @param state one decoded identity
 * @returns whether it is the page-only arm
 */
export function isPageOnlyRestoreState(
  state: PanelRestoreState,
): state is PageOnlyPanelRestoreState {
  return isPageOnlyRestorePageId(state.pageId);
}

/** Rebuild the saved identity from its known fields, without retaining page data. */
export function decodePanelRestoreState(value: unknown): PanelRestoreState | null {
  const raw = record(value);
  if (
    raw === undefined ||
    raw["version"] !== PANEL_RESTORE_VERSION ||
    !present(raw["instanceId"])
  ) {
    return null;
  }

  const { pageId, home, instanceId } = raw;
  const version = PANEL_RESTORE_VERSION;
  if (isPageOnlyRestorePageId(pageId) && home === null && raw["target"] === null) {
    return { version, pageId, home: null, target: null, instanceId };
  }

  if ((pageId !== "conversation" && pageId !== "context") || !absoluteHome(home)) return null;
  const target = record(raw["target"]);
  const agentId = target?.["agentId"];
  const conversationId = target?.["conversationId"];
  if (!present(agentId) || !present(conversationId)) return null;
  return { version, pageId, home, target: { agentId, conversationId }, instanceId };
}
