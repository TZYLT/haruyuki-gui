/**
 * The conversation panel's workflow strip: what the document asks for, and what
 * it may draw.
 *
 * ## Why the document asks at all
 *
 * The panel is a browser context. The engine client is a Node module, and the
 * workflow read is one capability with a confirmed scope, so only the extension
 * host can make it. The document therefore asks its host by message, naming no
 * pair: the host reads the conversation this panel is bound to and stamps the
 * answer with that pair.
 *
 * ## Why a late answer is dropped here as well as there
 *
 * The host drops an answer whose binding or activation moved while the read was
 * in flight. The document checks again, for its own facts: the pair this page
 * draws can change between the request and the answer (a re-bind, a restored
 * panel), and a reading whose stamp is no longer the pair on screen is not this
 * page's answer. The effect's own cleanup is the second guard: a request whose
 * effect was torn down is no longer listening, so its answer cannot land.
 *
 * ## Why the failure and empty states are different
 *
 * An empty answer is a window: the engine's registry holds no run for this pair
 * right now, and a run the previous reading listed and this one does not is
 * reported as no longer listed. A failed read says nothing about the list, so it
 * is never handed to the page as an empty reading -- it would turn a refusal into
 * a false "no runs" and a disappearance notice on top of it. The failure travels
 * as its own sentence instead: the engine's own words when it refused, and the
 * read layer's classified sentence otherwise.
 *
 * ## Why the message kinds are spelled in two files
 *
 * The host side of this family lives in `host/workflow-runs.ts`, and the shell
 * publishes no shared module for it yet. Both files spell the two constants and
 * both pin them with a test, so a change that lands on one side fails on the
 * other rather than silently posting a message nobody reads.
 */

import { useEffect, useRef, useState, type ComponentType, type ReactElement } from "react";

import { useConversationTransport, type PageDefinition, type PageProps } from "@haruyuki/ui";

import { webviewApi } from "./bridge.js";

/** Document to host: read the runs of the conversation this document shows. */
export const CONVERSATION_WORKFLOW_RUNS_REQUEST_KIND = "conversation.workflow-runs.request";

/** Host to document: the reading, or the failure that replaced it. */
export const CONVERSATION_WORKFLOW_RUNS_ANSWER_KIND = "conversation.workflow-runs.answer";

/** The pair one reading is made for. */
export interface WorkflowRunsScope {
  readonly agentId: string;
  readonly conversationId: string;
}

/**
 * One run, in the shape the shared section draws.
 *
 * A structural copy of the section's own reading type: that type is not part of
 * `@haruyuki/ui`'s published surface, and the page's prop is structural, so this
 * shell states what it hands over.
 */
export interface ConversationWorkflowRunReading {
  readonly processId: string;
  readonly status: string;
  readonly description: string;
  readonly startedAtMs: number | null;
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
  /** How long a finished run stays listed, in ms, as the host reported it. */
  readonly retentionMs?: number | null;
  readonly runs: readonly ConversationWorkflowRunReading[];
}

/** What one request produced. */
export interface WorkflowRunsLoad {
  readonly kind: "reading" | "empty" | "failed" | "dropped";
  /** The reading the page may draw; `null` for every outcome but a reading. */
  readonly reading: WorkflowRunsReading | null;
  /** Why there is no reading, or the window that explains an empty one. */
  readonly detail: string | null;
  /** How long a finished run stays listed, when the host reported it. */
  readonly retentionMs: number | null;
}

/** The load a page that has not asked yet holds. */
export const NO_WORKFLOW_RUNS_LOAD: WorkflowRunsLoad = Object.freeze({
  kind: "dropped",
  reading: null,
  detail: null,
  retentionMs: null,
});

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns whether it is a finite, non-negative number */
function isAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * One run of an answer, or `null` when it is not one this document may draw.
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
 * @returns the reading and its window, or `null`
 */
function readingOf(
  raw: unknown,
): { readonly reading: WorkflowRunsReading; readonly retentionMs: number | null } | null {
  if (!isRecord(raw)) return null;

  const agentId = raw["agentId"];
  const conversationId = raw["conversationId"];
  const rawRuns = raw["runs"];
  const rawRetention = raw["retentionMs"];

  if (typeof agentId !== "string" || agentId === "") return null;
  if (typeof conversationId !== "string" || conversationId === "") return null;
  if (!Array.isArray(rawRuns)) return null;

  const runs: ConversationWorkflowRunReading[] = [];

  for (const raw of rawRuns) {
    const run = runReadingOf(raw);

    if (run === null) return null;

    runs.push(run);
  }

  return {
    reading: {
      agentId,
      conversationId,
      retentionMs: isAmount(rawRetention) ? rawRetention : null,
      runs,
    },
    retentionMs: isAmount(rawRetention) ? rawRetention : null,
  };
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
 * The sentence an empty reading is explained with.
 *
 * @param retentionMs the window the answer carried
 * @returns the sentence
 */
export function emptySentenceOf(retentionMs: number | null): string {
  return retentionMs === null
    ? "the engine lists no runs for this conversation"
    : `the engine lists no runs for this conversation; ${retentionText(retentionMs)}`;
}

/**
 * Read one host answer against the pair this page is drawing.
 *
 * @param raw the untrusted answer
 * @param pair the pair the page draws, or `null` when it names none
 * @param requestId the id the request carried
 * @returns the load, or `null` when the message is not this request's answer
 */
export function readWorkflowRunsAnswer(
  raw: unknown,
  pair: WorkflowRunsScope | null,
  requestId: string,
): WorkflowRunsLoad | null {
  if (!isRecord(raw)) return null;
  if (raw["kind"] !== CONVERSATION_WORKFLOW_RUNS_ANSWER_KIND) return null;
  if (raw["requestId"] !== requestId) return null;

  const ok = raw["ok"];

  if (ok === false) {
    const detail = raw["detail"];

    // A failure the page cannot name is not a failure it can draw: the load is
    // still a failure, with this document's own sentence rather than a blank.
    return {
      kind: "failed",
      reading: null,
      detail:
        typeof detail === "string" && detail !== ""
          ? detail
          : "The workflow runs could not be read.",
      retentionMs: null,
    };
  }

  if (ok !== true) return null;

  const decoded = readingOf(raw["reading"]);

  if (decoded === null) {
    return {
      kind: "failed",
      reading: null,
      detail: "The workflow run reading could not be read.",
      retentionMs: null,
    };
  }

  // The stamp is the host's verified attribution; a reading that names another
  // pair is not this page's answer, whatever it says.
  if (
    pair === null ||
    decoded.reading.agentId !== pair.agentId ||
    decoded.reading.conversationId !== pair.conversationId
  ) {
    return {
      kind: "dropped",
      reading: null,
      detail: null,
      retentionMs: decoded.retentionMs,
    };
  }

  return decoded.reading.runs.length === 0
    ? {
        kind: "empty",
        reading: decoded.reading,
        detail: emptySentenceOf(decoded.retentionMs),
        retentionMs: decoded.retentionMs,
      }
    : {
        kind: "reading",
        reading: decoded.reading,
        detail: null,
        retentionMs: decoded.retentionMs,
      };
}

/**
 * Ask the host for this conversation's runs, and keep the answer that is ours.
 *
 * @param pair the pair the page draws, or `null` when it names none
 * @returns the load the page draws from
 */
export function useConversationWorkflowRuns(pair: WorkflowRunsScope | null): WorkflowRunsLoad {
  const agentId = pair?.agentId ?? null;
  const conversationId = pair?.conversationId ?? null;
  const [load, setLoad] = useState<WorkflowRunsLoad>(NO_WORKFLOW_RUNS_LOAD);
  const serial = useRef(0);

  useEffect(() => {
    if (agentId === null || conversationId === null) {
      setLoad(NO_WORKFLOW_RUNS_LOAD);

      return;
    }

    const api = webviewApi();

    if (api === null) {
      // A page drawn outside a webview (a test, a plain browser) has no host to
      // ask and no reading to draw; that is a state, not a failure to report.
      setLoad(NO_WORKFLOW_RUNS_LOAD);

      return;
    }

    serial.current += 1;
    const requestId = `workflow-runs-${String(serial.current)}`;
    const requested: WorkflowRunsScope = { agentId, conversationId };
    let live = true;

    const onMessage = (event: MessageEvent): void => {
      if (!live) return;

      const answer = readWorkflowRunsAnswer(event.data, requested, requestId);

      if (answer === null) return;

      live = false;
      setLoad(answer);
    };

    globalThis.addEventListener?.("message", onMessage);

    api.postMessage({
      kind: CONVERSATION_WORKFLOW_RUNS_REQUEST_KIND,
      requestId,
    });

    return () => {
      live = false;
      globalThis.removeEventListener?.("message", onMessage);
    };
  }, [agentId, conversationId]);

  return load;
}

/**
 * The shared conversation page's props plus the reading this panel hands it.
 *
 * The page's declared extras are erased to the page contract by the shared
 * definition, so the one prop this wrapper contributes is named here rather than
 * inferred from a component type the package does not publish.
 */
type WorkflowPageProps = PageProps & {
  readonly workflowRuns?: WorkflowRunsReading | null;
  readonly workflowRunsFailure?: string | null;
};

/**
 * Wrap one conversation page definition with this panel's workflow reading.
 *
 * The shared body is unchanged: this only supplies the prop it draws the strip
 * from, read from the conversation this panel is bound to.
 *
 * @param shared the shared page definition to wrap
 * @returns the definition whose component supplies the reading
 */
export function withConversationWorkflowRuns(shared: PageDefinition): PageDefinition {
  const Body = shared.component as unknown as ComponentType<WorkflowPageProps>;

  function ConversationWorkflowRunsPage(props: PageProps): ReactElement {
    const transport = useConversationTransport();
    const agentId = transport.agentId ?? null;
    const conversationId = transport.conversationId ?? null;
    const pair = agentId === null || conversationId === null ? null : { agentId, conversationId };
    const load = useConversationWorkflowRuns(pair);

    return (
      <Body
        {...props}
        workflowRuns={load.reading}
        workflowRunsFailure={load.kind === "failed" ? load.detail : null}
      />
    );
  }

  return { ...shared, component: ConversationWorkflowRunsPage };
}
