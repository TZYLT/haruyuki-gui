// @vitest-environment jsdom
/**
 * The panel's workflow reading: what it asks, and what it hands the page.
 *
 * The wrapper is mounted over a stub page body that records the prop it received,
 * inside a transport provider that names the conversation. A fake
 * `acquireVsCodeApi` records the request the document posts, and the tests deliver
 * the host's answers as window messages, which is how the panel receives them.
 */

import { render, screen, act } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  ConversationTransportProvider,
  UNAVAILABLE_TRANSPORT,
  type PageDefinition,
  type PageProps,
} from "@haruyuki/ui";

import {
  CONVERSATION_WORKFLOW_RUNS_ANSWER_KIND,
  CONVERSATION_WORKFLOW_RUNS_REQUEST_KIND,
  readWorkflowRunsAnswer,
  withConversationWorkflowRuns,
  type WorkflowRunsReading,
} from "./conversation-workflow-runs.js";

/** Every message the document posted. */
const posted: unknown[] = [];

/** The pair this page draws. */
const PAIR = { agentId: "agent-a", conversationId: "conversation-a" };

/** One run in the host's crossing shape. */
const RUN = {
  taskId: "task-1",
  name: "review the change",
  description: "three reviewers over one diff",
  status: "running",
  startedAtMs: 1_700_000_000_000,
  finishedAtMs: null,
  durationMs: 4200,
  agentsTotal: 3,
  agentsDone: 1,
  agentsFailed: 0,
  agentsRunning: 2,
  totalTokens: 1200,
  error: null,
};

// The document's API handle is acquired once per panel session, so it is installed
// before any mount and every test reads the same recorded messages.
beforeAll(() => {
  Object.assign(globalThis, {
    acquireVsCodeApi: () => ({
      postMessage: (message: unknown) => {
        posted.push(message);
      },
    }),
  });
});

/** The frame's page props. */
const PAGE_PROPS: PageProps = {
  instanceId: "conversation-1",
  params: {},
  active: true,
  visible: true,
  setTitle: () => undefined,
  setBadge: () => undefined,
  openPage: () => "next",
  close: () => undefined,
};

/** What the stub body drew. */
let drawn: WorkflowRunsReading | null | undefined;

/** The failure sentence the stub body was handed, or `null` when none. */
let drawnFailure: string | null = null;

// The stub's record is per test: an assertion that reads it must not see the
// previous test's mount.
beforeEach(() => {
  drawn = undefined;
  drawnFailure = null;
});

/**
 * A page definition whose body records the workflow props it received.
 */
function stubPage(): PageDefinition {
  function Body(
    props: PageProps & {
      readonly workflowRuns?: WorkflowRunsReading | null;
      readonly workflowRunsFailure?: string | null;
    },
  ) {
    drawn = props.workflowRuns ?? null;
    drawnFailure = props.workflowRunsFailure ?? null;

    return (
      <div data-testid="body" data-runs={String(props.workflowRuns?.runs.length ?? -1)}>
        {props.workflowRuns?.runs[0]?.description ?? "no run"}
      </div>
    );
  }

  return {
    id: "conversation",
    titleKey: "page.conversation.title",
    icon: "info",
    component: Body,
  };
}

/**
 * The wrapped definition, created once like the registry's own.
 *
 * One definition for the whole file is the production shape: the pair changes
 * under a mounted component, and the component identity staying still is what
 * keeps the panel from remounting when it moves.
 */
const PAGE = withConversationWorkflowRuns(stubPage());

/**
 * Mount the wrapped page over one conversation.
 *
 * @param conversationId the conversation the transport names
 * @returns the render result
 */
function mount(conversationId: string) {
  const Component = PAGE.component;

  const transport = {
    ...UNAVAILABLE_TRANSPORT,
    agentId: PAIR.agentId,
    conversationId,
  };

  return render(
    <ConversationTransportProvider value={transport}>
      <Component {...PAGE_PROPS} />
    </ConversationTransportProvider>,
  );
}

/**
 * Deliver one host answer to the document.
 *
 * @param answer the message the host posted
 */
function deliver(answer: Record<string, unknown>): void {
  act(() => {
    globalThis.dispatchEvent(new MessageEvent("message", { data: answer }));
  });
}

/**
 * The last request the document posted.
 *
 * @returns the message, or `undefined`
 */
function lastRequest(): Record<string, unknown> | undefined {
  for (let index = posted.length - 1; index >= 0; index -= 1) {
    const message = posted[index];

    if (
      typeof message === "object" &&
      message !== null &&
      (message as { readonly kind?: unknown }).kind === CONVERSATION_WORKFLOW_RUNS_REQUEST_KIND
    ) {
      return message as Record<string, unknown>;
    }
  }

  return undefined;
}

/** One successful answer for the pair given. */
function answerWith(
  requestId: string,
  runs: readonly unknown[] = [RUN],
  pair: { readonly agentId: string; readonly conversationId: string } = PAIR,
): Record<string, unknown> {
  return {
    kind: CONVERSATION_WORKFLOW_RUNS_ANSWER_KIND,
    requestId,
    ok: true,
    reading: {
      agentId: pair.agentId,
      conversationId: pair.conversationId,
      retentionMs: 300_000,
      empty: runs.length === 0,
      runs,
    },
  };
}

describe("the panel's workflow reading", () => {
  it("pins the two message kinds the host spells separately", () => {
    expect(CONVERSATION_WORKFLOW_RUNS_REQUEST_KIND).toBe("conversation.workflow-runs.request");
    expect(CONVERSATION_WORKFLOW_RUNS_ANSWER_KIND).toBe("conversation.workflow-runs.answer");
  });

  it("asks the host for the conversation's runs when it mounts", () => {
    drawn = undefined;
    mount(PAIR.conversationId);

    const request = lastRequest();

    expect(request?.["kind"]).toBe(CONVERSATION_WORKFLOW_RUNS_REQUEST_KIND);
    expect(typeof request?.["requestId"]).toBe("string");
    // The request names no pair: the host reads the one it confirmed.
    expect(request?.["agentId"]).toBeUndefined();
    expect(request?.["conversationId"]).toBeUndefined();
  });

  it("hands the page the reading the host answered with", () => {
    mount(PAIR.conversationId);

    const requestId = lastRequest()?.["requestId"] as string;

    deliver(answerWith(requestId));

    expect(drawn?.agentId).toBe(PAIR.agentId);
    expect(drawn?.conversationId).toBe(PAIR.conversationId);
    expect(drawn?.runs).toEqual([
      {
        processId: "task-1",
        status: "running",
        description: "three reviewers over one diff",
        startedAtMs: 1_700_000_000_000,
        progress: {
          agentsTotal: 3,
          agentsDone: 1,
          agentsFailed: 0,
          agentsRunning: 2,
          totalTokens: 1200,
        },
      },
    ]);
    expect(screen.getByTestId("body").getAttribute("data-runs")).toBe("1");
    expect(screen.getByText("three reviewers over one diff")).toBeDefined();
  });

  it("hands an empty successful answer over as an empty reading with its window", () => {
    mount(PAIR.conversationId);

    const requestId = lastRequest()?.["requestId"] as string;

    deliver(answerWith(requestId, []));

    expect(drawn?.runs).toEqual([]);
    // The window is still decoded onto the reading the engine's answer carried --
    // the reading type declares it, and the shared model pins it -- but the strip
    // prints nothing for an empty list, so this is a decode fact, not a drawn
    // sentence.
    expect(drawn?.retentionMs).toBe(300_000);
    expect(screen.getByTestId("body").getAttribute("data-runs")).toBe("0");
  });

  it("hands nothing over when the answer names another conversation", () => {
    mount(PAIR.conversationId);

    const requestId = lastRequest()?.["requestId"] as string;

    deliver(answerWith(requestId, [RUN], { agentId: PAIR.agentId, conversationId: "elsewhere" }));

    expect(drawn).toBeNull();
    expect(screen.queryByText("three reviewers over one diff")).toBeNull();
  });

  it("hands a failure over as its sentence, never as an empty reading", () => {
    mount(PAIR.conversationId);

    const requestId = lastRequest()?.["requestId"] as string;

    deliver({
      kind: CONVERSATION_WORKFLOW_RUNS_ANSWER_KIND,
      requestId,
      ok: false,
      code: "refused",
      detail: "the workflow registry is unavailable right now",
      engineText: "the workflow registry is unavailable right now",
    });

    // The reading is absent -- a failed read says nothing about the list -- and
    // the engine's sentence is what the page draws instead of a blank.
    expect(drawn).toBeNull();
    expect(drawnFailure).toBe("the workflow registry is unavailable right now");
    expect(screen.queryByText("three reviewers over one diff")).toBeNull();
  });

  it("ignores a late answer for the previous pair after the page moved", () => {
    const { rerender } = mount(PAIR.conversationId);
    const firstRequestId = lastRequest()?.["requestId"] as string;

    const Component = PAGE.component;
    const moved = { ...UNAVAILABLE_TRANSPORT, agentId: PAIR.agentId, conversationId: "other" };

    rerender(
      <ConversationTransportProvider value={moved}>
        <Component {...PAGE_PROPS} />
      </ConversationTransportProvider>,
    );

    const secondRequestId = lastRequest()?.["requestId"] as string;

    expect(secondRequestId).not.toBe(firstRequestId);

    // The old answer arrives after the page moved: it is not this page's.
    deliver(answerWith(firstRequestId));

    expect(drawn?.conversationId ?? null).not.toBe(PAIR.conversationId);
    expect(screen.queryByText("three reviewers over one diff")).toBeNull();
  });

  it("hands nothing over before the host has answered", () => {
    mount(PAIR.conversationId);

    expect(drawn).toBeNull();
    expect(screen.getByTestId("body").getAttribute("data-runs")).toBe("-1");
  });
});

describe("reading one answer", () => {
  it("refuses a message of another family or another request", () => {
    const answer = answerWith("request-1");

    expect(readWorkflowRunsAnswer({ ...answer, kind: "page.open" }, PAIR, "request-1")).toBeNull();
    expect(readWorkflowRunsAnswer(answer, PAIR, "request-2")).toBeNull();
    expect(readWorkflowRunsAnswer("answer", PAIR, "request-1")).toBeNull();
  });

  it("hands an empty answer over as an empty reading, with no sentence to draw", () => {
    const load = readWorkflowRunsAnswer(answerWith("request-1", []), PAIR, "request-1");

    expect(load?.kind).toBe("empty");
    // The reading travels so a run the previous reading listed and this one does
    // not is reported as no longer listed; the window travels on it as the engine
    // reported it.
    expect(load?.reading?.runs).toEqual([]);
    expect(load?.reading?.retentionMs).toBe(300_000);
    // No sentence: the strip draws nothing at all for an empty list, so a detail
    // here would be a string no surface could show.
    expect(load?.detail).toBeNull();
  });

  it("answers an unreadable reading as a stated failure", () => {
    const answer = {
      kind: CONVERSATION_WORKFLOW_RUNS_ANSWER_KIND,
      requestId: "request-1",
      ok: true,
      reading: { agentId: PAIR.agentId, conversationId: PAIR.conversationId, runs: [{}] },
    };
    const load = readWorkflowRunsAnswer(answer, PAIR, "request-1");

    expect(load?.kind).toBe("failed");
    expect(load?.reading).toBeNull();
  });
});
