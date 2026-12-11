// @vitest-environment jsdom
/**
 * The conflict route: what the gate does with a home it does not own.
 *
 * The page's own rendering is asserted beside it; this file is about the wiring
 * between the two processes. A refused start's push carries the holder facts and
 * the gate hands them to the conflict page, which must show them. The page's two
 * answers must reach the main process only through the inline second confirmation
 * -- a takeover asked for before the confirmation would stop another window's
 * engine on one click -- and a taken-over window must offer reconnecting instead.
 *
 * The failure arrives through the same push channel the main process uses, so the
 * renderer's own reader for a value off the bridge is part of what is exercised:
 * a holder this build cannot read must not become a page that offers to stop an
 * unnamed process.
 */

import { createElement } from "react";

import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { HaruyukiBridge } from "../../shared/bridge.js";
import type { RuntimeFailure, RuntimeHomeHolder } from "../../shared/runtime.js";
import { createTranslator } from "@haruyuki/ui/i18n/core";
import {
  RUNTIME_FAILED_CHANNEL,
  RUNTIME_HOME_ACTION_CHANNEL,
  RUNTIME_STATUS_CHANNEL,
} from "../../shared/runtime-channels.js";
import { createEngineReadyStore, createRuntimeGate, type RuntimeGate } from "../runtime-gate.js";
import { RuntimeGate as RuntimeGateRoute } from "../runtime-gate-view.js";

const STARTED_AT = Date.UTC(2026, 0, 2, 3, 4, 5);
const HEARTBEAT_AT = STARTED_AT + 30_000;
const HOME = "C:/Users/x/AppData/Roaming/Haruyuki/engine-home";

/** The English catalogue, so the takeover words are asserted where they live. */
const EN = createTranslator("en");

/** The holder of a home another window owns. */
const HOLDER: RuntimeHomeHolder = {
  pid: 1200,
  shell: "vscode",
  hostPid: 1200,
  enginePid: 4300,
  engineExePath: "C:\\apps\\engine\\node.exe",
  engineStartedAt: STARTED_AT,
  startedAt: STARTED_AT,
  heartbeatAt: HEARTBEAT_AT,
  alive: true,
  stale: false,
  legacy: false,
};

/** The refusal the engine gives when the home is already claimed. */
const HELD: RuntimeFailure = {
  kind: "home-in-use",
  detail: "another process holds this engine home",
  homeDir: HOME,
  holder: HOLDER,
};

/** The same push, after another window took this window's home away. */
const TAKEN_OVER: RuntimeFailure = { ...HELD, kind: "home-taken-over" };

/** The status the fake runtime answers while the conflict screen is up. */
const STARTING = { phase: "starting", appVersion: "0.1.0" } as const;

interface FakeBridge {
  readonly bridge: HaruyukiBridge;
  /** Every request the page made over the conflict channel, in order. */
  readonly actions: () => readonly { readonly channel: string; readonly payload: unknown }[];
  /** Answer the next conflict request with this value. */
  setAnswer(answer: unknown): void;
  /** Main's failure push, exactly as the preload delivers it. */
  pushFailure(failure: unknown): void;
}

/**
 * Build the preload surface this route talks to.
 *
 * @param answer what the conflict channel answers
 * @returns the bridge and the handles a test drives it with
 */
function createFakeBridge(answer: unknown): FakeBridge {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const actions: { channel: string; payload: unknown }[] = [];
  let answerValue: unknown = answer;

  const bridge: HaruyukiBridge = {
    channelAllowlist: [],
    invoke: async (channel, payload) => {
      if (channel === RUNTIME_STATUS_CHANNEL) return STARTING;

      if (channel === RUNTIME_HOME_ACTION_CHANNEL) {
        actions.push({ channel, payload });

        return answerValue;
      }

      return undefined;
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
    actions: () => actions,
    setAnswer: (next) => {
      answerValue = next;
    },
    pushFailure: (failure) => {
      for (const listener of listeners.get(RUNTIME_FAILED_CHANNEL) ?? []) listener(failure);
    },
  };
}

/** Mount the route the shell mounts, over one gate. */
function mountConflict(fake: FakeBridge): RuntimeGate {
  (window as unknown as { haruyuki?: HaruyukiBridge }).haruyuki = fake.bridge;

  const gate = createRuntimeGate({
    engineReady: createEngineReadyStore(),
    conversation: vi.fn(),
  });

  render(
    createElement(RuntimeGateRoute, {
      gate,
      children: createElement("div", { "data-testid": "frame" }, "frame"),
    }),
  );

  return gate;
}

/** Push a failure and wait until the conflict screen draws it. */
async function showConflict(fake: FakeBridge, failure: unknown): Promise<HTMLElement> {
  mountConflict(fake);

  act(() => {
    fake.pushFailure(failure);
  });

  return await waitFor(() => screen.getByTestId("home-conflict-page"));
}

afterEach(() => {
  delete (window as unknown as { haruyuki?: HaruyukiBridge }).haruyuki;
});

describe("a held home on the conflict route", () => {
  it("shows the holder facts the push carried", async () => {
    const page = await showConflict(createFakeBridge({ ok: true, outcome: "killed" }), HELD);

    expect(page.dataset["state"]).toBe("held");
    expect(screen.getByTestId("home-conflict-holder").textContent).toContain(
      "Haruyuki for VS Code",
    );
    expect(screen.getByTestId("home-conflict-holder").textContent).toContain("1200");
    expect(screen.getByTestId("home-conflict-holder").textContent).toContain("4300");
    expect(screen.getByTestId("home-conflict-impact").textContent).toBe(
      EN("error.runtimeHomeTakeOverImpact"),
    );
  });

  it("asks the main process for a takeover only after the inline confirmation", async () => {
    const fake = createFakeBridge({ ok: true, outcome: "killed" });
    const user = userEvent.setup();

    await showConflict(fake, HELD);

    await user.click(screen.getByRole("button", { name: EN("error.runtimeHomeTakeOver") }));

    // The confirmation is showing and nothing has reached the main process yet:
    // one click on the conflict screen must not be able to stop another window.
    expect(screen.getByTestId("home-conflict-confirm")).toBeTruthy();
    expect(fake.actions()).toEqual([]);

    await user.click(screen.getByRole("button", { name: EN("error.runtimeHomeTakeOverConfirm") }));

    await waitFor(() => expect(fake.actions()).toHaveLength(1));
    expect(fake.actions()[0]).toEqual({
      channel: RUNTIME_HOME_ACTION_CHANNEL,
      payload: { action: "take-over", home: HOME },
    });

    // The shell restarted the engine, so the conflict page is dismissed.
    await waitFor(() => expect(screen.getByTestId("frame")).toBeTruthy());
  });

  it("backing out of the confirmation asks the main process nothing", async () => {
    const fake = createFakeBridge({ ok: true, outcome: "killed" });
    const user = userEvent.setup();

    await showConflict(fake, HELD);

    await user.click(screen.getByRole("button", { name: EN("error.runtimeHomeTakeOver") }));
    await user.click(screen.getByRole("button", { name: EN("error.runtimeHomeTakeOverCancel") }));

    expect(screen.queryByTestId("home-conflict-confirm")).toBeNull();
    expect(fake.actions()).toEqual([]);
  });

  it("keeps the conflict on screen when the shell refuses the takeover", async () => {
    const fake = createFakeBridge({
      ok: false,
      code: "identity-not-proven",
      detail: "refusing to kill pid 4300: the evidence does not identify it",
    });
    const user = userEvent.setup();

    await showConflict(fake, HELD);

    await user.click(screen.getByRole("button", { name: EN("error.runtimeHomeTakeOver") }));
    await user.click(screen.getByRole("button", { name: EN("error.runtimeHomeTakeOverConfirm") }));

    await waitFor(() => expect(fake.actions()).toHaveLength(1));
    expect(screen.getByTestId("home-conflict-page").dataset["state"]).toBe("held");
    expect(screen.getByTestId("home-conflict-holder").textContent).toContain("4300");
  });

  it("disables the takeover and names the reason when no engine is recorded", async () => {
    const noEngine: RuntimeHomeHolder = { ...HOLDER, enginePid: null };

    await showConflict(createFakeBridge({ ok: true, outcome: "killed" }), {
      ...HELD,
      holder: noEngine,
    });

    const takeOver = screen.getByRole("button", {
      name: EN("error.runtimeHomeTakeOver"),
    }) as HTMLButtonElement;

    expect(takeOver.disabled).toBe(true);
    expect(screen.getByTestId("home-conflict-takeover-blocked").textContent).toContain(
      EN("error.runtimeHomeTakeOverNoEngine"),
    );
  });

  it("drops a holder this build cannot read rather than offering a blind takeover", async () => {
    const incomplete = { shell: "desktop", hostPid: 1200, startedAt: STARTED_AT };

    await showConflict(createFakeBridge({ ok: true, outcome: "killed" }), {
      ...HELD,
      holder: incomplete,
    });

    // The page renders the refusal without holder facts; the takeover is still
    // offered because the main process re-reads the claim before acting on it.
    expect(screen.queryByTestId("home-conflict-holder")).toBeNull();
    expect(screen.getByRole("button", { name: EN("error.runtimeHomeTakeOver") })).toBeTruthy();
  });
});

describe("a taken-over home on the conflict route", () => {
  it("reads as a lost connection and offers reconnecting instead of a takeover", async () => {
    const page = await showConflict(
      createFakeBridge({ ok: true, outcome: "restarted" }),
      TAKEN_OVER,
    );

    expect(page.dataset["state"]).toBe("taken-over");
    expect(screen.getByText(EN("error.runtimeHomeTakenOver"))).toBeTruthy();
    expect(screen.queryByRole("button", { name: EN("error.runtimeHomeTakeOver") })).toBeNull();
    expect(screen.getByTestId("home-conflict-holder").textContent).toContain("4300");
  });

  it("reconnects through the main process", async () => {
    const fake = createFakeBridge({ ok: true, outcome: "restarted" });
    const user = userEvent.setup();

    await showConflict(fake, TAKEN_OVER);

    await user.click(screen.getByRole("button", { name: "Reconnect" }));

    await waitFor(() => expect(fake.actions()).toHaveLength(1));
    expect(fake.actions()[0]).toEqual({
      channel: RUNTIME_HOME_ACTION_CHANNEL,
      payload: { action: "reconnect", home: HOME },
    });
    await waitFor(() => expect(screen.getByTestId("frame")).toBeTruthy());
  });

  it("stays disconnected when the reconnect is refused", async () => {
    const fake = createFakeBridge({
      ok: false,
      code: "start-failed",
      detail: "another window is using this directory",
    });
    const user = userEvent.setup();

    await showConflict(fake, TAKEN_OVER);

    await user.click(screen.getByRole("button", { name: "Reconnect" }));

    await waitFor(() => expect(fake.actions()).toHaveLength(1));
    expect(screen.getByTestId("home-conflict-page").dataset["state"]).toBe("taken-over");
  });
});
