// @vitest-environment jsdom
/**
 * The recall index hook, driven through the panel it feeds.
 *
 * Three behaviours need real async turns and cannot be tested from a static
 * controller: the first read, the re-read that follows every command, and the
 * generation that stops another agent's late answer from landing. Each test uses
 * a deferred promise so it controls the order the answers arrive in.
 */

import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { RecallIndexPanel } from "./recall-index-panel.js";
import { useRecallIndex } from "./use-recall-index.js";
import { build, scope, space, status } from "./test-fixtures.js";
import type { RecallActions, RecallAck, RecallReadResult, RecallScope } from "./types.js";

/** A promise whose settlement the test chooses. */
interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve: (value: T) => void;
}

/**
 * Build a deferred promise.
 *
 * @returns the promise and its resolver
 */
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });

  return { promise, resolve };
}

/**
 * Build the host's narrow actions with spies.
 *
 * @param overrides fields to replace
 * @returns the actions
 */
function actions(overrides: Partial<RecallActions> = {}): RecallActions {
  return {
    read: vi.fn(async () => ({ ok: true, status: status() }) as RecallReadResult),
    setEnabled: vi.fn(async () => ({ ok: true }) as RecallAck),
    build: vi.fn(async () => ({ ok: true, started: true }) as RecallAck),
    cancel: vi.fn(async () => ({ ok: true }) as RecallAck),
    ...overrides,
  };
}

/**
 * Render the hook through the panel.
 *
 * @param props the scope, actions and optional copy
 * @returns the render result
 */
function harness({
  currentScope,
  currentActions,
  currentGeneration = 0,
}: {
  readonly currentScope: RecallScope;
  readonly currentActions: RecallActions;
  readonly currentGeneration?: number;
}) {
  function Harness(): ReactElement {
    const controller = useRecallIndex(currentScope, currentActions, currentGeneration);

    return <RecallIndexPanel scope={currentScope} controller={controller} />;
  }

  return <Harness />;
}

describe("useRecallIndex", () => {
  it("reads the scope it was mounted with and draws the answer", async () => {
    const read = vi.fn(async () => ({ ok: true, status: status() }) as RecallReadResult);
    const currentScope = scope();
    render(harness({ currentScope, currentActions: actions({ read }) }));

    expect(await screen.findByTestId("recall-status")).toBeTruthy();
    expect(read).toHaveBeenCalledWith(currentScope, 0);
  });

  it("does not poll a running build; the refresh control is the only update path", async () => {
    const read = vi.fn(
      async () =>
        ({
          ok: true,
          status: status({
            build: build({
              phase: "running",
              processedChunks: 4,
              totalChunks: 10,
              progress: 0.4,
              etaMs: 1200,
            }),
          }),
        }) as RecallReadResult,
    );
    render(harness({ currentScope: scope(), currentActions: actions({ read }) }));

    expect(await screen.findByTestId("recall-build-percent")).toBeTruthy();

    // Give any hidden interval more than one tick to fire. A polling surface
    // would call `read` again here; this one asks only when the reader does.
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 40);
      });
    });
    expect(read).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByTestId("recall-refresh"));

    await waitFor(() => {
      expect(read).toHaveBeenCalledTimes(2);
    });
  });

  it("re-reads after enabling and draws the confirmed state, not the request's word", async () => {
    const read = vi
      .fn<(current: RecallScope) => Promise<RecallReadResult>>()
      .mockResolvedValueOnce({
        ok: true,
        status: status({ enabled: false, ready: false, space: null, build: null }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: status({ enabled: true, ready: false, space: null, build: null }),
      });
    const setEnabled = vi.fn(async () => ({ ok: true }) as RecallAck);

    render(
      harness({
        currentScope: scope(),
        currentActions: actions({ read, setEnabled }),
      }),
    );

    await screen.findByText("Vector recall is off");
    await userEvent.click(screen.getByRole("switch"));

    await waitFor(() => {
      expect(setEnabled).toHaveBeenCalledWith(
        expect.objectContaining({ agentId: "agent-a" }),
        true,
        0,
      );
    });
    expect(await screen.findByText("Vector recall is on")).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("recall-notice").textContent).toContain("vector recall is on");
  });

  it("keeps a cancelled build visible when the re-read still says running", async () => {
    const read = vi.fn(
      async () =>
        ({
          ok: true,
          status: status({
            build: build({ phase: "running", processedChunks: 3, totalChunks: 10 }),
          }),
        }) as RecallReadResult,
    );
    const cancel = vi.fn(async () => ({ ok: true }) as RecallAck);

    render(
      harness({
        currentScope: scope(),
        currentActions: actions({ read, cancel }),
      }),
    );

    await screen.findByTestId("recall-build");
    await userEvent.click(screen.getByTestId("recall-cancel"));
    await userEvent.click(screen.getByTestId("recall-confirm-cancel"));

    await waitFor(() => {
      expect(cancel).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(read).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByTestId("recall-build").getAttribute("data-phase")).toBe("running");
    expect(screen.getByTestId("recall-notice").textContent).toContain(
      "still reports the build as running",
    );
  });

  it("clears a still-running cancellation warning once a later read is terminal", async () => {
    const running = (): RecallReadResult => ({
      ok: true,
      status: status({ build: build({ phase: "running", processedChunks: 3, totalChunks: 10 }) }),
    });
    const read = vi
      .fn<(current: RecallScope, generation: number) => Promise<RecallReadResult>>()
      .mockResolvedValueOnce(running())
      .mockResolvedValueOnce(running())
      .mockResolvedValueOnce({
        ok: true,
        status: status({
          build: build({ phase: "cancelled", processedChunks: 3, totalChunks: 10 }),
        }),
      });
    const cancel = vi.fn(async () => ({ ok: true }) as RecallAck);

    render(
      harness({
        currentScope: scope(),
        currentActions: actions({ read, cancel }),
      }),
    );

    await screen.findByTestId("recall-build");
    await userEvent.click(screen.getByTestId("recall-cancel"));
    await userEvent.click(screen.getByTestId("recall-confirm-cancel"));

    // The cancel's own re-read still saw a running build, so the transient
    // warning is correct at this point.
    await waitFor(() => {
      expect(screen.getByTestId("recall-notice").textContent).toContain(
        "still reports the build as running",
      );
    });

    await userEvent.click(screen.getByTestId("recall-refresh"));

    await waitFor(() => {
      expect(read).toHaveBeenCalledTimes(3);
    });
    expect(screen.queryByTestId("recall-notice")).toBeNull();
    expect(screen.getByTestId("recall-build").getAttribute("data-phase")).toBe("cancelled");
  });

  it("keeps a real action failure across a later successful read", async () => {
    const read = vi.fn(async () => ({ ok: true, status: status() }) as RecallReadResult);
    const setEnabled = vi.fn(
      async () =>
        ({
          ok: false,
          error: { code: "REFUSED", message: "the engine refused it" },
        }) as RecallAck,
    );

    render(
      harness({
        currentScope: scope(),
        currentActions: actions({ read, setEnabled }),
      }),
    );

    await screen.findByText("Vector recall is on");
    await userEvent.click(screen.getByRole("switch"));

    await waitFor(() => {
      expect(screen.getByTestId("recall-notice").textContent).toContain("the engine refused it");
    });

    await userEvent.click(screen.getByTestId("recall-refresh"));

    await waitFor(() => {
      expect(read).toHaveBeenCalledTimes(3);
    });
    expect(screen.getByTestId("recall-notice").textContent).toContain("the engine refused it");
  });

  it("drops a previous agent's late read instead of drawing it under the new agent", async () => {
    const first = deferred<RecallReadResult>();
    const second = deferred<RecallReadResult>();
    const read = vi.fn((current: RecallScope) =>
      current.agentId === "agent-a" ? first.promise : second.promise,
    );
    const currentActions = actions({ read });

    const view = render(harness({ currentScope: scope({ agentId: "agent-a" }), currentActions }));
    view.rerender(harness({ currentScope: scope({ agentId: "agent-b" }), currentActions }));

    await waitFor(() => {
      expect(read).toHaveBeenCalledTimes(2);
    });

    await act(async () => {
      first.resolve({ ok: true, status: status({ space: space({ model: "agent-a-model" }) }) });
      await first.promise;
    });

    expect(screen.queryByText("agent-a-model")).toBeNull();

    await act(async () => {
      second.resolve({ ok: true, status: status({ space: space({ model: "agent-b-model" }) }) });
      await second.promise;
    });

    expect(await screen.findByText("agent-b-model")).toBeTruthy();
  });

  it("draws a read failure and retries the same scope", async () => {
    const read = vi
      .fn<(current: RecallScope) => Promise<RecallReadResult>>()
      .mockResolvedValueOnce({
        ok: false,
        error: { code: "READ_FAILED", message: "no runtime port" },
      })
      .mockResolvedValueOnce({ ok: true, status: status() });

    render(harness({ currentScope: scope(), currentActions: actions({ read }) }));

    expect((await screen.findByTestId("recall-error")).textContent).toContain("no runtime port");

    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByTestId("recall-status")).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("re-reads when the host generation changes, without a scope change", async () => {
    const read = vi.fn(
      async (_scope: RecallScope, generation: number) =>
        ({
          ok: true,
          status: status({ backend: generation === 0 ? "first" : "second" }),
        }) as RecallReadResult,
    );
    const currentScope = scope();
    const currentActions = actions({ read });

    const view = render(harness({ currentScope, currentActions }));
    await waitFor(() => {
      expect(read).toHaveBeenCalledWith(currentScope, 0);
    });
    expect(await screen.findByText("first")).toBeTruthy();

    // Same agent, same conversation: only the connection moved.
    view.rerender(harness({ currentScope, currentActions, currentGeneration: 1 }));

    expect(await screen.findByText("second")).toBeTruthy();
    expect(read).toHaveBeenCalledWith(currentScope, 1);
  });

  it("drops an answer issued under a generation the host has left", async () => {
    const stale = deferred<RecallReadResult>();
    const fresh = deferred<RecallReadResult>();
    const read = vi
      .fn<(current: RecallScope, generation: number) => Promise<RecallReadResult>>()
      .mockImplementationOnce(() => stale.promise)
      .mockImplementationOnce(() => fresh.promise);
    const currentScope = scope();
    const currentActions = actions({ read });

    const view = render(harness({ currentScope, currentActions }));
    await waitFor(() => {
      expect(read).toHaveBeenCalledTimes(1);
    });

    view.rerender(harness({ currentScope, currentActions, currentGeneration: 1 }));
    await waitFor(() => {
      expect(read).toHaveBeenCalledTimes(2);
    });

    // The previous connection's answer arrives late; the pair never changed, so
    // only the generation can tell it apart from a current one.
    await act(async () => {
      stale.resolve({ ok: true, status: status({ backend: "stale-backend" }) });
      await stale.promise;
    });
    expect(screen.queryByText("stale-backend")).toBeNull();

    await act(async () => {
      fresh.resolve({ ok: true, status: status({ backend: "live-backend" }) });
      await fresh.promise;
    });
    expect(await screen.findByText("live-backend")).toBeTruthy();
  });
});
