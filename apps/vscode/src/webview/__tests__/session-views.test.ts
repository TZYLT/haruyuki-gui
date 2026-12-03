/**
 * The panel's session requests, and the views it reads back.
 *
 * Why these two cases live together
 *   They are the two halves of one conversation: a request leaves as control-frame
 *   JSON, and an answer arrives as a `session.view` payload. A request whose body
 *   the core cannot read, or a view the page cannot decode, fails the same way --
 *   a panel that asks and is never told anything -- so both are graded here.
 *
 * The page handle is injected through the host global, exactly as the panel's
 * bridge resolves it. Nothing here posts to a real editor.
 */

/** @vitest-environment jsdom */

import { afterEach, describe, expect, it } from "vitest";

import { resetWebviewApi } from "../bridge.js";
import { postSessionRequest, sessionRequestFrame } from "../session-requests.js";
import { createSessionViews } from "../session-views.js";

/** A page handle that records what it was handed. */
function installApi(): unknown[] {
  const posted: unknown[] = [];

  Reflect.set(globalThis, "acquireVsCodeApi", () => ({
    postMessage(message: unknown): void {
      posted.push(message);
    },
  }));

  resetWebviewApi();

  return posted;
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "acquireVsCodeApi");
  resetWebviewApi();
});

/** One `session.view` frame, as the core sends it. */
function viewFrame(body: unknown, seq = 1): string {
  return JSON.stringify({ v: 1, ch: "control", seq, t: "session.view", body });
}

describe("session requests leaving the panel", () => {
  it("builds a control frame the core's reader can consume", () => {
    const frame = JSON.parse(
      sessionRequestFrame("session.subscribe", {
        instanceId: "conversation",
        selector: "view.tabActivity",
        params: { instanceId: "conversation", conversationId: "c1" },
        active: true,
        reqId: "panel-1",
      }),
    ) as Record<string, unknown>;

    expect(frame["v"]).toBe(1);
    expect(frame["ch"]).toBe("control");
    expect(frame["t"]).toBe("session.subscribe");
    expect(frame["reqId"]).toBe("panel-1");

    // A request takes no number from the sequencer: the one issuer numbers what
    // the core emits, and a renderer inventing one would move the panel's
    // watermark past frames it has not seen.
    expect(frame["seq"]).toBe(0);

    expect(frame["body"]).toEqual({
      instanceId: "conversation",
      selector: "view.tabActivity",
      params: { instanceId: "conversation", conversationId: "c1" },
      active: true,
    });
  });

  it("scopes the tab subscription by the agent as well as the conversation", () => {
    const posted = installApi();
    const views = createSessionViews(() => "req-1");

    views.watch("conversation", "agent-1", "c1", true);

    const message = posted[0] as { payload: string };
    const frame = JSON.parse(message.payload) as {
      body: { params: Record<string, unknown> };
    };

    // Every agent calls its primary conversation `default`, so the watch names
    // the owner the panel was told it is showing.
    expect(frame.body.params).toEqual({
      instanceId: "conversation",
      agentId: "agent-1",
      conversationId: "c1",
    });
  });

  it("posts the request under the panel's own kind", () => {
    const posted = installApi();

    expect(
      postSessionRequest("session.subscribe", {
        instanceId: "conversation",
        selector: "view.tabActivity",
        params: { instanceId: "conversation", conversationId: "c1" },
        active: true,
        reqId: "panel-1",
      }),
    ).toBe(true);

    expect(posted).toHaveLength(1);

    const message = posted[0] as { kind: string; payload: string };

    // The kind is not `frame`: that one runs the other way, and using it here
    // would make one kind mean two things.
    expect(message.kind).toBe("session.request");
    expect(JSON.parse(message.payload)).toMatchObject({ t: "session.subscribe" });
  });

  it("stays silent when the page has no host", () => {
    Reflect.deleteProperty(globalThis, "acquireVsCodeApi");
    resetWebviewApi();

    // No host means no core to answer: a queued request would be one the page
    // believes is in flight.
    expect(
      postSessionRequest("session.subscribe", {
        instanceId: "conversation",
        selector: "view.tabActivity",
        reqId: "panel-1",
      }),
    ).toBe(false);
  });
});

describe("session views arriving at the panel", () => {
  it("applies the tab activity a view carries", () => {
    const views = createSessionViews(() => "req-1");

    views.receive(
      viewFrame({
        instanceId: "conversation",
        selector: "view.tabActivity",
        params: {},
        revision: 4,
        epoch: 1,
        value: { streaming: true, approvals: 2, unread: 3 },
      }),
    );

    expect(views.getSnapshot().tabActivity).toEqual({
      streaming: true,
      approvals: 2,
      unread: 3,
    });
  });

  it("ignores a stale view and a view of another selector", () => {
    const views = createSessionViews(() => "req-1");

    views.receive(
      viewFrame({
        instanceId: "conversation",
        selector: "view.tabActivity",
        params: {},
        revision: 9,
        epoch: 1,
        value: { streaming: false, approvals: 0, unread: 0 },
      }),
    );

    // An older revision is a reordering, not news: applying it would show a badge
    // that has already moved on.
    views.receive(
      viewFrame({
        instanceId: "conversation",
        selector: "view.tabActivity",
        params: {},
        revision: 8,
        epoch: 1,
        value: { streaming: true, approvals: 5, unread: 5 },
      }),
    );

    expect(views.getSnapshot().tabActivity).toEqual({
      streaming: false,
      approvals: 0,
      unread: 0,
    });

    views.receive(
      viewFrame({
        instanceId: "conversation",
        selector: "view.agentBadges",
        params: {},
        revision: 10,
        epoch: 1,
        value: { unread: 9 },
      }),
    );

    // A selector this store does not read leaves the snapshot alone rather than
    // half-writing it.
    expect(views.getSnapshot().tabActivity).toEqual({
      streaming: false,
      approvals: 0,
      unread: 0,
    });
  });

  it("survives a payload that is not a frame", () => {
    const views = createSessionViews(() => "req-1");

    for (const payload of [
      "not json",
      JSON.stringify({ t: "content.update", body: {} }),
      JSON.stringify({ t: "session.view" }),
      viewFrame({ selector: "view.tabActivity", revision: 1, value: { streaming: "yes" } }),
    ]) {
      expect(() => {
        views.receive(payload);
      }, payload).not.toThrow();
    }

    expect(views.getSnapshot().tabActivity).toBeNull();
  });

  it("subscribes and releases one instance over the panel channel", () => {
    const posted = installApi();
    const views = createSessionViews(() => "req-1");

    views.watch("conversation", "agent-1", "c1", true);
    views.unwatch("conversation");

    const sent = posted.map(
      (message) => JSON.parse((message as { payload: string }).payload) as { t: string },
    );

    expect(sent.map((frame) => frame.t)).toEqual(["session.subscribe", "session.unsubscribe"]);
  });

  it("keeps the remaining panel watching when a neighboring panel releases its view", () => {
    const posted = installApi();
    const first = createSessionViews(() => "req-1", "first");
    const neighbor = createSessionViews(() => "req-1", "neighbor");

    first.watch("conversation", "agent-1", "c1", true);
    neighbor.watch("conversation", "agent-1", "c1", false);
    first.unwatch("conversation");

    const sent = posted.map(
      (message) => JSON.parse((message as { payload: string }).payload) as unknown,
    );
    expect(sent).toMatchObject([
      { t: "session.subscribe", reqId: "first:req-1", body: { instanceId: "first:conversation" } },
      {
        t: "session.subscribe",
        reqId: "neighbor:req-1",
        body: { instanceId: "neighbor:conversation" },
      },
      {
        t: "session.unsubscribe",
        reqId: "first:req-1",
        body: { instanceId: "first:conversation" },
      },
    ]);

    const body = {
      selector: "view.tabActivity",
      params: {},
      epoch: 1,
      value: { streaming: true, approvals: 1, unread: 0 },
    };
    neighbor.receive(viewFrame({ ...body, instanceId: "first:conversation", revision: 5 }));
    neighbor.receive(viewFrame({ ...body, instanceId: "neighbor:conversation", revision: 4 }));

    expect(neighbor.getSnapshot().tabActivity).toEqual(body.value);
  });
});

/** One approval entity, as the core's selector pushes it. */
function approval(requestId = "req-1"): Record<string, unknown> {
  return {
    requestId,
    agentId: "agent-1",
    conversationId: "conv-1",
    toolName: "Bash",
    input: { command: "ls" },
    toolCallId: null,
    suggestions: [{ id: "allow-once", text: "Allow once" }],
    blockedPath: null,
    state: "pending",
    requestedAt: 1,
  };
}

describe("the pending approvals a panel draws bars from", () => {
  it("applies a pushed set and keeps the tab activity alongside it", () => {
    const views = createSessionViews(() => "req-1");

    views.receive(
      viewFrame({
        instanceId: "panel-approvals",
        selector: "view.tabActivity",
        params: {},
        revision: 1,
        epoch: 1,
        value: { streaming: false, approvals: 1, unread: 0 },
      }),
    );

    views.receive(
      viewFrame({
        instanceId: "panel-approvals",
        selector: "view.pendingApprovals",
        params: { agentId: "agent-1" },
        revision: 1,
        epoch: 1,
        value: [approval("req-7")],
      }),
    );

    // Both selectors live in one snapshot: the second must not replace the first,
    // which is the bug a single-field commit would hide.
    expect(views.getSnapshot().tabActivity).toEqual({
      streaming: false,
      approvals: 1,
      unread: 0,
    });

    const held = views.getSnapshot().pendingApprovals;

    expect(held).toHaveLength(1);
    expect(held[0]?.requestId).toBe("req-7");
    expect(held[0]?.conversationId).toBe("conv-1");
  });

  it("publishes once per applied frame and never for another selector", () => {
    const views = createSessionViews(() => "req-1");
    let notified = 0;

    views.subscribe(() => {
      notified += 1;
    });

    const push = (value: unknown, revision: number, selector = "view.pendingApprovals"): void => {
      views.receive(
        viewFrame({
          instanceId: "panel-approvals",
          selector,
          params: { agentId: "agent-1" },
          revision,
          epoch: 1,
          value,
        }),
      );
    };

    push([approval("req-1")], 1);

    expect(notified).toBe(1);

    // Each new value is applied once, not twice: one frame, one publish. The core
    // already withholds a frame whose value has not moved, so a frame that
    // arrived at all is news.
    push([approval("req-2")], 2);

    expect(notified).toBe(2);

    // A selector this store does not draw from leaves the snapshot -- and its
    // listeners -- alone.
    push({ anything: true }, 3, "view.agentBadges");

    expect(notified).toBe(2);
  });

  it("drops a row the page could not answer and keeps the rest", () => {
    const views = createSessionViews(() => "req-1");

    views.receive(
      viewFrame({
        instanceId: "panel-approvals",
        selector: "view.pendingApprovals",
        params: { agentId: "agent-1" },
        revision: 1,
        epoch: 1,
        value: [
          approval("req-good"),
          { requestId: "req-bad", agentId: "agent-1", conversationId: "conv-1" },
          { ...approval("req-done"), state: "decided" },
          "not an object",
        ],
      }),
    );

    const held = views.getSnapshot().pendingApprovals;

    expect(held.map((row) => row.requestId)).toEqual(["req-good"]);
  });

  it("keeps the last set when a pushed value is not one", () => {
    const views = createSessionViews(() => "req-1");

    views.receive(
      viewFrame({
        instanceId: "panel-approvals",
        selector: "view.pendingApprovals",
        params: { agentId: "agent-1" },
        revision: 1,
        epoch: 1,
        value: [approval("req-1")],
      }),
    );

    expect(views.getSnapshot().pendingApprovals).toHaveLength(1);

    // A value of the wrong shape is a version skew, not an empty set: clearing
    // every bar because of it would hide a request the engine is still holding.
    views.receive(
      viewFrame({
        instanceId: "panel-approvals",
        selector: "view.pendingApprovals",
        params: { agentId: "agent-1" },
        revision: 2,
        epoch: 1,
        value: { nope: true },
      }),
    );

    expect(views.getSnapshot().pendingApprovals).toHaveLength(1);
  });

  it("subscribes and releases the approval subscription by its own instance", () => {
    const posted = installApi();
    const views = createSessionViews(() => "req-1");

    views.watchApprovals("panel-approvals", "agent-1");
    views.unwatchApprovals("panel-approvals");

    const sent = posted.map(
      (message) =>
        JSON.parse((message as { payload: string }).payload) as {
          t: string;
          body: { selector: string; instanceId: string; params: Record<string, unknown> };
        },
    );

    expect(sent.map((frame) => frame.t)).toEqual(["session.subscribe", "session.unsubscribe"]);
    expect(sent[0]?.body.selector).toBe("view.pendingApprovals");
    expect(sent[0]?.body.instanceId).toBe("panel-approvals");
    // Approvals are bucketed by agent, so the agent is what the selector is asked
    // about -- not the conversation the panel happens to be showing.
    expect(sent[0]?.body.params).toEqual({ agentId: "agent-1" });
  });
});

describe("the reload advertisement a panel reads", () => {
  /** The body of one `view.reloadAvailability` answer. */
  function reloadView(agentId: string, value: unknown, epoch = 0, revision = 5): unknown {
    return {
      instanceId: "reload",
      selector: "view.reloadAvailability",
      params: { agentId },
      revision,
      epoch,
      value,
    };
  }

  it("subscribes with the agent it is showing, not with the page id", () => {
    const posted = installApi();
    const views = createSessionViews();

    views.watchReload("reload", "agent-a");

    expect(posted).toHaveLength(1);

    const request = posted[0] as { kind?: unknown; payload?: string };

    expect(request.kind).toBe("session.request");

    const frame = JSON.parse(request.payload ?? "{}") as {
      t?: string;
      body?: { instanceId?: string; selector?: string; params?: unknown; active?: boolean };
    };

    expect(frame.t).toBe("session.subscribe");
    expect(frame.body?.instanceId).toBe("reload");
    expect(frame.body?.selector).toBe("view.reloadAvailability");
    expect(frame.body?.params).toEqual({ agentId: "agent-a" });
    expect(frame.body?.active).toBe(true);
  });

  it("applies the answer for the agent it is watching", () => {
    installApi();
    const views = createSessionViews();

    views.watchReload("reload", "agent-a");
    views.receive(viewFrame(reloadView("agent-a", "supported")));

    expect(views.getSnapshot().reload).toEqual({
      availability: "supported",
      agentId: "agent-a",
      epoch: 0,
    });
  });

  it("drops an answer about another agent", () => {
    installApi();
    const views = createSessionViews();

    views.watchReload("reload", "agent-a");
    views.receive(viewFrame(reloadView("agent-b", "supported")));

    // A page that offered the action on another runtime's advertisement would
    // run a command this connection never promised.
    expect(views.getSnapshot().reload).toBeNull();
  });

  it("refuses a value it cannot read and an answer from an older connection", () => {
    installApi();
    const views = createSessionViews();

    views.watchReload("reload", "agent-a");
    views.receive(viewFrame(reloadView("agent-a", "supported", 2)));

    expect(views.getSnapshot().reload?.availability).toBe("supported");

    // A frame from the generation before the one already applied is a
    // reordering, not news.
    views.receive(viewFrame(reloadView("agent-a", "unsupported", 1, 6)));

    expect(views.getSnapshot().reload?.availability).toBe("supported");

    // An unreadable answer is a skew, not a fourth state.
    views.receive(viewFrame(reloadView("agent-a", "maybe", 2, 7)));

    expect(views.getSnapshot().reload?.availability).toBe("supported");

    // A newer generation's answer is authoritative even when it says unknown:
    // that is what closes the action until a fresh frame re-confirms it.
    views.receive(viewFrame(reloadView("agent-a", "unknown", 3, 8)));

    expect(views.getSnapshot().reload).toEqual({
      availability: "unknown",
      agentId: "agent-a",
      epoch: 3,
    });
  });

  it("starts from no answer when the panel switches agent, and clears on release", () => {
    const posted = installApi();
    const views = createSessionViews();

    views.watchReload("reload", "agent-a");
    views.receive(viewFrame(reloadView("agent-a", "supported", 1)));

    views.watchReload("reload", "agent-b");

    expect(views.getSnapshot().reload).toBeNull();

    const switchFrame = JSON.parse((posted.at(-1) as { payload?: string }).payload ?? "{}") as {
      t?: string;
      body?: { params?: unknown };
    };

    expect(switchFrame.t).toBe("session.subscribe");
    expect(switchFrame.body?.params).toEqual({ agentId: "agent-b" });

    views.receive(viewFrame(reloadView("agent-b", "supported", 1, 9)));
    views.unwatchReload("reload");

    expect(views.getSnapshot().reload).toBeNull();

    const releaseFrame = JSON.parse((posted.at(-1) as { payload?: string }).payload ?? "{}") as {
      t?: string;
      body?: { selector?: string };
    };

    expect(releaseFrame.t).toBe("session.unsubscribe");
    expect(releaseFrame.body?.selector).toBe("view.reloadAvailability");
    expect(views.unwatchReload("reload")).toBeUndefined();
  });
});

/** One `view.context` value, as the core's selector pushes it. */
function contextValue(tokens: number): Record<string, unknown> {
  return {
    tokens,
    limit: 100_000,
    source: "agent-config",
    percentage: tokens / 1000,
    parts: null,
    estimated: false,
  };
}

/** One `view.context` body, with only the scope a case states. */
function contextView(options: {
  readonly instanceId: string;
  readonly revision: number;
  readonly epoch: number;
  readonly value: unknown;
  readonly conversationId?: string;
  readonly agentId?: string;
}): unknown {
  return {
    instanceId: options.instanceId,
    selector: "view.context",
    params: {
      ...(options.conversationId === undefined ? {} : { conversationId: options.conversationId }),
      ...(options.agentId === undefined ? {} : { agentId: options.agentId }),
    },
    revision: options.revision,
    epoch: options.epoch,
    value: options.value,
  };
}

describe("the context reading a panel subscribes to", () => {
  it("subscribes the pair it shows, and re-subscribes it when the pair moves", () => {
    const posted = installApi();
    const views = createSessionViews(() => "req-1");

    views.watchContext("context", "default", "agent-1");
    views.watchContext("context", "default", "agent-2");

    const sent = posted.map(
      (message) =>
        JSON.parse((message as { payload: string }).payload) as {
          t: string;
          body: { instanceId: string; params: Record<string, unknown> };
        },
    );

    expect(sent.map((frame) => frame.t)).toEqual(["session.subscribe", "session.subscribe"]);
    expect(sent[0]?.body.instanceId).toBe("context");
    // The same conversation id under two agents is two conversations, so the
    // owner travels with the id on every request.
    expect(sent[0]?.body.params).toEqual({ conversationId: "default", agentId: "agent-1" });
    expect(sent[1]?.body.params).toEqual({ conversationId: "default", agentId: "agent-2" });
  });

  it("keeps an id-only request unchanged for a caller that names no agent", () => {
    const posted = installApi();
    const views = createSessionViews(() => "req-1");

    views.watchContext("context", "default");

    const frame = JSON.parse((posted[0] as { payload: string }).payload) as {
      body: { params: Record<string, unknown> };
    };

    expect(frame.body.params).toEqual({ conversationId: "default" });
  });

  it("applies an answer for the pair it shows and drops another agent's", () => {
    installApi();
    const views = createSessionViews(() => "req-1");

    views.watchContext("context", "default", "agent-1");

    // The answer names the other agent's `default`: applying it would put one
    // agent's figure on a page that cannot claim it.
    views.receive(
      viewFrame(
        contextView({
          instanceId: "context",
          revision: 1,
          epoch: 1,
          value: contextValue(90_000),
          conversationId: "default",
          agentId: "agent-2",
        }),
      ),
    );

    expect(views.getSnapshot().context).toMatchObject({ status: "loading" });

    views.receive(
      viewFrame(
        contextView({
          instanceId: "context",
          revision: 2,
          epoch: 1,
          value: contextValue(10_000),
          conversationId: "default",
          agentId: "agent-1",
        }),
      ),
    );

    expect(views.getSnapshot().context).toMatchObject({
      status: "ready",
      view: { tokens: 10_000 },
    });
  });

  it("drops an answer that names no owner when the panel asked with a pair", () => {
    installApi();
    const views = createSessionViews(() => "req-1");

    views.watchContext("context", "default", "agent-1");
    views.receive(
      viewFrame(
        contextView({
          instanceId: "context",
          revision: 1,
          epoch: 1,
          value: contextValue(10_000),
          conversationId: "default",
        }),
      ),
    );

    expect(views.getSnapshot().context).toMatchObject({ status: "loading" });
  });

  it("keeps an id-only subscription working when the answer names no agent", () => {
    installApi();
    const views = createSessionViews(() => "req-1");

    views.watchContext("context", "default");
    views.receive(
      viewFrame(
        contextView({
          instanceId: "context",
          revision: 1,
          epoch: 1,
          value: contextValue(10_000),
          conversationId: "default",
        }),
      ),
    );

    expect(views.getSnapshot().context).toMatchObject({
      status: "ready",
      view: { tokens: 10_000 },
    });
  });

  it("reopens the revision floor on a newer connection and never goes back to the old one", () => {
    installApi();
    const views = createSessionViews(() => "req-1");

    views.watchContext("context", "default", "agent-1");

    const push = (epoch: number, revision: number, tokens: number): void => {
      views.receive(
        viewFrame(
          contextView({
            instanceId: "context",
            revision,
            epoch,
            value: contextValue(tokens),
            conversationId: "default",
            agentId: "agent-1",
          }),
        ),
      );
    };

    push(1, 5, 10_000);
    expect(views.getSnapshot().context).toMatchObject({ view: { tokens: 10_000 } });

    // The new connection numbers its snapshots independently: a lower revision is
    // still the newest answer on the link that is now open.
    push(2, 1, 20_000);
    expect(views.getSnapshot().context).toMatchObject({ view: { tokens: 20_000 } });

    // A late frame from the connection this panel has left never reaches the page,
    // however new its own revision is.
    push(1, 9, 30_000);
    expect(views.getSnapshot().context).toMatchObject({ view: { tokens: 20_000 } });

    // Nor does a lower revision inside the connection already applied.
    push(2, 0, 40_000);
    expect(views.getSnapshot().context).toMatchObject({ view: { tokens: 20_000 } });
  });

  it("forgets the previous owner's reading when only the agent half moves", () => {
    installApi();
    const views = createSessionViews(() => "req-1");

    views.watchContext("context", "default", "agent-1");
    views.receive(
      viewFrame(
        contextView({
          instanceId: "context",
          revision: 5,
          epoch: 1,
          value: contextValue(10_000),
          conversationId: "default",
          agentId: "agent-1",
        }),
      ),
    );

    expect(views.getSnapshot().context).toMatchObject({ view: { tokens: 10_000 } });

    // The conversation id did not move; the pair did. The figures on screen
    // belong to the agent the panel just left.
    views.watchContext("context", "default", "agent-2");

    expect(views.getSnapshot().context).toMatchObject({ status: "loading" });

    // A late answer for the previous owner is not this pair's reading.
    views.receive(
      viewFrame(
        contextView({
          instanceId: "context",
          revision: 6,
          epoch: 1,
          value: contextValue(10_000),
          conversationId: "default",
          agentId: "agent-1",
        }),
      ),
    );

    expect(views.getSnapshot().context).toMatchObject({ status: "loading" });
  });
});
