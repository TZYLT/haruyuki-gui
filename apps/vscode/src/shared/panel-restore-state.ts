export const PANEL_RESTORE_VERSION = 1;

export interface PanelConversationTarget {
  readonly agentId: string;
  readonly conversationId: string;
}

interface PanelRestoreBase {
  readonly version: typeof PANEL_RESTORE_VERSION;
  readonly instanceId: string;
}

export type PanelRestoreState = PanelRestoreBase &
  (
    | {
        readonly pageId: "conversation" | "context";
        readonly home: string;
        readonly target: PanelConversationTarget;
      }
    | {
        readonly pageId: "settings";
        readonly home: null;
        readonly target: null;
      }
  );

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
  if (pageId === "settings" && home === null && raw["target"] === null) {
    return { version, pageId, home, target: null, instanceId };
  }

  if ((pageId !== "conversation" && pageId !== "context") || !absoluteHome(home)) return null;
  const target = record(raw["target"]);
  const agentId = target?.["agentId"];
  const conversationId = target?.["conversationId"];
  if (!present(agentId) || !present(conversationId)) return null;
  return { version, pageId, home, target: { agentId, conversationId }, instanceId };
}
