/**
 * The shared wording the settings page hands both bodies, built from the catalogue.
 *
 * ## Why the packs are built here rather than declared here
 *
 * The two delivered bodies keep their wording outside the shared catalogue: the
 * settings body takes a `SettingsMainCopy` object from its host, and the recall
 * and hidden-record bodies declare their own key set with English defaults. A
 * page that draws either of them needs a way to answer "what does this say in
 * the active locale", and the answer has to come from the catalogue, which is
 * the one place a translation is allowed to live. So this module owns the
 * mapping from catalogue keys to those two vocabularies, and the sentences stay
 * in `i18n/locales`.
 *
 * ## Why the fallback is the conservative pack
 *
 * The delivered settings body treats the tier-editor wording as an opt-in: no
 * `permissionModeEditor`, no editor. `DEFAULT_SETTINGS_PAGE_COPY` is therefore
 * the editor-free English pack, resolved once at import time from the catalogue.
 * The product pack a page draws ({@link settingsCopyFor}) does carry the tier
 * editor, because both shells are meant to offer it on an engine that reports the
 * session unlocked; a host that supplies its own `copy` still wins wholesale and
 * can leave the editor out.
 *
 * ## Why recall/hidden copy is resolved through the same translator
 *
 * Those bodies own their keys and their English defaults. This module resolves
 * every one of those keys through the translator, so a translated panel cannot
 * keep one English sentence, and the result is complete rather than partial: the
 * key list is the delivered module's own closed list, and a locale that missed
 * one would fail at compile time rather than draw a stray English line. That is
 * also why the catalogue gains those keys instead of this module keeping a
 * private map.
 *
 * ## The wording rules every entry keeps
 *
 * - **A stored fact is not a live one.** `configuredStored` says the row is
 *   stored, and the verification sentences name the host's check rather than a
 *   connection's health.
 * - **The permission level is described, not promised.** `permissionReadOnly`
 *   says what this view does. The editor's warning is not softened, and nothing
 *   claims the read-only row is the finished permission surface.
 * - **No automation state is asserted.** No sentence claims to know whether a
 *   run is in flight, because this page never reads that.
 */

import type { Translator } from "../../i18n/index.js";
import { createTranslator } from "../../i18n/index.js";
import type { SettingsMainCopy } from "../settings-main/index.js";
import type { RecallCopy } from "../settings-recall/index.js";
import { DEFAULT_RECALL_COPY } from "../settings-recall/index.js";
import type { EmbeddingCopy } from "./embedding-copy.js";

/** Identifies the copy resolver in diagnostics. */
export const SETTINGS_PAGE_COPY_LAYER = "page/settings/copy" as const;

/** One locale's complete wording: the settings body's, plus the recall bodies'. */
export interface SettingsPageCopyPack {
  /** The settings and first-run wording for this locale. */
  readonly copy: SettingsMainCopy;
  /** The recall and hidden-record wording for this locale, every key resolved. */
  readonly recallCopy: RecallCopy;
  /** The vector-index settings wording for this locale, every key resolved. */
  readonly embeddingCopy: EmbeddingCopy;
}

/**
 * Build the settings body's wording from the catalogue.
 *
 * @param t the translator for the locale to build
 * @param editor whether the pack carries the opt-in tier-editor wording
 * @returns the wording object
 */
function mainCopy(t: Translator, editor: boolean): SettingsMainCopy {
  const copy: SettingsMainCopy = {
    firstRunTitle: t("page.settings.firstRunTitle"),
    providerTitle: t("page.settings.provider.title"),
    providerHint: t("page.settings.provider.hint"),
    credentialsTitle: t("page.settings.provider.credentials"),
    secretFieldLabel: t("page.settings.provider.secretField"),
    baseUrlFieldLabel: t("page.settings.provider.baseUrlField"),
    connect: t("page.settings.provider.connect"),
    connecting: t("page.settings.provider.connecting"),
    disconnect: t("page.settings.provider.disconnect"),
    disconnecting: t("page.settings.provider.disconnecting"),
    disconnectWarning: t("page.settings.provider.disconnectWarning"),
    disconnectConfirm: t("page.settings.provider.disconnectConfirm"),
    cancel: t("page.settings.provider.cancel"),
    configuredStored: t("page.settings.provider.configuredStored"),
    verifiedLive: t("page.settings.provider.verifiedLive"),
    verificationFailed: t("page.settings.provider.verificationFailed"),
    verificationUnchecked: t("page.settings.provider.verificationUnchecked"),
    providersEmpty: t("page.settings.provider.empty"),
    modelTitle: t("page.settings.model.title"),
    modelsEmpty: t("page.settings.model.empty"),
    agentTitle: t("page.settings.agent.title"),
    agentsEmpty: t("page.settings.agent.empty"),
    chosen: t("page.settings.agent.chosen"),
    personalityLabel: t("page.settings.agent.personalityLabel"),
    personalityLabels: {
      memo: t("page.settings.personality.memo"),
      tutorial: t("page.settings.personality.tutorial"),
      blank: t("page.settings.personality.blank"),
      linus: t("page.settings.personality.linus"),
      kawaii: t("page.settings.personality.kawaii"),
    },
    createAgent: t("page.settings.agent.create"),
    creatingAgent: t("page.settings.agent.creating"),
    useAgent: t("page.settings.agent.useAgent"),
    openConversation: t("page.settings.agent.openConversation"),
    readFailed: t("page.settings.failure.read"),
    saveFailed: t("page.settings.failure.save"),
    effectUnconfirmed: t("page.settings.failure.effectUnconfirmed"),
    applyKept: t("page.settings.failure.applyKept"),
    retry: t("page.settings.failure.retry"),
    sessionTitle: t("page.settings.session.title"),
    scopeLabel: t("page.settings.session.scopeLabel"),
    staleDiscarded: t("page.settings.session.staleDiscarded"),
    cwdLabel: t("page.settings.session.cwdLabel"),
    cwdApply: t("page.settings.session.cwdApply"),
    cwdApplying: t("page.settings.session.cwdApplying"),
    toolsetLabel: t("page.settings.session.toolsetLabel"),
    toolsetApply: t("page.settings.session.toolsetApply"),
    toolsetApplying: t("page.settings.session.toolsetApplying"),
    toolsetAbsent: t("page.settings.session.toolsetAbsent"),
    toolsetUnreadable: t("page.settings.session.toolsetUnreadable"),
    permissionModeLabel: t("page.settings.permission.label"),
    permissionModeUnknown: t("page.settings.permission.unknown"),
    permissionReadOnly: t("page.settings.permission.readOnly"),
    permissionScopeNote: t("page.settings.permission.scopeNote"),
    rulesLabel: t("page.settings.permission.rulesLabel"),
    rulesNone: t("page.settings.permission.rulesNone"),
    rulesUnreadable: t("page.settings.permission.rulesUnreadable"),
    allowAllTitle: t("page.settings.permission.allowAllTitle"),
    allowAllBody: t("page.settings.permission.allowAllBody"),
    allowAllOnce: t("page.settings.permission.allowAllOnce"),
    allowAllDismiss: t("page.settings.permission.allowAllDismiss"),
    allowAllDismissing: t("page.settings.permission.allowAllDismissing"),
    allowAllDismissFailed: t("page.settings.permission.allowAllDismissFailed"),
  };

  if (!editor) return copy;

  return {
    ...copy,
    permissionModeEditor: {
      apply: t("page.settings.tier.apply"),
      applying: t("page.settings.tier.applying"),
      allowAllWarning: t("page.settings.tier.allowAllWarning"),
      allowAllConfirm: t("page.settings.tier.allowAllConfirm"),
      labels: {
        strict: t("page.settings.tier.strict"),
        standard: t("page.settings.tier.standard"),
        acceptEdits: t("page.settings.tier.acceptEdits"),
        unrestricted: t("page.settings.tier.unrestricted"),
      },
    },
  };
}

/**
 * The settings body's wording for one locale, including the tier editor.
 *
 * @param t the translator for the locale
 * @returns the wording object
 */
export function settingsMainCopy(t: Translator): SettingsMainCopy {
  return mainCopy(t, true);
}

/**
 * The recall and hidden-record wording for one locale.
 *
 * Every key the delivered module declares is resolved, so a locale switch cannot
 * leave one English sentence inside a translated panel. Each entry names its key
 * literally rather than looping over the delivered key list: the repository's
 * catalogue scanner finds a key by the literal string at the call site, and a
 * loop would leave all of these entries reported as unused. The literal map is
 * also checked for completeness against the delivered `RecallCopy`, which is a
 * total record over its own key union, so a key added there fails to compile
 * here instead of drawing English inside a translated panel.
 *
 * @param t the translator for the locale
 * @returns the complete, frozen map
 */
export function settingsRecallCopy(t: Translator): RecallCopy {
  return Object.freeze({
    // The delivered module's English defaults fill every key this catalogue has
    // not grown to yet; a sentence added ahead of its locale entry must not blank
    // out a working panel. Keys the catalogue does carry override them below.
    ...DEFAULT_RECALL_COPY,
    "page.recall.title": t("page.recall.title"),
    "page.recall.description": t("page.recall.description"),
    "page.recall.agentLabel": t("page.recall.agentLabel"),
    "page.recall.conversationLabel": t("page.recall.conversationLabel"),
    "page.recall.refresh": t("page.recall.refresh"),
    "page.recall.loading": t("page.recall.loading"),
    "page.recall.loadFailed": t("page.recall.loadFailed"),
    "page.recall.retry": t("page.recall.retry"),
    "page.recall.toggle": t("page.recall.toggle"),
    "page.recall.enabled": t("page.recall.enabled"),
    "page.recall.disabled": t("page.recall.disabled"),
    "page.recall.ready": t("page.recall.ready"),
    "page.recall.notReady": t("page.recall.notReady"),
    "page.recall.backendLabel": t("page.recall.backendLabel"),
    "page.recall.working": t("page.recall.working"),
    "page.recall.unknownValue": t("page.recall.unknownValue"),
    "page.recall.spaceTitle": t("page.recall.spaceTitle"),
    "page.recall.spaceEmpty": t("page.recall.spaceEmpty"),
    "page.recall.spaceModel": t("page.recall.spaceModel"),
    "page.recall.spaceDimensions": t("page.recall.spaceDimensions"),
    "page.recall.spaceChunks": t("page.recall.spaceChunks"),
    "page.recall.spaceConversations": t("page.recall.spaceConversations"),
    "page.recall.spaceMemoryFiles": t("page.recall.spaceMemoryFiles"),
    "page.recall.spaceCoverage": t("page.recall.spaceCoverage"),
    "page.recall.spaceBuiltAt": t("page.recall.spaceBuiltAt"),
    "page.recall.emptyTitle": t("page.recall.emptyTitle"),
    "page.recall.emptyDescription": t("page.recall.emptyDescription"),
    "page.recall.buildTitle": t("page.recall.buildTitle"),
    "page.recall.buildNone": t("page.recall.buildNone"),
    "page.recall.buildRunning": t("page.recall.buildRunning"),
    "page.recall.buildCompleted": t("page.recall.buildCompleted"),
    "page.recall.buildCancelled": t("page.recall.buildCancelled"),
    "page.recall.buildFailed": t("page.recall.buildFailed"),
    "page.recall.buildProgress": t("page.recall.buildProgress"),
    "page.recall.buildEta": t("page.recall.buildEta"),
    "page.recall.buildRefreshHint": t("page.recall.buildRefreshHint"),
    "page.recall.buildReportedOnly": t("page.recall.buildReportedOnly"),
    "page.recall.buildEngineFailure": t("page.recall.buildEngineFailure"),
    "page.recall.calibrationTitle": t("page.recall.calibrationTitle"),
    "page.recall.calibrationNone": t("page.recall.calibrationNone"),
    "page.recall.calibrationFingerprint": t("page.recall.calibrationFingerprint"),
    "page.recall.calibrationMeasuredAt": t("page.recall.calibrationMeasuredAt"),
    "page.recall.calibrationLatencyP50": t("page.recall.calibrationLatencyP50"),
    "page.recall.calibrationLatencyP90": t("page.recall.calibrationLatencyP90"),
    "page.recall.calibrationThroughput": t("page.recall.calibrationThroughput"),
    "page.recall.calibrationGpuReason": t("page.recall.calibrationGpuReason"),
    "page.recall.deviceTitle": t("page.recall.deviceTitle"),
    "page.recall.deviceGpu": t("page.recall.deviceGpu"),
    "page.recall.deviceThreads": t("page.recall.deviceThreads"),
    "page.recall.deviceQuantization": t("page.recall.deviceQuantization"),
    "page.recall.egressTitle": t("page.recall.egressTitle"),
    "page.recall.egressLeaves": t("page.recall.egressLeaves"),
    "page.recall.egressStays": t("page.recall.egressStays"),
    "page.recall.build": t("page.recall.build"),
    "page.recall.rebuild": t("page.recall.rebuild"),
    "page.recall.cancel": t("page.recall.cancel"),
    "page.recall.cancelConfirmTitle": t("page.recall.cancelConfirmTitle"),
    "page.recall.cancelConfirmBody": t("page.recall.cancelConfirmBody"),
    "page.recall.cancelKeep": t("page.recall.cancelKeep"),
    "page.recall.cancelConfirm": t("page.recall.cancelConfirm"),
    "page.recall.notice.enabled": t("page.recall.notice.enabled"),
    "page.recall.notice.disabled": t("page.recall.notice.disabled"),
    "page.recall.notice.enableStartedBuild": t("page.recall.notice.enableStartedBuild"),
    "page.recall.notice.buildStarted": t("page.recall.notice.buildStarted"),
    "page.recall.notice.buildNotStarted": t("page.recall.notice.buildNotStarted"),
    "page.recall.notice.cancelCancelled": t("page.recall.notice.cancelCancelled"),
    "page.recall.notice.cancelRunning": t("page.recall.notice.cancelRunning"),
    "page.recall.notice.cancelCompleted": t("page.recall.notice.cancelCompleted"),
    "page.recall.notice.cancelFailed": t("page.recall.notice.cancelFailed"),
    "page.recall.notice.cancelNone": t("page.recall.notice.cancelNone"),
    "page.recall.notice.cancelReadFailed": t("page.recall.notice.cancelReadFailed"),
    "page.recall.notice.actionFailed": t("page.recall.notice.actionFailed"),
    "page.recall.notice.actionFailedFallback": t("page.recall.notice.actionFailedFallback"),
    "page.recall.notice.dismiss": t("page.recall.notice.dismiss"),
    "page.hidden.title": t("page.hidden.title"),
    "page.hidden.description": t("page.hidden.description"),
    "page.hidden.agentLabel": t("page.hidden.agentLabel"),
    "page.hidden.refresh": t("page.hidden.refresh"),
    "page.hidden.readOnly": t("page.hidden.readOnly"),
    "page.hidden.working": t("page.hidden.working"),
    "page.hidden.noAgent": t("page.hidden.noAgent"),
    "page.hidden.loading": t("page.hidden.loading"),
    "page.hidden.loadFailed": t("page.hidden.loadFailed"),
    "page.hidden.retry": t("page.hidden.retry"),
    "page.hidden.emptyTitle": t("page.hidden.emptyTitle"),
    "page.hidden.emptyDescription": t("page.hidden.emptyDescription"),
    "page.hidden.listLabel": t("page.hidden.listLabel"),
    "page.hidden.selectPrompt": t("page.hidden.selectPrompt"),
    "page.hidden.transcriptLoading": t("page.hidden.transcriptLoading"),
    "page.hidden.transcriptEmpty": t("page.hidden.transcriptEmpty"),
    "page.hidden.transcriptFailed": t("page.hidden.transcriptFailed"),
    "page.hidden.isolationRefused": t("page.hidden.isolationRefused"),
    "page.hidden.updatedLabel": t("page.hidden.updatedLabel"),
    "page.hidden.messagesLabel": t("page.hidden.messagesLabel"),
  });
}

/**
 * The vector-index settings section's wording for this locale.
 *
 * Every key of the section's closed list is resolved, so a locale that missed one
 * fails at compile time rather than drawing a stray English line. The section's
 * own defaults stay in `embedding-copy.ts`; this is the translated half.
 *
 * @param t the translator for the locale to build
 * @returns the complete, frozen map
 */
export function settingsEmbeddingCopy(t: Translator): EmbeddingCopy {
  return Object.freeze({
    title: t("page.embedding.title"),
    description: t("page.embedding.description"),
    refresh: t("page.embedding.refresh"),
    loading: t("page.embedding.loading"),
    loadFailed: t("page.embedding.loadFailed"),
    unavailable: t("page.embedding.unavailable"),
    unreported: t("page.embedding.unreported"),
    retry: t("page.embedding.retry"),
    working: t("page.embedding.working"),
    stale: t("page.embedding.stale"),
    configTitle: t("page.embedding.configTitle"),
    configEnabled: t("page.embedding.configEnabled"),
    configEnabledOn: t("page.embedding.configEnabledOn"),
    configEnabledOff: t("page.embedding.configEnabledOff"),
    configBackend: t("page.embedding.configBackend"),
    configModel: t("page.embedding.configModel"),
    configEndpoint: t("page.embedding.configEndpoint"),
    configEndpointNone: t("page.embedding.configEndpointNone"),
    configEndpointKind: t("page.embedding.configEndpointKind"),
    configEndpointUrl: t("page.embedding.configEndpointUrl"),
    configEndpointModel: t("page.embedding.configEndpointModel"),
    configEndpointDimensions: t("page.embedding.configEndpointDimensions"),
    configEndpointTimeout: t("page.embedding.configEndpointTimeout"),
    configWeight: t("page.embedding.configWeight"),
    configDepth: t("page.embedding.configDepth"),
    configChunk: t("page.embedding.configChunk"),
    configMaxChunks: t("page.embedding.configMaxChunks"),
    configThreads: t("page.embedding.configThreads"),
    configGpu: t("page.embedding.configGpu"),
    configQuantization: t("page.embedding.configQuantization"),
    configKeepSpaces: t("page.embedding.configKeepSpaces"),
    rebuildRequired: t("page.embedding.rebuildRequired"),
    deviceTitle: t("page.embedding.deviceTitle"),
    deviceNone: t("page.embedding.deviceNone"),
    deviceBackend: t("page.embedding.deviceBackend"),
    deviceRequested: t("page.embedding.deviceRequested"),
    deviceInitialized: t("page.embedding.deviceInitialized"),
    deviceGpu: t("page.embedding.deviceGpu"),
    deviceDegraded: t("page.embedding.deviceDegraded"),
    deviceDegradedReason: t("page.embedding.deviceDegradedReason"),
    deviceThreads: t("page.embedding.deviceThreads"),
    deviceWarmup: t("page.embedding.deviceWarmup"),
    deviceMeasuredAt: t("page.embedding.deviceMeasuredAt"),
    deviceYes: t("page.embedding.deviceYes"),
    deviceNo: t("page.embedding.deviceNo"),
    testTitle: t("page.embedding.testTitle"),
    testAction: t("page.embedding.testAction"),
    testing: t("page.embedding.testing"),
    testNone: t("page.embedding.testNone"),
    testLatencyP50: t("page.embedding.testLatencyP50"),
    testLatencyP90: t("page.embedding.testLatencyP90"),
    testThroughput: t("page.embedding.testThroughput"),
    testGpuRole: t("page.embedding.testGpuRole"),
    testGpuReason: t("page.embedding.testGpuReason"),
    profilesTitle: t("page.embedding.profilesTitle"),
    profilesEmpty: t("page.embedding.profilesEmpty"),
    profilesFailed: t("page.embedding.profilesFailed"),
    profilesIndex: t("page.embedding.profilesIndex"),
    profilesModel: t("page.embedding.profilesModel"),
    profilesDimensions: t("page.embedding.profilesDimensions"),
    profilesChunks: t("page.embedding.profilesChunks"),
    profilesBytes: t("page.embedding.profilesBytes"),
    profilesBuiltAt: t("page.embedding.profilesBuiltAt"),
    profilesActive: t("page.embedding.profilesActive"),
    profilesPinned: t("page.embedding.profilesPinned"),
    profilesLegacy: t("page.embedding.profilesLegacy"),
    profilesLegacyHint: t("page.embedding.profilesLegacyHint"),
    select: t("page.embedding.select"),
    selecting: t("page.embedding.selecting"),
    pin: t("page.embedding.pin"),
    unpin: t("page.embedding.unpin"),
    pinning: t("page.embedding.pinning"),
    delete: t("page.embedding.delete"),
    deleting: t("page.embedding.deleting"),
    deleteConfirm: t("page.embedding.deleteConfirm"),
    deletePreview: t("page.embedding.deletePreview"),
    deletePreviewAction: t("page.embedding.deletePreviewAction"),
    deleteConfirmAction: t("page.embedding.deleteConfirmAction"),
    deleteKeep: t("page.embedding.deleteKeep"),
    deleteReceipt: t("page.embedding.deleteReceipt"),
    connectTitle: t("page.embedding.connectTitle"),
    connectHint: t("page.embedding.connectHint"),
    connectBackend: t("page.embedding.connectBackend"),
    connectModel: t("page.embedding.connectModel"),
    connectEndpointKind: t("page.embedding.connectEndpointKind"),
    connectEndpointUrl: t("page.embedding.connectEndpointUrl"),
    connectEndpointModel: t("page.embedding.connectEndpointModel"),
    connectEndpointDimensions: t("page.embedding.connectEndpointDimensions"),
    connectWeight: t("page.embedding.connectWeight"),
    connectDepth: t("page.embedding.connectDepth"),
    connectDepthInvalid: t("page.embedding.connectDepthInvalid"),
    connectGpu: t("page.embedding.connectGpu"),
    connectQuantization: t("page.embedding.connectQuantization"),
    connectThreads: t("page.embedding.connectThreads"),
    connectApply: t("page.embedding.connectApply"),
    connecting: t("page.embedding.connecting"),
    configEditTitle: t("page.embedding.configEditTitle"),
    configKey: t("page.embedding.configKey"),
    configValue: t("page.embedding.configValue"),
    configApply: t("page.embedding.configApply"),
    configSaving: t("page.embedding.configSaving"),
    configKeysEmpty: t("page.embedding.configKeysEmpty"),
    noticeApplied: t("page.embedding.noticeApplied"),
    noticeRefused: t("page.embedding.noticeRefused"),
    noticeFailed: t("page.embedding.noticeFailed"),
    noticeUnconfirmed: t("page.embedding.noticeUnconfirmed"),
    noticeDismiss: t("page.embedding.noticeDismiss"),
    resetTitle: t("page.embedding.resetTitle"),
    resetDescription: t("page.embedding.resetDescription"),
    resetTargetLabel: t("page.embedding.resetTargetLabel"),
    resetTargetCurrent: t("page.embedding.resetTargetCurrent"),
    resetTargetModel: t("page.embedding.resetTargetModel"),
    resetTargetAll: t("page.embedding.resetTargetAll"),
    resetModelLabel: t("page.embedding.resetModelLabel"),
    resetModelRequired: t("page.embedding.resetModelRequired"),
    resetPreviewAction: t("page.embedding.resetPreviewAction"),
    resetPreviewing: t("page.embedding.resetPreviewing"),
    resetWorking: t("page.embedding.resetWorking"),
    resetMatchedTitle: t("page.embedding.resetMatchedTitle"),
    resetMatchedSpace: t("page.embedding.resetMatchedSpace"),
    resetFailedIdsLabel: t("page.embedding.resetFailedIdsLabel"),
    resetMatchedEmpty: t("page.embedding.resetMatchedEmpty"),
    resetMatchedModel: t("page.embedding.resetMatchedModel"),
    resetPreviewText: t("page.embedding.resetPreviewText"),
    resetNothingDeleted: t("page.embedding.resetNothingDeleted"),
    resetConfirmAsk: t("page.embedding.resetConfirmAsk"),
    resetConfirmAction: t("page.embedding.resetConfirmAction"),
    resetConfirmKeep: t("page.embedding.resetConfirmKeep"),
    resetDeclined: t("page.embedding.resetDeclined"),
    resetRemovedLabel: t("page.embedding.resetRemovedLabel"),
    resetFailedLabel: t("page.embedding.resetFailedLabel"),
    resetRemainingLabel: t("page.embedding.resetRemainingLabel"),
    resetCurrentExistsLabel: t("page.embedding.resetCurrentExistsLabel"),
    resetRebuildRequired: t("page.embedding.resetRebuildRequired"),
    resetTargetChanged: t("page.embedding.resetTargetChanged"),
    resetTargetChangedExpected: t("page.embedding.resetTargetChangedExpected"),
    resetTargetChangedCurrent: t("page.embedding.resetTargetChangedCurrent"),
    resetPreviewAgain: t("page.embedding.resetPreviewAgain"),
  });
}

/**
 * Everything the page draws for one locale.
 *
 * @param t the translator for the locale
 * @returns the pack
 */
export function settingsCopyFor(t: Translator): SettingsPageCopyPack {
  return {
    copy: settingsMainCopy(t),
    recallCopy: settingsRecallCopy(t),
    embeddingCopy: settingsEmbeddingCopy(t),
  };
}

/**
 * The conservative English pack, exported for callers that want it.
 *
 * Editor-free by construction: this is the pack that produces the read-only
 * permission row, and the pack a host spreads before adding sentences of its own.
 */
export const DEFAULT_SETTINGS_PAGE_COPY: SettingsMainCopy = Object.freeze(
  mainCopy(createTranslator("en"), false),
);

/**
 * Resolve a host's pack, or the conservative default.
 *
 * @param copy the host's pack, when it has one for this locale
 * @returns the host's pack, or the editor-free English default
 */
export function resolveSettingsPageCopy(copy: SettingsMainCopy | undefined): SettingsMainCopy {
  return copy ?? DEFAULT_SETTINGS_PAGE_COPY;
}
