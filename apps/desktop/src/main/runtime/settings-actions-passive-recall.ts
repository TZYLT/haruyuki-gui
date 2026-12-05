/**
 * The passive-recall verbs at the desktop's action seam.
 *
 * ## Why these are their own family
 *
 * The settings channel already carries `recallRead` / `recallSetEnabled` /
 * `recallBuild` / `recallCancel`, which drive the **vector index**: its switch,
 * its status, its build and its cancel. `/recall status`, `on`, `off`, `config`
 * and `now` are the **passive** recall family — the lexical settings record a
 * real turn consults. Both are real features with separate sources on the
 * engine, so one verb cannot stand for both without a reader mistaking one
 * switch for the other. These three verbs answer the lexical question and
 * nothing else.
 *
 * ## What they add beyond the shared actions
 *
 * Nothing about the engine call: `createPassiveRecall` owns the request, the
 * readback and the failure classification. This module's only decisions are the
 * two the shell owns — which port to send through, and how to report the vector
 * index's `weight` and `depth` beside the ten lexical values. Those two are read
 * from the index's own config verb, never written here: the lexical settings write
 * does not accept them, so a page must show them as the index's own and say so.
 *
 * ## Why a failed vector read is not a failed answer
 *
 * `/recall config` can still show the ten values the engine just returned when
 * the vector index's config read fails. The answer therefore reports
 * `vector: null` with the reason beside it, instead of failing the whole read: a
 * reader gets the facts that exist and one sentence about the part that does not.
 */

import { createEmbeddingSettingsActions, createPassiveRecall } from "@haruyuki/core";
import type {
  PassiveRecallPatch,
  PassiveRecallSnapshot,
  RecallCommandPort,
  RecallScope,
} from "@haruyuki/core";

import type {
  PassiveRecallNowAnswer,
  PassiveRecallReadAnswer,
  PassiveRecallVectorReading,
  PassiveRecallWriteAnswer,
} from "../../shared/channels/settings.js";

/** What the settings verbs answer, per scope. */
export interface PassiveRecallVerbs {
  /** Read the ten lexical values, plus the vector index's two knobs. */
  readonly read: (scope: RecallScope) => Promise<PassiveRecallReadAnswer>;
  /** Write one lexical patch, then read the values back. */
  readonly write: (scope: RecallScope, patch: unknown) => Promise<PassiveRecallWriteAnswer>;
  /** Run the engine's dry-run search for one query. */
  readonly now: (scope: RecallScope, query: unknown) => Promise<PassiveRecallNowAnswer>;
}

/** The vector reading beside the reason it is absent. */
interface VectorReading {
  readonly vector: PassiveRecallVectorReading | null;
  readonly vectorUnavailable: string | null;
}

/** The sentence a failed vector read is reported with, never a zeroed row. */
function vectorFailure(message: string): VectorReading {
  return {
    vector: null,
    vectorUnavailable: `the vector index's own config could not be read, so weight and depth are not shown: ${message}`,
  };
}

/**
 * Read the vector index's two knobs through its own config verb.
 *
 * The read is deliberately separate from the lexical snapshot: they come from
 * two capabilities, and a page that drew one as the other would be showing the
 * wrong fact. A failure here degrades the answer, not the lexical values.
 *
 * @param embedding the index's shared actions over the same port
 * @param scope the pair the read is filed under
 * @returns the two knobs, or the reason they are absent
 */
async function readVector(
  embedding: ReturnType<typeof createEmbeddingSettingsActions>,
  scope: RecallScope,
): Promise<VectorReading> {
  const reading = await embedding.readConfig(scope);

  if (!reading.ok) return vectorFailure(reading.error.message);

  const config = reading.value.config;

  return {
    vector: {
      enabled: config.enabled,
      weight: config.weight,
      candidateDepth: config.candidateDepth,
    },
    vectorUnavailable: null,
  };
}

/** Report one shared-action failure in the settings channel's answer shape. */
function failed(error: { readonly reason: string; readonly message: string }): {
  readonly ok: false;
  readonly error: { readonly code: string; readonly message: string };
} {
  return { ok: false, error: { code: error.reason, message: error.message } };
}

/**
 * Build the passive-recall verbs over one agent's command port.
 *
 * The returned object keeps no state: the port is the only thing it captures, so
 * a second read is a second request and no snapshot is cached between commands.
 *
 * @param port the engine command port for one agent
 * @returns the three verbs covering the lexical settings family and the dry run
 */
export function createPassiveRecallVerbs(port: RecallCommandPort): PassiveRecallVerbs {
  const passive = createPassiveRecall(port);
  const embedding = createEmbeddingSettingsActions(port);

  const snapshotAnswer = async (
    snapshot: PassiveRecallSnapshot,
    scope: RecallScope,
  ): Promise<{ snapshot: PassiveRecallSnapshot } & VectorReading> => ({
    snapshot,
    ...(await readVector(embedding, scope)),
  });

  return {
    async read(scope) {
      const reading = await passive.read(scope);
      if (!reading.ok) return failed(reading.error);
      return { ok: true, ...(await snapshotAnswer(reading.value, scope)) };
    },

    async write(scope, patch) {
      const typed = patch as PassiveRecallPatch;
      const reading = await passive.write(scope, typed);
      if (!reading.ok) return failed(reading.error);

      return {
        ok: true,
        requested: reading.value.requested,
        ...(await snapshotAnswer(reading.value.snapshot, scope)),
      };
    },

    async now(scope, query) {
      const reading = await passive.now(scope, String(query));
      return reading.ok ? { ok: true, reading: reading.value } : failed(reading.error);
    },
  };
}
