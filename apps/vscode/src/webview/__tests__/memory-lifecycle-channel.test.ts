// @vitest-environment jsdom
/**
 * The panel's lifecycle channel.
 *
 * The channel is what makes the shared page's verbs work in an editor panel, so
 * the cases pin its hard rules: an answer is only applied under the scope it was
 * asked for; a scope change settles every request still out rather than leaving a
 * promise the page waits on forever; and the reset pair exists only while the
 * host's capability statement says this build has a backup location.
 */

import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type {
  MemoryLifecycleResult,
  MemoryResetPlanResult,
  MemoryResetPlanView,
  MemoryScope,
} from "@haruyuki/ui";

import {
  MEMORY_LIFECYCLE_CAPABILITIES_KIND,
  MEMORY_LIFECYCLE_MESSAGE_KIND,
  useMemoryLifecycleChannel,
  type MemoryLifecyclePort,
} from "../memory-lifecycle-channel.js";

/** One scope. */
const SCOPE_A: MemoryScope = { homeId: "", agentId: "agent-a", generation: 0 };
const SCOPE_B: MemoryScope = { homeId: "", agentId: "agent-b", generation: 0 };

/** A fake panel channel that records posts and lets a test answer them. */
function portOf(): {
  readonly port: MemoryLifecyclePort;
  readonly posted: Record<string, unknown>[];
  readonly deliver: (message: unknown) => void;
} {
  const posted: Record<string, unknown>[] = [];
  const listeners = new Set<(message: unknown) => void>();

  return {
    port: {
      post: (message) => {
        posted.push(message as Record<string, unknown>);
      },
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    posted,
    deliver: (message) => {
      for (const listener of listeners) listener(message);
    },
  };
}

/** One lifecycle answer. */
function answerOf(
  requestId: string,
  scope: MemoryScope,
  outcome: Record<string, unknown>,
): unknown {
  return {
    kind: MEMORY_LIFECYCLE_MESSAGE_KIND,
    requestId,
    scope,
    action: "remote-status",
    outcome,
  };
}

/** The plan a reset confirmation is decided from. */
const PLAN: MemoryResetPlanView = {
  agentId: "agent-a",
  repoPresent: true,
  files: 2,
  storeEnabled: true,
  backupRoot: "C:/storage/memory-backups",
};

/** One host capability statement. */
function capabilityOf(reset: boolean): unknown {
  return { kind: MEMORY_LIFECYCLE_CAPABILITIES_KIND, reset };
}

/** One lifecycle answer naming the action it settles. */
function answerFor(requestId: string, action: string, outcome: Record<string, unknown>): unknown {
  return {
    kind: MEMORY_LIFECYCLE_MESSAGE_KIND,
    requestId,
    scope: SCOPE_A,
    action,
    outcome,
  };
}

describe("useMemoryLifecycleChannel", () => {
  it("posts nothing when the panel opens: one read per claim stays the contract", () => {
    const { port, posted } = portOf();

    renderHook(() => useMemoryLifecycleChannel({ port, scope: SCOPE_A, log: () => undefined }));

    // The remote's state is read when the reader asks for it, not on every open:
    // a second engine round trip per claim is not something the page may spend.
    expect(posted).toEqual([]);
  });

  it("reads the remote when the reader asks, and keeps the facts it answered", async () => {
    const { port, posted, deliver } = portOf();
    const { result } = renderHook(() =>
      useMemoryLifecycleChannel({ port, scope: SCOPE_A, log: () => undefined }),
    );

    await act(async () => {
      void result.current.actions?.remoteStatus?.();
    });

    expect(posted.map((message) => message["action"])).toEqual(["remote-status"]);

    await act(async () => {
      deliver(
        answerOf(String(posted[0]?.["requestId"]), SCOPE_A, {
          kind: "remote",
          configured: true,
          url: "https://example.test/m.git",
          pushLog: "",
          repoPresent: true,
        }),
      );
    });

    expect(result.current.facts?.remote).toEqual({
      configured: true,
      url: "https://example.test/m.git",
      pushLog: "",
      repoPresent: true,
    });
  });

  it("settles a request still out with a failure when the scope changes", async () => {
    const { port, deliver } = portOf();
    const { result, rerender } = renderHook(
      ({ scope }: { scope: MemoryScope | null }) =>
        useMemoryLifecycleChannel({ port, scope, log: () => undefined }),
      { initialProps: { scope: SCOPE_A } },
    );

    let settled: MemoryLifecycleResult | null = null;

    await act(async () => {
      const push = result.current.actions?.remotePush;
      void push?.().then((value) => {
        settled = value;
      });
    });

    rerender({ scope: SCOPE_B });

    await act(async () => {
      await Promise.resolve();
    });

    expect(settled).toMatchObject({ ok: false, failure: { code: "refused" } });
    expect(result.current.facts).toBeNull();
    void deliver;
  });

  it("drops an answer that arrives under a scope the panel has left", async () => {
    const { port, posted, deliver } = portOf();
    const { result, rerender } = renderHook(
      ({ scope }: { scope: MemoryScope | null }) =>
        useMemoryLifecycleChannel({ port, scope, log: () => undefined }),
      { initialProps: { scope: SCOPE_A } },
    );

    await act(async () => {
      void result.current.actions?.enable?.();
    });

    const firstRequest = String(posted[0]?.["requestId"]);

    rerender({ scope: SCOPE_B });

    await act(async () => {
      deliver(
        answerOf(firstRequest, SCOPE_A, {
          kind: "remote",
          configured: true,
          url: "https://agent-a.test/m.git",
          pushLog: "",
          repoPresent: true,
        }),
      );
    });

    // The agent-a remote must not be drawn under the agent-b page.
    expect(result.current.facts).toBeNull();
  });

  it("carries no reset verb before the host announces one", () => {
    const { port } = portOf();
    const { result } = renderHook(() =>
      useMemoryLifecycleChannel({ port, scope: SCOPE_A, log: () => undefined }),
    );

    expect(result.current.actions?.reset).toBeUndefined();
    expect(result.current.actions?.planReset).toBeUndefined();
    expect(result.current.actions?.enable).toBeTypeOf("function");
  });

  it("carries the reset pair only while the host announces a backup location", async () => {
    const { port, deliver } = portOf();
    const { result } = renderHook(() =>
      useMemoryLifecycleChannel({ port, scope: SCOPE_A, log: () => undefined }),
    );

    await act(async () => {
      deliver(capabilityOf(true));
    });

    expect(result.current.actions?.planReset).toBeTypeOf("function");
    expect(result.current.actions?.reset).toBeTypeOf("function");

    await act(async () => {
      deliver(capabilityOf(false));
    });

    // A host that withdrew the capability must not leave a control on screen
    // that would fail when pressed.
    expect(result.current.actions?.planReset).toBeUndefined();
    expect(result.current.actions?.reset).toBeUndefined();
  });

  it("posts a plan request and settles with the plan the host read", async () => {
    const { port, posted, deliver } = portOf();
    const { result } = renderHook(() =>
      useMemoryLifecycleChannel({ port, scope: SCOPE_A, log: () => undefined }),
    );

    await act(async () => {
      deliver(capabilityOf(true));
    });

    let planned: MemoryResetPlanResult | null = null;

    await act(async () => {
      void result.current.actions?.planReset?.().then((value) => {
        planned = value;
      });
    });

    expect(posted.map((message) => message["action"])).toEqual(["plan-reset"]);

    await act(async () => {
      deliver(
        answerFor(String(posted[0]?.["requestId"]), "plan-reset", {
          kind: "reset-plan",
          plan: PLAN,
        }),
      );
    });

    expect(planned).toEqual({ ok: true, plan: PLAN });
    // A plan is about a confirmation, not about the store drawn on screen.
    expect(result.current.facts).toBeNull();
  });

  it("sends the confirmed plan back with a reset and keeps the backup path", async () => {
    const { port, posted, deliver } = portOf();
    const { result } = renderHook(() =>
      useMemoryLifecycleChannel({ port, scope: SCOPE_A, log: () => undefined }),
    );

    await act(async () => {
      deliver(capabilityOf(true));
    });

    let settled: MemoryLifecycleResult | null = null;

    await act(async () => {
      void result.current.actions?.reset?.(PLAN).then((value) => {
        settled = value;
      });
    });

    expect(posted[0]).toMatchObject({
      kind: MEMORY_LIFECYCLE_MESSAGE_KIND,
      action: "reset",
      plan: PLAN,
    });

    await act(async () => {
      deliver(
        answerFor(String(posted[0]?.["requestId"]), "reset", {
          kind: "reset",
          memoryDirectory: "C:/home/agent-a/memory",
          backupPath: "C:/storage/memory-backups/agent-a/20261205T214456123",
          filesRemoved: 2,
          initialized: true,
          engineBackupPath: null,
          filesCopied: 2,
        }),
      );
    });

    expect(settled).toMatchObject({
      ok: true,
      outcome: {
        kind: "reset",
        backupPath: "C:/storage/memory-backups/agent-a/20261205T214456123",
      },
    });
    expect(result.current.facts?.lastBackupPath).toBe(
      "C:/storage/memory-backups/agent-a/20261205T214456123",
    );
  });

  it("keeps the refusal code the host classified", async () => {
    const { port, posted, deliver } = portOf();
    const { result } = renderHook(() =>
      useMemoryLifecycleChannel({ port, scope: SCOPE_A, log: () => undefined }),
    );

    await act(async () => {
      deliver(capabilityOf(true));
    });

    let settled: MemoryResetPlanResult | null = null;

    await act(async () => {
      void result.current.actions?.planReset?.().then((value) => {
        settled = value;
      });
    });

    await act(async () => {
      deliver({
        kind: "memory.page.failed",
        requestId: String(posted[0]?.["requestId"]),
        scope: SCOPE_A,
        failure: { kind: "engine", code: "backup-failed", message: "disk full" },
      });
    });

    expect(settled).toMatchObject({ ok: false, failure: { code: "backup-failed" } });
  });
});
