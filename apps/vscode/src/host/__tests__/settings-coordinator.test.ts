/**
 * The host-side settings state shared by the controller and the settings link.
 *
 * The one monotonic generation the child receives on every actual start, and the
 * pair the host tells it to check settings against.
 */

import { describe, expect, it, vi } from "vitest";

import { createSettingsCoordinator, type SettingsScope } from "../settings-coordinator.js";

/** One in-memory preference store with the two methods the coordinator uses. */
function prefs() {
  const values = new Map<string, unknown>();

  return {
    values,
    ready: Promise.resolve(),
    get<T = unknown>(key: string): T | undefined {
      return values.get(key) as T | undefined;
    },
    set(key: string, value: unknown): void {
      values.set(key, value);
    },
  };
}

/** A host double that records the pair it is told. */
function binder() {
  const scopes: (SettingsScope | null)[] = [];

  return {
    scopes,
    bindScope(agentId: string | null, conversationId: string | null): boolean {
      scopes.push(agentId === null || conversationId === null ? null : { agentId, conversationId });
      return true;
    },
  };
}

describe("the settings coordinator", () => {
  it("issues one monotonic generation and tells the child the verified pair", () => {
    const core = binder();
    const identity = vi.fn<() => SettingsScope | null>(() => ({
      agentId: "agent-a",
      conversationId: "conversation-a",
    }));
    const coordinator = createSettingsCoordinator({ core, identity, prefs: prefs() });

    expect(coordinator.nextGeneration()).toBe(1);
    expect(coordinator.nextGeneration()).toBe(2);
    expect(coordinator.nextGeneration()).toBe(3);
    expect(coordinator.context().generation).toBe(3);

    coordinator.notify();

    expect(core.scopes).toEqual([{ agentId: "agent-a", conversationId: "conversation-a" }]);
  });
});
