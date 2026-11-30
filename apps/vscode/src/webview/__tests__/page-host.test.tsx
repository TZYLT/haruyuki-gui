/** @vitest-environment jsdom */
/**
 * The page host: the five verbs a page is handed, and the box it is drawn in.
 *
 * The panel has no dock, so this component is the one place the page contract is
 * assembled. What these cases pin is that the verbs do what the contract says
 * rather than just existing: a title override reaches the injected callback, a
 * badge is stored where a host can read it, an opening reaches the injected
 * opener and is answered with an id, a close reaches its callback, and one broken
 * page does not take the rest of the document with it.
 *
 * A probe page is registered into a registry of the test's own rather than the
 * panel's: the real pages are the shared layer's and testing them here would test
 * that layer. What is under test is the host's assembly.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LocaleProvider, createPageRegistry, type PageProps } from "@haruyuki/ui";

import { FrameApprovalsProvider, type PageApprovalsProps } from "@haruyuki/ui";
import type { ApprovalEntity } from "@haruyuki/protocol";

import { PageHost, readBadge, resolvePageParams } from "../page-host.js";
import { readPanelVisibility } from "../panel-visibility.js";
import { PAGE_PARAMS_ATTRIBUTE } from "../../shared/page-messages.js";

/** One waiting request, as `view.pendingApprovals` hands it over. */
const APPROVAL: ApprovalEntity = {
  requestId: "req-1",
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

/** A page that reports the approval half of what it was handed. */
function ApprovalProbePage(props: PageProps & PageApprovalsProps): ReactElement {
  const waiting = props.pendingApprovals ?? [];

  return (
    <div>
      <output data-testid="approval-count">{String(waiting.length)}</output>
      <output data-testid="approval-ids">{waiting.map((row) => row.requestId).join(",")}</output>
      <output data-testid="approval-verb">{String(props.onAnswerApproval !== undefined)}</output>
      <button
        type="button"
        onClick={() => props.onAnswerApproval?.({ kind: "deny", requestId: "req-1" })}
      >
        deny
      </button>
    </div>
  );
}

/** @returns a registry holding the approval probe */
function approvalRegistry(): ReturnType<typeof createPageRegistry> {
  const registry = createPageRegistry();

  registry.register({
    id: "approval-probe",
    titleKey: "page.conversation.title",
    icon: "info",
    component: ApprovalProbePage as (props: PageProps) => ReactElement,
  });

  return registry;
}

/**
 * Mount a page host inside the providers a page needs.
 *
 * @param element the host element
 * @returns the render result
 */
function mount(element: ReactElement): ReturnType<typeof render> {
  return render(<LocaleProvider locale="en">{element}</LocaleProvider>);
}

/** A page that publishes every verb it was given as a button. */
function ProbePage(props: PageProps): ReactElement {
  const [title, setTitle] = useState("");
  const [requestId, setRequestId] = useState("");

  return (
    <div>
      <output data-testid="instance">{props.instanceId}</output>
      <output data-testid="flags">{`${String(props.active)}/${String(props.visible)}`}</output>
      <output data-testid="param">{String(props.params["greeting"] ?? "")}</output>
      <output data-testid="section">{String(props.params["section"] ?? "")}</output>
      <output data-testid="title">{title}</output>
      <output data-testid="request-id">{requestId}</output>
      <button
        type="button"
        onClick={() => {
          props.setTitle("renamed");
          setTitle("renamed");
        }}
      >
        rename
      </button>
      <button type="button" onClick={() => props.setBadge(3)}>
        badge
      </button>
      <button type="button" onClick={() => props.close()}>
        close
      </button>
      <button type="button" onClick={() => setRequestId(props.openPage("patterns"))}>
        open
      </button>
      <button
        type="button"
        onClick={() => setRequestId(props.openPage("context", { section: "usage" }))}
      >
        open-section
      </button>
    </div>
  );
}

/** A page that throws while rendering, so the boundary has something to catch. */
function ExplodingPage(): ReactElement {
  throw new Error("this page is broken");
}

/** @returns a registry holding the probe and a broken page */
function createTestRegistry(): ReturnType<typeof createPageRegistry> {
  const registry = createPageRegistry();

  registry.register({
    id: "probe",
    titleKey: "page.conversation.title",
    icon: "info",
    component: ProbePage,
  });
  registry.register({
    id: "exploding",
    titleKey: "page.conversation.title",
    icon: "info",
    component: ExplodingPage,
  });

  return registry;
}

afterEach(() => {
  // The boundary reports to the console, which is not a failure in itself but
  // would drown a real one; the assertion below is what proves the catch.
  vi.restoreAllMocks();
});

describe("PageHost", () => {
  it("assembles the page contract: identity, params, and the flags before a push", () => {
    mount(
      <PageHost
        pageId="probe"
        instanceId="panel-1"
        params={{ greeting: "hello" }}
        registry={createTestRegistry()}
      />,
    );

    expect(screen.getByTestId("instance").textContent).toBe("panel-1");
    expect(screen.getByTestId("param").textContent).toBe("hello");

    // Before the extension host has posted a snapshot the panel is what it was
    // created as: on screen and in front. The pair is no longer a constant -- the
    // case below is where it changes -- but a page always gets both.
    expect(screen.getByTestId("flags").textContent).toBe("true/true");
  });

  it("takes both flags from the snapshot the extension host posts", async () => {
    mount(<PageHost pageId="probe" instanceId="panel-flags" registry={createTestRegistry()} />);

    // The editor is the only side that sees a tab hidden or losing the front, so
    // the host reads `panel.active` and `panel.visible` and posts them; the page
    // draws the last snapshot it was handed. A hidden tab is both false, and a
    // split pane is visible without being in front -- the reason the contract
    // keeps the two apart.
    globalThis.dispatchEvent(
      new MessageEvent("message", {
        data: { kind: "page.visibility", active: false, visible: true },
      }),
    );

    await waitFor(() => {
      expect(screen.getByTestId("flags").textContent).toBe("false/true");
    });

    globalThis.dispatchEvent(
      new MessageEvent("message", {
        data: { kind: "page.visibility", active: false, visible: false },
      }),
    );

    await waitFor(() => {
      expect(screen.getByTestId("flags").textContent).toBe("false/false");
    });
  });

  it("reads a snapshot only when it carries both flags", () => {
    expect(readPanelVisibility({ kind: "page.visibility", active: false, visible: true })).toEqual({
      active: false,
      visible: true,
    });

    // A message missing a flag is unreadable rather than false: guessing one
    // would draw a state the host never reported.
    expect(readPanelVisibility({ kind: "page.visibility", active: false })).toBeNull();
    expect(
      readPanelVisibility({ kind: "page.visibility", active: "no", visible: true }),
    ).toBeNull();
    expect(readPanelVisibility({ kind: "status" })).toBeNull();
    expect(readPanelVisibility(null)).toBeNull();
  });

  it("passes a title override to the injected callback", () => {
    const onTitle = vi.fn();

    mount(
      <PageHost
        pageId="probe"
        instanceId="panel-1"
        registry={createTestRegistry()}
        onTitle={onTitle}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "rename" }));

    expect(onTitle).toHaveBeenCalledWith("renamed");
  });

  it("stores a badge where the host side can read it", () => {
    mount(<PageHost pageId="probe" instanceId="panel-badge" registry={createTestRegistry()} />);

    expect(readBadge("panel-badge")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "badge" }));

    // Stored, not drawn: the tab that shows a badge belongs to the extension
    // side, so what this build owes is the value being available.
    expect(readBadge("panel-badge")).toBe(3);
  });

  it("hands a page the approval pair when the frame has a seam, and nothing when it has none", () => {
    // The absent case first: the probe page reports what it was handed, and the
    // answer is "no verb". That is the shape every mount without a provider
    // produces, so a panel that has not wired approvals cannot draw a bar whose
    // press goes nowhere.
    const { unmount } = mount(
      <PageHost pageId="approval-probe" instanceId="panel-1" registry={approvalRegistry()} />,
    );

    expect(screen.getByTestId("approval-count").textContent).toBe("0");
    expect(screen.getByTestId("approval-verb").textContent).toBe("false");

    unmount();

    // The supplied case: one pushed request becomes a one-element set, and the
    // verb arrives with it.
    const answers: unknown[] = [];
    // One frozen array, returned as the same reference every time: a `get` that
    // built a new one per call would make `useSyncExternalStore` re-render
    // forever, which is why both real stores hold their set in a variable.
    const held: readonly ApprovalEntity[] = Object.freeze([APPROVAL]);
    const seam = {
      get: (): readonly ApprovalEntity[] => held,
      subscribe: () => () => undefined,
      answer: (answer: unknown) => answers.push(answer),
    };

    mount(
      <FrameApprovalsProvider value={seam}>
        <PageHost pageId="approval-probe" instanceId="panel-1" registry={approvalRegistry()} />
      </FrameApprovalsProvider>,
    );

    expect(screen.getByTestId("approval-count").textContent).toBe("1");
    expect(screen.getByTestId("approval-ids").textContent).toBe("req-1");
    expect(screen.getByTestId("approval-verb").textContent).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "deny" }));

    expect(answers).toEqual([{ kind: "deny", requestId: "req-1" }]);
  });

  it("answers an opening with an id a page can keep, without recording the request", () => {
    mount(<PageHost pageId="probe" instanceId="panel-1" registry={createTestRegistry()} />);

    fireEvent.click(screen.getByRole("button", { name: "open" }));

    // The editor creates the tab, and it exists only after the request has left,
    // so this document cannot name it. What the page receives is an id for the
    // request -- never an empty string, because a page that opened a second one
    // has to be able to name it without inventing a value.
    const first = screen.getByTestId("request-id").textContent;

    expect(first).not.toBe("");

    // Two requests are two ids: a page that keeps them apart needs the second one
    // to differ from the first.
    fireEvent.click(screen.getByRole("button", { name: "open" }));

    expect(screen.getByTestId("request-id").textContent).not.toBe(first);
  });

  it("hands the injected opener the page and the params the page named", () => {
    const onOpenPage = vi.fn();

    mount(
      <PageHost
        pageId="probe"
        instanceId="panel-1"
        registry={createTestRegistry()}
        onOpenPage={onOpenPage}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "open" }));

    expect(onOpenPage).toHaveBeenCalledWith("patterns", undefined);

    // The params are how a page names a place inside the one it opens -- the
    // usage section of the context page -- so they have to reach the host
    // unchanged rather than being folded into the page id.
    fireEvent.click(screen.getByRole("button", { name: "open-section" }));

    expect(onOpenPage).toHaveBeenLastCalledWith("context", { section: "usage" });
  });

  it("reads the params the host wrote on the document", () => {
    document.documentElement.setAttribute(
      PAGE_PARAMS_ATTRIBUTE,
      JSON.stringify({ conversationId: "conv-1", section: "usage" }),
    );

    expect(resolvePageParams(document)).toEqual({ conversationId: "conv-1", section: "usage" });

    // A document that names none is a page with no params, which every page
    // draws as its ordinary first view -- never a crash on a missing attribute.
    document.documentElement.removeAttribute(PAGE_PARAMS_ATTRIBUTE);

    expect(resolvePageParams(document)).toEqual({});

    // A value this shell did not write is not a record: the page still opens.
    document.documentElement.setAttribute(PAGE_PARAMS_ATTRIBUTE, "{not json");

    expect(resolvePageParams(document)).toEqual({});

    document.documentElement.removeAttribute(PAGE_PARAMS_ATTRIBUTE);
  });

  it("reaches the close callback it was given", () => {
    const onClose = vi.fn();

    mount(
      <PageHost
        pageId="probe"
        instanceId="panel-1"
        registry={createTestRegistry()}
        onClose={onClose}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "close" }));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps one broken page from taking the host down with it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const { container } = mount(
      <PageHost pageId="exploding" instanceId="panel-1" registry={createTestRegistry()} />,
    );

    // The boundary's own surface replaces the page, and the host is still in the
    // document -- the failure is scoped to the one page.
    await waitFor(() => {
      expect(container.querySelector("[role='alert']")).not.toBeNull();
      expect(container.querySelector(".hz-panel-page")).not.toBeNull();
    });
  });

  it("draws the placeholder for an id it was never given a body for", () => {
    const { container } = mount(
      <PageHost pageId="no-such-page" instanceId="panel-1" registry={createTestRegistry()} />,
    );

    // A state rather than a thrown render: a panel opened from a newer build or
    // a stale link still has to open and say what it cannot show.
    expect(container.textContent).toContain("no-such-page");
    expect(container.querySelector(".hz-panel-page")).not.toBeNull();
  });
});
