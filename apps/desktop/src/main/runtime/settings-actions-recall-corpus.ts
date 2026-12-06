/**
 * The transcript-index build at the desktop's action seam.
 *
 * ## Why this is its own verb
 *
 * `/recall build` rebuilds the lexical corpus passive recall searches: one
 * sidecar per conversation, written by the engine's transcript-corpus build
 * pass. The settings channel already carries `recallBuild` / `recallCancel`, but
 * those drive the **vector index** - a different rebuild answering a different
 * question. One verb cannot stand for both without a reader mistaking one index
 * for the other, so this module adds the transcript word and nothing else.
 *
 * ## What it adds beyond the shared action
 *
 * Nothing about the engine call: `createRecallCorpus` owns the scope binding, the
 * capability name and the summary decoder. This module's only decision is the one
 * the shell owns - which agent-bound port to send through - plus translating the
 * shared action's failure vocabulary into the settings channel's answer shape.
 *
 * ## Why a partial pass is not an error
 *
 * The shared action already returns `success: true` with whatever the engine
 * reported; keeping that shape means a count of indexed conversations, a list of
 * failures and `timedOut: true` all reach the receipt as facts. Nothing here
 * retries, re-reads or infers a state the pass did not report.
 */

import { createRecallCorpus } from "@haruyuki/core";
import type { RecallCommandPort, RecallScope } from "@haruyuki/core";

import type { RecallCorpusBuildAnswer } from "../../shared/channels/settings.js";

/** What the transcript-index verb answers. */
export interface RecallCorpusVerbs {
  /**
   * Run one whole-store pass for `scope`.
   *
   * @param scope the pair the pass is filed under
   * @param timeoutMs wall-clock budget, or omitted for no budget
   * @returns the engine's summary, or the classified failure
   */
  readonly build: (scope: RecallScope, timeoutMs?: number) => Promise<RecallCorpusBuildAnswer>;
}

/**
 * Report one shared-action failure in the settings channel's answer shape.
 *
 * `code` is the shared action's own reason (`malformed-reply`, `refused`, ...),
 * so a renderer branches on one vocabulary rather than on this shell's spelling
 * of it. The engine's sentence is already the message.
 *
 * @param error the shared action's classified failure
 * @returns the channel's failure arm
 */
function failed(error: { readonly reason: string; readonly message: string }): {
  readonly ok: false;
  readonly error: { readonly code: string; readonly message: string };
} {
  return { ok: false, error: { code: error.reason, message: error.message } };
}

/**
 * Build the transcript-index verb over one agent's command port.
 *
 * The returned object keeps no state: the port is the only thing it captures, so
 * a second build is a second pass and no summary is cached between them.
 *
 * @param port the engine command port for one agent
 * @returns the one verb covering the transcript-index build
 */
export function createRecallCorpusVerbs(port: RecallCommandPort): RecallCorpusVerbs {
  const corpus = createRecallCorpus(port);

  return {
    async build(scope, timeoutMs) {
      const answer = await corpus.build(scope, timeoutMs === undefined ? undefined : { timeoutMs });

      return answer.ok ? { ok: true, summary: answer.value } : failed(answer.error);
    },
  };
}

/**
 * The verb group the action set exposes.
 *
 * Declared here so `settings-actions.ts` can extend its own interface with one
 * line instead of restating the member: the shape, the doc and the factory stay
 * in this module, and the shell only decides where the agent's port comes from.
 */
export interface CorpusVerbSet {
  /** The transcript-index build, over the agent's own command port. */
  readonly recallCorpus: (agentId: string) => RecallCorpusVerbs;
}
