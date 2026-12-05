// @vitest-environment jsdom
/**
 * The panel's lifecycle channel.
 *
 * The channel is what makes the shared page's verbs work in an editor panel, so
 * the cases pin its two hard rules: an answer is only applied under the scope it
 * was asked for, and a scope change settles every request still out rather than
 * leaving a promise the page waits on forever.
 */

import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { MemoryLifecycleResult, MemoryScope } from "@haruyuki/ui";

import {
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

  it("carries no reset verb: this shell has no host-owned backup location", () => {
    const { port } = portOf();
    const { result } = renderHook(() =>
      useMemoryLifecycleChannel({ port, scope: SCOPE_A, log: () => undefined }),
    );

    expect(result.current.actions?.reset).toBeUndefined();
    expect(result.current.actions?.enable).toBeTypeOf("function");
  });
});
