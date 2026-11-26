/**
 * The three facts the conversation page reads beyond its pushed views.
 *
 * What these tests are for
 *   Each of the three has a failure mode that compiles and looks right on
 *   screen, so each case below is written to fail against that specific mistake
 *   rather than to prove the happy path twice:
 *
 *   - the subagent list is a pull, and a subscription would deliver nothing;
 *   - an unanswered or unreadable reading must omit the key, not send `[]`,
 *     because "nobody told me" and "there are none" are different statements;
 *   - a transcript must read the run's own conversation and must never fall back
 *     to the panel's, which would show the reader the page already behind the
 *     overlay and call it the run's.
 *
 * @vitest-environment jsdom
 */

import { act, render, screen, waitFor } from "@testing-library/react";
import { createElement, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "@haruyuki/ui";
import type { SubagentEntity } from "@haruyuki/protocol";

import { createSessionViews, type SessionViewsStore } from "../session-views.js";
import { resetWebviewApi } from "../bridge.js";
import { usePanelSubagents } from "../subagents-host.js";
import { usePanelTopics } from "../topics-host.js";
import { usePanelTranscript, type PanelTranscript } from "../transcript-host.js";
import type { ConversationFeedStore } from "../transport.js";

/** Everything a test posted through the page handle. */
let posted: unknown[] = [];

/** A run, with only the fields a case cares about spelled out. */
function run(overrides: Partial<SubagentEntity> = {}): SubagentEntity {
  return {
    subagentId: "run-1",
    parentAgentId: "agent-1",
    conversationId: "conversation-run",
    type: "explore",
    description: "Look around",
    status: "running",
    totalTokens: 10,
    durationMs: 100,
    error: null,
    ...overrides,
  };
}

/** A `session.result` answer, as the host frames it. */
function answerBody(reqId: string, selector: string, value: unknown): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: "session.result",
    reqId,
    body: { ok: true, selector, value },
  });
}

/** A `session.view` frame, for the turn-edge cases. */
function viewFrame(selector: string, value: unknown, revision = 1): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: "session.view",
    body: { selector, value, revision, params: { conversationId: "conversation-1" } },
  });
}

/** The session requests this panel posted, decoded from their `payload` text. */
function controlRequests(): {
  t: string;
  selector?: string;
  params?: unknown;
  instanceId?: string;
}[] {
  const requests: { t: string; selector?: string; params?: unknown; instanceId?: string }[] = [];

  for (const message of posted) {
    if (typeof message !== "object" || message === null) continue;

    const record = message as Record<string, unknown>;

    if (record["kind"] !== "session.request") continue;

    const payload = record["payload"];

    if (typeof payload !== "string") continue;

    try {
      const frame = JSON.parse(payload) as Record<string, unknown>;
      const body = frame["body"];
      const fields =
        typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};

      requests.push({
        t: String(frame["t"]),
        ...(typeof fields["instanceId"] === "string" ? { instanceId: fields["instanceId"] } : {}),
        ...(typeof fields["selector"] === "string" ? { selector: fields["selector"] } : {}),
        ...(fields["params"] === undefined ? {} : { params: fields["params"] }),
      });
    } catch {
      continue;
    }
  }

  return requests;
}

beforeEach(() => {
  posted = [];

  const handle = {
    postMessage: (message: unknown): void => {
      posted.push(message);
    },
    getState: () => ({}),
    setState: () => undefined,
  };

  Reflect.set(globalThis, "acquireVsCodeApi", () => handle);

  // The handle is resolved once per document; a fresh case is a fresh document.
  resetWebviewApi();
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "acquireVsCodeApi");
  resetWebviewApi();
  vi.restoreAllMocks();
});

/** A probe that reports what the hook returned, through the DOM. */
function SubagentsProbe({
  views,
  conversationId,
}: {
  readonly views: SessionViewsStore | null;
  readonly conversationId: string | null;
}): ReactElement {
  const subagents = usePanelSubagents(views, conversationId);

  return createElement(
    "p",
    { "data-testid": "out" },
    subagents === undefined
      ? "absent"
      : `${String(subagents.length)}:${subagents.map((r) => r.subagentId).join(",")}`,
  );
}

/** A probe over the topic hook. */
function TopicsProbe({
  views,
  conversationId,
  agentId,
}: {
  readonly views: SessionViewsStore | null;
  readonly conversationId: string | null;
  readonly agentId: string | null;
}): ReactElement {
  const boundaries = usePanelTopics(views, conversationId, agentId);

  return createElement(
    "p",
    { "data-testid": "out" },
    boundaries === undefined
      ? "absent"
      : boundaries.map((b) => `${b.boundaryMessageId}=${b.title ?? "-"}`).join(","),
  );
}

/** A probe over the transcript hook, with a feed the test controls. */
function TranscriptProbe({
  subagents,
  conversation,
  openId,
}: {
  readonly subagents: readonly SubagentEntity[] | undefined;
  readonly conversation: ConversationFeedStore | null;
  readonly openId: string | null;
}): ReactElement {
  const transcript: PanelTranscript = usePanelTranscript({ subagents, conversation });

  // The open verb is driven from the DOM so the case can open a run the way a
  // reader would, rather than by reaching into the hook.
  return createElement(
    "div",
    undefined,
    createElement(
      "button",
      { type: "button", onClick: (): void => transcript.onOpenTranscript(openId ?? "") },
      "open",
    ),
    createElement(
      "p",
      { "data-testid": "draws" },
      transcript.transcript === undefined ? "none" : "open",
    ),
  );
}

/** A feed store whose transcript reads this test answers by hand. */
function feedStub(reads: string[]): ConversationFeedStore {
  return {
    getSnapshot: () => ({ status: "ready", blocks: [], hasMore: false, error: null }),
    subscribe: () => () => undefined,
    adoptIdentity: () => undefined,
    identity: () => ({ agentId: "agent-1", conversationId: "conversation-1" }),
    adoptHistory: () => undefined,
    loadOlder: () => Promise.resolve(),
    reload: async () => undefined,
    readTranscript: (conversationId: string) => {
      reads.push(conversationId);

      return Promise.resolve({ blocks: [], error: null });
    },
  };
}

describe("the subagent list is pulled, not subscribed", () => {
  it("asks with session.select and never with session.subscribe", async () => {
    const views = createSessionViews();

    render(createElement(SubagentsProbe, { views, conversationId: "conversation-1" }));

    await waitFor(() => {
      expect(controlRequests().length).toBeGreaterThan(0);
    });

    const requests = controlRequests();

    // The load-bearing assertion: an implementation that mirrored the queued
    // count would subscribe, and the core would record it and send nothing.
    expect(requests.every((request) => request.t === "session.select")).toBe(true);
    expect(requests.some((request) => request.t === "session.subscribe")).toBe(false);
    expect(requests[0]?.selector).toBe("entity.subagents");
  });

  it("carries the conversation it was asked about as the selector's params", async () => {
    const views = createSessionViews();

    render(createElement(SubagentsProbe, { views, conversationId: "conversation-7" }));

    await waitFor(() => {
      expect(controlRequests().length).toBeGreaterThan(0);
    });

    expect(controlRequests()[0]?.params).toEqual({ conversationId: "conversation-7" });
  });

  it("adds no key before an answer, rather than an empty list", async () => {
    const views = createSessionViews();

    render(createElement(SubagentsProbe, { views, conversationId: "conversation-1" }));

    // Unanswered is not "none delegated": the page draws nothing either way,
    // but an empty array would be a claim this side cannot make.
    expect(screen.getByTestId("out").textContent).toBe("absent");
  });

  it("publishes the runs once the answer arrives", async () => {
    const views = createSessionViews();

    render(createElement(SubagentsProbe, { views, conversationId: "conversation-1" }));

    await waitFor(() => {
      expect(controlRequests().length).toBeGreaterThan(0);
    });

    // The first id the store mints, so the answer is correlated on a real id
    // rather than one the test invented.
    act(() => {
      views.receive(answerBody("panel-1", "entity.subagents", [run()]));
    });

    expect(screen.getByTestId("out").textContent).toBe("1:run-1");
  });

  it("keeps the reading unknown when the answer is a refusal", async () => {
    const views = createSessionViews();

    render(createElement(SubagentsProbe, { views, conversationId: "conversation-1" }));

    await waitFor(() => {
      expect(controlRequests().length).toBeGreaterThan(0);
    });

    act(() => {
      views.receive(
        JSON.stringify({
          v: 1,
          ch: "control",
          seq: 0,
          t: "session.result",
          reqId: "panel-1",
          body: { ok: false, code: "SELECTOR_FAILED" },
        }),
      );
    });

    // A refusal is not an empty list: the engine did not say there are none.
    expect(screen.getByTestId("out").textContent).toBe("absent");
  });

  it("ignores an answer for an id it never minted", async () => {
    const views = createSessionViews();

    render(createElement(SubagentsProbe, { views, conversationId: "conversation-1" }));

    await waitFor(() => {
      expect(controlRequests().length).toBeGreaterThan(0);
    });

    act(() => {
      views.receive(answerBody("panel-99", "entity.subagents", [run()]));
    });

    expect(screen.getByTestId("out").textContent).toBe("absent");
  });

  it("drops a run list belonging to a conversation it has left", async () => {
    const views = createSessionViews();

    const { rerender } = render(
      createElement(SubagentsProbe, { views, conversationId: "conversation-1" }),
    );

    await waitFor(() => {
      expect(controlRequests().length).toBeGreaterThan(0);
    });

    // The store clears the reading when the conversation changes, so an answer
    // arriving for the old one cannot be drawn as the new one's.
    rerender(createElement(SubagentsProbe, { views, conversationId: "conversation-2" }));

    act(() => {
      views.receive(answerBody("panel-1", "entity.subagents", [run()]));
    });

    expect(screen.getByTestId("out").textContent).toBe("absent");
  });

  it("re-reads when the turn ends, and not when it starts", async () => {
    const views = createSessionViews();

    render(createElement(SubagentsProbe, { views, conversationId: "conversation-1" }));

    await waitFor(() => {
      expect(controlRequests().length).toBe(1);
    });

    // A turn starting is not news about runs: nothing can have appeared yet.
    act(() => {
      views.receive(viewFrame("view.tabActivity", { streaming: true, approvals: 0, unread: 0 }, 2));
    });

    expect(controlRequests().length).toBe(1);

    act(() => {
      views.receive(
        viewFrame("view.tabActivity", { streaming: false, approvals: 0, unread: 0 }, 3),
      );
    });

    await waitFor(() => {
      expect(controlRequests().length).toBe(2);
    });
  });
});

describe("topic boundaries", () => {
  it("asks the host by message kind with the agent that owns the conversation", async () => {
    const views = createSessionViews();

    render(
      createElement(TopicsProbe, { views, conversationId: "conversation-1", agentId: "agent-1" }),
    );

    await waitFor(() => {
      expect(posted.length).toBeGreaterThan(0);
    });

    // The agent is load-bearing: the backend cannot resolve the implicit
    // `default` conversation without it.
    expect(posted[0]).toEqual({
      kind: "topic.read",
      conversationId: "conversation-1",
      agentId: "agent-1",
    });
  });

  it("names no capability from the panel side", async () => {
    const views = createSessionViews();

    render(
      createElement(TopicsProbe, { views, conversationId: "conversation-1", agentId: "agent-1" }),
    );

    await waitFor(() => {
      expect(posted.length).toBeGreaterThan(0);
    });

    // A capability name in the webview is what the repository's gate refuses, so
    // the message names a kind and the host owns the wire name.
    expect(JSON.stringify(posted)).not.toContain("topic.list");
  });

  it("adds no key before the answer", async () => {
    const views = createSessionViews();

    render(
      createElement(TopicsProbe, { views, conversationId: "conversation-1", agentId: "agent-1" }),
    );

    expect(screen.getByTestId("out").textContent).toBe("absent");
  });

  it("publishes the boundaries the host answered", async () => {
    const views = createSessionViews();

    render(
      createElement(TopicsProbe, { views, conversationId: "conversation-1", agentId: "agent-1" }),
    );

    await waitFor(() => {
      expect(posted.length).toBeGreaterThan(0);
    });

    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            kind: "topic.read.result",
            conversationId: "conversation-1",
            boundaries: [{ boundaryMessageId: "message-2", title: "Earlier topic" }],
          },
        }),
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId("out").textContent).toBe("message-2=Earlier topic");
    });
  });

  it("keeps the reading absent when the host reports a failure", async () => {
    const views = createSessionViews();

    render(
      createElement(TopicsProbe, { views, conversationId: "conversation-1", agentId: "agent-1" }),
    );

    await waitFor(() => {
      expect(posted.length).toBeGreaterThan(0);
    });

    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { kind: "topic.read.result", conversationId: "conversation-1", error: "no engine" },
        }),
      );
    });

    // A refusal is not "no topics": the same drawing, but no claim about content.
    expect(screen.getByTestId("out").textContent).toBe("absent");
  });
});

describe("one run's transcript", () => {
  it("reads the run's own conversation, never the panel's", async () => {
    const reads: string[] = [];

    render(
      createElement(TranscriptProbe, {
        subagents: [run({ subagentId: "run-1", conversationId: "conversation-run" })],
        conversation: feedStub(reads),
        openId: "run-1",
      }),
    );

    act(() => {
      screen.getByText("open").click();
    });

    await waitFor(() => {
      expect(reads).toEqual(["conversation-run"]);
    });
  });

  it("draws unavailable, and reads nothing, for a run with no conversation", async () => {
    const reads: string[] = [];

    render(
      createElement(TranscriptProbe, {
        subagents: [run({ subagentId: "run-1", conversationId: null })],
        conversation: feedStub(reads),
        openId: "run-1",
      }),
    );

    act(() => {
      screen.getByText("open").click();
    });

    // The forbidden fallback: reading the panel's conversation here would show
    // the reader the page behind the overlay and call it the run's transcript.
    expect(reads).toEqual([]);
  });

  it("draws nothing at all until the reader opens a run", () => {
    render(
      createElement(TranscriptProbe, {
        subagents: [run()],
        conversation: feedStub([]),
        openId: null,
      }),
    );

    expect(screen.getByTestId("draws").textContent).toBe("none");
  });
});
