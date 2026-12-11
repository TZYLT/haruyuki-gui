// @vitest-environment node
/**
 * The search page's host half, from a request a document posted to the answer
 * it receives.
 *
 * What these cases pin
 *   The panel half's own suite proves what it draws; it cannot prove who
 *   answered. This module is that answerer, and the claims about it are the ones
 *   a frame crossing the channel cannot show: that a request this host will not
 *   run is still answered when it names itself, that a widening is refused
 *   before anything searches, that a late answer never repaints the query now on
 *   screen, and that a failure always carries a sentence the page can draw.
 *
 * The search port and the policy are recorders here. Nothing in this suite reads
 * an engine payload or starts a process: the port answers the settled union the
 * core search action produces, which is exactly what the wiring hands over.
 */

import { describe, expect, it } from "vitest";

import type {
  MessageSearchFailureCode,
  MessageSearchHit,
  MessageSearchReading,
  MessageSearchSettled,
} from "@haruyuki/core";

import {
  createSearchPageForwarder,
  type SearchPageAnswerMessage,
  type SearchPageForwarder,
  type SearchPageQuery,
} from "../search-page-messages.js";

/* ------------------------------------------------------------------------- */
/* Driving one forwarder                                                     */
/* ------------------------------------------------------------------------- */

/** One search the port was asked to run, still unanswered. */
interface PendingSearch {
  readonly request: SearchPageQuery;
  /** Answer the search with whatever it settles to, even a malformed value. */
  readonly settle: (settled: unknown) => void;
  /** Reject the search, as a port that broke its contract would. */
  readonly fail: (error: unknown) => void;
}

/** One forwarder and the handles a case drives it with. */
interface Harness {
  readonly forwarder: SearchPageForwarder;
  /** Every answer posted to the document, in order. */
  readonly sent: SearchPageAnswerMessage[];
  /** Every request that reached the search port, in order. */
  readonly calls: SearchPageQuery[];
  /** How many times the widening policy was asked. */
  policyAsked(): number;
  /** Whether the panel subscription has been released. */
  released(): boolean;
  /** Deliver one raw message into the forwarder's listener. */
  deliver(raw: unknown): void;
  /** Answer one pending search, by index. */
  resolve(index: number, settled: MessageSearchSettled): void;
  /** Reject one pending search, by index. */
  reject(index: number, error: unknown): void;
}

/**
 * Build one forwarder over recorded ports.
 *
 * @param options the widening policy's answer, which defaults to a refusal
 * @returns the forwarder and the handles a case drives it with
 */
function harness(options: { readonly policy?: () => boolean } = {}): Harness {
  const sent: SearchPageAnswerMessage[] = [];
  const calls: SearchPageQuery[] = [];
  const pending: PendingSearch[] = [];

  let listener: ((raw: unknown) => void) | null = null;
  let asked = 0;
  let unsubscribed = false;

  const forwarder = createSearchPageForwarder({
    sendToPanel: (message) => {
      sent.push(message);
    },
    onPanelMessage: (next) => {
      listener = next;

      return () => {
        listener = null;
        unsubscribed = true;
      };
    },
    searchPort: (request) =>
      new Promise<MessageSearchSettled>((resolve, reject) => {
        calls.push(request);
        pending.push({
          request,
          settle: (settled) => {
            resolve(settled as MessageSearchSettled);
          },
          fail: reject,
        });
      }),
    allAgentsPolicy: {
      allowsAllAgents: () => {
        asked += 1;

        return options.policy?.() ?? false;
      },
    },
  });

  /**
   * Read one pending search, failing the case rather than the module when the
   * index is wrong.
   *
   * @param index the search's position in call order
   * @returns the pending search
   */
  function at(index: number): PendingSearch {
    const entry = pending[index];

    if (entry === undefined) {
      throw new Error(`no search was started at index ${String(index)}`);
    }

    return entry;
  }

  return {
    forwarder,
    sent,
    calls,
    policyAsked: () => asked,
    released: () => unsubscribed,
    deliver: (raw) => {
      listener?.(raw);
    },
    resolve: (index, settled) => {
      at(index).settle(settled);
    },
    reject: (index, error) => {
      at(index).fail(error);
    },
  };
}

/**
 * Let the microtask queue drain so a settled port's continuation has run.
 *
 * @returns a promise that resolves after the current task queue
 */
function tick(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

/* ------------------------------------------------------------------------- */
/* Frames                                                                    */
/* ------------------------------------------------------------------------- */

/**
 * One request frame a document posts.
 *
 * @param query the text the reader typed
 * @param requestId the id the answer must carry
 * @param allAgents the stated widening
 * @returns the frame
 */
function request(query = "needle", requestId = "search-1", allAgents = false): unknown {
  return { kind: "search.page.request", requestId, query, allAgents };
}

/**
 * One decoded hit, as the core action records it.
 *
 * @param overrides the fields a case varies
 * @returns the hit
 */
function decodedHit(
  overrides: {
    readonly agentId?: string;
    readonly conversationId?: string;
    readonly messageId?: string;
    readonly createdAt?: string;
    readonly raw?: unknown;
  } = {},
): MessageSearchHit {
  return {
    triple: {
      agentId: overrides.agentId ?? "agent-a",
      conversationId: overrides.conversationId ?? "conversation-1",
      messageId: overrides.messageId ?? "message-1",
    },
    createdAt: overrides.createdAt ?? "2026-01-02T03:04:05Z",
    messageType: "user_message",
    raw:
      overrides.raw ?? ({ message_type: "user_message", content: "the needle is here" } as unknown),
  };
}

/**
 * One reading the port may settle to.
 *
 * @param hits the decoded rows
 * @param hidden the results the visibility re-check dropped
 * @param unattributed the results dropped for naming no owner
 * @returns the reading
 */
function readingOf(
  hits: readonly MessageSearchHit[],
  hidden = 0,
  unattributed = 0,
): MessageSearchReading {
  return { hits, empty: hits.length === 0, hidden, unattributed };
}

/**
 * One successful settlement.
 *
 * @param reading the reading to answer with
 * @returns the settled union's success arm
 */
function settled(reading: MessageSearchReading): MessageSearchSettled {
  return { ok: true, reading };
}

/* ------------------------------------------------------------------------- */
/* Requests                                                                  */
/* ------------------------------------------------------------------------- */

describe("reading the document's request", () => {
  it("runs one search for a well-formed request and answers under its id", async () => {
    const h = harness();

    h.deliver(request("needle", "search-1"));

    expect(h.calls).toEqual([{ query: "needle", allAgents: false }]);
    expect(h.sent).toEqual([]);

    h.resolve(0, settled(readingOf([decodedHit()], 2, 1)));
    await tick();

    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toEqual({
      kind: "search.page.result",
      requestId: "search-1",
      reading: {
        hits: [
          {
            agentId: "agent-a",
            conversationId: "conversation-1",
            messageId: "message-1",
            createdAt: "2026-01-02T03:04:05Z",
            snippet: "the needle is here",
          },
        ],
        hidden: 2,
        unattributed: 1,
      },
    });
  });

  it("forwards a blank query to the search action that owns that refusal", () => {
    const h = harness();

    h.deliver(request("", "search-1"));

    expect(h.calls).toEqual([{ query: "", allAgents: false }]);
  });

  it("forwards the date bounds a request stated, and neither when it stated none", () => {
    const both = harness();

    both.deliver({
      ...(request("needle", "search-1") as Record<string, unknown>),
      startDate: "2026-01-01",
      endDate: "2026-01-31",
    });

    expect(both.calls).toEqual([
      {
        query: "needle",
        allAgents: false,
        startDate: "2026-01-01",
        endDate: "2026-01-31",
      },
    ]);

    const oneEnded = harness();

    oneEnded.deliver({
      ...(request("needle", "search-1") as Record<string, unknown>),
      startDate: "2026-01-01",
    });

    expect(oneEnded.calls).toEqual([
      { query: "needle", allAgents: false, startDate: "2026-01-01" },
    ]);
    expect(oneEnded.calls[0]).not.toHaveProperty("endDate");
  });

  it("treats a blank date field as no bound and refuses a non-string one", async () => {
    const blank = harness();

    blank.deliver({
      ...(request("needle", "search-1") as Record<string, unknown>),
      startDate: "   ",
    });

    // A blank field is a condition nobody stated; it must not travel as "".
    expect(blank.calls).toEqual([{ query: "needle", allAgents: false }]);

    for (const startDate of [20260101, ["2026-01-01"]] as const) {
      const h = harness();

      h.deliver({
        ...(request("needle", "search-1") as Record<string, unknown>),
        startDate,
      });
      await tick();

      expect(h.calls).toEqual([]);
      expect(h.sent).toHaveLength(1);
      expect(h.sent[0]).toMatchObject({
        kind: "search.page.failed",
        requestId: "search-1",
        reason: "error",
      });
    }
  });

  it("ignores unknown members rather than refusing a newer request", () => {
    const h = harness();

    h.deliver({ ...(request("needle", "search-1") as Record<string, unknown>), future: "field" });

    expect(h.calls).toEqual([{ query: "needle", allAgents: false }]);
  });

  it("answers a request that names itself but carries an unreadable field, and runs nothing", async () => {
    const cases: unknown[] = [
      { kind: "search.page.request", requestId: "search-1", allAgents: false },
      { kind: "search.page.request", requestId: "search-1", query: 42, allAgents: false },
      { kind: "search.page.request", requestId: "search-1", query: "needle" },
      { kind: "search.page.request", requestId: "search-1", query: "needle", allAgents: "yes" },
    ];

    for (const raw of cases) {
      const h = harness();

      h.deliver(raw);
      await tick();

      expect(h.calls).toEqual([]);
      expect(h.policyAsked()).toBe(0);
      expect(h.sent).toHaveLength(1);
      expect(h.sent[0]).toMatchObject({
        kind: "search.page.failed",
        requestId: "search-1",
        reason: "error",
      });
      expect(sentMessage(h)).not.toBe("");
    }
  });

  it("drops a frame with no readable id, a message of another family, or no object at all", () => {
    const raw: unknown[] = [
      { kind: "search.page.request", query: "needle", allAgents: false },
      { kind: "search.page.request", requestId: "", query: "needle", allAgents: false },
      { kind: "search.page.request", requestId: 7, query: "needle", allAgents: false },
      { kind: "conversation.history", requestId: "search-1" },
      "search.page.request",
      null,
      undefined,
    ];

    for (const frame of raw) {
      const h = harness();

      h.deliver(frame);

      expect(h.calls).toEqual([]);
      expect(h.policyAsked()).toBe(0);
      expect(h.sent).toEqual([]);
    }
  });

  it("starts one search when the same request arrives twice while it is in flight", async () => {
    const h = harness();

    h.deliver(request("needle", "search-1"));
    h.deliver(request("needle", "search-1"));

    expect(h.calls).toHaveLength(1);

    h.resolve(0, settled(readingOf([])));
    await tick();

    expect(h.sent).toHaveLength(1);
  });
});

/* ------------------------------------------------------------------------- */
/* The widening                                                             */
/* ------------------------------------------------------------------------- */

describe("deciding the widening", () => {
  it("refuses a stated widening the policy did not grant, before any search runs", async () => {
    const h = harness({ policy: () => false });

    h.deliver(request("needle", "search-1", true));
    await tick();

    expect(h.policyAsked()).toBe(1);
    expect(h.calls).toEqual([]);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({
      kind: "search.page.failed",
      requestId: "search-1",
      reason: "refused",
    });
    expect(sentMessage(h)).not.toBe("");
  });

  it("passes an authorized widening to the search port", async () => {
    const h = harness({ policy: () => true });

    h.deliver(request("needle", "search-1", true));
    await tick();

    expect(h.policyAsked()).toBe(1);
    expect(h.calls).toEqual([{ query: "needle", allAgents: true }]);
  });

  it("does not consult the policy for a narrow request", () => {
    const h = harness({ policy: () => true });

    h.deliver(request("needle", "search-1", false));

    expect(h.policyAsked()).toBe(0);
    expect(h.calls).toEqual([{ query: "needle", allAgents: false }]);
  });

  it("treats a policy that throws as a refusal", async () => {
    const h = harness({
      policy: () => {
        throw new Error("no policy today");
      },
    });

    h.deliver(request("needle", "search-1", true));
    await tick();

    expect(h.calls).toEqual([]);
    expect(h.sent[0]).toMatchObject({ kind: "search.page.failed", reason: "refused" });
    expect(sentMessage(h)).not.toBe("");
  });
});

/* ------------------------------------------------------------------------- */
/* Answers                                                                   */
/* ------------------------------------------------------------------------- */

describe("mapping the search port's answer", () => {
  it("keeps the engine's refusal and its own sentence", async () => {
    const h = harness();

    h.deliver(request());
    h.resolve(0, {
      ok: false,
      failure: { code: "refused", message: "vector search is not available" },
    });
    await tick();

    expect(h.sent).toEqual([
      {
        kind: "search.page.failed",
        requestId: "search-1",
        reason: "refused",
        message: "vector search is not available",
      },
    ]);
  });

  it("tells a refused scope, a timeout and a closed channel apart", async () => {
    const cases: readonly {
      readonly failure: { readonly code: MessageSearchFailureCode; readonly message: string };
      readonly reason: string;
    }[] = [
      { failure: { code: "invalid-scope", message: "invalid_scope: no agent" }, reason: "refused" },
      { failure: { code: "all-agents-not-authorized", message: "" }, reason: "refused" },
      { failure: { code: "TIMEOUT", message: "" }, reason: "timeout" },
      { failure: { code: "NOT_CONNECTED", message: "" }, reason: "disconnected" },
      { failure: { code: "REJECTED", message: "the engine refused" }, reason: "error" },
      { failure: { code: "invalid-request", message: "the query is blank" }, reason: "error" },
    ];

    for (const testCase of cases) {
      const h = harness();

      h.deliver(request());
      h.resolve(0, { ok: false, failure: testCase.failure });
      await tick();

      expect(h.sent).toHaveLength(1);
      expect(h.sent[0]).toMatchObject({ kind: "search.page.failed", reason: testCase.reason });
      expect(sentMessage(h)).not.toBe("");
    }
  });

  it("answers a failure the port explained with nothing, without inventing words", async () => {
    const h = harness();

    h.deliver(request());
    h.resolve(0, { ok: false, failure: { code: "TIMEOUT", message: "   " } });
    await tick();

    expect(h.sent[0]).toMatchObject({ reason: "timeout" });
    expect(sentMessage(h)).not.toBe("");
    expect(sentMessage(h)).not.toContain("   ");
  });

  it("answers a search whose port threw, and never rejects", async () => {
    const h = harness();

    h.deliver(request());
    h.reject(0, new Error("the pipe is gone"));
    await tick();

    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({ kind: "search.page.failed", reason: "error" });
    expect(sentMessage(h)).not.toBe("");
  });

  it("answers an unreadable port settlement as an error", async () => {
    const settledValues: unknown[] = [null, {}, { ok: "yes" }, { ok: false }, { ok: true }];

    for (const settledValue of settledValues) {
      const h = harness();

      h.deliver(request());
      h.resolve(0, settledValue as MessageSearchSettled);
      await tick();

      expect(h.sent).toHaveLength(1);
      expect(h.sent[0]).toMatchObject({ kind: "search.page.failed", reason: "error" });
      expect(sentMessage(h)).not.toBe("");
    }
  });

  it("draws an empty reading as a search that matched nothing", async () => {
    const h = harness();

    h.deliver(request());
    h.resolve(0, settled(readingOf([])));
    await tick();

    expect(h.sent).toEqual([
      {
        kind: "search.page.result",
        requestId: "search-1",
        reading: { hits: [], hidden: 0, unattributed: 0 },
      },
    ]);
  });

  it("extracts the visible text and withholds what a result row must not quote", async () => {
    const h = harness();

    h.deliver(request());
    h.resolve(
      0,
      settled(
        readingOf([
          decodedHit({
            messageId: "message-1",
            raw: { message_type: "user_message", content: "  the needle is here  " },
          }),
          decodedHit({
            messageId: "message-2",
            raw: { message_type: "system_message", content: "you are a helpful assistant" },
          }),
        ]),
      ),
    );
    await tick();

    expect(h.sent[0]).toMatchObject({
      kind: "search.page.result",
      reading: {
        hits: [
          { messageId: "message-1", snippet: "the needle is here" },
          { messageId: "message-2", snippet: "" },
        ],
      },
    });
  });

  it("drops a row that cannot prove its triple and counts it as unattributed", async () => {
    const h = harness();

    h.deliver(request());
    h.resolve(
      0,
      settled(
        readingOf(
          [
            decodedHit({ messageId: "message-1" }),
            decodedHit({ messageId: "message-2", agentId: "" }),
            decodedHit({ messageId: "message-3" }),
          ],
          4,
          1,
        ),
      ),
    );
    await tick();

    expect(h.sent[0]).toMatchObject({
      kind: "search.page.result",
      reading: {
        hits: [{ messageId: "message-1" }, { messageId: "message-3" }],
        hidden: 4,
        unattributed: 2,
      },
    });
  });

  it("refuses a whole reading that carries a row this build cannot draw", async () => {
    const h = harness();

    h.deliver(request());
    h.resolve(
      0,
      settled(readingOf([decodedHit({ createdAt: "" }), decodedHit({ messageId: "message-2" })])),
    );
    await tick();

    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({ kind: "search.page.failed", reason: "error" });
    expect(sentMessage(h)).not.toBe("");
  });
});

/* ------------------------------------------------------------------------- */
/* Late answers and teardown                                                 */
/* ------------------------------------------------------------------------- */

describe("answering only the query now on screen", () => {
  it("drops a late answer for a query a newer request replaced", async () => {
    const h = harness();

    h.deliver(request("first", "search-1"));
    h.deliver(request("second", "search-2"));
    await tick();

    expect(h.calls).toHaveLength(2);

    h.resolve(0, settled(readingOf([decodedHit()])));
    await tick();

    expect(h.sent).toEqual([]);

    h.resolve(1, settled(readingOf([])));
    await tick();

    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({ kind: "search.page.result", requestId: "search-2" });
  });

  it("does not post a second answer for a request already answered", async () => {
    const h = harness();

    h.deliver(request("first", "search-1"));
    h.deliver(request("second", "search-2"));
    await tick();

    h.resolve(1, settled(readingOf([])));
    await tick();

    // The first search settles after the second: its id is no longer the one
    // being waited for, so it is the same stale answer as if it had arrived.
    h.resolve(0, settled(readingOf([decodedHit()])));
    await tick();

    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({ requestId: "search-2" });
  });

  it("stops answering after disposal and releases the subscription", async () => {
    const h = harness();

    h.deliver(request("first", "search-1"));
    await tick();

    h.forwarder.dispose();

    expect(h.released()).toBe(true);

    h.resolve(0, settled(readingOf([])));
    await tick();

    h.deliver(request("second", "search-2"));
    await tick();

    expect(h.sent).toEqual([]);
    expect(h.calls).toHaveLength(1);
  });

  it("disposes idempotently", () => {
    const h = harness();

    h.forwarder.dispose();
    h.forwarder.dispose();

    expect(h.released()).toBe(true);
  });
});

/* ------------------------------------------------------------------------- */
/* The sentence a failure carries                                            */
/* ------------------------------------------------------------------------- */

/**
 * Read the sentence out of the one answer a case produced.
 *
 * @param h the harness the case drove
 * @returns the failure's sentence, or an empty string for a reading
 */
function sentMessage(h: Harness): string {
  const answer = h.sent[0];

  if (answer === undefined || answer.kind !== "search.page.failed") return "";

  return answer.message;
}

/* ------------------------------------------------------------------------- */
/* The coverage a multi-agent reading states                                 */
/* ------------------------------------------------------------------------- */

describe("the coverage a multi-agent reading states", () => {
  it("passes the coverage through to the page beside the rows", async () => {
    const h = harness();
    const coverage = {
      requested: ["agent-a", "agent-b"],
      answered: ["agent-a"],
      failed: [{ agentId: "agent-b", message: "the engine refused the search" }],
    };

    h.deliver(request());
    await tick();

    h.resolve(
      0,
      settled({ ...readingOf([decodedHit()]), coverage } as unknown as MessageSearchReading),
    );
    await tick();

    expect(h.sent[0]).toMatchObject({
      kind: "search.page.result",
      requestId: "search-1",
      reading: {
        hits: [{ agentId: "agent-a", conversationId: "conversation-1", messageId: "message-1" }],
        coverage,
      },
    });
  });

  it("refuses a reading whose coverage cannot be read instead of hiding the loss", async () => {
    const h = harness();

    h.deliver(request());
    await tick();

    // The lost agent would otherwise disappear from a reading the page draws as
    // complete, so an unreadable coverage refuses the whole answer.
    h.resolve(
      0,
      settled({
        ...readingOf([decodedHit()]),
        coverage: { requested: "agent-a", answered: [], failed: [] },
      } as unknown as MessageSearchReading),
    );
    await tick();

    expect(h.sent[0]).toMatchObject({ kind: "search.page.failed", requestId: "search-1" });
    expect(sentMessage(h)).toBe("The search answer could not be read.");
  });
});
