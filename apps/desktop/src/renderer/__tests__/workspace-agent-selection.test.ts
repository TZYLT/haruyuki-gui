/**
 * The agent directory seam's failure contract.
 *
 * A read answers with the engine's rows or with a failure attributed to a phase.
 * The surface offers its retry entry only when the seam says asking again can
 * plausibly answer, and that flag has to come from the failure the read actually
 * reported -- a constant would offer a second attempt for a refusal that a second
 * attempt cannot change. These cases pin the mapping, including the failure arm a
 * throwing injected read is folded into.
 */

import { describe, expect, it, vi } from "vitest";

import type { AgentRow, Settled } from "@haruyuki/ui";

import {
  createAgentSelectionStore,
  type AgentSelectionSnapshot,
} from "../workspace-agent-selection.js";

/** Let one queued read settle. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Read one snapshot after the store's first read has landed.
 *
 * @param readAgents the read the store is built over
 * @returns the settled snapshot
 */
async function snapshotAfterRead(
  readAgents: () => Promise<Settled<readonly AgentRow[]>>,
): Promise<AgentSelectionSnapshot> {
  const store = createAgentSelectionStore({ readAgents });

  store.refresh();
  await settle();

  const snapshot = store.snapshot();
  store.dispose();

  return snapshot;
}

describe("createAgentSelectionStore", () => {
  it("offers a retry for a read-phase failure", async () => {
    const snapshot = await snapshotAfterRead(() =>
      Promise.resolve({
        ok: false,
        failure: { phase: "read", detail: "agent.list was refused" },
      }),
    );

    expect(snapshot.state).toEqual({
      status: "failed",
      failure: { detail: "agent.list was refused", retryable: true },
    });
  });

  it("does not offer a retry for a failure the engine refused to save", async () => {
    const snapshot = await snapshotAfterRead(() =>
      Promise.resolve({
        ok: false,
        failure: { phase: "save", detail: "the directory request was refused" },
      }),
    );

    expect(snapshot.state).toEqual({
      status: "failed",
      failure: { detail: "the directory request was refused", retryable: false },
    });
  });

  it("does not offer a retry for an effect the engine never confirmed", async () => {
    const snapshot = await snapshotAfterRead(() =>
      Promise.resolve({
        ok: false,
        failure: { phase: "effect", detail: "the read was accepted and never confirmed" },
      }),
    );

    expect(snapshot.state).toEqual({
      status: "failed",
      failure: { detail: "the read was accepted and never confirmed", retryable: false },
    });
  });

  it("treats a throwing injected read as a retryable read failure", async () => {
    const snapshot = await snapshotAfterRead(() => Promise.reject(new Error("bridge is offline")));

    expect(snapshot.state).toEqual({
      status: "failed",
      failure: { detail: "bridge is offline", retryable: true },
    });
  });

  it("keeps asking again possible only where the failure is a read", async () => {
    const read = vi.fn(() =>
      Promise.resolve<Settled<readonly AgentRow[]>>({
        ok: false,
        failure: { phase: "read" as const, detail: null },
      }),
    );
    const store = createAgentSelectionStore({ readAgents: read });

    store.refresh();
    await settle();
    store.refresh();
    await settle();

    expect(read).toHaveBeenCalledTimes(2);

    const state = store.snapshot().state;
    expect(state.status).toBe("failed");
    expect(state.status === "failed" ? state.failure.retryable : null).toBe(true);

    store.dispose();
  });
});
