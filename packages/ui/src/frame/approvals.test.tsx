// @vitest-environment jsdom
/**
 * The approval seam the frame hand a page.
 *
 * Two things are pinned here and nothing else. First, a shell that supplies the
 * seam can put a bar on screen from a set it did not invent: the page receives a
 * one-element `pendingApprovals` and a verb, which is the whole of what the
 * approval chain's last hop needed. Second, a shell that supplies no seam
 * changes nothing: the page is rendered with the seven base props alone, so the
 * drawing a build without approvals produces is exactly the drawing it produced
 * before the seam existed.
 *
 * The store is a fake rather than the desktop's own: what is under test is the
 * hook and the spread, and a fake makes the assertions about what the page
 * received rather than about how a frame is parsed.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { IDockviewPanelProps } from "dockview-react";
import type { ApprovalEntity } from "@haruyuki/protocol";

import { LocaleProvider } from "../i18n/index.js";
import type { ApprovalAnswer } from "../page/message/approval-bar.js";
import type { PageProps, PageRegistry } from "../page/index.js";

import {
  EMPTY_APPROVALS,
  FrameApprovalsProvider,
  sameApprovals,
  scopeOfApprovalAnswer,
  type ApprovalScope,
  type FrameApprovals,
  type PageApprovalsProps,
} from "./approvals.js";
import { createBadgeStore } from "./badge.js";
import { FrameHostProvider, type FrameHost } from "./host-context.js";
import type { PagePanelParams } from "./instance.js";
import { PageHost } from "./PageHost.js";
import { createDockPageRegistry } from "./registry.js";
import type { DockPlacement } from "./types.js";

/** One waiting request, as `view.pendingApprovals` hands it over. */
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

/** A seam whose set the test moves by hand. */
function storeOf(
  initial: readonly ApprovalEntity[] = EMPTY_APPROVALS,
): FrameApprovals & { set(next: readonly ApprovalEntity[]): void; answers: ApprovalAnswer[] } {
  let held = initial;

  const listeners = new Set<() => void>();
  const answers: ApprovalAnswer[] = [];

  return {
    answers,
    get: () => held,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    set(next) {
      held = next;

      for (const listener of [...listeners]) listener();
    },
    answer(answer: ApprovalAnswer): void {
      answers.push(answer);
    },
  } as FrameApprovals & { set(next: readonly ApprovalEntity[]): void; answers: ApprovalAnswer[] };
}

/** A page that publishes the approval half of what it was handed. */
function ProbePage(props: PageProps & PageApprovalsProps): ReactElement {
  const [answered, setAnswered] = useState("");

  const waiting = props.pendingApprovals ?? [];

  return (
    <div>
      <output data-testid="count">{String(waiting.length)}</output>
      <output data-testid="ids">{waiting.map((row) => row.requestId).join(",")}</output>
      <output data-testid="verb">{String(props.onAnswerApproval !== undefined)}</output>
      <output data-testid="answered">{answered}</output>
      <button
        type="button"
        onClick={() => {
          props.onAnswerApproval?.({ kind: "deny", requestId: waiting[0]?.requestId ?? "" });
          setAnswered("pressed");
        }}
      >
        deny
      </button>
    </div>
  );
}

/** @param component the page to register @returns a registry that places it */
function registryWith(component: (props: PageProps) => ReactElement): PageRegistry<DockPlacement> {
  const registry = createDockPageRegistry({
    placements: new Map([["demo", { zone: "main", minWidth: 480 }]]),
  });

  registry.register({
    id: "demo",
    titleKey: "page.frame.picker.main",
    icon: "warning",
    component,
  });

  return registry;
}

/** @param registry the pages to serve @returns a host whose verbs are spies */
function hostOf(registry: PageRegistry<DockPlacement>): FrameHost {
  return {
    registry,
    badges: createBadgeStore(),
    openPage: vi.fn(() => "opened"),
    closeTab: vi.fn(),
    hideTab: vi.fn(),
  };
}

/** @returns fake panel props for one instance */
function panelProps(): IDockviewPanelProps<PagePanelParams> {
  return {
    api: {
      id: "demo-1",
      isVisible: true,
      isActive: true,
      setTitle: vi.fn(),
      close: vi.fn(),
      setActive: vi.fn(),
    },
    params: { pageId: "demo" },
  } as unknown as IDockviewPanelProps<PagePanelParams>;
}

/**
 * Mount the page host, optionally under a seam.
 *
 * @param seam the approval seam, or nothing for the base case
 * @returns the render result
 */
function mount(seam?: FrameApprovals): ReturnType<typeof render> {
  const host = hostOf(registryWith(ProbePage as (props: PageProps) => ReactElement));
  const page = <PageHost {...panelProps()} />;

  return render(
    <LocaleProvider locale="en">
      <FrameHostProvider value={host}>
        {seam === undefined ? (
          page
        ) : (
          <FrameApprovalsProvider value={seam}>{page}</FrameApprovalsProvider>
        )}
      </FrameHostProvider>
    </LocaleProvider>,
  );
}

describe("the frame's approval seam", () => {
  it("hands the page one bar per request from the set it was given", async () => {
    const seam = storeOf([approval("req-1")]);

    mount(seam);

    await waitFor(() => expect(screen.getByTestId("count").textContent).toBe("1"));

    expect(screen.getByTestId("ids").textContent).toBe("req-1");
    expect(screen.getByTestId("verb").textContent).toBe("true");
  });

  it("forwards the answer with the request id the bar answered", async () => {
    const seam = storeOf([approval("req-7")]);

    mount(seam);
    fireEvent.click(screen.getByRole("button", { name: "deny" }));

    await waitFor(() => expect(seam.answers).toEqual([{ kind: "deny", requestId: "req-7" }]));
  });

  it("draws no bar when the set is empty", async () => {
    mount(storeOf());

    await waitFor(() => expect(screen.getByTestId("count").textContent).toBe("0"));
    expect(screen.getByTestId("verb").textContent).toBe("true");
  });

  it("renders the page exactly as before when no seam is supplied", async () => {
    // Nothing to provide: the page is mounted with the seven base props alone.
    // `onAnswerApproval` stays undefined, which is the condition the page itself
    // refuses to draw a bar under -- so the absence of the seam cannot produce a
    // control whose press goes nowhere.
    mount();

    await waitFor(() => expect(screen.getByTestId("verb").textContent).toBe("false"));

    expect(screen.getByTestId("count").textContent).toBe("0");

    // The press is still safe: it reaches the optional chain and does nothing.
    fireEvent.click(screen.getByRole("button", { name: "deny" }));

    expect(screen.getByTestId("answered").textContent).toBe("pressed");
  });
});

describe("the seam's pure halves", () => {
  it("treats a decision and an arrival of the same length as news", () => {
    const first = approval("req-1");
    const second = approval("req-2");

    // Same length, different members: a store that compared lengths would keep
    // drawing a bar for a request the engine has already answered.
    expect(sameApprovals([first], [second])).toBe(false);
    expect(sameApprovals([first], [first])).toBe(true);
    expect(sameApprovals(EMPTY_APPROVALS, EMPTY_APPROVALS)).toBe(true);
  });

  it("scopes an answer to the request's own pair, not to the window's", () => {
    const request = approval("req-9");

    expect(scopeOfApprovalAnswer({ kind: "deny", requestId: "req-9" }, [request])).toEqual({
      agentId: "agent-1",
      conversationId: "conv-1",
    } satisfies ApprovalScope);

    // A request this host never drew has no scope to send an answer into.
    expect(scopeOfApprovalAnswer({ kind: "deny", requestId: "req-other" }, [request])).toBeNull();
  });
});
