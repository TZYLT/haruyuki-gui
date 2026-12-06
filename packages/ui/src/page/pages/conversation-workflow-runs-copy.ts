/**
 * The copy keys the workflow-run section draws, and how they resolve.
 *
 * ## Where the sentences live
 *
 * In the shared catalogue: the keys below are declared in the `en` and `zh-CN`
 * `page-conversation` parts, so the section draws the active locale's sentence
 * and a translator edits one file per language. This module still owns the
 * closed key list -- the section addresses every sentence through it, and the
 * key-table gate reads it as the reference set -- and it resolves a host's
 * `copy` prop over the catalogue so a shell can replace any sentence it needs.
 *
 * ## Why the retention sentence is composed rather than stored
 *
 * The engine states how long a finished run stays listed (`retention_ms`), and
 * the number is not a constant this page may assume: the reading carries it, and
 * a section that printed "five minutes" would be inventing a figure. The two
 * retention keys therefore take the count as an ICU argument, and the section
 * picks minutes or seconds by the same rule the read layer uses: whole minutes
 * when the window divides evenly, seconds otherwise.
 *
 * ## Why the values are plain strings
 *
 * A key's sentence is a fixed label, or a sentence whose data -- a count, a
 * window, the pair a run was read for -- is drawn in its own field or is the one
 * ICU argument the key declares. A translator never has to reproduce a number
 * this page formatted.
 *
 * ## What is deliberately not translated
 *
 * The engine's own vocabulary -- a run's status word and its description -- is
 * data reported by the reading and is drawn verbatim. Translating it here would
 * make the page a second source of truth for words the engine may extend.
 */

import type { MessageKey, Translator } from "../../i18n/index.js";

/**
 * Every key this section needs that carries no interpolation argument, in
 * drawing order.
 *
 * A sentence that declares an ICU argument is not part of this sheet: it is
 * drawn by {@link workflowRunsDismissSentence}, which holds the value the argument
 * needs. A host can still replace those sentences by replacing the catalogue it
 * passes down, but the plain `copy` overrides are the no-argument labels.
 */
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
  "page.conversation.workflowRunsScopeAgent",
  "page.conversation.workflowRunsScopeConversation",
  "page.conversation.workflowRunsScopeHome",
  "page.conversation.workflowRunsScopeConnection",
  "page.conversation.workflowRunsDismissLabel",
] as const satisfies readonly MessageKey[];

/** One key this section draws. */
export type WorkflowRunsCopyKey = (typeof WORKFLOW_RUNS_COPY_KEYS)[number];

/** A complete copy map: every key resolved to a sentence. */
export type WorkflowRunsCopy = Readonly<Record<WorkflowRunsCopyKey, string>>;

/** A caller's overrides; an unsupplied key keeps the catalogue's sentence. */
export type WorkflowRunsCopyOverrides = Partial<Record<WorkflowRunsCopyKey, string>>;

/**
 * Resolve the sheet a section draws from.
 *
 * @param t the translator of the locale the page is drawing in
 * @param overrides a host's replacement sentences, when it has any
 * @returns the complete, frozen sheet
 */
export function resolveWorkflowRunsCopy(
  t: Translator,
  overrides?: WorkflowRunsCopyOverrides,
): WorkflowRunsCopy {
  const resolved: Record<string, string> = {};

  for (const key of WORKFLOW_RUNS_COPY_KEYS) {
    const override = overrides?.[key];

    resolved[key] = typeof override === "string" && override !== "" ? override : t(key);
  }

  return Object.freeze(resolved) as WorkflowRunsCopy;
}

/**
 * The accessible name of one row's close control.
 *
 * A label of "Close" alone would leave a screen-reader user with several
 * identically named buttons and no way to tell which run each closes, so the run
 * is named in the label. The run's own description is engine data and is drawn
 * verbatim, which is also why the sentence states the run rather than building a
 * second vocabulary for it.
 *
 * @param t the translator of the active locale
 * @param run the run this control closes, as the strip names it
 * @returns the accessible name
 */
export function workflowRunsDismissSentence(t: Translator, run: string): string {
  return t("page.conversation.workflowRunsDismissRun", { run });
}
