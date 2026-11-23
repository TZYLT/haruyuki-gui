// @vitest-environment jsdom
/**
 * The panel's approval chain, from a pushed frame to a message that leaves.
 *
 * What this case proves that the two halves cannot:
 *
 * - a `session.view` answer carrying one pending approval reaches the page host
 *   as a one-element `pendingApprovals`, through the real store the frames are
 *   applied to rather than through a fixture set;
 * - pressing a page's bar posts one `approval.answer` carrying the request id the
 *   bar answered and the request's own agent and conversation;
 * - the subscription is opened for the agent, on an instance id of its own, so it
 *   cannot replace the tab's figures.
 *
 * The probe page stands in for the conversation page because the bar is the
 * shared page's and its own cases cover it. What is under test here is the host
 * assembly: the pair arriving and the press leaving.
 *
 * The page handle is a recorder, the same way the panel's other cases stand one
 * in: nothing here posts to an editor.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ApprovalEntity } from "@haruyuki/protocol";

import {
  createPageRegistry,
  LocaleProvider,
  type PageApprovalsProps,
  type PageProps,
  type PageRegistry,
} from "@haruyuki/ui";

import { resetWebviewApi } from "../bridge.js";
import { APPROVALS_INSTANCE_ID, PanelApprovalsHost } from "../approvals-host.js";
import { PageHost } from "../page-host.js";
import { createSessionViews } from "../session-views.js";

/** One approval entity, as the core's selector pushes it. */
function approval(requestId = "req-1"): ApprovalEntity {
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

/** One `session.view` frame, as the core sends it. */
function viewFrame(value: unknown, revision: number): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: "session.view",
    body: {
      instanceId: APPROVALS_INSTANCE_ID,
      selector: "view.pendingApprovals",
      params: { agentId: "agent-1" },
      revision,
      epoch: 0,
      value,
    },
  });
}

/** A page handle that records what this document posted. */
function installApi(): Record<string, unknown>[] {
  const posted: Record<string, unknown>[] = [];

  Reflect.set(globalThis, "acquireVsCodeApi", () => ({
    postMessage(message: unknown): void {
      posted.push(message as Record<string, unknown>);
    },
  }));
  resetWebviewApi();

  return posted;
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "acquireVsCodeApi");
  resetWebviewApi();
});

/** A page that publishes the approval half of what it was handed. */
function ProbePage(props: PageProps & PageApprovalsProps): React.ReactElement {
  const waiting = props.pendingApprovals ?? [];

  return (
    <div>
      <output data-testid="count">{String(waiting.length)}</output>
      <output data-testid="ids">{waiting.map((row) => row.requestId).join(",")}</output>
      <button
        type="button"
        onClick={() => {
          props.onAnswerApproval?.({ kind: "deny", requestId: waiting[0]?.requestId ?? "" });
        }}
      >
        deny
      </button>
    </div>
  );
}

/** @returns the registry the panel builds, holding the probe page */
function panelRegistry(): PageRegistry {
  const registry = createPageRegistry();

  registry.register({
    id: "conversation",
    titleKey: "page.frame.picker.main",
    icon: "info",
    component: ProbePage,
  });

  return registry;
}

/** Mount the page host under the approval boundary. */
function mountShell(views: ReturnType<typeof createSessionViews>, agentId: string | null): void {
  render(
    <LocaleProvider locale="en">
      <PanelApprovalsHost views={views} agentId={agentId}>
        <PageHost pageId="conversation" instanceId="conversation" registry={panelRegistry()} />
      </PanelApprovalsHost>
    </LocaleProvider>,
  );
}

describe("the panel's approval chain", () => {
  it("draws a bar from a pushed frame and posts the answer with its request id", async () => {
    const posted = installApi();
    const views = createSessionViews(() => "req-1");

    mountShell(views, "agent-1");

    // The subscription the boundary opened: its own instance, scoped by agent.
    await waitFor(() =>
      expect(posted.filter((message) => message["kind"] === "session.request")).toHaveLength(1),
    );

    const request = JSON.parse((posted[0] as { payload: string }).payload) as {
      t: string;
      body: Record<string, unknown>;
    };

    expect(request.t).toBe("session.subscribe");
    expect(request.body["instanceId"]).toBe(APPROVALS_INSTANCE_ID);
    expect(request.body["selector"]).toBe("view.pendingApprovals");
    // Approvals are bucketed by agent, so the agent is what the selector is asked
    // about -- not the conversation the panel happens to be showing.
    expect(request.body["params"]).toEqual({ agentId: "agent-1" });

    // Nothing pushed: no bar, which is also the drawing a panel without the seam
    // produces.
    expect(screen.getByTestId("count").textContent).toBe("0");

    act(() => {
      views.receive(viewFrame([approval("req-42")], 1));
    });

    // The page received a one-element set from the store the frames are applied
    // to, not from a fixture.
    await waitFor(() => expect(screen.getByTestId("count").textContent).toBe("1"));

    expect(screen.getByTestId("ids").textContent).toBe("req-42");

    fireEvent.click(screen.getByRole("button", { name: "deny" }));

    const sent = posted.filter((message) => message["kind"] === "approval.answer");

    expect(sent).toHaveLength(1);
    // The ids travel with the answer rather than being re-derived on the host
    // side: the entity the bar was drawn from named them.
    expect(sent[0]).toEqual({
      kind: "approval.answer",
      answer: { kind: "deny", requestId: "req-42" },
      agentId: "agent-1",
      conversationId: "conv-1",
    });

    // A decided request is history: the selector stops carrying it and the page
    // stops drawing a bar for it.
    act(() => {
      views.receive(viewFrame([], 2));
    });

    await waitFor(() => expect(screen.getByTestId("count").textContent).toBe("0"));
  });

  it("opens no subscription before an agent is known", () => {
    const posted = installApi();
    const views = createSessionViews(() => "req-1");

    mountShell(views, null);

    // A subscription naming no agent is refused by the core as bad params, so
    // none is opened and the set stays empty.
    expect(posted).toHaveLength(0);
    expect(views.getSnapshot().pendingApprovals).toHaveLength(0);
    expect(screen.getByTestId("count").textContent).toBe("0");
  });

  it("releases the subscription when the panel unmounts", async () => {
    const posted = installApi();
    const views = createSessionViews(() => "req-1");

    const { unmount } = render(
      <LocaleProvider locale="en">
        <PanelApprovalsHost views={views} agentId="agent-1">
          <p>page</p>
        </PanelApprovalsHost>
      </LocaleProvider>,
    );

    await waitFor(() =>
      expect(posted.filter((message) => message["kind"] === "session.request")).toHaveLength(1),
    );

    unmount();

    const requests = posted
      .filter((message) => message["kind"] === "session.request")
      .map((message) => JSON.parse((message as { payload: string }).payload) as { t: string });

    // A panel that closed leaves no subscription behind: the child stops pushing
    // at a document that is gone.
    expect(requests.map((frame) => frame.t)).toEqual(["session.subscribe", "session.unsubscribe"]);
  });
});
