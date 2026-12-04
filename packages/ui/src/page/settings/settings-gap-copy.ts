/**
 * The wording the secrets and experiments gaps draw, and the keys a host
 * resolves it from.
 *
 * ## Why this module declares its own keys instead of asking the catalogue
 *
 * The shared catalogues under `i18n/locales` belong to the copy package, and a
 * settings body may not edit them. So this module names the keys it needs,
 * ships an English default for each one, and takes an override map through the
 * panel props. A host that owns the catalogue resolves these keys to its own
 * locale and passes the result in; a host that has not wired them yet, and every
 * test, gets the defaults. That is the same arrangement the recall bodies use,
 * and it is what lets a panel be written and tested before the catalogue keys
 * land.
 *
 * ## Why the two surfaces keep separate key namespaces
 *
 * The secrets surface and the experiments surface are independent facts: one is
 * a per-agent resource list, the other is a device-wide switchboard. A shared
 * namespace would eventually make one surface's sentence the other's, and a
 * translation reviewer would have no way to see which surface a key belongs to.
 * The namespaces are therefore per surface, and the keys follow the catalogue's
 * grammar so they can be copied into `en` and `zh-CN` unchanged.
 *
 * ## Why no value carries a secret
 *
 * A sentence in this file may name a key, never a value. The panel that draws
 * these sentences never receives a value from a read, and the one value the
 * reader types is handed to the host and forgotten. That is why no key here is
 * shaped like a template with a value slot: there would be nothing to fill it
 * with.
 */

import type { useT } from "../../i18n/index.js";

/** Every key the secrets surface needs from the copy package, in draw order. */
export const SECRET_COPY_KEYS = [
  "page.secrets.title",
  "page.secrets.description",
  "page.secrets.agentLabel",
  "page.secrets.noAgent",
  "page.secrets.loading",
  "page.secrets.readFailed",
  "page.secrets.retry",
  "page.secrets.empty",
  "page.secrets.listLabel",
  "page.secrets.stored",
  "page.secrets.valueNotice",
  "page.secrets.addTitle",
  "page.secrets.nameLabel",
  "page.secrets.valueLabel",
  "page.secrets.valueHint",
  "page.secrets.add",
  "page.secrets.saving",
  "page.secrets.remove",
  "page.secrets.removing",
  "page.secrets.applied",
  "page.secrets.unconfirmed",
  "page.secrets.mismatchLabel",
  "page.secrets.saveFailed",
  "page.secrets.working",
] as const;

/** One key the secrets surface resolves. */
export type SecretCopyKey = (typeof SECRET_COPY_KEYS)[number];

/** The secrets surface's resolved wording: one sentence per key. */
export type SecretCopy = Readonly<Record<SecretCopyKey, string>>;

/** The English defaults, used until a host resolves the keys to its locale. */
export const DEFAULT_SECRET_COPY: SecretCopy = Object.freeze({
  "page.secrets.title": "Agent secrets",
  "page.secrets.description":
    "The key names this agent stores. A value is written once and is never read back into this page.",
  "page.secrets.agentLabel": "Agent",
  "page.secrets.noAgent": "Open a conversation to choose the agent whose secrets you are editing.",
  "page.secrets.loading": "Reading the secret key names…",
  "page.secrets.readFailed": "The secret key names could not be read.",
  "page.secrets.retry": "Read again",
  "page.secrets.empty": "This agent stores no secret keys.",
  "page.secrets.listLabel": "Stored key names",
  "page.secrets.stored": "Stored",
  "page.secrets.valueNotice": "Values are never shown: only key names and whether one is stored.",
  "page.secrets.addTitle": "Add or replace one key",
  "page.secrets.nameLabel": "Key name",
  "page.secrets.valueLabel": "Value",
  "page.secrets.valueHint": "The value is sent once and is not shown again.",
  "page.secrets.add": "Save key",
  "page.secrets.saving": "Saving…",
  "page.secrets.remove": "Remove",
  "page.secrets.removing": "Removing…",
  "page.secrets.applied": "Saved. The key list was re-read and agrees.",
  "page.secrets.unconfirmed": "The engine accepted the change, but the re-read does not agree yet.",
  "page.secrets.mismatchLabel": "Keys the re-read did not confirm:",
  "page.secrets.saveFailed": "The change could not be saved.",
  "page.secrets.working": "Working…",
});

/** A partial override map: an unsupplied key keeps the English default. */
export type SecretCopyOverrides = Partial<Record<SecretCopyKey, string>>;

/**
 * Resolve the secrets wording for one panel.
 *
 * @param overrides the host's resolved keys, when it has them
 * @returns a frozen, complete map
 */
export function resolveSecretCopy(overrides?: SecretCopyOverrides): SecretCopy {
  if (overrides === undefined) return DEFAULT_SECRET_COPY;

  const resolved: Record<SecretCopyKey, string> = { ...DEFAULT_SECRET_COPY };
  for (const key of SECRET_COPY_KEYS) {
    const value = overrides[key];
    if (value !== undefined) resolved[key] = value;
  }

  return Object.freeze(resolved);
}

/** Every key the experiments surface needs, in draw order. */
export const EXPERIMENT_COPY_KEYS = [
  "page.experiments.title",
  "page.experiments.description",
  "page.experiments.deviceWide",
  "page.experiments.loading",
  "page.experiments.readFailed",
  "page.experiments.retry",
  "page.experiments.empty",
  "page.experiments.envVarLabel",
  "page.experiments.sourceOverride",
  "page.experiments.sourceEnv",
  "page.experiments.sourceDefault",
  "page.experiments.applied",
  "page.experiments.unconfirmed",
  "page.experiments.mismatchLabel",
  "page.experiments.saveFailed",
  "page.experiments.working",
] as const;

/** One key the experiments surface resolves. */
export type ExperimentCopyKey = (typeof EXPERIMENT_COPY_KEYS)[number];

/** The experiments surface's resolved wording: one sentence per key. */
export type ExperimentCopy = Readonly<Record<ExperimentCopyKey, string>>;

/** The English defaults, used until a host resolves the keys to its locale. */
export const DEFAULT_EXPERIMENT_COPY: ExperimentCopy = Object.freeze({
  "page.experiments.title": "Experiments",
  "page.experiments.description":
    "Feature switches the engine reports for this device. Every agent and workspace here reads the same switchboard.",
  "page.experiments.deviceWide": "Device-wide",
  "page.experiments.loading": "Reading the experiments…",
  "page.experiments.readFailed": "The experiments could not be read.",
  "page.experiments.retry": "Read again",
  "page.experiments.empty": "This engine reports no experiments.",
  "page.experiments.envVarLabel": "Environment variable",
  "page.experiments.sourceOverride": "Set here",
  "page.experiments.sourceEnv": "From the environment",
  "page.experiments.sourceDefault": "Engine default",
  "page.experiments.applied": "Saved. The switchboard was re-read and agrees.",
  "page.experiments.unconfirmed":
    "The engine accepted the change, but the re-read does not agree yet.",
  "page.experiments.mismatchLabel": "Switches the re-read did not confirm:",
  "page.experiments.saveFailed": "The change could not be saved.",
  "page.experiments.working": "Working…",
});

/** A partial override map: an unsupplied key keeps the English default. */
export type ExperimentCopyOverrides = Partial<Record<ExperimentCopyKey, string>>;

/**
 * Resolve the experiments wording for one panel.
 *
 * @param overrides the host's resolved keys, when it has them
 * @returns a frozen, complete map
 */
export function resolveExperimentCopy(overrides?: ExperimentCopyOverrides): ExperimentCopy {
  if (overrides === undefined) return DEFAULT_EXPERIMENT_COPY;

  const resolved: Record<ExperimentCopyKey, string> = { ...DEFAULT_EXPERIMENT_COPY };
  for (const key of EXPERIMENT_COPY_KEYS) {
    const value = overrides[key];
    if (value !== undefined) resolved[key] = value;
  }

  return Object.freeze(resolved);
}

export function secretCopyFor(t: ReturnType<typeof useT>): SecretCopy {
  return {
    "page.secrets.title": t("page.secrets.title"),
    "page.secrets.description": t("page.secrets.description"),
    "page.secrets.agentLabel": t("page.secrets.agentLabel"),
    "page.secrets.noAgent": t("page.secrets.noAgent"),
    "page.secrets.loading": t("page.secrets.loading"),
    "page.secrets.readFailed": t("page.secrets.readFailed"),
    "page.secrets.retry": t("page.secrets.retry"),
    "page.secrets.empty": t("page.secrets.empty"),
    "page.secrets.listLabel": t("page.secrets.listLabel"),
    "page.secrets.stored": t("page.secrets.stored"),
    "page.secrets.valueNotice": t("page.secrets.valueNotice"),
    "page.secrets.addTitle": t("page.secrets.addTitle"),
    "page.secrets.nameLabel": t("page.secrets.nameLabel"),
    "page.secrets.valueLabel": t("page.secrets.valueLabel"),
    "page.secrets.valueHint": t("page.secrets.valueHint"),
    "page.secrets.add": t("page.secrets.add"),
    "page.secrets.saving": t("page.secrets.saving"),
    "page.secrets.remove": t("page.secrets.remove"),
    "page.secrets.removing": t("page.secrets.removing"),
    "page.secrets.applied": t("page.secrets.applied"),
    "page.secrets.unconfirmed": t("page.secrets.unconfirmed"),
    "page.secrets.mismatchLabel": t("page.secrets.mismatchLabel"),
    "page.secrets.saveFailed": t("page.secrets.saveFailed"),
    "page.secrets.working": t("page.secrets.working"),
  };
}

export function experimentCopyFor(t: ReturnType<typeof useT>): ExperimentCopy {
  return {
    "page.experiments.title": t("page.experiments.title"),
    "page.experiments.description": t("page.experiments.description"),
    "page.experiments.deviceWide": t("page.experiments.deviceWide"),
    "page.experiments.loading": t("page.experiments.loading"),
    "page.experiments.readFailed": t("page.experiments.readFailed"),
    "page.experiments.retry": t("page.experiments.retry"),
    "page.experiments.empty": t("page.experiments.empty"),
    "page.experiments.envVarLabel": t("page.experiments.envVarLabel"),
    "page.experiments.sourceOverride": t("page.experiments.sourceOverride"),
    "page.experiments.sourceEnv": t("page.experiments.sourceEnv"),
    "page.experiments.sourceDefault": t("page.experiments.sourceDefault"),
    "page.experiments.applied": t("page.experiments.applied"),
    "page.experiments.unconfirmed": t("page.experiments.unconfirmed"),
    "page.experiments.mismatchLabel": t("page.experiments.mismatchLabel"),
    "page.experiments.saveFailed": t("page.experiments.saveFailed"),
    "page.experiments.working": t("page.experiments.working"),
  };
}
