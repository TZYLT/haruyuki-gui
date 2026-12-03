/**
 * Fixtures shared by the two settings-body test files.
 *
 * They live here rather than in one of the files because both halves of the body
 * need the same action stubs and the same confirmed reading: two copies would drift
 * on the very phases (read, save, effect) the tests exist to distinguish.
 */

import { render } from "@testing-library/react";
import { vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";

import type {
  AgentRow,
  AllowAllNoticeState,
  ModelEntry,
  PermissionModeEditorCopy,
  ProviderRow,
  SessionReading,
  SessionScope,
  SettingsFailurePhase,
  SettingsMainActions,
  SettingsMainCopy,
  Settled,
} from "./contract.js";
import { SettingsBody } from "./settings-body.js";

export const copy: SettingsMainCopy = {
  // The copy field the flat body's heading read; it leaves the pack with that
  // heading in the cleanup step, and stays until then because the pack still
  // declares it.
  settingsTitle: "Settings",
  firstRunTitle: "Set up",
  providerTitle: "Provider",
  modelTitle: "Model",
  agentTitle: "Agent",
  sessionTitle: "Session",
  providerHint: "Connect one provider.",
  credentialsTitle: "Credentials",
  secretFieldLabel: "API key",
  baseUrlFieldLabel: "Base URL",
  connect: "Connect",
  connecting: "Connecting",
  disconnect: "Disconnect",
  disconnecting: "Disconnecting",
  disconnectWarning: "This removes the stored credentials.",
  disconnectConfirm: "Disconnect now",
  cancel: "Keep",
  configuredStored: "Stored",
  verifiedLive: "Checked",
  verificationFailed: "Check failed",
  verificationUnchecked: "Not checked",
  providersEmpty: "No providers listed",
  modelsEmpty: "No models listed",
  agentsEmpty: "No agents yet",
  chosen: "chosen",
  personalityLabel: "Preset",
  personalityLabels: {
    memo: "Memo",
    tutorial: "Tutorial",
    blank: "Blank",
    linus: "Linus",
    kawaii: "Kawaii",
  },
  createAgent: "Create",
  creatingAgent: "Creating",
  useAgent: "Continue with this agent",
  openConversation: "Open conversation",
  readFailed: "Could not read",
  saveFailed: "Could not save",
  effectUnconfirmed: "Sent, not confirmed",
  applyKept: "The engine kept the previous value",
  retry: "Try again",
  permissionModeLabel: "Permission mode",
  permissionModeUnknown: "Not reported",
  permissionReadOnly: "This view does not change the level.",
  permissionScopeNote: "A terminal session's own switch applies to that session only.",
  allowAllTitle: "Everything is allowed for this agent",
  allowAllBody: "This session answers every tool request without asking.",
  allowAllOnce: "Shown once per agent",
  allowAllDismiss: "Got it",
  allowAllDismissing: "Closing",
  allowAllDismissFailed: "The acknowledgement was not recorded",
  rulesLabel: "Rules",
  rulesNone: "No rules",
  rulesUnreadable: "Rules could not be read",
  cwdLabel: "Working directory",
  cwdApply: "Use this directory",
  cwdApplying: "Applying",
  toolsetLabel: "Toolset",
  toolsetApply: "Use this toolset",
  toolsetApplying: "Applying",
  toolsetAbsent: "No toolset catalogue reported",
  toolsetUnreadable: "Toolset catalogue could not be read",
  scopeLabel: "Session",
  staleDiscarded: "A late answer was dropped",
};

export const scope: SessionScope = { agentId: "agent-a", conversationId: "conversation-a" };

export const provider: ProviderRow = {
  id: "deepseek",
  displayName: "DeepSeek",
  fields: [{ key: "apiKey", secret: true, required: true }],
  configured: true,
  verification: "unchecked",
};

export function reading(overrides: Partial<SessionReading> = {}): SessionReading {
  return {
    scope,
    generation: 1,
    permissionMode: "standard",
    permissionModeLock: "locked",
    rules: { state: "none" },
    cwd: "/work/a",
    cwdRevision: 7,
    toolsets: { state: "listed", choices: [{ id: "auto", label: "Auto" }] },
    toolsetPreference: "auto",
    ...overrides,
  };
}

/** A settled success, spelled once so every stub is the same shape. */
export const ok = <T,>(value: T): Settled<T> => ({ ok: true, value });

/** A settled failure with the phase under test. */
export const failed = <T,>(phase: SettingsFailurePhase, detail: string | null): Settled<T> => ({
  ok: false,
  failure: { phase, detail },
});

export function actions(overrides: Partial<SettingsMainActions> = {}): SettingsMainActions {
  return {
    readProviders: vi.fn(async () => ok([provider] as readonly ProviderRow[])),
    connectProvider: vi.fn(async () => ok([provider] as readonly ProviderRow[])),
    disconnectProvider: vi.fn(async () => ok([provider] as readonly ProviderRow[])),
    readModels: vi.fn(async () => ok([] as readonly ModelEntry[])),
    readAgents: vi.fn(async () => ok([] as readonly AgentRow[])),
    readAllowAllNotice: vi.fn(async () => ok<AllowAllNoticeState>("dismissed")),
    dismissAllowAllNotice: vi.fn(async () => ok<AllowAllNoticeState>("dismissed")),
    createAgent: vi.fn(async () => ok({ agentId: "agent", name: null })),
    readSession: vi.fn(async () => ok(reading())),
    writeCwd: vi.fn(async () => ok(reading({ cwd: "/work/b" }))),
    writeToolset: vi.fn(async () => ok(reading({ toolsetPreference: "auto" }))),
    writePermissionMode: vi.fn(async () => ok(reading({ permissionMode: "acceptEdits" }))),
    openComposer: vi.fn(),
    ...overrides,
  };
}

export function renderBody(
  actionSet: SettingsMainActions,
  {
    generation = 1,
    initialScope = scope as SessionScope | null,
    copyOverride = copy,
    view = "session",
  }: {
    generation?: number;
    initialScope?: SessionScope | null;
    copyOverride?: SettingsMainCopy;
    view?: "providers" | "agents" | "session";
  } = {},
) {
  return render(
    <LocaleProvider locale="en">
      <SettingsBody
        actions={actionSet}
        copy={copyOverride}
        scope={initialScope}
        generation={generation}
        view={view}
      />
    </LocaleProvider>,
  );
}

/** The wording the optional tier editor needs, supplied only by the tests that offer it. */
const editorCopy: PermissionModeEditorCopy = {
  apply: "Change the level",
  applying: "Changing…",
  allowAllWarning: "Every tool request would run without asking, and nothing here unsays it.",
  allowAllConfirm: "Allow every request",
  labels: {
    strict: "Ask about everything",
    standard: "Ask about changes",
    acceptEdits: "Allow file edits",
    unrestricted: "Allow everything",
  },
};

/** The body with the tier editor offered, plus whatever the case needs. */
export function editorCopyOf(overrides: Partial<SettingsMainCopy> = {}): SettingsMainCopy {
  return { ...copy, permissionModeEditor: editorCopy, ...overrides };
}
