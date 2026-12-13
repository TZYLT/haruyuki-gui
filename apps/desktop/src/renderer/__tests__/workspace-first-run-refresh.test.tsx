// @vitest-environment jsdom
/**
 * The workspace window's half of "setup finished".
 *
 * The runtime gate takes one pass over the three first-run reads when the engine
 * comes up, and that pass predates the guide the window draws over the same
 * workspace: a fresh home has no provider yet, so the pass reports a gap. What
 * closes the gap is the reader, inside the dialog. Two things therefore have to
 * happen when the guide's own "open conversation" binds a pair -- the gate has to
 * be asked for the facts again, and the window has to let the dialog leave and
 * hand the keyboard to the page underneath. Neither is a poll and neither is a
 * re-read per render: the bind is one event, and it is the event that ends setup.
 *
 * The cases also pin what a dismissal means. Closing the guide without
 * configuring anything suppresses the guide for that posture only; a read that
 * then fails is a different answer and must be drawn, with its translated cause,
 * the host's sentence (or a fallback when it sent none) and its retry.
 *
 * What is real and what is faked
 *   The window, the overlay dialog and its focus rules are production code. The
 *   frame is a fixture that draws the composer input the page would draw, and the
 *   gate is a store that reports the posture a case sets, so the transition a
 *   reader causes can be produced without an engine.
 */

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { en, type AppFrameProps } from "@haruyuki/ui";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_LAYOUT } from "../default-layout.js";
import type { WorkspaceFirstRunStatus } from "../workspace-first-run-state.js";
import { WorkspaceWindow, type WorkspaceStartRequest } from "../workspace-window.js";

/* ------------------------------------------------------------- the fakes -- */

/** The posture store the window subscribes to, with its two refresh verbs recorded. */
const gate = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let snapshot: { workspace: unknown } = { workspace: { phase: "reading", waitingFor: "engine" } };
  const refreshFirstRun = vi.fn();
  const retryFirstRun = vi.fn();

  return {
    runtimeGate: {
      subscribe(listener: () => void): () => void {
        listeners.add(listener);

        return () => {
          listeners.delete(listener);
        };
      },
      get: () => snapshot,
      refreshFirstRun,
      retryFirstRun,
      setFailure: vi.fn(),
      clearFailure: vi.fn(),
    },
    /** @param next the posture the gate reports from now on */
    setWorkspace(next: unknown): void {
      snapshot = { workspace: next };

      for (const listener of listeners) listener();
    },
    reset(): void {
      listeners.clear();
      snapshot = { workspace: { phase: "reading", waitingFor: "engine" } };
      refreshFirstRun.mockClear();
      retryFirstRun.mockClear();
    },
    refreshFirstRun,
    retryFirstRun,
  };
});

/** The rail preference store's bridge; this window never changes a rail here. */
const wire = vi.hoisted(() => ({
  bridge: {
    invoke(): Promise<unknown> {
      return Promise.resolve({ ok: true, rails: { leftHidden: false, rightHidden: false } });
    },
    on(): () => void {
      return () => undefined;
    },
  },
}));

/** The conversation page the window opens; the layout write is not what is under test. */
const pages = vi.hoisted(() => ({
  openConversationPage: vi.fn(),
  openSettingsPage: vi.fn(),
}));

/** The agent rail's own state, reduced to what the window passes through. */
const nav = vi.hoisted(() => ({
  agentId: "agent-a",
  creating: false,
  snapshot: { state: { status: "idle" }, currentAgentId: null },
  create: () => Promise.resolve(),
  render: () => null,
  select: () => undefined,
  refreshAgents: () => undefined,
}));

/** The frame fixture, replaced for the whole file. */
const host = vi.hoisted(() => ({
  appFrame: undefined as unknown as (props: AppFrameProps) => ReactElement,
}));

vi.mock("../boot.js", () => ({ shellBridge: wire.bridge }));
vi.mock("../runtime-wiring.js", () => ({
  runtimeGate: gate.runtimeGate,
  engineReady: { subscribe: () => () => undefined, get: () => true },
}));
vi.mock("../workspace-navigation.js", () => ({ useWorkspaceNavigation: () => nav }));
vi.mock("../workspace-agent-header.js", () => ({ WorkspaceAgentSwitcher: () => null }));
vi.mock("../settings-page-host.js", () => pages);
vi.mock("../about-page.js", () => ({ AboutPage: () => null }));
vi.mock("../boundaries.js", () => ({
  DraftShareBoundary: (props: { readonly children: ReactElement }): ReactElement => props.children,
  DesktopPageScope: (props: { readonly children: ReactElement }): ReactElement => props.children,
}));
vi.mock("../frame-registry.js", () => ({ frameRegistry: { get: () => undefined } }));
vi.mock("@haruyuki/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@haruyuki/ui")>();

  return {
    ...actual,
    AppFrame: (props: AppFrameProps) => host.appFrame(props),
    SettingsFirstRunSurface: () => <div data-testid="setup-guide">Setup guide</div>,
  };
});

/**
 * The page area beneath the overlay: the composer the reader types into, and
 * nothing the window's rail wiring would need. The guide's own surface is the one
 * injected node replaced above, because it is the settings page's content and not
 * this window's.
 *
 * `AppFrame` is the only component replaced here. Everything this test is about --
 * the overlay dialog, its unmount, the focus hand-off and the gate it asks -- is
 * production code.
 */
host.appFrame = (): ReactElement => (
  <div data-testid="frame-host">
    <textarea className="hz-composer__input" aria-label="Message" />
  </div>
);

/* ------------------------------------------------------------ the fixture -- */

/** The step the guide opens on when the window has read nothing configured. */
const MISSING: WorkspaceFirstRunStatus = {
  phase: "missing",
  step: "provider",
  gap: { kind: "no-provider-listed", candidates: [] },
};

/** A pass whose provider read the host could not complete. */
const READ_FAILED: WorkspaceFirstRunStatus = {
  phase: "failed",
  origin: "read",
  section: "providers",
  failure: { phase: "read", detail: "The settings channel is unavailable." },
  detail: "The settings channel is unavailable.",
  retryable: true,
};

/** The settled posture of a configured workspace with the pair it named. */
const READY: WorkspaceFirstRunStatus = { phase: "ready" };

/**
 * The window, with the document and bridge the rest of the shell would supply.
 *
 * @param startRequest the pair request the shell reports, or `null` before a bind
 * @returns the mounted tree
 */
function windowTree(startRequest: WorkspaceStartRequest | null = null): ReactElement {
  return (
    <WorkspaceWindow
      doc={DEFAULT_LAYOUT}
      revision={1}
      initialAgentId="agent-a"
      startRequest={startRequest}
      save={async () => true}
      retrySave={async () => true}
      saveFailed={false}
      loadConversations={async () => ({ ok: true, rows: [], next: null })}
    />
  );
}

beforeEach(() => {
  gate.reset();
  pages.openConversationPage.mockClear();
  pages.openSettingsPage.mockClear();
});

describe("the workspace window's first-run overlay", () => {
  it("asks the gate to re-read when the guide opens the conversation it bound", () => {
    gate.setWorkspace(MISSING);

    const { rerender } = render(windowTree());

    // Opening the window is not a workspace change: the pass the gate already took
    // is the answer until something says otherwise.
    expect(gate.refreshFirstRun).not.toHaveBeenCalled();

    act(() => {
      rerender(windowTree({ agentId: "agent-b", conversationId: "conversation-1" }));
    });

    // The bind is the one notice that provider, model or agent may have moved. It
    // is reported once, for the request it produced -- not per render.
    expect(gate.refreshFirstRun).toHaveBeenCalledTimes(1);
    expect(pages.openConversationPage).toHaveBeenCalledWith(expect.any(Function), {
      agentId: "agent-b",
      conversationId: "conversation-1",
    });

    // What that refresh answers is the whole point: the workspace is configured,
    // the dialog leaves, and the page the bind opened keeps the keyboard.
    act(() => {
      gate.setWorkspace(READY);
    });

    expect(screen.queryByTestId("workspace-overlay-first-run")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message" }));
  });

  it("lets the overlay leave and gives the keyboard to the composer when the reads settle", () => {
    gate.setWorkspace(MISSING);

    render(windowTree());

    expect(screen.getByTestId("workspace-overlay-first-run")).toBeTruthy();

    // A refresh answering "configured" is what a window whose guide finished
    // sees; the posture this window draws is derived from it, so the dialog leaves
    // without being dismissed.
    act(() => {
      gate.setWorkspace(READY);
    });

    expect(screen.queryByTestId("workspace-overlay-first-run")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message" }));
  });

  it("shows a later read failure after the guide was skipped", () => {
    gate.setWorkspace(MISSING);

    render(windowTree());

    fireEvent.click(screen.getByRole("button", { name: en["page.workspace.skip"] }));

    // Skipping suppresses this showing of the guide and nothing else: the reader
    // is still in the workspace, and the window has not been told it is configured.
    expect(screen.queryByTestId("workspace-overlay-first-run")).toBeNull();

    act(() => {
      gate.setWorkspace(READ_FAILED);
    });

    const dialog = screen.getByTestId("workspace-overlay-first-run");

    // A failed read is a different answer: it is drawn with its translated cause,
    // the host's sentence and a retry, instead of being hidden as "already skipped".
    expect(within(dialog).getByTestId("workspace-overlay-first-run-reason").textContent).toBe(
      en["page.settings.failure.read"],
    );
    expect(within(dialog).getByTestId("workspace-overlay-first-run-detail").textContent).toBe(
      "The settings channel is unavailable.",
    );

    fireEvent.click(
      within(dialog).getByRole("button", { name: en["page.frame.conversations.retry"] }),
    );

    expect(gate.retryFirstRun).toHaveBeenCalledTimes(1);
  });

  it("draws the translated cause and the fallback sentence when the read sent no detail", () => {
    gate.setWorkspace({ ...READ_FAILED, detail: "" });

    render(windowTree());

    const dialog = screen.getByTestId("workspace-overlay-first-run");

    expect(within(dialog).getByTestId("workspace-overlay-first-run-reason").textContent).toBe(
      en["page.settings.failure.read"],
    );
    expect(within(dialog).getByTestId("workspace-overlay-first-run-detail").textContent).toBe(
      en["page.workspace.firstRunNoDetail"],
    );
  });
});
