// @vitest-environment jsdom
/**
 * The workspace rail's agent header.
 *
 * The header is the last hop between the directory read and the rail: a
 * `readAgents` reply becomes a snapshot, the snapshot becomes one identity row,
 * and that row follows a choice made in the top bar's switcher. The cases pin
 * the two promises this surface makes -- it draws the current agent and no
 * other, and a read that is loading, empty, failed or late never leaves an
 * earlier row behind -- and they drive the production store through the
 * production adapter, so the reply shape under test is the one the main process
 * sends.
 *
 * The bridge is a fake and the store is the production one. Every read is left
 * unanswered until the test answers it, because the cases that matter are the
 * ones about ordering: two reads in flight, a reply after unmount, a reply after
 * a retry. A bridge that answered immediately would make all three unreachable.
 */

import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SettingsMainActions } from "@haruyuki/ui";

import { type SettingsScope } from "../../shared/bridge.js";
import { createDesktopSettingsActions } from "../settings-actions.js";
import {
  WorkspaceAgentHeader,
  type AgentHeaderCopy,
  type AgentHeaderRow,
} from "../workspace-agent-header.js";
import {
  createAgentSelectionStore,
  useAgentSelection,
  type AgentSelectionSnapshot,
  type AgentSelectionStore,
} from "../workspace-agent-selection.js";

/** The wording the tests inject; the header writes none of its own. */
const COPY: AgentHeaderCopy = {
  title: "Agents",
  loading: "Reading agents",
  empty: "No agents yet",
  failure: "The agent list could not be read",
  retry: "Try again",
};

/**
 * One settled snapshot, for the cases that are about markup rather than a read.
 *
 * @param agents the read's rows
 * @param currentAgentId the chosen id
 * @returns a ready snapshot, as the store would publish it
 */
function ready(
  agents: readonly AgentHeaderRow[],
  currentAgentId: string | null,
): AgentSelectionSnapshot<AgentHeaderRow> {
  return { state: { status: "ready", agents }, currentAgentId };
}

/** One unanswered settings invoke. */
interface PendingCall {
  /** The settings verb, as the adapter named it on the wire. */
  readonly action: string;
  /** Answer the call with the reply the main process would send. */
  answer(reply: unknown): void;
  /** Reject the call, as a bridge that never answered does. */
  reject(error: Error): void;
}

/** The fake settings port and what the test needs to drive it. */
interface FakeSettings {
  /** The production adapter's verbs; only `readAgents` is used here. */
  readonly actions: SettingsMainActions;
  /** Every verb the adapter sent, in order. */
  readonly calls: readonly string[];
  /** The calls nobody has answered yet, in the order they were made. */
  readonly pending: readonly PendingCall[];
  /** How many reads have been asked for. */
  readonly readCount: () => number;
}

/**
 * Build a settings port whose calls stay open until the test answers them.
 *
 * @param onBound the adapter's success sink, so the test can prove no bind ran
 * @returns the port, the calls it made and the reads still travelling
 */
function createFakeSettings(
  onBound: (pair: SettingsScope) => void = () => undefined,
): FakeSettings {
  const calls: string[] = [];
  const pending: PendingCall[] = [];

  const bridge = {
    invoke(channel: string, payload?: unknown): Promise<unknown> {
      const sent = (payload as { action?: unknown } | undefined)?.action;
      const action = typeof sent === "string" ? sent : "";

      calls.push(action);

      return new Promise<unknown>((resolve, reject) => {
        pending.push({
          action,
          answer: (reply: unknown) => {
            resolve(reply);
          },
          reject: (error: Error) => {
            reject(error);
          },
        });
      });
    },
    on: () => () => undefined,
  };

  const { main } = createDesktopSettingsActions(bridge, onBound);

  return {
    actions: main,
    calls,
    pending,
    readCount: () => calls.filter((action) => action === "readAgents").length,
  };
}

/**
 * One call by position, with the index checked.
 *
 * @param settings the fake port
 * @param index the call's position
 * @returns the pending call
 */
function callAt(settings: FakeSettings, index: number): PendingCall {
  const call = settings.pending[index];

  if (call === undefined) {
    throw new Error(`no pending settings call at index ${index}`);
  }

  return call;
}

/**
 * Answer one call and let the reply travel all the way to the DOM.
 *
 * @param call the pending call
 * @param reply the settings reply
 */
async function answer(call: PendingCall, reply: unknown): Promise<void> {
  await act(async () => {
    call.answer(reply);

    // A macrotask, so every microtask the adapter and the store chain queued has
    // run before the assertions look at the DOM.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** What the test mounts: the store observed, the header driven by it. */
interface HarnessProps {
  readonly store: AgentSelectionStore;
  /** Whether the container asks for the first read on mount. */
  readonly readOnMount?: boolean;
}

/**
 * A container as the shell would build it: it owns the read and passes the one
 * sink the header needs.
 *
 * @param props the store and whether the container starts the read
 * @returns the header plus a second ask the ordering cases need
 */
function Harness({ store, readOnMount = true }: HarnessProps): ReactElement {
  const snapshot = useAgentSelection(store);

  useEffect(() => {
    if (readOnMount) store.refresh();
  }, [readOnMount, store]);

  return (
    <div>
      <WorkspaceAgentHeader
        snapshot={snapshot}
        copy={COPY}
        onRetry={() => {
          store.refresh();
        }}
      />
      <button
        type="button"
        onClick={() => {
          store.refresh();
        }}
      >
        refresh
      </button>
    </div>
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("WorkspaceAgentHeader", () => {
  it("draws only the current agent, with its description and icon", () => {
    render(
      <WorkspaceAgentHeader
        snapshot={ready(
          [
            {
              id: "agent-alpha",
              name: "Alpha",
              description: "Writes the release notes",
              icon: <svg data-testid="alpha-icon" />,
            },
            { id: "agent-beta", name: "Beta", description: "Reviews the diffs" },
          ],
          "agent-alpha",
        )}
        copy={COPY}
        onRetry={() => undefined}
      />,
    );

    const header = screen.getByTestId("workspace-agent-header");
    const identity = screen.getByTestId("workspace-agent-identity");

    expect(identity.getAttribute("data-agent-id")).toBe("agent-alpha");
    expect(within(identity).getByText("Alpha")).toBeTruthy();
    expect(within(identity).getByText("Writes the release notes")).toBeTruthy();
    expect(within(identity).getByTestId("alpha-icon")).toBeTruthy();

    // The other agents in the read are not drawn at all: no row, no button.
    expect(screen.queryByText("Beta")).toBeNull();
    expect(screen.queryByText("Reviews the diffs")).toBeNull();
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByRole("button", { name: /Beta/u })).toBeNull();
    expect(within(header).queryAllByRole("button")).toHaveLength(0);
  });

  it("falls back to the id when the engine named nothing", () => {
    render(
      <WorkspaceAgentHeader
        snapshot={ready([{ id: "agent-gamma", name: null }], "agent-gamma")}
        copy={COPY}
      />,
    );

    const identity = screen.getByTestId("workspace-agent-identity");

    expect(within(identity).getByText("agent-gamma")).toBeTruthy();
    // No description was invented for a row the engine described with nothing.
    expect(identity.textContent).toBe("agent-gamma");
  });

  it("defaults the choice and follows a switch made in the top bar", async () => {
    const settings = createFakeSettings();
    const onSwitch = vi.fn();
    const store = createAgentSelectionStore({ readAgents: settings.actions.readAgents, onSwitch });

    render(<Harness store={store} />);

    expect(screen.getByText(COPY.loading)).toBeTruthy();
    expect(screen.queryByTestId("workspace-agent-identity")).toBeNull();

    await answer(callAt(settings, 0), {
      ok: true,
      value: [
        { id: "agent-alpha", name: "Alpha", description: "Writes the release notes" },
        { id: "agent-beta", name: "Beta", description: "Reviews the diffs" },
      ],
    });

    expect(screen.getByText("Alpha")).toBeTruthy();
    expect(screen.getByText("Writes the release notes")).toBeTruthy();
    expect(screen.queryByText("Beta")).toBeNull();
    expect(store.snapshot().currentAgentId).toBe("agent-alpha");
    expect(onSwitch).not.toHaveBeenCalled();

    // The switcher's sink is the store's `select`; the rail only follows it.
    await act(async () => {
      store.select("agent-beta");
    });

    expect(screen.getByText("Beta")).toBeTruthy();
    expect(screen.queryByText("Alpha")).toBeNull();
    expect(onSwitch).toHaveBeenCalledTimes(1);
    expect(onSwitch).toHaveBeenCalledWith("agent-beta");

    // A switch is a choice, not a bind: nothing was written.
    expect(settings.calls).toEqual(["readAgents"]);
  });

  it("says the directory is empty without drawing any agent", async () => {
    const settings = createFakeSettings();
    const store = createAgentSelectionStore({ readAgents: settings.actions.readAgents });

    render(<Harness store={store} />);
    await answer(callAt(settings, 0), { ok: true, value: [] });

    expect(screen.getByText(COPY.empty)).toBeTruthy();
    expect(screen.queryByTestId("workspace-agent-identity")).toBeNull();
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByText(COPY.loading)).toBeNull();
    expect(store.snapshot().state.status).toBe("empty");
  });

  it("shows the engine's own failure text, retries, and recovers", async () => {
    const settings = createFakeSettings();
    const store = createAgentSelectionStore({ readAgents: settings.actions.readAgents });
    const user = userEvent.setup();

    render(<Harness store={store} />);
    await answer(callAt(settings, 0), {
      ok: false,
      failure: { phase: "read", detail: "agent.list was refused by the engine" },
    });

    expect(screen.getByText(COPY.failure)).toBeTruthy();
    expect(screen.getByText("agent.list was refused by the engine")).toBeTruthy();
    expect(screen.queryByTestId("workspace-agent-identity")).toBeNull();
    expect(screen.queryByText("Beta")).toBeNull();
    expect(store.snapshot().state.status).toBe("failed");

    await user.click(screen.getByRole("button", { name: COPY.retry }));

    expect(settings.readCount()).toBe(2);
    // The engine's words belong to the read that failed, not to the one running.
    expect(screen.queryByText("agent.list was refused by the engine")).toBeNull();
    expect(screen.getByText(COPY.loading)).toBeTruthy();

    await answer(callAt(settings, 1), {
      ok: true,
      value: [
        { id: "agent-alpha", name: "Alpha" },
        { id: "agent-beta", name: "Beta" },
      ],
    });

    expect(screen.getByText("Alpha")).toBeTruthy();
    expect(screen.queryByText("Beta")).toBeNull();
    expect(screen.queryByText(COPY.failure)).toBeNull();
    expect(store.snapshot().state.status).toBe("ready");
  });

  it("drops a late read instead of letting it overwrite a newer one", async () => {
    const settings = createFakeSettings();
    const store = createAgentSelectionStore({ readAgents: settings.actions.readAgents });
    const user = userEvent.setup();

    render(<Harness store={store} />);
    expect(settings.readCount()).toBe(1);

    await user.click(screen.getByRole("button", { name: "refresh" }));
    expect(settings.readCount()).toBe(2);

    await answer(callAt(settings, 1), {
      ok: true,
      value: [{ id: "agent-newest", name: "Newest" }],
    });
    expect(screen.getByText("Newest")).toBeTruthy();

    // The first read answers a question nobody is asking any more.
    await answer(callAt(settings, 0), {
      ok: true,
      value: [{ id: "agent-stale", name: "Stale" }],
    });

    expect(screen.queryByText("Stale")).toBeNull();
    expect(screen.getByText("Newest")).toBeTruthy();
    expect(screen.getByTestId("workspace-agent-identity").getAttribute("data-agent-id")).toBe(
      "agent-newest",
    );
    expect(store.snapshot().state.status).toBe("ready");
  });

  it("keeps a reply that lands after unmount away from React", async () => {
    const settings = createFakeSettings();
    const store = createAgentSelectionStore({ readAgents: settings.actions.readAgents });
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const view = render(<Harness store={store} />);
    expect(settings.readCount()).toBe(1);

    view.unmount();

    await answer(callAt(settings, 0), {
      ok: true,
      value: [{ id: "agent-alpha", name: "Alpha" }],
    });

    // Nothing was rendered into a tree that no longer exists, and nothing threw.
    expect(errors).not.toHaveBeenCalled();
    expect(document.querySelector("[data-agent-id]")).toBeNull();
  });

  it("drops a reply for a store the container disposed", async () => {
    const settings = createFakeSettings();
    const store = createAgentSelectionStore({ readAgents: settings.actions.readAgents });
    const seen = vi.fn();

    store.subscribe(seen);
    store.refresh();
    expect(settings.readCount()).toBe(1);

    store.dispose();

    callAt(settings, 0).answer({
      ok: true,
      value: [{ id: "agent-alpha", name: "Alpha" }],
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(seen).not.toHaveBeenCalled();
    expect(store.snapshot().state.status).toBe("loading");
  });

  it("reads nothing until the container asks", () => {
    const settings = createFakeSettings();
    const store = createAgentSelectionStore({ readAgents: settings.actions.readAgents });

    render(<Harness store={store} readOnMount={false} />);

    expect(screen.getByText(COPY.loading)).toBeTruthy();
    expect(screen.queryByTestId("workspace-agent-identity")).toBeNull();
    expect(settings.readCount()).toBe(0);
    expect(store.snapshot().state.status).toBe("loading");
  });
});
