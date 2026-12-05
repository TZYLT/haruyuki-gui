/**
 * The copy keys the workflow-run section draws, and the English defaults it
 * ships.
 *
 * ## Why the keys live here and the text is not in the catalogue
 *
 * The shared catalogues under `i18n/locales` are owned by the copy package, and
 * this module may not edit them. So it declares the keys it needs, ships an
 * English default for each, and lets a host replace any of them through the
 * section's `copy` prop -- the same arrangement the memory page's own copy module
 * uses. The keys follow the catalogue's grammar (a closed namespace, then
 * lowerCamelCase segments) so they can be copied into `en` and `zh-CN` without
 * renaming; until they are, a shell that supplies no overrides draws English.
 *
 * ## Why the values are plain strings
 *
 * Every sentence here is a fixed label or a sentence whose data the section draws
 * in a separate field. A template would make a translator reproduce the page's
 * formatting for a number it never sees, and the interpolation rule of the
 * catalogue is a different mechanism than this sheet.
 *
 * ## What is deliberately not translated
 *
 * The engine's own vocabulary -- a run's status word and its description -- is
 * data reported by the reading and is drawn verbatim. Translating it here would
 * make the page a second source of truth for words the engine may extend.
 */

import { FINISHED_RUN_RETENTION_MINUTES } from "./conversation-workflow-runs.js";

/** Every key this section needs, in drawing order. */
export const WORKFLOW_RUNS_COPY_KEYS = [
  "page.conversation.workflowRunsTitle",
  "page.conversation.workflowRunsAgents",
  "page.conversation.workflowRunsDone",
  "page.conversation.workflowRunsRunning",
  "page.conversation.workflowRunsFailed",
  "page.conversation.workflowRunsScheduled",
  "page.conversation.workflowRunsTokens",
  "page.conversation.workflowRunsNoProgress",
  "page.conversation.workflowRunsVanishedHeading",
  "page.conversation.workflowRunsVanishedBody",
  "page.conversation.workflowRunsRetention",
  "page.conversation.workflowRunsScopeAgent",
  "page.conversation.workflowRunsScopeConversation",
  "page.conversation.workflowRunsScopeHome",
  "page.conversation.workflowRunsScopeConnection",
] as const;

/** One key this section draws. */
export type WorkflowRunsCopyKey = (typeof WORKFLOW_RUNS_COPY_KEYS)[number];

/** A complete copy map: every key resolved to a sentence. */
export type WorkflowRunsCopy = Readonly<Record<WorkflowRunsCopyKey, string>>;

/** A caller's overrides; an unsupplied key keeps the English default. */
export type WorkflowRunsCopyOverrides = Partial<Record<WorkflowRunsCopyKey, string>>;

/**
 * The English defaults, frozen so one caller cannot edit them for the next.
 *
 * The retention sentence states the engine's window and then states what the
 * page does not know. It does not say a run completed, and a reader looking for
 * that word will not find it here: the reading never carries one.
 */
export const DEFAULT_WORKFLOW_RUNS_COPY: WorkflowRunsCopy = Object.freeze({
  "page.conversation.workflowRunsTitle": "Workflow runs in this conversation",
  "page.conversation.workflowRunsAgents": "Agents",
  "page.conversation.workflowRunsDone": "done",
  "page.conversation.workflowRunsRunning": "running",
  "page.conversation.workflowRunsFailed": "failed",
  "page.conversation.workflowRunsScheduled": "scheduled so far",
  "page.conversation.workflowRunsTokens": "tokens",
  "page.conversation.workflowRunsNoProgress": "the engine reported no progress for this run",
  "page.conversation.workflowRunsVanishedHeading": "No longer listed",
  "page.conversation.workflowRunsVanishedBody":
    "The engine no longer lists these runs for this conversation. Its list carries running runs only, so a run that finished or was stopped leaves it, and this page cannot say which happened.",
  "page.conversation.workflowRunsRetention": `A finished run's own record stays in the engine for about ${String(
    FINISHED_RUN_RETENTION_MINUTES,
  )} minutes and is then dropped. Its outcome is not part of the reading this page is given, and no earlier reading carried one.`,
  "page.conversation.workflowRunsScopeAgent": "agent",
  "page.conversation.workflowRunsScopeConversation": "conversation",
  "page.conversation.workflowRunsScopeHome": "home",
  "page.conversation.workflowRunsScopeConnection": "connection",
});

/**
 * Resolve the sheet a section draws from.
 *
 * @param overrides a host's replacement sentences, when it has any
 * @returns the complete, frozen sheet
 */
export function resolveWorkflowRunsCopy(overrides?: WorkflowRunsCopyOverrides): WorkflowRunsCopy {
  if (overrides === undefined) {
    return DEFAULT_WORKFLOW_RUNS_COPY;
  }

  const resolved: Record<string, string> = { ...DEFAULT_WORKFLOW_RUNS_COPY };

  for (const key of WORKFLOW_RUNS_COPY_KEYS) {
    const value = overrides[key];

    if (typeof value === "string" && value !== "") {
      resolved[key] = value;
    }
  }

  return Object.freeze(resolved) as WorkflowRunsCopy;
}
