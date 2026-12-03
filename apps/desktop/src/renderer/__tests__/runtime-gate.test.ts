// @vitest-environment jsdom
/**
 * The renderer's runtime gate, driven without an engine and without Electron.
 *
 * Two layers are checked here, and the second is the point of the file:
 *
 * - The gate's own rules, driven directly: a failure is not the end of the status
 *   watch, a slow poll keeps an unbound workspace reachable, and a pushed status
 *   is applied exactly as an asked one.
 * - The route the window actually mounts, driven through a fake bridge: the status
 *   channel's answer, the three first-run reads and the pushes all reach the same
 *   seam, and what a reader sees -- loading, a named gap, "no conversation yet", a
 *   failed read with its retry, the engine's failure page -- is asserted on the
 *   rendered output. A retry is a real click through the component, not a call to
 *   the function behind it.
 *
 * The fake bridge answers the channels the preload would, so the wiring from
 * `window.haruyuki` through the settings actions to the gate is the production one;
 * only the other end is a double.
 */

import { createElement } from "react";

import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AgentRow, ModelEntry, ProviderRow } from "@haruyuki/ui";

import type { HaruyukiBridge } from "../../shared/bridge.js";
import { SETTINGS_CHANNELS } from "../../shared/bridge.js";
import type { RuntimeConversation, RuntimeFailure, RuntimeStatus } from "../../shared/runtime.js";
import {
  RUNTIME_CHANGED_CHANNEL,
  RUNTIME_FAILED_CHANNEL,
  RUNTIME_STATUS_CHANNEL,
} from "../../shared/runtime-channels.js";
import {
  WATCH_INTERVAL_MS,
  WATCH_INTERVAL_WITHOUT_CONVERSATION_MS,
  createEngineReadyStore,
  createRuntimeGate,
  pushNeedsPoll,
  readRuntimeStatus,
  type RuntimeGate,
} from "../runtime-gate.js";
import { RuntimeGate as RuntimeGateRoute } from "../runtime-gate-view.js";
import type {
  WorkspaceFirstRunReads,
  WorkspaceFirstRunStatus,
} from "../workspace-first-run-state.js";

/** The failure a refused start reports. */
const FAILURE: RuntimeFailure = {
  kind: "start-failed",
  detail: "The engine process exited before it was usable.",
};

/** The status the same refused start leaves behind. */
const FAILED_STATUS: RuntimeStatus = { phase: "failed", failure: FAILURE, appVersion: "0.1.0" };

/** The pair the engine resolves once it is up. */
const PAIR: RuntimeConversation = { agentId: "agent-a", conversationId: "default" };

/** The pair a restarted engine resolves. */
const PAIR_B: RuntimeConversation = { agentId: "agent-b", conversationId: "default" };

/** The status a runtime that came up after a retry answers. */
const READY_STATUS: RuntimeStatus = {
  phase: "ready",
  appVersion: "0.1.0",
  source: "bundled",
  conversation: PAIR,
};

/** The status the engine answers after a restart, on its own pair. */
const READY_STATUS_B: RuntimeStatus = { ...READY_STATUS, conversation: PAIR_B };

/** A provider row the engine reports as stored. */
const PROVIDER_CONFIGURED: ProviderRow = {
  id: "acme",
  displayName: "Acme",
  fields: [],
  configured: true,
  verification: "unchecked",
};

/** The one model handle the engine marks as its default. */
const MODEL_DEFAULT: ModelEntry = {
  handle: "gpt-4o",
  label: "gpt-4o",
  description: null,
  isDefault: true,
};

/** A model handle the engine lists without marking it default. */
const MODEL_OTHER: ModelEntry = { handle: "claude-x", label: "claude-x", description: null };

/** The one agent a configured workspace has. */
const AGENT_ONE: AgentRow = { id: "agent-a", name: "Ada" };

/** The three reads of a workspace that is configured. */
const CONFIGURED_READS: WorkspaceFirstRunReads = {
  providers: { ok: true, value: [PROVIDER_CONFIGURED] },
  models: { ok: true, value: [MODEL_DEFAULT] },
  agents: { ok: true, value: [AGENT_ONE] },
};

/** A workspace with no stored provider connection. */
const NO_PROVIDER_READS: WorkspaceFirstRunReads = {
  ...CONFIGURED_READS,
  providers: { ok: true, value: [] },
};

/** A workspace whose engine lists a model but marks none as its default. */
const NO_DEFAULT_MODEL_READS: WorkspaceFirstRunReads = {
  ...CONFIGURED_READS,
  models: { ok: true, value: [MODEL_OTHER] },
  agents: { ok: true, value: [] },
};

/** The second engine's catalogue: one handle, none marked default. */
const ENGINE_B_READS: WorkspaceFirstRunReads = {
  ...CONFIGURED_READS,
  models: { ok: true, value: [{ handle: "gemini-b", label: "gemini-b", description: null }] },
  agents: { ok: true, value: [] },
};

/** A provider read the host could not complete. */
const FAILED_PROVIDER_READS: WorkspaceFirstRunReads = {
  ...CONFIGURED_READS,
  providers: {
    ok: false,
    failure: { phase: "read", detail: "the settings channel is unavailable" },
  },
};

/** A gate wired the way `main.tsx` wires it, with the two sinks recorded. */
function gateWithSinks(): {
  engineReady: ReturnType<typeof createEngineReadyStore>;
  conversation: ReturnType<typeof vi.fn>;
  gate: RuntimeGate;
} {
  const engineReady = createEngineReadyStore();
  const conversation = vi.fn();
  const gate = createRuntimeGate({ engineReady, conversation });

  return { engineReady, conversation, gate };
}

/** Let every resolved promise in the gate's chain run. */
async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** One fake bridge, with the channels the runtime route uses. */
interface FakeBridge {
  readonly bridge: HaruyukiBridge;
  /** How many times the status channel was asked. */
  readonly statusCalls: () => number;
  /** How many passes over the three first-run reads were started. */
  readonly readPasses: () => number;
  /** Replace the answer the status channel gives from now on. */
  setStatus(status: unknown): void;
  /** Main's `changed` push, which also becomes the next status answer. */
  pushStatus(status: unknown): void;
  /** Main's `failed` push. */
  pushFailure(failure: unknown): void;
}

/**
 * Build the preload surface this route talks to.
 *
 * @param options the initial status answer and the reader's first passes
 * @returns the bridge and the handles a test drives it with
 */
function createFakeBridge(options: {
  readonly initialStatus: unknown;
  readonly read: () => Promise<WorkspaceFirstRunReads>;
}): FakeBridge {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  let status = options.initialStatus;
  let statusCalls = 0;
  let readPasses = 0;
  let pass: Promise<WorkspaceFirstRunReads> | null = null;

  const deliver = (channel: string, payload: unknown): void => {
    for (const listener of listeners.get(channel) ?? []) listener(payload);
  };

  const bridge: HaruyukiBridge = {
    channelAllowlist: [],
    invoke: async (channel, payload) => {
      if (channel === RUNTIME_STATUS_CHANNEL) {
        statusCalls += 1;

        return status;
      }

      if (channel === SETTINGS_CHANNELS.invoke) {
        const action = (payload as { readonly action?: unknown } | undefined)?.action;

        if (action === "readProviders" || action === "readModels" || action === "readAgents") {
          // The three verbs are one pass: the first starts it, the other two read
          // the same answer the way the real reader does. A pass the reader
          // abandoned is left pending, exactly as its three channels would be.
          if (action === "readProviders") {
            readPasses += 1;
            pass = options.read();
          }

          const current = pass;

          if (current === null) throw new Error("a read was asked outside a pass");

          const reads = await current;

          return action === "readProviders"
            ? reads.providers
            : action === "readModels"
              ? reads.models
              : reads.agents;
        }
      }

      throw new Error(`the fake bridge has no answer for ${channel}`);
    },
    on: (channel, listener) => {
      const registered = listeners.get(channel) ?? new Set<(payload: unknown) => void>();

      registered.add(listener);
      listeners.set(channel, registered);

      return () => {
        registered.delete(listener);
      };
    },
  };

  return {
    bridge,
    statusCalls: () => statusCalls,
    readPasses: () => readPasses,
    setStatus: (next) => {
      status = next;
    },
    pushStatus: (next) => {
      status = next;
      deliver(RUNTIME_CHANGED_CHANNEL, next);
    },
    pushFailure: (failure) => {
      deliver(RUNTIME_FAILED_CHANNEL, failure);
    },
  };
}

/** Install the fake as the window's preload surface. */
function installBridge(bridge: HaruyukiBridge): void {
  (window as unknown as { haruyuki?: HaruyukiBridge }).haruyuki = bridge;
}

/** Mount the route the shell mounts, over one gate. */
function renderGate(gate: RuntimeGate): void {
  render(
    createElement(RuntimeGateRoute, {
      gate,
      children: createElement("div", { "data-testid": "frame" }, "frame"),
    }),
  );
}

/**
 * Wait until the posture strip shows one phase.
 *
 * @param phase the phase the strip should report
 * @returns the strip
 */
async function awaitingPhase(phase: string): Promise<HTMLElement> {
  return await waitFor(() => {
    const strip = screen.getByTestId("workspace-first-run");

    expect(strip.getAttribute("data-phase")).toBe(phase);

    return strip;
  });
}

describe("the runtime gate", () => {
  it("keeps the watch alive through a failure and turns ready when the retry lands", () => {
    const { engineReady, conversation, gate } = gateWithSinks();

    // The bridge handshake precedes the engine; on its own it must not start a
    // session, because a spawn sent then is answered "channel unavailable".
    engineReady.setBridgeAccepted();
    expect(engineReady.get()).toBe(false);

    gate.setFailure(FAILURE);
    expect(gate.get().failure).toEqual(FAILURE);
    expect(engineReady.get()).toBe(false);

    // The status answer the failed start leaves behind. The delay is the whole fix:
    // the watch asks again, so a restart from the failure page can still be noticed.
    expect(gate.applyStatus(FAILED_STATUS)).toBe(WATCH_INTERVAL_MS);
    expect(gate.get().failure).toEqual(FAILURE);

    // The failure page's action restarted the runtime; the next answer is the
    // successful one, and the pair it names is what ends the watch.
    gate.clearFailure();
    expect(gate.applyStatus(READY_STATUS)).toBe(false);

    // The terminal page auto-starts on exactly this flag (its panel's effect), and
    // the conversation feed reads history from exactly this pair.
    expect(engineReady.get()).toBe(true);
    expect(conversation).toHaveBeenCalledWith(PAIR);
    expect(gate.get().failure).toBeNull();
    expect(gate.get().notice).toBeNull();
  });

  it("turns ready and dismisses a failure the page still shows", () => {
    const { engineReady, gate } = gateWithSinks();

    engineReady.setBridgeAccepted();
    gate.setFailure(FAILURE);

    // A ready status is the runtime's own verdict, so the failure it explains is
    // over even when the action that restarted it did not clear the page first.
    expect(gate.applyStatus(READY_STATUS)).toBe(false);
    expect(gate.get().failure).toBeNull();
    expect(engineReady.get()).toBe(true);
  });

  it("asks again while the runtime is not ready, including for an unreadable answer", () => {
    const { gate } = gateWithSinks();

    expect(gate.applyStatus({ phase: "starting", appVersion: "0.1.0" })).toBe(WATCH_INTERVAL_MS);
    expect(gate.applyStatus(undefined)).toBe(WATCH_INTERVAL_MS);
    expect(gate.applyStatus({ phase: "starting", appVersion: "0.1.0" })).toBe(WATCH_INTERVAL_MS);
  });

  it("keeps a pair the status never mentioned, and keeps asking", () => {
    const { conversation, gate } = gateWithSinks();

    // An absent field means the producer did not settle the pair, so the boot URL's
    // pair keeps standing rather than being replaced by a guess. It is not the end
    // of the watch: ignorance is not absence, and a conversation can still appear.
    expect(gate.applyStatus({ phase: "ready", appVersion: "0.1.0", source: "bundled" })).toBe(
      WATCH_INTERVAL_WITHOUT_CONVERSATION_MS,
    );

    expect(conversation).not.toHaveBeenCalled();
  });

  it("publishes a settled `null` pair, which the feed reports as unavailable", () => {
    const { conversation, gate } = gateWithSinks();

    gate.applyStatus({
      phase: "ready",
      appVersion: "0.1.0",
      source: "bundled",
      conversation: null,
    });

    expect(conversation).toHaveBeenCalledWith(null);
  });

  it("keeps the recovery notice in the gate and drops a failure without one", () => {
    const { gate } = gateWithSinks();

    gate.applyStatus({
      phase: "ready",
      appVersion: "0.1.0",
      source: "bundled",
      externalNotice: "External engine unavailable; using the bundled engine.",
      conversation: PAIR,
    });

    expect(gate.get().notice).toBe("External engine unavailable; using the bundled engine.");

    gate.setFailure(FAILURE);

    // A failure replaces the notice: the page explains the failure, and a stale
    // "recovered" sentence above it would contradict the screen.
    expect(gate.get().notice).toBeNull();
  });

  it("keeps asking slowly while a ready runtime names no conversation", () => {
    const { conversation, engineReady, gate } = gateWithSinks();

    engineReady.setBridgeAccepted();

    // A fresh home: the engine is up before any agent or conversation exists, and
    // the first send is what creates the pair the page reads history for. Stopping
    // on this answer is what left the page on "history unavailable" until a reload.
    expect(gate.applyStatus({ ...READY_STATUS, conversation: null })).toBe(
      WATCH_INTERVAL_WITHOUT_CONVERSATION_MS,
    );

    // The settled `null` still reaches the feed, which reports unavailable rather
    // than asking about a conversation nobody named.
    expect(conversation).toHaveBeenCalledWith(null);
    expect(engineReady.get()).toBe(true);
  });

  it("stops asking once the pair the first send created arrives", () => {
    const { conversation, gate } = gateWithSinks();

    expect(gate.applyStatus({ ...READY_STATUS, conversation: null })).toBe(
      WATCH_INTERVAL_WITHOUT_CONVERSATION_MS,
    );
    expect(gate.applyStatus({ ...READY_STATUS, conversation: PAIR })).toBe(false);

    // The answer that ends the watch is also the one that publishes the pair.
    expect(conversation).toHaveBeenLastCalledWith(PAIR);
  });

  it("applies a pushed status the way an asked one is applied", () => {
    const { conversation, engineReady, gate } = gateWithSinks();

    engineReady.setBridgeAccepted();
    gate.setFailure(FAILURE);

    // What the window's `changed` listener does with the payload: read it, then
    // hand it to the same entry an invoke answer takes.
    const pushed = readRuntimeStatus(READY_STATUS);

    if (pushed === null) throw new Error("the pushed status was refused");

    gate.applyStatus(pushed);

    expect(gate.get().failure).toBeNull();
    expect(engineReady.get()).toBe(true);
    expect(conversation).toHaveBeenCalledWith(PAIR);
  });

  it("refuses a pushed status whose shape this build cannot apply", () => {
    // Half a status is worse than none: applying these would either draw a page
    // with no pair to read or clear a pair that is still good.
    expect(readRuntimeStatus(null)).toBeNull();
    expect(readRuntimeStatus("ready")).toBeNull();
    expect(readRuntimeStatus({ phase: "ready" })).toBeNull();
    expect(readRuntimeStatus({ phase: "elsewhere", appVersion: "0.1.0" })).toBeNull();
    expect(
      readRuntimeStatus({
        ...READY_STATUS,
        conversation: { agentId: "", conversationId: "default" },
      }),
    ).toBeNull();
    expect(readRuntimeStatus({ phase: "failed", appVersion: "0.1.0" })).toBeNull();
  });

  it("hands the window each pair a restart publishes, and nudges only while it can move", () => {
    const { conversation, gate } = gateWithSinks();

    // The pushes a pick-driven restart produces, in order: the settled pair the
    // window already shows, the starting notice, and the new engine's pair.
    const pushed: RuntimeStatus[] = [
      READY_STATUS,
      { phase: "starting", appVersion: "0.1.0", source: "external" },
      { ...READY_STATUS, conversation: PAIR_B },
    ];
    const nudged: string[] = [];

    for (const raw of pushed) {
      const next = readRuntimeStatus(raw);

      if (next === null) throw new Error("the pushed status was refused");

      // What the window's listener does with one push: apply it, then re-arm the
      // watch only when the state can still move.
      gate.applyStatus(next);

      if (pushNeedsPoll(next)) nudged.push(next.phase);
    }

    // Both pairs reach the window without a reload, in the order the engines named
    // them.
    expect(conversation.mock.calls).toEqual([[PAIR], [PAIR_B]]);

    // The starting notice re-arms the watch. The ready pair does not: it has
    // already been applied, and a running watch stops on its own next answer.
    expect(nudged).toEqual(["starting"]);
  });

  it("nudges the watch for a pushed ready answer that names no pair", () => {
    // A restart's starting notice, and a ready engine that has not named its pair
    // yet, are both states the window has to keep asking about.
    expect(pushNeedsPoll({ phase: "starting", appVersion: "0.1.0" })).toBe(true);
    expect(pushNeedsPoll(FAILED_STATUS)).toBe(true);
    expect(pushNeedsPoll({ ...READY_STATUS, conversation: null })).toBe(true);
    expect(pushNeedsPoll({ phase: "ready", appVersion: "0.1.0", source: "bundled" })).toBe(true);

    // A named pair is the settled one.
    expect(pushNeedsPoll(READY_STATUS)).toBe(false);
  });

  it("reads the first-run facts once the engine is up, not on every later answer", async () => {
    const { gate } = gateWithSinks();
    const read = vi.fn(async () => CONFIGURED_READS);

    gate.attachFirstRunReader({ read });
    expect(read).not.toHaveBeenCalled();

    gate.applyStatus(READY_STATUS);
    await flush();

    // One pass when the engine became reachable, and none for the slow poll that
    // follows an unbound workspace: provider, model and agent cannot move without
    // a restart, and re-reading them every five seconds would be three IPCs for an
    // answer nothing asked for.
    expect(read).toHaveBeenCalledTimes(1);
    expect(gate.get().workspace).toEqual({ phase: "ready" });

    gate.applyStatus({ ...READY_STATUS, conversation: null });
    await flush();

    expect(read).toHaveBeenCalledTimes(1);
  });

  it("reports a pass that produced nothing as a failed read with the reason", async () => {
    const { gate } = gateWithSinks();

    gate.attachFirstRunReader({ read: () => Promise.reject(new Error("the bridge is gone")) });
    gate.applyStatus(READY_STATUS);
    await flush();

    // A rejection is not "nothing is configured": it is this window failing to
    // learn, and it says so with the reason and its own retry.
    expect(gate.get().workspace).toEqual({
      phase: "failed",
      origin: "read",
      section: "providers",
      failure: { phase: "read", detail: "the bridge is gone" },
      detail: "the bridge is gone",
      retryable: true,
    });
  });

  it("drops a read whose pass a retry replaced", async () => {
    const { gate } = gateWithSinks();
    const first = deferred<WorkspaceFirstRunReads>();
    const passes = [first.promise, Promise.resolve(CONFIGURED_READS)];
    const read = vi.fn(() => passes.shift() ?? Promise.resolve(CONFIGURED_READS));

    gate.attachFirstRunReader({ read });
    gate.applyStatus(READY_STATUS);

    // The retry retires the pass still travelling instead of racing it: its answer
    // describes the state before the retry, so applying it would overwrite the
    // answer the retry exists to get.
    gate.retryFirstRun();
    await flush();

    expect(gate.get().workspace).toEqual({ phase: "ready" });

    first.resolve(NO_PROVIDER_READS);
    await flush();

    expect(gate.get().workspace).toEqual({ phase: "ready" });
  });

  it("re-reads the first-run facts when the workspace reports a bind", async () => {
    const { gate } = gateWithSinks();
    const passes = [NO_PROVIDER_READS, CONFIGURED_READS];
    const read = vi.fn(() => Promise.resolve(passes.shift() ?? CONFIGURED_READS));

    gate.attachFirstRunReader({ read });
    gate.applyStatus(READY_STATUS);
    await flush();

    // The pass taken when the engine came up predates the guide that runs inside
    // the window, so it reports the gap the reader is about to close. Nothing else
    // asks again: a configured workspace cannot move without a restart, but a
    // workspace being configured is exactly the case that can.
    expect(read).toHaveBeenCalledTimes(1);
    expect(gate.get().workspace).toMatchObject({ phase: "missing", step: "provider" });

    // The guide's "open conversation" bound a pair; the window reports that move,
    // and the answer now says the workspace is configured.
    gate.refreshFirstRun();
    await flush();

    expect(read).toHaveBeenCalledTimes(2);
    expect(gate.get().workspace).toEqual({ phase: "ready" });
  });

  it("does not treat a refresh as a way to start an engine", async () => {
    const { gate } = gateWithSinks();
    const read = vi.fn(async () => CONFIGURED_READS);

    gate.attachFirstRunReader({ read });

    // No engine yet: there is nothing to read against, and a refresh is not a
    // start. A refused start is even less inviting -- the failure page owns the
    // retry that starts the runtime.
    gate.refreshFirstRun();
    await flush();

    expect(read).not.toHaveBeenCalled();

    gate.applyStatus(FAILED_STATUS);
    await flush();
    gate.refreshFirstRun();
    await flush();

    expect(read).not.toHaveBeenCalled();
  });
});

describe("the workspace first-run route", () => {
  afterEach(() => {
    delete (window as unknown as { haruyuki?: HaruyukiBridge }).haruyuki;
  });

  it("settles to ready on a configured workspace, with no strip to read", async () => {
    const fake = createFakeBridge({
      initialStatus: READY_STATUS,
      read: async () => CONFIGURED_READS,
    });

    installBridge(fake.bridge);

    const { gate } = gateWithSinks();
    renderGate(gate);

    // Before the first answer arrives the window says it is reading, and it keeps
    // the frame: a gate that blanked the route on every launch would flash.
    expect(screen.getByTestId("workspace-first-run").getAttribute("data-phase")).toBe("reading");
    expect(screen.getByTestId("frame").textContent).toBe("frame");

    await waitFor(() => {
      expect(gate.get().workspace).toEqual({ phase: "ready" });
    });

    // A configured workspace with a conversation is the app as usual: no strip.
    expect(screen.queryByTestId("workspace-first-run")).toBeNull();
    expect(screen.getByTestId("frame").textContent).toBe("frame");
    expect(fake.readPasses()).toBe(1);
  });

  it("leaves the gap once a refresh reports the workspace configured", async () => {
    const passes = [NO_PROVIDER_READS, CONFIGURED_READS];
    const fake = createFakeBridge({
      initialStatus: READY_STATUS,
      read: async () => passes.shift() ?? CONFIGURED_READS,
    });

    installBridge(fake.bridge);

    const { gate } = gateWithSinks();
    renderGate(gate);

    const strip = await awaitingPhase("missing");

    expect(strip.getAttribute("data-gap")).toBe("no-provider-listed");
    expect(fake.readPasses()).toBe(1);

    // The setup guide finished inside the window and the bind reports it. The
    // overlay's own retry is for a failed pass; this is the ordinary refresh, and
    // the strip leaves because the answer it was drawing is no longer true.
    act(() => {
      gate.refreshFirstRun();
    });

    await waitFor(() => {
      expect(screen.queryByTestId("workspace-first-run")).toBeNull();
    });

    expect(fake.readPasses()).toBe(2);
    expect(screen.getByTestId("frame").textContent).toBe("frame");
  });

  it("keeps the engine's own sentence, then reaches the workspace after the retry", async () => {
    const fake = createFakeBridge({
      initialStatus: FAILED_STATUS,
      read: async () => NO_PROVIDER_READS,
    });

    installBridge(fake.bridge);

    const { gate } = gateWithSinks();
    const user = userEvent.setup();
    renderGate(gate);

    // The failure page is the engine's, so both its heading and the engine's own
    // sentence are on screen -- the sentence is what a reader reports.
    expect(await screen.findByText("The engine did not start")).toBeTruthy();
    expect(screen.getByText(/engine process exited before it was usable/i)).toBeTruthy();

    // The retry is the failure page's own button, so it goes through the watch and
    // a real status answer, not a second code path.
    fake.setStatus(READY_STATUS);
    await user.click(screen.getByRole("button", { name: "Try again" }));

    const strip = await awaitingPhase("missing");

    expect(strip.getAttribute("data-step")).toBe("provider");
    expect(strip.getAttribute("data-gap")).toBe("no-provider-listed");
    expect(screen.getByText("Provider")).toBeTruthy();
    expect(screen.getByText("The engine listed no providers")).toBeTruthy();
    expect(screen.getByTestId("frame").textContent).toBe("frame");
  });

  it("names a model gap with the handle the engine listed", async () => {
    const fake = createFakeBridge({
      initialStatus: READY_STATUS,
      read: async () => NO_DEFAULT_MODEL_READS,
    });

    installBridge(fake.bridge);

    const { gate } = gateWithSinks();
    renderGate(gate);

    const strip = await awaitingPhase("missing");

    // The engine listed entries; the gap is that none of them is chosen, and the
    // strip says so with the engine's own handle rather than with a sentence about
    // an empty catalogue, which would be false.
    expect(strip.getAttribute("data-step")).toBe("model");
    expect(strip.getAttribute("data-gap")).toBe("no-model-selected");
    expect(screen.getByText("Model")).toBeTruthy();
    expect(screen.getByText("claude-x")).toBeTruthy();
    expect(screen.queryByText("The engine listed no models")).toBeNull();
  });

  it("draws a configured workspace with no conversation yet", async () => {
    const fake = createFakeBridge({
      initialStatus: { ...READY_STATUS, conversation: null },
      read: async () => CONFIGURED_READS,
    });

    installBridge(fake.bridge);

    const { gate } = gateWithSinks();
    renderGate(gate);

    const strip = await awaitingPhase("ready-no-conversation");

    expect(strip.textContent).toContain("No conversation yet");
    expect(strip.textContent).toContain("Start typing to begin");
    expect(screen.queryByTestId("runtime-error")).toBeNull();
  });

  it("draws a failed read as a failure with its retry, not as a gap", async () => {
    const passes = [Promise.resolve(FAILED_PROVIDER_READS), Promise.resolve(NO_PROVIDER_READS)];
    const fake = createFakeBridge({
      initialStatus: READY_STATUS,
      read: async () => passes.shift() ?? Promise.resolve(NO_PROVIDER_READS),
    });

    installBridge(fake.bridge);

    const { gate } = gateWithSinks();
    const user = userEvent.setup();
    renderGate(gate);

    const strip = await awaitingPhase("failed");

    expect(strip.getAttribute("data-origin")).toBe("read");
    expect(screen.getByText("The settings could not be read.")).toBeTruthy();
    expect(screen.getByText("the settings channel is unavailable")).toBeTruthy();

    // A failed read is retried by asking the reader again; the same click on a
    // genuinely missing workspace would not exist at all.
    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect((await awaitingPhase("missing")).getAttribute("data-step")).toBe("provider");
    expect(screen.getByText("The engine listed no providers")).toBeTruthy();
  });

  it("discards a read that arrives after the engine it described went away", async () => {
    const stale = deferred<WorkspaceFirstRunReads>();
    const passes = [stale.promise, Promise.resolve(ENGINE_B_READS)];
    const fake = createFakeBridge({
      initialStatus: READY_STATUS,
      read: async () => passes.shift() ?? Promise.resolve(CONFIGURED_READS),
    });

    installBridge(fake.bridge);

    const { gate } = gateWithSinks();
    renderGate(gate);

    await waitFor(() => {
      expect(fake.readPasses()).toBe(1);
    });

    // The engine restarts. The pass in flight describes the engine that just went
    // away, so the posture goes back to "reading the engine", not to its answer.
    act(() => {
      fake.pushStatus({ phase: "starting", appVersion: "0.1.0", source: "bundled" });
    });

    await waitFor(() => {
      expect(gate.get().workspace).toEqual({ phase: "reading", waitingFor: "engine" });
    });

    // The restarted engine comes up on its own pair and its own catalogue.
    act(() => {
      fake.pushStatus(READY_STATUS_B);
    });

    await waitFor(() => {
      expect(fake.readPasses()).toBe(2);
    });

    const strip = await awaitingPhase("missing");

    expect(strip.getAttribute("data-gap")).toBe("no-model-selected");
    expect(screen.getByText("gemini-b")).toBeTruthy();

    // The old pass answers last. It must not overwrite the newer one: applying it
    // would draw the previous engine's configured workspace for the current engine.
    await act(async () => {
      stale.resolve(CONFIGURED_READS);
      await Promise.resolve();
    });

    expect(screen.getByTestId("workspace-first-run").getAttribute("data-phase")).toBe("missing");
    expect(screen.getByText("gemini-b")).toBeTruthy();
    expect(screen.queryByText("The engine listed no providers")).toBeNull();
  });
});

describe("the home a status names", () => {
  it("publishes the home before the pair that belongs to it", () => {
    const engineReady = createEngineReadyStore();
    const published: string[] = [];
    const gate = createRuntimeGate({
      engineReady,
      conversation: (pair) => published.push(`conversation:${pair?.conversationId ?? "none"}`),
      draftHome: (scope) => published.push(`home:${scope?.home ?? "none"}`),
    });

    // One status describes one engine: the pair it names is that home's
    // conversation. A pair published first would be attributed to the home being
    // left, and the per-agent layouts would file it under the wrong engine.
    gate.applyStatus({ ...READY_STATUS, draftHome: { home: "home-b", generation: 2 } });

    expect(published).toEqual(["home:home-b", "conversation:default"]);
  });
});

/** One promise a test settles by hand. */
function deferred<T>(): { readonly promise: Promise<T>; readonly resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });

  return { promise, resolve };
}
