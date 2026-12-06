/**
 * The desktop's reading of one conversation's workflow runs.
 *
 * ## What this module owns
 *
 * The shared read is a request and a strict answer; the main-process route owns
 * whose runs it may read. What remains is this shell's half: obtain a pane claim
 * for the conversation on screen, ask the route for its runs, and decide what the
 * page may draw from the answer.
 *
 * ## Why it claims its own token
 *
 * A claim is the only attribution the main process accepts. The conversation
 * transport already claims this pane for its own verbs, but a claim is not
 * transferable: this reading cannot spend a token it does not hold, and a shared
 * token would let one surface release the other's binding. It therefore claims
 * with a tab id of its own -- derived from the pane's instance id, so two panes
 * never collide -- and releases it when the pane moves or unmounts. The main
 * process verifies the pair either way, so a second claim is a second verified
 * fact rather than a second assertion.
 *
 * ## Why a dropped answer is its own outcome
 *
 * A read can outlive the pane it was made for. The pane's pair changes, the
 * document reloads, the engine restarts: the answer still exists, but it belongs
 * to the fact that asked for it. The loader keeps one live request at a time, so
 * an answer that arrives after another request began -- or that names a pair the
 * page is no longer drawing -- is `dropped`, and nothing is handed to the page.
 * This is what keeps one conversation's rows off another conversation's footer.
 *
 * ## Why the failure and empty states are different
 *
 * An empty answer is a reading with no run in the engine's window. The page draws
 * nothing at all for it -- no row, no sentence -- but the reading still travels,
 * because a run it listed before and does not list now is a run that left the
 * window. A failed read is not that reading. It carries its own sentence -- the
 * engine's own words when it refused -- and that sentence is what the page draws,
 * because a blank would read as "no runs" and turn a refusal into a false fact.
 *
 * ## Why the response is re-validated here
 *
 * The main process is expected to answer the crossing's shape, but the answer
 * crosses IPC and a handler that is missing, a preload that did not load and a
 * newer main process are all real. The reply is therefore read, not trusted: an
 * object this build cannot read becomes a stated failure instead of an exception
 * in a page that is trying to mount.
 */

import { useEffect, useState } from "react";

import { reportDiagnostic } from "./diagnostics.js";
import { claimPane, releasePane } from "./reload-command.js";
import {
  WORKFLOW_RUNS_CHANNEL,
  WORKFLOW_RUNS_FAILURE_CODES,
  type WorkflowRunsFailureCode,
} from "../shared/channels/workflow.js";

/** The one member of the preload surface this module uses. */
export interface WorkflowRunsBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** The conversation one reading is made for. */
export interface WorkflowRunsScope {
  readonly agentId: string;
  readonly conversationId: string;
}

/**
 * One run, in the shape the shared section draws.
 *
 * Declared here rather than imported: the section's own reading type is not part
 * of `@haruyuki/ui`'s public surface, and a type-only copy would be a promise
 * about a package this shell does not own. The page's prop is structural, so this
 * shape is checked where it is used.
 */
export interface ConversationWorkflowRunReading {
  /** The run's identity, addressed by the same id in every other surface. */
  readonly processId: string;
  /** The engine's status word, drawn verbatim and never mapped. */
  readonly status: string;
  readonly description: string;
  /** When the run started, as the engine reported it. */
  readonly startedAtMs: number | null;
  /** The counters the engine reported, or `null` when it reported none. */
  readonly progress: {
    readonly agentsTotal: number;
    readonly agentsDone: number;
    readonly agentsFailed: number;
    readonly agentsRunning: number;
    readonly totalTokens: number;
  } | null;
}

/** One reading of this conversation's runs, as the section draws it. */
export interface WorkflowRunsReading {
  readonly agentId: string;
  readonly conversationId: string;
  /** How long a finished run stays listed, in ms, as the engine reported it. */
  readonly retentionMs?: number | null;
  readonly runs: readonly ConversationWorkflowRunReading[];
}

/**
 * What one load produced.
 *
 * `reading` is `null` for every outcome but a reading -- including a failure,
 * which must never be handed over as an empty list.
 */
export interface WorkflowRunsLoad {
  readonly kind: "reading" | "empty" | "failed" | "dropped";
  readonly reading: WorkflowRunsReading | null;
  /**
   * The sentence a failed read stated, or `null` for every other outcome.
   *
   * An empty answer carries no sentence: the page draws nothing for it, so a
   * string here would be one no surface could show.
   */
  readonly detail: string | null;
  /** How long a finished run stays listed, when the engine reported it. */
  readonly retentionMs: number | null;
}

/**
 * What the shared page is handed after one read.
 *
 * A reading and a failure are distinct answers, and neither is the other: an
 * empty reading keeps runs `[]` with its window, while a failed read keeps no
 * reading at all and carries the sentence that says what happened.
 */
export interface WorkflowRunsView {
  /** The reading the page may draw, or `null` when the read produced none. */
  readonly reading: WorkflowRunsReading | null;
  /** The sentence a failed read stated, or `null` when nothing failed. */
  readonly failure: string | null;
}

/** What a pane that has not been answered holds. */
export const NO_WORKFLOW_RUNS_VIEW: WorkflowRunsView = Object.freeze({
  reading: null,
  failure: null,
});

/**
 * What one load hands the page, or `null` when the load changes nothing.
 *
 * @param load the outcome the loader settled to
 * @returns the view to keep, or `null` for an answer this page replaced
 */
function viewOf(load: WorkflowRunsLoad): WorkflowRunsView | null {
  if (load.kind === "dropped") return null;

  if (load.kind === "failed") {
    return { reading: null, failure: load.detail ?? TRANSPORT_FAILED_TEXT };
  }

  return { reading: load.reading, failure: null };
}

/** What the loader needs to ask for one conversation's runs. */
export interface WorkflowRunsLoaderOptions {
  /** The preload invoke this pane holds. */
  readonly invoke: (channel: string, payload?: unknown) => Promise<unknown>;
  /** This pane's instance id; the claim is derived from it. */
  readonly tabId: string;
  /**
   * Diagnostic sink for the states the section cannot draw.
   *
   * A dropped answer has no sentence of its own: it belongs to a request the page
   * replaced. The codes this reports are the one record that the read happened
   * and did not produce a reading; they carry no engine text.
   */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** One conversation's reads, with one live request at a time. */
export interface WorkflowRunsLoader {
  /** Read one pair's runs. A superseded read answers `dropped`. */
  load(scope: WorkflowRunsScope): Promise<WorkflowRunsLoad>;
  /** Drop whatever is in flight; its answer is not delivered. */
  cancel(): void;
}

/** The suffix that keeps this claim from replacing the pane's own. */
const CLAIM_TAB_SUFFIX = ":workflow-runs";

/** The sentence a pane with no verifiable claim reports. */
const NOT_CLAIMED_TEXT = "The pane holds no verified claim for this conversation yet.";

/** A sentence for a request that could not be sent at all. */
const TRANSPORT_FAILED_TEXT = "The workflow runs could not be requested.";

/** A sentence for an answer this build could not read. */
const UNREADABLE_ANSWER_TEXT = "The workflow run reading could not be read.";

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns whether it is a finite, non-negative number */
function isAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * One run of the crossing's answer, or `null` when it is not one this build may
 * draw.
 *
 * @param value the raw element
 * @returns the reading row, or `null`
 */
function runReadingOf(value: unknown): ConversationWorkflowRunReading | null {
  if (!isRecord(value)) return null;

  const taskId = value["taskId"];
  const status = value["status"];
  const description = value["description"];
  const startedAtMs = value["startedAtMs"];
  const agentsTotal = value["agentsTotal"];
  const agentsDone = value["agentsDone"];
  const agentsFailed = value["agentsFailed"];
  const agentsRunning = value["agentsRunning"];
  const totalTokens = value["totalTokens"];

  if (typeof taskId !== "string" || taskId === "") return null;
  if (typeof status !== "string" || status === "") return null;
  if (typeof description !== "string") return null;
  if (!isAmount(startedAtMs)) return null;

  const counters = [agentsTotal, agentsDone, agentsFailed, agentsRunning, totalTokens];

  if (!counters.every(isAmount)) return null;

  return {
    processId: taskId,
    status,
    description,
    startedAtMs,
    progress: {
      agentsTotal: agentsTotal as number,
      agentsDone: agentsDone as number,
      agentsFailed: agentsFailed as number,
      agentsRunning: agentsRunning as number,
      totalTokens: totalTokens as number,
    },
  };
}

/**
 * The reading inside one successful answer, or `null` when it cannot be read.
 *
 * @param raw the answer's `reading` member
 * @returns the reading, or `null`
 */
function readingOf(raw: unknown): WorkflowRunsReading | null {
  if (!isRecord(raw)) return null;

  const agentId = raw["agentId"];
  const conversationId = raw["conversationId"];
  const rawRuns = raw["runs"];

  if (typeof agentId !== "string" || agentId === "") return null;
  if (typeof conversationId !== "string" || conversationId === "") return null;
  if (!Array.isArray(rawRuns)) return null;

  const runs: ConversationWorkflowRunReading[] = [];

  for (const raw of rawRuns) {
    const run = runReadingOf(raw);

    if (run === null) return null;

    runs.push(run);
  }

  return { agentId, conversationId, runs };
}

/** @param value any value @returns whether it is one of the crossing's codes */
function isFailureCode(value: unknown): value is WorkflowRunsFailureCode {
  return (
    typeof value === "string" && (WORKFLOW_RUNS_FAILURE_CODES as readonly string[]).includes(value)
  );
}

/** One classified failure the answer named. */
interface StatedFailure {
  readonly code: WorkflowRunsFailureCode;
  readonly detail: string;
}

/**
 * Read one answer from the route.
 *
 * @param raw the untrusted answer
 * @returns the reading (with its window), the failure it stated, or `null` when
 *   it is neither
 */
function replyOf(
  raw: unknown,
):
  | { readonly reading: WorkflowRunsReading; readonly retentionMs: number | null }
  | { readonly failure: StatedFailure }
  | null {
  if (!isRecord(raw) || typeof raw["ok"] !== "boolean") return null;

  if (raw["ok"] === false) {
    const code = raw["code"];
    const detail = raw["detail"];

    if (!isFailureCode(code) || typeof detail !== "string" || detail === "") return null;

    return { failure: { code, detail } };
  }

  const reading = readingOf(raw["reading"]);

  if (reading === null) return null;

  // The window travels beside the runs inside the reading. The strip no longer
  // prints it, but the maintenance command's output does, so it is still read from
  // the same object the runs came from.
  const rawReading = isRecord(raw["reading"]) ? raw["reading"] : {};
  const retentionMs = rawReading["retentionMs"];

  return {
    reading,
    retentionMs:
      typeof retentionMs === "number" && Number.isFinite(retentionMs) && retentionMs >= 0
        ? retentionMs
        : null,
  };
}

/**
 * Build one pane's loader.
 *
 * One live request at a time: a second `load` supersedes the first, whose answer
 * then settles as `dropped`. The claim is made for the pair being read and
 * released as soon as it is spent, so a conversation the pane has left holds no
 * record in the main process.
 *
 * @param options the preload invoke and the pane's own id
 * @returns the loader
 */
export function createWorkflowRunsLoader(options: WorkflowRunsLoaderOptions): WorkflowRunsLoader {
  const log = options.log ?? ((): void => undefined);
  let serial = 0;
  let current: { readonly serial: number; readonly scope: WorkflowRunsScope } | null = null;

  /** @param mine the serial a request began with @param scope its pair @returns whether it is still live */
  function isCurrent(mine: number, scope: WorkflowRunsScope): boolean {
    return (
      current !== null &&
      current.serial === mine &&
      current.scope.agentId === scope.agentId &&
      current.scope.conversationId === scope.conversationId
    );
  }

  async function load(scope: WorkflowRunsScope): Promise<WorkflowRunsLoad> {
    serial += 1;
    const mine = serial;

    current = { serial: mine, scope };

    if (scope.agentId === "" || scope.conversationId === "") {
      log("workflowRuns.invalidPair");

      return { kind: "failed", reading: null, detail: NOT_CLAIMED_TEXT, retentionMs: null };
    }

    const claim = await claimPane(
      { invoke: options.invoke },
      {
        tabId: `${options.tabId}${CLAIM_TAB_SUFFIX}`,
        agentId: scope.agentId,
        conversationId: scope.conversationId,
      },
    );

    if (!isCurrent(mine, scope)) {
      log("workflowRuns.superseded");

      return dropped();
    }

    if (claim.kind !== "claimed") {
      log("workflowRuns.claimRefused", { reason: claim.kind });

      return {
        kind: "failed",
        reading: null,
        // `not-ready` is a moment and `refused` is a verdict; both are stated the
        // same way here because the page can act on neither, and neither is empty.
        detail: NOT_CLAIMED_TEXT,
        retentionMs: null,
      };
    }

    let answer: unknown;

    try {
      answer = await options.invoke(WORKFLOW_RUNS_CHANNEL, { claim: claim.token });
    } catch {
      releasePane({ invoke: options.invoke }, claim.token);
      log("workflowRuns.transportFailed");

      return isCurrent(mine, scope)
        ? { kind: "failed", reading: null, detail: TRANSPORT_FAILED_TEXT, retentionMs: null }
        : dropped();
    }

    releasePane({ invoke: options.invoke }, claim.token);

    if (!isCurrent(mine, scope)) {
      log("workflowRuns.superseded");

      return dropped();
    }

    const reply = replyOf(answer);

    if (reply === null) {
      log("workflowRuns.unreadableAnswer");

      return { kind: "failed", reading: null, detail: UNREADABLE_ANSWER_TEXT, retentionMs: null };
    }

    if ("failure" in reply) {
      log("workflowRuns.failed", { code: reply.failure.code });

      return {
        kind: "failed",
        reading: null,
        detail: reply.failure.detail,
        retentionMs: null,
      };
    }

    // A reading about another pair is not this page's answer, whatever it says:
    // the main process stamps every reading with the pair it read for, and a
    // mismatched stamp means the page moved while the read was in flight.
    if (
      reply.reading.agentId !== scope.agentId ||
      reply.reading.conversationId !== scope.conversationId
    ) {
      log("workflowRuns.otherPair");

      return dropped();
    }

    return reply.reading.runs.length === 0
      ? {
          kind: "empty",
          reading: { ...reply.reading, retentionMs: reply.retentionMs },
          // An empty answer has no sentence: the page draws nothing at all for it,
          // so composing one here would be a string no surface can show. The
          // window still travels on the reading, which is where this shell keeps
          // it; the maintenance command reads the window from its own reply.
          detail: null,
          retentionMs: reply.retentionMs,
        }
      : {
          kind: "reading",
          reading: { ...reply.reading, retentionMs: reply.retentionMs },
          detail: null,
          retentionMs: reply.retentionMs,
        };
  }

  return {
    load,
    cancel() {
      serial += 1;
      current = null;
    },
  };
}

/** The outcome of a request that a newer one replaced, or that the page left. */
function dropped(): WorkflowRunsLoad {
  return { kind: "dropped", reading: null, detail: null, retentionMs: null };
}

/**
 * The sentence an empty answer is explained with, for the maintenance command.
 *
 * The window is the engine's own report; the wording is this shell's. The strip
 * no longer draws this sentence -- an empty list draws nothing -- so its one
 * caller is the `/maintenance workflows` output, which states the engine's silence
 * in text rather than as an absent section.
 *
 * @param retentionMs the window the answer carried
 * @returns the sentence
 */
export function emptySentenceOf(retentionMs: number | null): string {
  const window = retentionMs === null ? null : retentionText(retentionMs);

  return window === null
    ? "the engine lists no runs for this conversation"
    : `the engine lists no runs for this conversation; ${window}`;
}

/**
 * How long a finished run stays listed, as one clause.
 *
 * @param retentionMs the reported window
 * @returns the clause
 */
function retentionText(retentionMs: number): string {
  if (retentionMs > 0 && retentionMs % 60_000 === 0) {
    const minutes = retentionMs / 60_000;

    return `finished runs are kept for ${String(minutes)} ${minutes === 1 ? "minute" : "minutes"} after they finish`;
  }

  const seconds = Math.round(retentionMs / 1000);

  return `finished runs are kept for ${String(seconds)} ${seconds === 1 ? "second" : "seconds"} after they finish`;
}

/**
 * The preload bridge this module reads, or `null` when the preload did not load.
 *
 * Read from the documented global rather than imported from the boot module: boot
 * reads the document's URL and requires a `#root`, and a page host that pulled
 * that module in could not be mounted in a test.
 *
 * @returns the bridge, or `null`
 */
export function workflowRunsBridge(): WorkflowRunsBridge | null {
  const candidate = Reflect.get(globalThis, "haruyuki") as unknown;

  if (!isRecord(candidate)) return null;

  const invoke = candidate["invoke"];

  return typeof invoke === "function" ? (candidate as unknown as WorkflowRunsBridge) : null;
}

/**
 * The workflow reading of one conversation, or `null` when there is none to draw.
 *
 * A pair change cancels the read for the old pair and starts one for the new, so
 * an answer that arrives late is never applied to the page that moved.
 *
 * @param pair the pair the page is drawing, or `null` when it names none
 * @param tabId this pane's instance id, or `undefined` before one exists
 * @returns the reading the shared page may draw, and the sentence a failure stated
 */
export function useConversationWorkflowRuns(
  pair: WorkflowRunsScope | null,
  tabId: string | undefined,
): WorkflowRunsView {
  const agentId = pair?.agentId ?? null;
  const conversationId = pair?.conversationId ?? null;
  const [view, setView] = useState<WorkflowRunsView>(NO_WORKFLOW_RUNS_VIEW);

  useEffect(() => {
    const bridge = workflowRunsBridge();

    if (bridge === null || agentId === null || conversationId === null || tabId === undefined) {
      setView(NO_WORKFLOW_RUNS_VIEW);

      return;
    }

    const loader = createWorkflowRunsLoader({
      invoke: (channel, payload) => bridge.invoke(channel, payload),
      tabId,
      log: reportDiagnostic,
    });

    let live = true;

    void loader.load({ agentId, conversationId }).then((load) => {
      if (!live) return;

      const next = viewOf(load);

      // `dropped` is an answer that belonged to a request this page replaced, so
      // it changes nothing here: the request that replaced it owns the state.
      if (next !== null) setView(next);
    });

    return () => {
      live = false;
      loader.cancel();
    };
  }, [agentId, conversationId, tabId]);

  return view;
}
