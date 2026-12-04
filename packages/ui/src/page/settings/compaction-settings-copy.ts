/**
 * The wording the compaction settings surface draws, and the keys a host
 * resolves it from.
 *
 * ## Why this module declares its own keys
 *
 * The shared catalogues under `i18n/locales` belong to the copy package, and a
 * settings body may not edit them. So this module names the keys it needs,
 * ships an English default for each one, and takes an override map through the
 * panel props. A host that owns the catalogue resolves these keys to its own
 * locale and passes the result in; a host that has not wired them yet, and
 * every test, gets the defaults. That is the same arrangement the secrets and
 * experiments surfaces use, and it keeps a panel writable and testable before
 * the catalogue keys land.
 *
 * ## Why the keys live under the settings namespace
 *
 * The conversation surface already owns `page.compaction.*` for the compaction
 * panel a reader opens over a transcript: its title, its cancel and its retry
 * are different sentences about a different act. A settings section that reused
 * that prefix would make one surface's sentence the other's the first time the
 * catalogue was resolved. The keys here are therefore under
 * `page.settings.compaction.*`, beside the rest of the settings page's wording.
 *
 * ## Why the keys carry no value slot
 *
 * The stored mode word is drawn beside a generic sentence, not interpolated into
 * one. A template key would make every locale responsible for quoting an engine
 * word, and a missing override would fall back to English anyway; keeping the
 * word in a `<code>` element beside a fixed sentence means a reader sees the
 * same shape in every locale.
 *
 * ## Why the failure sentences are several
 *
 * "Could not be read", "could not be saved", "the connection is gone" and "the
 * engine accepted it but the re-read disagrees" ask the reader to do different
 * things. Folding them into one sentence would tell a reader whose engine is
 * reconnecting to check a value that was never the problem.
 */

import type { useT } from "../../i18n/index.js";

/** Every key the surface needs from the copy package, in draw order. */
export const COMPACTION_COPY_KEYS = [
  "page.settings.compaction.title",
  "page.settings.compaction.description",
  "page.settings.compaction.agentLabel",
  "page.settings.compaction.homeLabel",
  "page.settings.compaction.noAgent",
  "page.settings.compaction.noScope",
  "page.settings.compaction.loading",
  "page.settings.compaction.readFailed",
  "page.settings.compaction.retry",
  "page.settings.compaction.modeLabel",
  "page.settings.compaction.modeSlidingWindow",
  "page.settings.compaction.modeSlidingWindowDescription",
  "page.settings.compaction.modeUnavailable",
  "page.settings.compaction.modeNotSet",
  "page.settings.compaction.percentLabel",
  "page.settings.compaction.percentHint",
  "page.settings.compaction.percentInvalid",
  "page.settings.compaction.percentOutOfRange",
  "page.settings.compaction.promptLabel",
  "page.settings.compaction.clipCharsLabel",
  "page.settings.compaction.notSet",
  "page.settings.compaction.readOnlyNote",
  "page.settings.compaction.save",
  "page.settings.compaction.saving",
  "page.settings.compaction.cancel",
  "page.settings.compaction.working",
  "page.settings.compaction.confirmed",
  "page.settings.compaction.unconfirmed",
  "page.settings.compaction.unconfirmedNoRead",
  "page.settings.compaction.failed",
  "page.settings.compaction.failedRead",
  "page.settings.compaction.disconnected",
  "page.settings.compaction.stale",
  "page.settings.compaction.unchanged",
  "page.settings.compaction.mismatchLabel",
] as const;

/** One key this surface resolves. */
export type CompactionCopyKey = (typeof COMPACTION_COPY_KEYS)[number];

/** The surface's resolved wording: one sentence per key. */
export type CompactionCopy = Readonly<Record<CompactionCopyKey, string>>;

/** The English defaults, used until a host resolves the keys to its locale. */
export const DEFAULT_COMPACTION_COPY: CompactionCopy = Object.freeze({
  "page.settings.compaction.title": "Compaction",
  "page.settings.compaction.description":
    "How much of the conversation one compaction keeps. Both settings are stored on this agent and are read again whenever the agent is shown.",
  "page.settings.compaction.agentLabel": "Agent",
  "page.settings.compaction.homeLabel": "Engine home",
  "page.settings.compaction.noAgent": "Choose an agent to see how its compactions are configured.",
  "page.settings.compaction.noScope": "No engine home is bound yet, so there is nothing to read.",
  "page.settings.compaction.loading": "Reading the compaction settings…",
  "page.settings.compaction.readFailed": "The compaction settings could not be read.",
  "page.settings.compaction.retry": "Read again",
  "page.settings.compaction.modeLabel": "Mode",
  "page.settings.compaction.modeSlidingWindow": "Sliding window",
  "page.settings.compaction.modeSlidingWindowDescription":
    "Older messages are compacted to stay within a token limit.",
  "page.settings.compaction.modeUnavailable":
    "The stored mode is not one this backend can run. This backend runs the sliding window mode only.",
  "page.settings.compaction.modeNotSet": "No mode is stored.",
  "page.settings.compaction.percentLabel": "Compression rate",
  "page.settings.compaction.percentHint":
    "A whole percent between 1 and 100. Each compaction compresses about this much.",
  "page.settings.compaction.percentInvalid": "Enter a whole number.",
  "page.settings.compaction.percentOutOfRange": "Enter a percent between 1 and 100.",
  "page.settings.compaction.promptLabel": "Summarization prompt",
  "page.settings.compaction.clipCharsLabel": "Summary clip length",
  "page.settings.compaction.notSet": "Not set",
  "page.settings.compaction.readOnlyNote":
    "The prompt and the clip length are shown as stored. This panel edits the mode and the rate only.",
  "page.settings.compaction.save": "Save compaction settings",
  "page.settings.compaction.saving": "Saving…",
  "page.settings.compaction.cancel": "Discard changes",
  "page.settings.compaction.working": "Working…",
  "page.settings.compaction.confirmed": "Saved. The agent was read again and states the new value.",
  "page.settings.compaction.unconfirmed":
    "The engine accepted the change, but the read-back does not agree. The stored value is shown again.",
  "page.settings.compaction.unconfirmedNoRead":
    "The change was sent, but the read-back did not arrive, so it is not confirmed. The stored value is shown again.",
  "page.settings.compaction.failed": "The change could not be saved.",
  "page.settings.compaction.failedRead": "The agent could not be read again after the change.",
  "page.settings.compaction.disconnected":
    "The engine is not connected, so nothing was read or saved.",
  "page.settings.compaction.stale": "The agent or engine home changed. Read the settings again.",
  "page.settings.compaction.unchanged": "Change the mode or the rate to save.",
  "page.settings.compaction.mismatchLabel": "The read-back did not confirm:",
});

export function compactionCopyFor(t: ReturnType<typeof useT>): CompactionCopy {
  return {
    "page.settings.compaction.title": t("page.settings.compaction.title"),
    "page.settings.compaction.description": t("page.settings.compaction.description"),
    "page.settings.compaction.agentLabel": t("page.settings.compaction.agentLabel"),
    "page.settings.compaction.homeLabel": t("page.settings.compaction.homeLabel"),
    "page.settings.compaction.noAgent": t("page.settings.compaction.noAgent"),
    "page.settings.compaction.noScope": t("page.settings.compaction.noScope"),
    "page.settings.compaction.loading": t("page.settings.compaction.loading"),
    "page.settings.compaction.readFailed": t("page.settings.compaction.readFailed"),
    "page.settings.compaction.retry": t("page.settings.compaction.retry"),
    "page.settings.compaction.modeLabel": t("page.settings.compaction.modeLabel"),
    "page.settings.compaction.modeSlidingWindow": t("page.settings.compaction.modeSlidingWindow"),
    "page.settings.compaction.modeSlidingWindowDescription": t(
      "page.settings.compaction.modeSlidingWindowDescription",
    ),
    "page.settings.compaction.modeUnavailable": t("page.settings.compaction.modeUnavailable"),
    "page.settings.compaction.modeNotSet": t("page.settings.compaction.modeNotSet"),
    "page.settings.compaction.percentLabel": t("page.settings.compaction.percentLabel"),
    "page.settings.compaction.percentHint": t("page.settings.compaction.percentHint"),
    "page.settings.compaction.percentInvalid": t("page.settings.compaction.percentInvalid"),
    "page.settings.compaction.percentOutOfRange": t("page.settings.compaction.percentOutOfRange"),
    "page.settings.compaction.promptLabel": t("page.settings.compaction.promptLabel"),
    "page.settings.compaction.clipCharsLabel": t("page.settings.compaction.clipCharsLabel"),
    "page.settings.compaction.notSet": t("page.settings.compaction.notSet"),
    "page.settings.compaction.readOnlyNote": t("page.settings.compaction.readOnlyNote"),
    "page.settings.compaction.save": t("page.settings.compaction.save"),
    "page.settings.compaction.saving": t("page.settings.compaction.saving"),
    "page.settings.compaction.cancel": t("page.settings.compaction.cancel"),
    "page.settings.compaction.working": t("page.settings.compaction.working"),
    "page.settings.compaction.confirmed": t("page.settings.compaction.confirmed"),
    "page.settings.compaction.unconfirmed": t("page.settings.compaction.unconfirmed"),
    "page.settings.compaction.unconfirmedNoRead": t("page.settings.compaction.unconfirmedNoRead"),
    "page.settings.compaction.failed": t("page.settings.compaction.failed"),
    "page.settings.compaction.failedRead": t("page.settings.compaction.failedRead"),
    "page.settings.compaction.disconnected": t("page.settings.compaction.disconnected"),
    "page.settings.compaction.stale": t("page.settings.compaction.stale"),
    "page.settings.compaction.unchanged": t("page.settings.compaction.unchanged"),
    "page.settings.compaction.mismatchLabel": t("page.settings.compaction.mismatchLabel"),
  };
}

/** A partial override map: an unsupplied key keeps the English default. */
export type CompactionCopyOverrides = Partial<Record<CompactionCopyKey, string>>;

/**
 * Resolve the surface's wording for one panel.
 *
 * @param overrides the host's resolved keys, when it has them
 * @returns a frozen, complete map
 */
export function resolveCompactionCopy(overrides?: CompactionCopyOverrides): CompactionCopy {
  if (overrides === undefined) return DEFAULT_COMPACTION_COPY;

  const resolved: Record<CompactionCopyKey, string> = { ...DEFAULT_COMPACTION_COPY };
  for (const key of COMPACTION_COPY_KEYS) {
    const value = overrides[key];
    if (value !== undefined) resolved[key] = value;
  }

  return Object.freeze(resolved);
}
