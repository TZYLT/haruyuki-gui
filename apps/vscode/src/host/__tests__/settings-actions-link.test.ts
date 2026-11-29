/**
 * @vitest-environment jsdom
 *
 * The settings link's engine actions, separated from the home actions.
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

describe("the settings link's engine actions", () => {
  it("answers a context read with the host's pair and generation", async () => {
    const panel = panelDouble();
    const link = createSettingsLink(
      {
        actions: {
          inspectHomes: async () => discovery(),
          selectHome: async () => completedSelection(),
        },
        settings: {
          request: () => true,
          ready: async () => true,
          onReply: () => () => undefined,
          context: () => ({
            scope: { agentId: "agent-a", conversationId: "conversation-a" },
            generation: 4,
          }),
          openComposer: () => undefined,
        },
        log,
      },
      panel.concrete,
    );

    link.receive({ kind: "settings.context.read", requestId: "ctx-1" });
    await until(() => panel.posted.length === 1);

    expect(panel.posted[0]).toEqual({
      kind: "settings.context",
      requestId: "ctx-1",
      scope: { agentId: "agent-a", conversationId: "conversation-a" },
      generation: 4,
    });
    link.dispose();
  });

  it("carries one action to the child and posts its answer once", async () => {
    const panel = panelDouble();
    const request = vi.fn((_payload: string) => true);
    const answer: { current: ((message: unknown) => void) | null } = { current: null };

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
        },
        log,
      },
      panel.concrete,
    );

    link.receive({
      kind: "settings.action",
      requestId: "action-1",
      action: "readProviders",
      params: null,
    });

    await until(() => request.mock.calls.length === 1);
    const payload = JSON.parse(String(request.mock.calls[0]?.[0])) as Record<string, unknown>;
    expect(payload).toMatchObject({
      kind: "settings.action",
      requestId: "action-1",
      action: "readProviders",
    });

    answer.current?.({
      kind: "settings.action.result",
      requestId: "action-1",
      value: { ok: true, value: [] },
    });

    expect(panel.posted).toEqual([
      {
        kind: "settings.context",
        requestId: "action-1-context",
        scope: null,
        generation: 1,
      },
      {
        kind: "settings.action.result",
        requestId: "action-1",
        value: { ok: true, value: [] },
      },
    ]);

    // A second answer for the same id is not this page's to paint.
    answer.current?.({
      kind: "settings.action.result",
      requestId: "action-1",
      value: { ok: true, value: ["again"] },
    });
    expect(panel.posted).toHaveLength(2);
    link.dispose();
  });

  it("persists a created agent's marker before handing the id to the composer", async () => {
    const panel = panelDouble();
    const openComposer = vi.fn();
    const createdAgent = vi.fn(async () => true);
    const request = vi.fn((_payload: string) => true);
    const answer: { current: ((message: unknown) => void) | null } = { current: null };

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
          openComposer,
          createdAgent,
        },
        log,
      },
      panel.concrete,
    );

    link.receive({
      kind: "settings.action",
      requestId: "create-1",
      action: "createAgent",
      params: { personality: "memo", modelHandle: "deepseek/flash" },
    });

    await until(() => request.mock.calls.length === 1);

    answer.current?.({
      kind: "settings.action.result",
      requestId: "create-1",
      value: { ok: true, value: { agentId: "agent-new", name: "Memo" } },
    });

    link.receive({
      kind: "settings.action",
      requestId: "compose-new-1",
      action: "openComposer",
      params: { agentId: "agent-new" },
    });

    // The marker is persisted before the id is exposed; the composer reads it
    // when it binds, so no mode argument has to travel through the page.
    expect(createdAgent).toHaveBeenCalledWith("agent-new", undefined);
    expect(openComposer).toHaveBeenLastCalledWith("agent-new");

    link.receive({
      kind: "settings.action",
      requestId: "compose-old-1",
      action: "openComposer",
      params: { agentId: "agent-existing" },
    });

    // An existing pair keeps whatever the engine stored; no second argument is
    // a visible statement that this host sends no tier.
    expect(openComposer).toHaveBeenLastCalledWith("agent-existing");
    link.dispose();
  });

  it("refuses the composer while a home transition owns the core", async () => {
    const panel = panelDouble();
    const openComposer = vi.fn();

    const link = createSettingsLink(
      {
        actions: {
          inspectHomes: async () => discovery(),
          selectHome: async () => completedSelection(),
        },
        settings: {
          request: () => true,
          ready: async () => true,
          onReply: () => () => undefined,
          context: () => ({ scope: null, generation: 1 }),
          openComposer,
          conversationAvailable: () => false,
        },
        log,
      },
      panel.concrete,
    );

    link.receive({
      kind: "settings.action",
      requestId: "compose-busy-1",
      action: "openComposer",
      params: { agentId: "agent-existing" },
    });

    // The guarded open would have been dropped; the page must hear a refusal
    // instead of a success for a tab that never appeared.
    expect(openComposer).not.toHaveBeenCalled();
    expect(panel.posted).toHaveLength(1);
    expect(panel.posted[0]).toMatchObject({
      kind: "settings.action.failed",
      requestId: "compose-busy-1",
    });
    link.dispose();
  });

  it("re-publishes the current generation before a stale session write", async () => {
    const panel = panelDouble();
    const request = vi.fn((_payload: string) => true);

    const link = createSettingsLink(
      {
        actions: {
          inspectHomes: async () => discovery(),
          selectHome: async () => completedSelection(),
        },
        settings: {
          request,
          ready: async () => true,
          onReply: () => () => undefined,
          context: () => ({
            scope: { agentId: "agent-a", conversationId: "conversation-a" },
            generation: 9,
          }),
          openComposer: () => undefined,
        },
        log,
      },
      panel.concrete,
    );

    link.receive({
      kind: "settings.action",
      requestId: "stale-write-1",
      action: "writeCwd",
      params: {
        scope: { agentId: "agent-a", conversationId: "conversation-a" },
        generation: 1,
        cwd: "/next",
      },
    });

    await until(() =>
      panel.posted.some(
        (message) =>
          (message as { kind?: unknown }).kind === "settings.action.failed" &&
          (message as { requestId?: unknown }).requestId === "stale-write-1",
      ),
    );

    // A stale generation is refused, not rewritten into permission. The page
    // receives the fresh context separately and can retry with it.
    expect(request).not.toHaveBeenCalled();
    expect(panel.posted).toContainEqual(
      expect.objectContaining({
        kind: "settings.context",
        scope: { agentId: "agent-a", conversationId: "conversation-a" },
        generation: 9,
      }),
    );
    link.dispose();
  });

  it("validates scope and generation before consulting the marker guard", async () => {
    const panel = panelDouble();
    const request = vi.fn((_payload: string) => true);
    const scope = { agentId: "agent-new", conversationId: "default" };
    const locked = vi.fn(async () => true);

    const link = createSettingsLink(
      {
        actions: {
          inspectHomes: async () => discovery(),
          selectHome: async () => completedSelection(),
        },
        settings: {
          request,
          ready: async () => true,
          onReply: () => () => undefined,
          context: () => ({ scope, generation: 2 }),
          openComposer: () => undefined,
          permissionModeLocked: locked,
        },
        log,
      },
      panel.concrete,
    );

    link.receive({
      kind: "settings.action",
      requestId: "tier-stale",
      action: "writePermissionMode",
      params: { scope, generation: 1, mode: "unrestricted" },
    });

    await until(() =>
      panel.posted.some(
        (message) =>
          (message as { kind?: unknown }).kind === "settings.action.failed" &&
          (message as { requestId?: unknown }).requestId === "tier-stale",
      ),
    );

    // A stale request is refused as stale; the marker guard belongs after the
    // boundary check, not before it, and must not be consulted for it.
    expect(locked).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    link.dispose();
  });

  it("refuses a tier edit while the first-tier marker is still pending", async () => {
    const panel = panelDouble();
    const request = vi.fn((_payload: string) => true);
    const scope = { agentId: "agent-new", conversationId: "default" };
    const locked = vi.fn(async () => true);

    const link = createSettingsLink(
      {
        actions: {
          inspectHomes: async () => discovery(),
          selectHome: async () => completedSelection(),
        },
        settings: {
          request,
          ready: async () => true,
          onReply: () => () => undefined,
          context: () => ({ scope, generation: 1 }),
          openComposer: () => undefined,
          permissionModeLocked: locked,
        },
        log,
      },
      panel.concrete,
    );

    link.receive({
      kind: "settings.action",
      requestId: "tier-locked",
      action: "writePermissionMode",
      params: { scope, generation: 1, mode: "unrestricted" },
    });

    await until(() => locked.mock.calls.length === 1);
    expect(request).not.toHaveBeenCalled();
    expect(
      panel.posted.some(
        (message) =>
          (message as { kind?: unknown }).kind === "settings.action.failed" &&
          (message as { requestId?: unknown }).requestId === "tier-locked",
      ),
    ).toBe(true);
    link.dispose();
  });

  it("refuses to expose a created id when its marker cannot be written", async () => {
    const panel = panelDouble();
    const request = vi.fn((_payload: string) => true);
    const answer: { current: ((message: unknown) => void) | null } = { current: null };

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
          createdAgent: async () => false,
        },
        log,
      },
      panel.concrete,
    );

    link.receive({
      kind: "settings.action",
      requestId: "create-no-marker",
      action: "createAgent",
      params: { personality: "memo", modelHandle: "deepseek/flash" },
    });
    await until(() => request.mock.calls.length === 1);

    answer.current?.({
      kind: "settings.action.result",
      requestId: "create-no-marker",
      value: { ok: true, value: { agentId: "agent-new", name: "Memo" } },
    });

    await until(() =>
      panel.posted.some(
        (message) =>
          (message as { kind?: unknown }).kind === "settings.action.failed" &&
          (message as { requestId?: unknown }).requestId === "create-no-marker",
      ),
    );

    expect(
      panel.posted.some(
        (message) => (message as { kind?: unknown }).kind === "settings.action.result",
      ),
    ).toBe(false);
    link.dispose();
  });

  it("refuses a recall read stamped for the previous generation of the same pair", async () => {
    const panel = panelDouble();
    const request = vi.fn((_payload: string) => true);

    const link = createSettingsLink(
      {
        actions: {
          inspectHomes: async () => discovery(),
          selectHome: async () => completedSelection(),
        },
        settings: {
          request,
          ready: async () => true,
          onReply: () => () => undefined,
          context: () => ({
            scope: { agentId: "agent-a", conversationId: "conversation-a" },
            generation: 3,
          }),
          openComposer: () => undefined,
        },
        log,
      },
      panel.concrete,
    );

    link.receive({
      kind: "settings.action",
      requestId: "recall-stale-1",
      action: "recallRead",
      params: {
        scope: { agentId: "agent-a", conversationId: "conversation-a" },
        generation: 2,
      },
    });

    await until(() =>
      panel.posted.some(
        (message) =>
          (message as { kind?: unknown }).kind === "settings.action.failed" &&
          (message as { requestId?: unknown }).requestId === "recall-stale-1",
      ),
    );
    expect(request).not.toHaveBeenCalled();
    link.dispose();
  });

  it("persists an allow-all dismissal for the bound agent only", async () => {
    const panel = panelDouble();
    const dismissed = new Set<string>();
    const notices = {
      async read(agentId: string) {
        return dismissed.has(agentId) ? ("dismissed" as const) : ("open" as const);
      },
      async dismiss(agentId: string) {
        dismissed.add(agentId);
        return "dismissed" as const;
      },
    };

    const link = createSettingsLink(
      {
        actions: {
          inspectHomes: async () => discovery(),
          selectHome: async () => completedSelection(),
        },
        settings: {
          request: () => true,
          ready: async () => true,
          onReply: () => () => undefined,
          context: () => ({
            scope: { agentId: "agent-a", conversationId: "conversation-a" },
            generation: 1,
          }),
          openComposer: () => undefined,
        },
        notices,
        log,
      },
      panel.concrete,
    );

    link.receive({
      kind: "settings.action",
      requestId: "notice-read-1",
      action: "readAllowAllNotice",
      params: { agentId: "agent-a" },
    });
    link.receive({
      kind: "settings.action",
      requestId: "notice-dismiss-1",
      action: "dismissAllowAllNotice",
      params: { agentId: "agent-a" },
    });

    await until(() => panel.posted.length === 2);

    expect(panel.posted).toContainEqual({
      kind: "settings.action.result",
      requestId: "notice-read-1",
      value: { ok: true, value: "open" },
    });
    expect(panel.posted).toContainEqual({
      kind: "settings.action.result",
      requestId: "notice-dismiss-1",
      value: { ok: true, value: "dismissed" },
    });
    expect(dismissed.has("agent-a")).toBe(true);

    // A different agent is not this document's to acknowledge, even though the
    // store could hold its id.
    link.receive({
      kind: "settings.action",
      requestId: "notice-other-1",
      action: "readAllowAllNotice",
      params: { agentId: "agent-b" },
    });

    await until(() =>
      panel.posted.some(
        (message) =>
          (message as { kind?: unknown }).kind === "settings.action.failed" &&
          (message as { requestId?: unknown }).requestId === "notice-other-1",
      ),
    );
    expect(dismissed.has("agent-b")).toBe(false);

    // A rebuilt document (the editor reload, or a child restart) reads the same
    // host store: the acknowledgement is per agent, not per child process.
    const reopened = panelDouble();
    const second = createSettingsLink(
      {
        actions: {
          inspectHomes: async () => discovery(),
          selectHome: async () => completedSelection(),
        },
        settings: {
          request: () => true,
          ready: async () => true,
          onReply: () => () => undefined,
          context: () => ({
            scope: { agentId: "agent-a", conversationId: "conversation-a" },
            generation: 2,
          }),
          openComposer: () => undefined,
        },
        notices,
        log,
      },
      reopened.concrete,
    );

    second.receive({
      kind: "settings.action",
      requestId: "notice-reopen-1",
      action: "readAllowAllNotice",
      params: { agentId: "agent-a" },
    });

    await until(() => reopened.posted.length === 1);
    expect(reopened.posted[0]).toMatchObject({
      kind: "settings.action.result",
      value: { ok: true, value: "dismissed" },
    });
    second.dispose();
    link.dispose();
  });

  it("pushes fresh context when the host's verified pair changes", async () => {
    const panel = panelDouble();
    const changed: { current: (() => void) | null } = { current: null };
    let pair: { agentId: string; conversationId: string } | null = null;

    const link = createSettingsLink(
      {
        actions: {
          inspectHomes: async () => discovery(),
          selectHome: async () => completedSelection(),
        },
        settings: {
          request: () => true,
          ready: async () => true,
          onReply: () => () => undefined,
          context: () => ({ scope: pair, generation: 2 }),
          onContextChange: (listener) => {
            changed.current = listener;
            return () => undefined;
          },
          openComposer: () => undefined,
        },
        log,
      },
      panel.concrete,
    );

    pair = { agentId: "agent-b", conversationId: "conversation-b" };
    changed.current?.();

    await until(() => panel.posted.length === 1);

    // No action was sent: an open settings document hears the validated pair
    // immediately rather than waiting for its reader to click.
    expect(panel.posted[0]).toMatchObject({
      kind: "settings.context",
      scope: { agentId: "agent-b", conversationId: "conversation-b" },
      generation: 2,
    });
    link.dispose();
  });

  it("waits for the child to be ready before carrying its first action", async () => {
    const panel = panelDouble();
    const ready = deferred<boolean>();
    const request = vi.fn((_payload: string) => true);

    const link = createSettingsLink(
      {
        actions: {
          inspectHomes: async () => discovery(),
          selectHome: async () => completedSelection(),
        },
        settings: {
          request,
          ready: () => ready.promise,
          onReply: () => () => undefined,
          context: () => ({ scope: null, generation: 2 }),
          openComposer: () => undefined,
        },
        log,
      },
      panel.concrete,
    );

    link.receive({
      kind: "settings.action",
      requestId: "early-1",
      action: "readProviders",
      params: null,
    });

    // A document boots while the child is starting. Sending here would race the
    // action host's construction; the link holds the request instead.
    expect(request).not.toHaveBeenCalled();

    ready.resolve(true);
    await until(() => request.mock.calls.length === 1);

    expect(JSON.parse(String(request.mock.calls[0]?.[0]))).toMatchObject({
      kind: "settings.action",
      requestId: "early-1",
      action: "readProviders",
    });
    link.dispose();
  });

  it("refuses an early action when that start failed instead of sending it", async () => {
    const panel = panelDouble();
    const request = vi.fn((_payload: string) => true);

    const link = createSettingsLink(
      {
        actions: {
          inspectHomes: async () => discovery(),
          selectHome: async () => completedSelection(),
        },
        settings: {
          request,
          ready: async () => false,
          onReply: () => () => undefined,
          context: () => ({ scope: null, generation: 0 }),
          openComposer: () => undefined,
        },
        log,
      },
      panel.concrete,
    );

    link.receive({
      kind: "settings.action",
      requestId: "early-2",
      action: "readProviders",
      params: null,
    });
    await until(() => panel.posted.length === 1);

    expect(request).not.toHaveBeenCalled();
    expect(panel.posted[0]).toMatchObject({
      kind: "settings.action.failed",
      requestId: "early-2",
    });
    link.dispose();
  });

  it("keeps the composer hand-off in the host and opens one conversation", async () => {
    const panel = panelDouble();
    const openComposer = vi.fn();

    const link = createSettingsLink(
      {
        actions: {
          inspectHomes: async () => discovery(),
          selectHome: async () => completedSelection(),
        },
        settings: {
          request: () => true,
          ready: async () => true,
          onReply: () => () => undefined,
          context: () => ({ scope: null, generation: 1 }),
          openComposer,
        },
        log,
      },
      panel.concrete,
    );

    link.receive({
      kind: "settings.action",
      requestId: "composer-1",
      action: "openComposer",
      params: { agentId: "agent-new" },
    });

    expect(openComposer).toHaveBeenCalledWith("agent-new");
    expect(panel.posted[0]).toEqual({
      kind: "settings.action.result",
      requestId: "composer-1",
      value: null,
    });
    link.dispose();
  });

  it("refuses an action when this build has no engine action host", async () => {
    const panel = panelDouble();
    const link = createSettingsLink(
      {
        actions: {
          inspectHomes: async () => discovery(),
          selectHome: async () => completedSelection(),
        },
        log,
      },
      panel.concrete,
    );

    link.receive({
      kind: "settings.action",
      requestId: "action-2",
      action: "readProviders",
      params: null,
    });

    expect(panel.posted[0]).toMatchObject({
      kind: "settings.action.failed",
      requestId: "action-2",
    });
    link.dispose();
  });
});
