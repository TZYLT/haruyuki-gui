/**
 * The settings page.
 *
 * Providers, models, agents, the permission tier and the working directory.
 *
 * One part of the English catalogue; `en` in `../en.js` spreads it, and that
 * catalogue is the type source for `MessageKey`. A part is split by the key
 * prefixes it owns, so a new key is an edit to its own surface's module.
 */

export const pageSettings = {
  "page.settings.desktop.workspace": "App & engine",
  "page.settings.desktop.agent": "Current agent",
  "page.settings.desktop.conversation": "Current conversation",
  "page.settings.desktop.providers": "Providers",
  "page.settings.desktop.engine": "Engine home",
  "page.settings.desktop.agents": "Manage agents",
  "page.settings.desktop.recall": "Memory index",
  "page.settings.desktop.records": "Hidden records",
  "page.settings.desktop.execution": "Execution",
  "page.settings.desktop.noScope": "Open a conversation to view these settings.",
  "page.settings.desktop.providerAdd": "Add a provider",
  "page.settings.desktop.providerConfigured": "Saved connections",
  "page.settings.desktop.providerNoneConfigured": "No providers have been configured.",
  "page.settings.desktop.providerSearch": "Search providers",
  "page.settings.desktop.providerNoMatches": "No matching providers.",
  "page.settings.desktop.agentDefaultModel": "Initial model",
  "page.settings.desktop.scopeAgent": "Agent {name}",
  "page.settings.desktop.scopeConversation": "Conversation {name} · {agent}",
  // The settings page's wording. It composes three bodies: the settings and
  // first-run body, the recall index and the hidden-record reader. The first
  // takes its sentences as an injected object rather than reading keys (a host
  // may replace the pack), so the catalogue is its source and the page's pack is
  // built from these entries. The other two declare their own key set, and their
  // keys are copied here so a translation can reach them at all.
  "page.settings.title": "Settings",
  "page.settings.firstRunTitle": "Set up Haruyuki",
  "page.settings.provider.title": "Provider",
  "page.settings.provider.hint":
    "A provider connection is stored by the engine. This page shows the stored row and the host's own check, never a live connection it cannot prove.",
  "page.settings.provider.credentials": "Credentials",
  "page.settings.provider.secretField": "API key",
  "page.settings.provider.baseUrlField": "Base URL",
  "page.settings.provider.connect": "Connect",
  "page.settings.provider.connecting": "Connecting…",
  "page.settings.provider.disconnect": "Disconnect",
  "page.settings.provider.disconnecting": "Disconnecting…",
  "page.settings.provider.disconnectWarning":
    "This removes the stored credentials for this provider. Conversations that already happened are not deleted.",
  "page.settings.provider.disconnectConfirm": "Disconnect this provider",
  "page.settings.provider.cancel": "Keep it",
  "page.settings.provider.configuredStored": "Stored configuration",
  "page.settings.provider.verifiedLive": "Checked by the host",
  "page.settings.provider.verificationFailed": "The host's check failed",
  "page.settings.provider.verificationUnchecked": "Not checked by the host",
  "page.settings.provider.empty": "The engine listed no providers",
  // The engine-home section. Its wording lived in the desktop renderer as an
  // English constant until this block existed, so a Chinese shell drew the whole
  // section -- including "The engine home could not be read." -- in English.
  "page.settings.home.title": "Engine home",
  "page.settings.home.intro":
    "The engine keeps your sessions, agents and credentials in one directory. Choosing another folder only checks it; the engine restarts there after you confirm.",
  "page.settings.home.currentLabel": "In use now",
  "page.settings.home.standardLabel": "Terminal home",
  "page.settings.home.pickedLabel": "Chosen folder",
  "page.settings.home.apply": "Use this home",
  "page.settings.home.choose": "Choose another folder",
  "page.settings.home.checkAgain": "Check again",
  "page.settings.home.reading": "Reading the current home...",
  "page.settings.home.choosing": "Waiting for the folder chooser...",
  "page.settings.home.confirming": "Restarting the engine with this home...",
  "page.settings.home.readFailed": "The engine home could not be read.",
  "page.settings.home.noStandard": "No terminal home was found at the standard location.",
  "page.settings.home.currentNote": "This is the home in use.",
  "page.settings.home.notAdoptable": "This folder cannot be used. Choose another one.",
  "page.settings.home.chosenNote": "Checked but not active until you confirm.",
  "page.settings.home.success": "The engine restarted with this home: {home}",
  "page.settings.home.failedSpec": "The engine could not start with this home.",
  "page.settings.home.retry": "Retry",
  "page.settings.home.detail": "The host reported: {detail}",
  "page.settings.home.statusReady": "Ready to use",
  "page.settings.home.statusMissing": "This folder does not exist yet",
  "page.settings.home.statusNotDirectory": "This path is not a directory",
  "page.settings.home.statusUnreadable": "This folder cannot be read or written",
  "page.settings.home.statusUnrecognised": "This folder holds no engine data",
  "page.settings.home.statusOccupied": "Another engine is using this folder",
  "page.settings.home.kept": "The previous home is still in use.",
  "page.settings.home.keptDetail": "The previous home is still in use: {detail}",
  "page.settings.home.notConnected": "This panel is not connected to its host.",
  "page.settings.home.unreachable": "The host could not be reached.",
  "page.settings.home.nativeTitle": "Editor settings",
  "page.settings.home.nativeHint":
    "The engine path and notifications live in the editor's own settings. These open that page on the setting.",
  "page.settings.home.nativeEnginePath": "Engine path",
  "page.settings.home.nativeNotifications": "Notifications",
  "page.settings.model.title": "Model",
  "page.settings.model.empty": "The engine listed no models",
  "page.settings.agent.title": "Agent",
  "page.settings.agent.empty": "No agents exist yet",
  "page.settings.agent.chosen": "chosen",
  "page.settings.agent.personalityLabel": "Preset",
  "page.settings.personality.memo": "Memo",
  "page.settings.personality.tutorial": "Tutorial",
  "page.settings.personality.blank": "Blank",
  "page.settings.personality.linus": "Linus",
  "page.settings.personality.kawaii": "Kawaii",
  "page.settings.agent.create": "Create agent",
  "page.settings.agent.creating": "Creating…",
  "page.settings.agent.useAgent": "Continue with this agent",
  "page.settings.agent.openConversation": "Open the conversation",
  "page.settings.failure.read": "The settings could not be read.",
  "page.settings.failure.save": "The engine refused the change.",
  // The engine's own words for a refusal. A generic "it was refused" leaves the
  // reader with nothing to act on when the reason is a concrete engine fault.
  "page.settings.failure.detail": "The engine reported: {detail}",
  "page.settings.failure.effectUnconfirmed": "Sent, but a later read has not confirmed it.",
  "page.settings.failure.applyKept": "The engine kept the previous value.",
  "page.settings.failure.retry": "Try again",
  "page.settings.session.title": "Session settings",
  "page.settings.session.scopeLabel": "Session",
  "page.settings.session.staleDiscarded": "A late answer for another session was dropped",
  "page.settings.session.cwdLabel": "Working directory",
  "page.settings.session.cwdApply": "Use this directory",
  "page.settings.session.cwdApplying": "Applying…",
  "page.settings.session.toolsetLabel": "Toolset",
  "page.settings.session.toolsetApply": "Use this toolset",
  "page.settings.session.toolsetApplying": "Applying…",
  "page.settings.session.toolsetAbsent": "The engine reported no toolset catalogue",
  "page.settings.session.toolsetUnreadable": "The toolset catalogue could not be read",
  "page.settings.permission.label": "Permission level",
  "page.settings.permission.unknown": "The session reported no level",
  "page.settings.permission.readOnly": "This view does not change the level.",
  "page.settings.permission.scopeNote":
    "A terminal session carries its own level; changing it there does not move this session.",
  "page.settings.permission.rulesLabel": "Permission rules",
  "page.settings.permission.rulesNone": "No rules are in effect",
  "page.settings.permission.rulesUnreadable": "The rules could not be read",
  "page.settings.permission.allowAllTitle": "Every tool request is allowed without asking",
  "page.settings.permission.allowAllBody":
    "The session reported the level that answers every tool request without asking, so no approval prompt appears for this agent.",
  "page.settings.permission.allowAllOnce": "Shown once per agent",
  "page.settings.permission.allowAllDismiss": "Got it",
  "page.settings.permission.allowAllDismissing": "Closing…",
  "page.settings.permission.allowAllDismissFailed":
    "The dismissal could not be recorded, so this notice stays.",
  // The tier editor is opt-in: a host that supplies this pack gets the control
  // on an engine that reports the session unlocked, and the warning is the only
  // sentence between a reader and the tier that removes every later prompt.
  "page.settings.tier.apply": "Change the level",
  "page.settings.tier.applying": "Changing…",
  "page.settings.tier.allowAllWarning":
    "Every tool request would run without asking, and this session has no control that unsays it.",
  "page.settings.tier.allowAllConfirm": "Allow every request",
  "page.settings.tier.strict": "Ask about everything",
  "page.settings.tier.standard": "Ask about changes",
  "page.settings.tier.acceptEdits": "Allow file edits",
  "page.settings.tier.unrestricted": "Allow everything",
};
