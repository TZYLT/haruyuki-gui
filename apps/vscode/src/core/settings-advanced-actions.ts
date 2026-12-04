/**
 * The core child's secrets and experiments actions, split out of the settings
 * action host.
 *
 * ## Why this is its own module
 *
 * The settings host answers the page's provider, model, agent, session, recall,
 * hidden-record and usage verbs. Secrets and experiments arrived later as two
 * more groups with their own scope rule -- a secret list belongs to one agent,
 * the experiment switchboard belongs to the device -- and their pages must never
 * see a plaintext value. Keeping them beside the rest made one switch answer two
 * questions; this module owns the new question and the host keeps one call site.
 *
 * ## The two fences
 *
 * A page request can outlive the surface it was made for. Secrets are refused
 * when the agent named in the request is not the agent this document is bound to,
 * and every verb that reaches the engine is fenced again afterwards: if the
 * connection generation changed while the answer was travelling, the answer is
 * reported as stale rather than drawn as the current state. A write that
 * finished against another engine lifetime is never called saved.
 *
 * ## What never travels
 *
 * The shared action decodes the engine's plaintext pairs into key names before
 * this module sees them, so nothing here can echo a value. The one value a
 * reader types arrives in the apply batch, is validated against the same bounds
 * the shared action uses, and leaves in the request. Every failure carries a
 * fixed sentence; the engine's own text is not copied.
 */

import {
  createAgentAdvancedSettings,
  type AgentAdvancedFailure,
  type AgentAdvancedSettingsActions,
  type AgentAdvancedSettingsPorts,
} from "@haruyuki/core";
import type { SettingsFailure, Settled } from "@haruyuki/ui";

/** Most keys one batch may touch, matching the shared action's bound. */
const MAX_SECRET_BATCH = 64;

/** Longest secret name this host accepts. */
export const ADVANCED_MAX_SECRET_NAME = 256;

/** Longest secret value this host will carry to the engine. */
const MAX_SECRET_VALUE = 16_384;

/** The fixed sentence for a request tagged with another connection. */
const STALE_SENTENCE = "The connection changed; reload the settings and try again.";

/** The fixed sentence for a malformed request this host cannot run. */
const MALFORMED_SENTENCE = "That settings request could not be read.";

/** Whether a key is data rather than a prototype hook. */
function isPlainKey(key: string): boolean {
  return key !== "__proto__" && key !== "constructor" && key !== "prototype";
}

/** A plain record, or `null`. */
function objectOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A bounded non-empty id, or `null`. */
function idOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" && value.length <= ADVANCED_MAX_SECRET_NAME
    ? value
    : null;
}

/** One page failure with a fixed sentence. */
function pageFailure<T>(phase: SettingsFailure["phase"], detail: string): Settled<T> {
  return { ok: false, failure: { phase, detail } };
}

/**
 * Map one shared advanced-settings failure onto the page's settled shape.
 *
 * A `mismatch` is an accepted request whose own reply disagreed with it, which
 * the page draws as an unconfirmed effect rather than a failed save. The
 * sentence was written by the shared action.
 */
function settledFailure<T>(
  phase: SettingsFailure["phase"],
  failure: AgentAdvancedFailure,
): Settled<T> {
  return {
    ok: false,
    failure: { phase: failure.code === "mismatch" ? "effect" : phase, detail: failure.detail },
  };
}

/**
 * Read one secret batch out of the child's untrusted text.
 *
 * The extension host already validated the page's message, and the child
 * validates it again: the document cannot be assumed to be the build that
 * shipped, and this is the one payload that carries a typed value. The bounds
 * are the shared action's own, so a batch this reader accepts is one the action
 * will also accept.
 *
 * @param value the unread parameters
 * @returns the batch, or `null` when it is not one
 */
export function secretBatchOf(value: unknown): {
  readonly agentId: string;
  readonly set: Record<string, string>;
  readonly unset: string[];
} | null {
  const record = objectOf(value);
  if (record === null) return null;

  const agentId = idOf(record["agentId"]);
  const typed = objectOf(record["set"]);
  const removed = record["unset"];

  if (agentId === null || typed === null || !Array.isArray(removed)) return null;

  const entries = Object.entries(typed);
  if (entries.length + removed.length > MAX_SECRET_BATCH) return null;

  const set: Record<string, string> = {};

  for (const [key, entry] of entries) {
    if (key.length === 0 || key.length > ADVANCED_MAX_SECRET_NAME || !isPlainKey(key)) return null;
    if (typeof entry !== "string" || entry.length > MAX_SECRET_VALUE) return null;

    set[key] = entry;
  }

  const unset: string[] = [];

  for (const entry of removed) {
    if (
      typeof entry !== "string" ||
      entry.length === 0 ||
      entry.length > ADVANCED_MAX_SECRET_NAME
    ) {
      return null;
    }
    if (!isPlainKey(entry)) return null;

    unset.push(entry);
  }

  if (entries.length === 0 && unset.length === 0) return null;

  return { agentId, set, unset };
}

/** What the runner needs from the child's lifetime. */
export interface AdvancedSettingsRunnerDeps {
  /** The child's engine command port, forwarded from the settings host. */
  readonly send: AgentAdvancedSettingsPorts["send"];
  /** The connection generation this child serves. */
  readonly generation: () => number;
  /** The agent this document is bound to, or `null` before one is confirmed. */
  readonly agentId: () => string | null;
}

/**
 * Build the child's advanced-action runner.
 *
 * @param deps the engine port plus the child's identity facts
 * @returns a function that answers one advanced action, or `undefined` when the
 *   action belongs to another arm of the host's switch
 */
export function createAdvancedSettingsRunner(
  deps: AdvancedSettingsRunnerDeps,
): (action: string, params: unknown) => Promise<unknown | undefined> {
  const advanced: AgentAdvancedSettingsActions = createAgentAdvancedSettings({
    send: deps.send as never,
  });

  return (action, params) => runAdvancedSettingsAction({ ...deps, advanced }, action, params);
}

/**
 * Run one advanced action, or report that this module does not own it.
 *
 * @param deps the shared verbs and the child's identity facts
 * @param action the validated action name
 * @param params the action's unread parameters
 * @returns the page value, or `undefined` when the action belongs to another arm
 */
export async function runAdvancedSettingsAction(
  deps: AdvancedSettingsRunnerDeps & { readonly advanced: AgentAdvancedSettingsActions },
  action: string,
  params: unknown,
): Promise<unknown | undefined> {
  const record = objectOf(params);

  /** Whether an agent id is the one this document is bound to. */
  const ownsAgent = (agentId: string | null): boolean =>
    agentId !== null && deps.agentId() === agentId;

  switch (action) {
    case "readSecretNames": {
      const agentId = record === null ? null : idOf(record["agentId"]);
      if (agentId === null) return pageFailure("read", "An agent is required.");
      if (!ownsAgent(agentId)) {
        return pageFailure("read", "This settings page is not bound to that agent.");
      }

      // The connection is snapshotted before the read and compared after it: an
      // answer from a replaced child is dropped rather than drawn as this
      // agent's key names.
      const generation = deps.generation();
      const result = await deps.advanced.readSecretNames(agentId);

      if (generation !== deps.generation() || !ownsAgent(agentId)) {
        return pageFailure("read", STALE_SENTENCE);
      }

      return result.ok ? { ok: true, value: result.value } : settledFailure("read", result.failure);
    }

    case "applySecrets": {
      const batch = secretBatchOf(params);
      if (batch === null) return pageFailure("save", MALFORMED_SENTENCE);
      if (!ownsAgent(batch.agentId)) {
        return pageFailure("save", "This settings page is not bound to that agent.");
      }

      const generation = deps.generation();
      const result = await deps.advanced.applySecrets(batch);

      if (generation !== deps.generation() || !ownsAgent(batch.agentId)) {
        return pageFailure("save", STALE_SENTENCE);
      }

      return result.ok ? { ok: true, value: result.value } : settledFailure("save", result.failure);
    }

    case "readExperiments": {
      const generation = deps.generation();
      const result = await deps.advanced.readExperiments();

      if (generation !== deps.generation()) return pageFailure("read", STALE_SENTENCE);

      return result.ok ? { ok: true, value: result.value } : settledFailure("read", result.failure);
    }

    case "setExperiment": {
      const id = record === null ? null : idOf(record["id"]);
      const enabled = record?.["enabled"];
      if (id === null || typeof enabled !== "boolean") {
        return pageFailure("save", MALFORMED_SENTENCE);
      }

      const generation = deps.generation();
      const result = await deps.advanced.setExperiment({ id, enabled });

      if (generation !== deps.generation()) return pageFailure("save", STALE_SENTENCE);

      return result.ok ? { ok: true, value: result.value } : settledFailure("save", result.failure);
    }

    default:
      return undefined;
  }
}
