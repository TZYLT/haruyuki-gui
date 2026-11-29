/**
 * @vitest-environment jsdom
 *
 * The settings link's home/generation fencing, kept beside its engine actions.
 *
 * These cases exercise the host half against a document double: the request is
 * posted text, the answer is a message, and no `vscode` module is installed.
 */

import { describe, expect, it, vi } from "vitest";

import type { HomeDiscovery } from "@haruyuki/core/engine";

import type { HomeSelectionOutcome } from "../controller-contract.js";
import type { PanelLink } from "../panel.js";
import type { ShellLog } from "../log.js";
import { createSettingsLink, type SettingsPanelDeps } from "../settings-panel.js";

/** A webview double whose only behaviour is recording what reached it. */
function panelDouble(): {
  readonly posted: unknown[];
  readonly concrete: Parameters<PanelLink["receive"]>[0] & {
    readonly webview: { postMessage(message: unknown): void };
  };
} {
  const posted: unknown[] = [];

  return {
    posted,
    concrete: {
      webview: {
        postMessage(message: unknown): void {
          posted.push(message);
        },
      },
    } as never,
  };
}

/** One deferred value, for observing an answer that has not arrived yet. */
function deferred<T>(): { readonly promise: Promise<T>; resolve(value: T): void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

/** Wait for the link's promise chain to settle one answer. */
async function until(done: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (done()) return;

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 1);
    });
  }
}

/** One adopted selection result. */
function completedSelection(): HomeSelectionOutcome {
  return { kind: "adopted", home: "/homes/picked" };
}

/** A discovery with a ready current home and an optional standard candidate. */
function discovery(
  current = "/home/current",
  standard: string | null = "/home/terminal/.haruyuki",
): HomeDiscovery {
  return {
    current: { path: current, status: "ready" },
    standard:
      standard === null
        ? null
        : {
            origin: "standard",
            path: standard,
            status: "ready",
            isCurrent: false,
            adoptable: true,
          },
    picked: null,
  };
}

const logLines: string[] = [];

const log: ShellLog = {
  write: (line: string) => logLines.push(line),
  event: (code: string) => logLines.push(code),
  failure: (code: string) => logLines.push(code),
  show: () => undefined,
  droppedLines: 0,
};

describe("the settings link's home and generation fences", () => {
  it("records the created marker against the home the create started in", async () => {
    const panel = panelDouble();
    const createdAgent = vi.fn(async () => true);
    const request = vi.fn((_payload: string) => true);
    const answer: { current: ((message: unknown) => void) | null } = { current: null };
    let home = "home-a";

    const link = createSettingsLink(
      {
        actions: {
          inspectHomes: async () => discovery(),
          selectHome: async () => completedSelection(),
        },
        settings: {
          request,
          ready: async () => true,
          onReply: (listener) => {
            answer.current = listener as (message: unknown) => void;
            return () => undefined;
          },
          context: () => ({ scope: null, generation: 1 }),
          openComposer: () => undefined,
          currentHome: () => home,
          createdAgent,
        },
        log,
      },
      panel.concrete,
    );

    link.receive({
      kind: "settings.action",
      requestId: "create-home",
      action: "createAgent",
      params: { personality: "memo", modelHandle: "deepseek/flash" },
    });
    await until(() => request.mock.calls.length === 1);

    // Adopting another home while the reply is in flight must not move the
    // marker to the new engine, where the same id can mean a different agent.
    home = "home-b";
    answer.current?.({
      kind: "settings.action.result",
      requestId: "create-home",
      value: { ok: true, value: { agentId: "agent-new", name: "Memo" } },
    });

    await until(() => createdAgent.mock.calls.length === 1);
    expect(createdAgent).toHaveBeenCalledWith("agent-new", "home-a");
    link.dispose();
  });

  it("drops a create result when the home changes before the durable mark is posted", async () => {
    const panel = panelDouble();
    const createdAgent = vi.fn(async () => true);
    const request = vi.fn((_payload: string) => true);
    const answer: { current: ((message: unknown) => void) | null } = { current: null };
    let home = "home-a";

    const link = createSettingsLink(
      {
        actions: {
          inspectHomes: async () => discovery(),
          selectHome: async () => completedSelection(),
        },
        settings: {
          request,
          ready: async () => true,
          onReply: (listener) => {
            answer.current = listener as (message: unknown) => void;
            return () => undefined;
          },
          context: () => ({ scope: null, generation: 1 }),
          openComposer: () => undefined,
          currentHome: () => home,
          createdAgent,
        },
        log,
      },
      panel.concrete,
    );

    link.receive({
      kind: "settings.action",
      requestId: "create-switched",
      action: "createAgent",
      params: { personality: "memo", modelHandle: "deepseek/flash" },
    });
    await until(() => request.mock.calls.length === 1);

    home = "home-b";
    answer.current?.({
      kind: "settings.action.result",
      requestId: "create-switched",
      value: { ok: true, value: { agentId: "agent-new", name: "Memo" } },
    });

    await until(() =>
      panel.posted.some(
        (message) =>
          (message as { kind?: unknown }).kind === "settings.action.failed" &&
          (message as { requestId?: unknown }).requestId === "create-switched",
      ),
    );

    expect(createdAgent).toHaveBeenCalledWith("agent-new", "home-a");
    expect(
      panel.posted.some(
        (message) =>
          (message as { kind?: unknown }).kind === "settings.action.result" &&
          (message as { requestId?: unknown }).requestId === "create-switched",
      ),
    ).toBe(false);
    link.dispose();
  });

  it("rejects a composer handoff from an older agent list", async () => {
    const panel = panelDouble();
    const request = vi.fn((_payload: string) => true);
    const answer: { current: ((message: unknown) => void) | null } = { current: null };
    const openComposer = vi.fn();
    let generation = 1;

    const link = createSettingsLink(
      {
        actions: {
          inspectHomes: async () => discovery(),
          selectHome: async () => completedSelection(),
        },
        settings: {
          request,
          ready: async () => true,
          onReply: (listener) => {
            answer.current = listener as (message: unknown) => void;
            return () => undefined;
          },
          context: () => ({ scope: null, generation }),
          openComposer,
          currentHome: () => "home-a",
        },
        log,
      },
      panel.concrete,
    );

    link.receive({
      kind: "settings.action",
      requestId: "list-1",
      action: "readAgents",
      params: {},
    });
    await until(() => request.mock.calls.length === 1);
    answer.current?.({
      kind: "settings.action.result",
      requestId: "list-1",
      value: { ok: true, value: [{ id: "agent-a", name: null }] },
    });
    await until(() =>
      panel.posted.some(
        (message) =>
          (message as { kind?: unknown }).kind === "settings.action.result" &&
          (message as { requestId?: unknown }).requestId === "list-1",
      ),
    );

    generation = 2;
    link.receive({
      kind: "settings.action",
      requestId: "open-stale",
      action: "openComposer",
      params: { agentId: "agent-a" },
    });

    await until(() =>
      panel.posted.some(
        (message) =>
          (message as { kind?: unknown }).kind === "settings.action.failed" &&
          (message as { requestId?: unknown }).requestId === "open-stale",
      ),
    );

    expect(openComposer).not.toHaveBeenCalled();
    link.dispose();
  });
});
