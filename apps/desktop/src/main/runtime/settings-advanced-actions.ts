/**
 * The desktop's agent-secrets and experiment verbs, split out of the settings
 * action module.
 *
 * ## Why this is its own module
 *
 * The settings action module already owns the provider, model, agent, session,
 * recall and hidden-record verbs. Secrets and experiments are two more groups
 * with their own scope rule -- secrets belong to one agent, experiments belong to
 * the device -- and their own failure vocabulary. Keeping them beside the rest
 * made one file answer two questions; the seam is the same either way, because
 * both groups are built over the same command port supplied by the caller.
 *
 * ## What crosses the boundary
 *
 * The shared advanced-settings action decodes the engine's answers: a secret
 * list becomes key names, a switch write becomes a whole refreshed switchboard.
 * This module adds the host's own fence on top of it. The agent id and the
 * connection generation are snapshotted before a request and compared after it,
 * because a write that completes against a home the window no longer shows is a
 * fact about another surface and must be reported as stale, never as saved. The
 * typed secret value travels through this module exactly once, inside the batch.
 *
 * ## Fixed sentences only
 *
 * A failure carries the shared action's own sentence, or the stale sentence the
 * caller handed in. The engine's text is never copied, so a refused write cannot
 * echo the value that was submitted.
 */

import type { AgentAdvancedFailure, AgentAdvancedSettingsActions } from "@haruyuki/core";
import type { SettingsPageActions, Settled } from "@haruyuki/ui";

/** The secret verbs, taken from the page contract that publishes them. */
type SecretVerbSet = NonNullable<SettingsPageActions["secrets"]>;

/** The device-wide experiment verbs, from the same contract. */
type ExperimentVerbSet = NonNullable<SettingsPageActions["experiments"]>;

/** What the verbs need from the process that owns them. */
export interface AdvancedSettingsActionDeps {
  /** The shared verbs over the live command port. */
  readonly advanced: AgentAdvancedSettingsActions;
  /** The connection generation this process is serving. */
  readonly generation: () => number;
  /** The agent this window currently shows, or `null` before one is bound. */
  readonly agentId: () => string | null;
  /** The caller's sentence for a request that outlived the surface it was for. */
  readonly staleScope: <T>(phase: "read" | "save") => Settled<T>;
}

/**
 * Map one shared failure onto the page's settled shape.
 *
 * `mismatch` is the one case that is neither a read nor a save failure: the
 * engine accepted the request and its own reply disagreed with it, so the page
 * is told the effect could not be confirmed. Every other code keeps the phase
 * the verb belongs to.
 *
 * @param phase the phase a transport or decode failure belongs to
 * @param failure the shared action's failure
 * @returns the page's result shape
 */
function settledFailure<T>(phase: "read" | "save", failure: AgentAdvancedFailure): Settled<T> {
  return {
    ok: false,
    failure: { phase: failure.code === "mismatch" ? "effect" : phase, detail: failure.detail },
  };
}

/**
 * Build the two verb groups over the shared actions.
 *
 * @param deps the shared verbs plus the host's identity facts
 * @returns the secret and experiment groups the page contract expects
 */
export function createAdvancedSettingsActions(deps: AdvancedSettingsActionDeps): {
  readonly secrets: SecretVerbSet;
  readonly experiments: ExperimentVerbSet;
} {
  /** Whether an agent is still the one this shell is showing. */
  const agentIsCurrent = (agentId: string): boolean => deps.agentId() === agentId;

  /** Whether a generation is still the connection this process serves. */
  const generationIsCurrent = (generation: number): boolean => deps.generation() === generation;

  return {
    /**
     * Read one agent's secret key names.
     *
     * The agent and the generation are compared again after the answer: a
     * switch to another agent, or a reconnect, while the read was travelling
     * makes the answer a fact about a surface that is no longer drawn.
     */
    secrets: {
      async readSecrets(agentId) {
        if (!agentIsCurrent(agentId)) return deps.staleScope("read");

        const generation = deps.generation();
        const result = await deps.advanced.readSecretNames(agentId);

        if (!generationIsCurrent(generation) || !agentIsCurrent(agentId)) {
          return deps.staleScope("read");
        }

        return result.ok
          ? { ok: true, value: result.value }
          : settledFailure("read", result.failure);
      },

      /**
       * Apply one batch of secret changes.
       *
       * The values travel through this frame and are not copied, logged or kept.
       * A write that finishes after the window moved to another agent or another
       * connection is reported as stale, never as saved.
       */
      async applySecrets(batch) {
        if (!agentIsCurrent(batch.agentId)) return deps.staleScope("save");

        const generation = deps.generation();
        const result = await deps.advanced.applySecrets(batch);

        if (!generationIsCurrent(generation) || !agentIsCurrent(batch.agentId)) {
          return deps.staleScope("save");
        }

        return result.ok
          ? { ok: true, value: result.value }
          : settledFailure("save", result.failure);
      },
    },

    /**
     * The device-wide experiment switchboard.
     *
     * Experiments carry no agent or conversation scope, so the connection
     * generation is the only fence. The write is answered with the whole
     * refreshed board and the shared action compares that answer with the
     * request before the page may call it confirmed.
     */
    experiments: {
      async readExperiments() {
        const generation = deps.generation();
        const result = await deps.advanced.readExperiments();

        if (!generationIsCurrent(generation)) return deps.staleScope("read");

        return result.ok
          ? { ok: true, value: result.value }
          : settledFailure("read", result.failure);
      },

      async setExperiment(request) {
        const generation = deps.generation();
        const result = await deps.advanced.setExperiment(request);

        if (!generationIsCurrent(generation)) return deps.staleScope("save");

        return result.ok
          ? { ok: true, value: result.value }
          : settledFailure("save", result.failure);
      },
    },
  };
}
