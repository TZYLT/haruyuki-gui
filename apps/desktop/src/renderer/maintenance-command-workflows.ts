/**
 * The desktop's `/maintenance workflows` receipt: the retained workflow runs of
 * the conversation this pane shows.
 *
 * Why this module is its own file
 *   The path is not a shared maintenance verb and it is not one of the record
 *   paths: it reads the workflow-run crossing the conversation footer already
 *   mounts and prints what the engine keeps. The record module owns a device
 *   frame and a page entry; this one owns a reading, and keeping them apart keeps
 *   each doc about one thing.
 *
 * Why the crossing is reused instead of a second read
 *   The main process owns the engine call and its attribution: a request presents
 *   the pane's verified claim, the route re-resolves it, and the reading comes
 *   back stamped with the pair the route verified. This module sends that request
 *   and prints the answer. It names no capability, builds no engine request and
 *   decides no scope.
 *
 * Why the receipt is English machine text
 *   A receipt is not something the agent said, and the shared input area draws it
 *   verbatim: the route's sentences, the engine's words and these lines travel as
 *   English ASCII so a log and a page read the same text. A translated catalogue
 *   entry would be a second source of truth for the same sentence.
 *
 * Why an empty list is drawn with its window
 *   The engine drops a finished run a fixed time after it finished and reports
 *   that window on every answer, so "no runs" is a window rather than a history.
 *   The empty receipt therefore states the window the answer carried, which is
 *   what lets a reader tell a run that aged out from one that never ran here. The
 *   sentence is the committed reading's own ({@link emptySentenceOf}), not a
 *   second wording of the same fact.
 *
 * Why a failure is never drawn as an empty list
 *   A refused read says nothing about the runs. Painting it blank would read as
 *   "nothing ran here" and turn a refusal into a false fact, so the engine's own
 *   sentence is what the reader sees.
 *
 * Why the phases are not on this receipt
 *   The desktop crossing carries the run's identity, status, times, counters and
 *   token total, and no phase breakdown: the section it feeds draws those members
 *   and the footer never asked for more. The receipt therefore states the agents
 *   the run has finished, counted, and claims no phase it was not given.
 *
 * What this module deliberately does not do
 *   It starts nothing, stops nothing and deletes nothing: the engine's workflow
 *   family has no such command and this build offers no word that suggests one.
 *   It holds no list between runs, reads no transcript and writes no file.
 */

import {
  createDomainActionCatalog,
  type DomainAction,
  type DomainActionCatalog,
  type DomainActionGroup,
  type ReloadCommandResult,
} from "@haruyuki/ui";

import {
  domainActionSection,
  type PaneCommandSection,
} from "./conversation-command-composition.js";
import { emptySentenceOf } from "./workflow-runs-reading.js";
import {
  WORKFLOW_RUNS_CHANNEL,
  WORKFLOW_RUNS_FAILURE_CODES,
  type WorkflowRunView,
  type WorkflowRunsReadingView,
} from "../shared/channels/workflow.js";

/** The canonical tree path this action answers. */
export const MAINTENANCE_WORKFLOWS_PATH = "maintenance workflows";

/**
 * The action this domain declares.
 *
 * One read, and only a read: the catalogue is what the pane advertises, so a
 * path this table does not carry cannot be run through this section even if the
 * page asks for it.
 */
const WORKFLOW_ACTIONS: DomainActionGroup = {
  domain: "maintenance",
  actions: [{ action: "workflows", kind: "read", path: MAINTENANCE_WORKFLOWS_PATH }],
};

/** The typed table built from {@link WORKFLOW_ACTIONS}. */
export const DESKTOP_MAINTENANCE_WORKFLOWS_CATALOG: DomainActionCatalog =
  createDomainActionCatalog(WORKFLOW_ACTIONS);

/** The usage line the view is refused with when words follow it. */
const USAGE = "usage: /maintenance workflows";

/** The sentence a pane with no verified claim is told. */
const NOT_CLAIMED_TEXT = "this pane has no verified claim yet, so the workflow runs were not read.";

/** The sentence a request that could not be sent is reported with. */
const TRANSPORT_FAILED_TEXT = "the workflow runs could not be requested.";

/** The sentence an answer this build cannot read is reported with. */
const UNREADABLE_ANSWER_TEXT = "the workflow run reading could not be read.";

/** The sentence a reading of another pair is reported with. */
const OTHER_PAIR_TEXT =
  "the reading named another conversation, so its runs were not drawn. Run /maintenance workflows again.";

/** The one member of the preload bridge this section uses. */
export interface MaintenanceWorkflowsBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** The conversation this pane shows, as its own binding states it. */
export interface MaintenanceWorkflowsPair {
  readonly agentId: string;
  readonly conversationId: string;
}

/** What the window supplies to build one pane's workflow view. */
export interface MaintenanceWorkflowsSectionInput {
  /** The preload bridge, or `null` when the page has none. */
  readonly bridge: MaintenanceWorkflowsBridge | null;
  /** The pane's confirmed pair, or `null` before one is settled. */
  readonly pair: MaintenanceWorkflowsPair | null;
  /** The pane claim, read at press time: a re-bind replaces the token. */
  readonly claim: () => string | null;
  /** Diagnostic sink; codes and ids only, never a run's text. */
  readonly log?: (code: string, detail?: Readonly<Record<string, unknown>>) => void;
}

/** One answer the crossing stated, read rather than trusted. */
type ReadAnswer =
  | { readonly kind: "reading"; readonly reading: WorkflowRunsReadingView }
  | { readonly kind: "failed"; readonly sentence: string };

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns whether it is a non-negative finite number */
function isAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * One run of the crossing's answer, or `null` when it is not one this build may
 * print.
 *
 * Every member is required except the two the engine may omit, and a member that
 * is present but unreadable refuses the run. That is deliberate: a receipt with a
 * hole would read as complete while being wrong for exactly the run it lost.
 *
 * @param value the raw element
 * @returns the run, or `null`
 */
function runViewOf(value: unknown): WorkflowRunView | null {
  if (!isRecord(value)) return null;

  const taskId = value["taskId"];
  const name = value["name"];
  const description = value["description"];
  const status = value["status"];
  const startedAtMs = value["startedAtMs"];
  const finishedAtMs = value["finishedAtMs"];
  const durationMs = value["durationMs"];
  const counters = [
    value["agentsTotal"],
    value["agentsDone"],
    value["agentsFailed"],
    value["agentsRunning"],
    value["totalTokens"],
  ];
  const error = value["error"];

  if (typeof taskId !== "string" || taskId === "") return null;
  if (typeof name !== "string") return null;
  if (typeof description !== "string") return null;
  if (typeof status !== "string" || status === "") return null;
  if (!isAmount(startedAtMs) || !isAmount(durationMs)) return null;
  if (finishedAtMs !== null && !isAmount(finishedAtMs)) return null;
  if (!counters.every(isAmount)) return null;
  if (error !== null && typeof error !== "string") return null;

  return {
    taskId,
    name,
    description,
    status,
    startedAtMs,
    finishedAtMs,
    durationMs,
    agentsTotal: value["agentsTotal"] as number,
    agentsDone: value["agentsDone"] as number,
    agentsFailed: value["agentsFailed"] as number,
    agentsRunning: value["agentsRunning"] as number,
    totalTokens: value["totalTokens"] as number,
    error,
  };
}

/**
 * The reading inside one successful answer, or `null` when it cannot be read.
 *
 * @param raw the answer's `reading` member
 * @returns the reading, or `null`
 */
function readingOf(raw: unknown): WorkflowRunsReadingView | null {
  if (!isRecord(raw)) return null;

  const agentId = raw["agentId"];
  const conversationId = raw["conversationId"];
  const retentionMs = raw["retentionMs"];
  const rawRuns = raw["runs"];

  if (typeof agentId !== "string" || agentId === "") return null;
  if (typeof conversationId !== "string" || conversationId === "") return null;
  if (!isAmount(retentionMs)) return null;
  if (!Array.isArray(rawRuns)) return null;

  const runs: WorkflowRunView[] = [];

  for (const element of rawRuns) {
    const run = runViewOf(element);

    if (run === null) return null;

    runs.push(run);
  }

  return {
    agentId,
    conversationId,
    retentionMs,
    empty: runs.length === 0,
    runs,
  };
}

/**
 * Classify one answer from the route.
 *
 * @param raw the untrusted answer
 * @returns the reading, the sentence that replaced it, or `null` when it is
 *   neither and this build cannot read it
 */
function answerOf(raw: unknown): ReadAnswer | null {
  if (!isRecord(raw) || typeof raw["ok"] !== "boolean") return null;

  if (raw["ok"] === false) {
    const code = raw["code"];
    const detail = raw["detail"];

    if (typeof code !== "string") return null;
    if (!(WORKFLOW_RUNS_FAILURE_CODES as readonly string[]).includes(code)) return null;
    if (typeof detail !== "string" || detail === "") return null;

    return { kind: "failed", sentence: detail };
  }

  const reading = readingOf(raw["reading"]);

  return reading === null ? null : { kind: "reading", reading };
}

/**
 * One timestamp as the engine's own ISO-8601 spelling.
 *
 * @param ms the epoch milliseconds the reading reported
 * @returns the ISO string
 */
function isoOf(ms: number): string {
  return new Date(ms).toISOString();
}

/**
 * The agents one run has finished, as one indented summary line.
 *
 * The counters are the engine's own report: how many agents the run scheduled,
 * how many finished, how many failed and how many are still working. A run that
 * scheduled none says so instead of showing an empty summary.
 *
 * @param run one run of the reading
 * @returns one English ASCII line
 */
function agentLine(run: WorkflowRunView): string {
  if (run.agentsTotal === 0) return "  agents: none scheduled";

  const parts = [`${String(run.agentsDone)}/${String(run.agentsTotal)} done`];

  if (run.agentsFailed > 0) parts.push(`${String(run.agentsFailed)} failed`);
  if (run.agentsRunning > 0) parts.push(`${String(run.agentsRunning)} running`);

  return `  agents: ${parts.join(", ")}`;
}

/**
 * One run as one receipt line.
 *
 * A run that has not finished is stated as still running rather than given a
 * finish time it never reported.
 *
 * @param run one run of the reading
 * @returns one English ASCII line
 */
function runLine(run: WorkflowRunView): string {
  const ending =
    run.finishedAtMs === null ? "still running" : `finished ${isoOf(run.finishedAtMs)}`;

  return `- [${run.status}] ${run.name}: started ${isoOf(run.startedAtMs)}, ${ending}, ${String(run.totalTokens)} tokens`;
}

/**
 * The receipt one reading prints.
 *
 * @param reading the runs and their window
 * @param pair the pair the receipt is for
 * @returns the receipt lines
 */
function receipt(reading: WorkflowRunsReadingView, pair: MaintenanceWorkflowsPair): string {
  const count = reading.runs.length;
  const lines = [
    `${String(count)} ${count === 1 ? "workflow run" : "workflow runs"} for ${pair.agentId}/${pair.conversationId}`,
  ];

  for (const run of reading.runs) {
    lines.push(runLine(run));
    lines.push(agentLine(run));

    if (run.error !== null) lines.push(`  error: ${run.error}`);
  }

  return lines.join("\n");
}

/**
 * Read this pane's workflow runs and print them.
 *
 * @param input the bridge, the pane's pair and its claim
 * @param args everything the reader typed after the path
 * @returns the receipt, or one refusal
 */
function readWorkflows(
  input: MaintenanceWorkflowsSectionInput,
  args: string,
): Promise<ReloadCommandResult> {
  const log = input.log ?? ((): void => undefined);

  if (args.trim() !== "") return Promise.resolve({ kind: "refused", reason: USAGE });

  const bridge = input.bridge;
  const pair = input.pair;

  if (bridge === null || pair === null) {
    return Promise.resolve({ kind: "refused", reason: NOT_CLAIMED_TEXT });
  }

  const claim = input.claim();

  if (claim === null) return Promise.resolve({ kind: "refused", reason: NOT_CLAIMED_TEXT });

  return bridge
    .invoke(WORKFLOW_RUNS_CHANNEL, { claim })
    .catch(() => null)
    .then((raw): ReloadCommandResult => {
      if (raw === null) {
        log("maintenanceWorkflows.transportFailed");

        return { kind: "refused", reason: TRANSPORT_FAILED_TEXT };
      }

      const answer = answerOf(raw);

      if (answer === null) {
        log("maintenanceWorkflows.unreadableAnswer");

        return { kind: "refused", reason: UNREADABLE_ANSWER_TEXT };
      }

      if (answer.kind === "failed") {
        log("maintenanceWorkflows.failed");

        return { kind: "refused", reason: answer.sentence };
      }

      // A reading about another pair is not this pane's answer: the route stamps
      // every reading with the pair it read for, and a mismatched stamp means the
      // pane moved while the read was in flight.
      if (
        answer.reading.agentId !== pair.agentId ||
        answer.reading.conversationId !== pair.conversationId
      ) {
        log("maintenanceWorkflows.otherPair");

        return { kind: "refused", reason: OTHER_PAIR_TEXT };
      }

      if (answer.reading.runs.length === 0) {
        log("maintenanceWorkflows.empty");

        return { kind: "completed", output: emptySentenceOf(answer.reading.retentionMs) };
      }

      log("maintenanceWorkflows.read", { runs: answer.reading.runs.length });

      return { kind: "completed", output: receipt(answer.reading, pair) };
    });
}

/**
 * Build one pane's `/maintenance workflows` section.
 *
 * @param input the bridge, the pane's pair and its claim
 * @returns the section to hand the pane's command slot
 */
export function buildMaintenanceWorkflowsSection(
  input: MaintenanceWorkflowsSectionInput,
): PaneCommandSection {
  const run = (action: DomainAction, args: string): Promise<ReloadCommandResult> => {
    if (action.path === MAINTENANCE_WORKFLOWS_PATH) return readWorkflows(input, args);

    return Promise.resolve({ kind: "refused", reason: null });
  };

  return domainActionSection({ catalog: DESKTOP_MAINTENANCE_WORKFLOWS_CATALOG, run });
}
