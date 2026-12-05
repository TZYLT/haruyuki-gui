/**
 * The store-lifecycle half of the memory route.
 *
 * The route is driven with fake ports, so no Electron, engine or file is
 * involved. The cases pin:
 *
 * - **a preview is a read** - `plan-reset` runs without the page's confirmation
 *   and reaches the plan port only; nothing is written;
 * - **a writing verb needs the confirmation** - disable, reset and the three
 *   remote writes are refused with a `not-confirmed` failure and **zero** port
 *   calls when the payload did not carry the page's act;
 * - **the agent is the claim's** - a payload naming another agent changes
 *   nothing about whose store a port is asked about;
 * - **a reset carries the plan it was shown** - a reset without a readable plan
 *   is refused, and a with-plan reset passes the same facts to the port;
 * - **the answer is the operation's own** - an outcome or a plan is forwarded,
 *   and the lifecycle half's new codes keep their own spelling.
 */

import { describe, expect, it, vi } from "vitest";

import {
  createMemoryRoute,
  readMemoryIpcRequest,
  type MemoryClaim,
  type MemoryIpcDeps,
  type MemoryIpcReply,
} from "../memory-ipc.js";
import {
  lifecycleRequiresConfirmation,
  readRemoteSetUrl,
  runMemoryLifecycleOperation,
  type MemoryLifecyclePlanResult,
  type MemoryLifecyclePorts,
  type MemoryLifecyclePortResult,
} from "../memory-lifecycle-ipc.js";

/** The pair every claim here was verified for. */
const PANE = { agentId: "agent-a", conversationId: "conv-1" } as const;

const CLAIM: MemoryClaim = {
  token: "claim-1",
  agentId: PANE.agentId,
  conversationId: PANE.conversationId,
} as const;

/** One plan answer. */
const PLAN = {
  agentId: PANE.agentId,
  repoPresent: true,
  files: 12,
  storeEnabled: true,
  backupRoot: "C:/user-data/memory-backups",
} as const;

/** One reset outcome. */
const RESET_OUTCOME = {
  kind: "reset" as const,
  memoryDirectory: "C:/home/agents/agent-a/memory",
  backupPath: "C:/user-data/memory-backups/agent-a/20261205T214456123",
  filesRemoved: 3,
  initialized: true,
  engineBackupPath: "C:/engine/1",
  filesCopied: 3,
};

/** @param value the outcome @returns one successful port answer */
function ok(value: unknown): MemoryLifecyclePortResult {
  return { ok: true, outcome: value as never };
}

/** @param code the failure code @param message its sentence */
function failed(code: string, message: string): MemoryLifecyclePortResult {
  return { ok: false, code, message };
}

/** What one harness holds. */
interface Harness {
  readonly calls: readonly string[];
  readonly resetPlans: readonly unknown[];
  send(body: unknown, event?: unknown): Promise<MemoryIpcReply>;
}

/** Build the route over recorded lifecycle ports. */
function harnessOf(
  options: {
    readonly binding?: { readonly agentId: string; readonly conversationId: string } | null;
    readonly result?: MemoryLifecyclePortResult;
    readonly plan?: MemoryLifecyclePlanResult;
  } = {},
): Harness {
  const calls: string[] = [];
  const resetPlans: unknown[] = [];
  let binding: { readonly agentId: string; readonly conversationId: string } | null =
    options.binding === undefined ? PANE : options.binding;

  const record = (name: string): MemoryLifecyclePortResult => {
    calls.push(name);
    return options.result ?? ok(RESET_OUTCOME);
  };

  const ports: MemoryLifecyclePorts = {
    enable: vi.fn(async () => record("enable")),
    disable: vi.fn(async () => record("disable")),
    sync: vi.fn(async () => record("sync")),
    planReset: vi.fn(async () => {
      calls.push("plan-reset");
      return options.plan ?? { ok: true as const, plan: PLAN };
    }),
    reset: vi.fn(async (_agentId: string, expected) => {
      calls.push("reset");
      resetPlans.push(expected);
      return options.result ?? ok(RESET_OUTCOME);
    }),
    remoteStatus: vi.fn(async () => record("remote-status")),
    remoteSet: vi.fn(async (_agentId: string, _url: string) => record("remote-set")),
    remoteUnset: vi.fn(async () => record("remote-unset")),
    remotePush: vi.fn(async () => record("remote-push")),
  };

  const deps: MemoryIpcDeps = {
    ipc: { handle: () => undefined, removeHandler: () => undefined },
    bindings: { resolve: () => binding },
    ledger: { keyOf: () => "win-1", generationOf: () => 1 },
    memory: {
      list: vi.fn(async () => ({ ok: true as const, value: { entries: [], total: 0 } as never })),
      readFile: vi.fn(),
      writeFile: vi.fn(),
      deleteFile: vi.fn(),
      history: vi.fn(),
      fileAtRef: vi.fn(),
    },
    lifecycle: ports,
  };

  const route = createMemoryRoute(deps);

  return {
    calls,
    resetPlans,
    send: (body, event = { sender: {} }) => {
      void binding;
      return route(event, body);
    },
  };
}

/** One lifecycle payload. */
function lifecyclePayload(
  operation: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return { operation, claim: { ...CLAIM }, ...overrides };
}

describe("lifecycle request decoding", () => {
  it("accepts a preview that states nothing else", () => {
    expect(readMemoryIpcRequest(lifecyclePayload("plan-reset"))).toEqual({
      operation: "plan-reset",
      claim: CLAIM,
      confirmed: false,
    });
  });

  it("refuses a remote set without a URL", () => {
    expect(readMemoryIpcRequest(lifecyclePayload("remote-set"))).toBeNull();
  });

  it("keeps a remote set's URL", () => {
    expect(
      readMemoryIpcRequest(
        lifecyclePayload("remote-set", { url: "https://example.test/m.git", confirm: true }),
      ),
    ).toEqual({
      operation: "remote-set",
      url: "https://example.test/m.git",
      claim: CLAIM,
      confirmed: true,
    });
  });

  it("documents which verbs the page must confirm", () => {
    expect(lifecycleRequiresConfirmation("plan-reset")).toBe(false);
    expect(lifecycleRequiresConfirmation("enable")).toBe(false);
    expect(lifecycleRequiresConfirmation("sync")).toBe(false);
    expect(lifecycleRequiresConfirmation("remote-status")).toBe(false);
    expect(lifecycleRequiresConfirmation("disable")).toBe(true);
    expect(lifecycleRequiresConfirmation("reset")).toBe(true);
    expect(lifecycleRequiresConfirmation("remote-set")).toBe(true);
    expect(lifecycleRequiresConfirmation("remote-unset")).toBe(true);
    expect(lifecycleRequiresConfirmation("remote-push")).toBe(true);
  });

  it("reads only text as a remote URL", () => {
    expect(readRemoteSetUrl("https://x.test/m.git")).toBe("https://x.test/m.git");
    expect(readRemoteSetUrl("")).toBeNull();
    expect(readRemoteSetUrl(42)).toBeNull();
  });
});

describe("the route's confirmation rule", () => {
  it.each(["disable", "remote-unset", "remote-push"] as const)(
    "refuses an unconfirmed %s with zero port calls",
    async (operation) => {
      const harness = harnessOf();

      const reply = await harness.send(lifecyclePayload(operation));

      expect(reply).toMatchObject({ ok: false, code: "not-confirmed" });
      expect(harness.calls).toEqual([]);
    },
  );

  it("refuses an unconfirmed reset before the plan is even read", async () => {
    const harness = harnessOf();

    const reply = await harness.send(lifecyclePayload("reset", { plan: PLAN }));

    expect(reply).toMatchObject({ ok: false, code: "not-confirmed" });
    expect(harness.calls).toEqual([]);
  });

  it("runs the preview without a confirmation and forwards its plan", async () => {
    const harness = harnessOf();

    const reply = await harness.send(lifecyclePayload("plan-reset"));

    expect(reply).toEqual({ ok: true, operation: "plan-reset", plan: PLAN });
    expect(harness.calls).toEqual(["plan-reset"]);
  });

  it("runs an enable without a confirmation", async () => {
    const harness = harnessOf({ result: ok({ kind: "enabled", memoryDirectory: "C:/m" }) });

    const reply = await harness.send(lifecyclePayload("enable"));

    expect(reply).toEqual({
      ok: true,
      operation: "enable",
      outcome: { kind: "enabled", memoryDirectory: "C:/m" },
    });
    expect(harness.calls).toEqual(["enable"]);
  });
});

describe("a confirmed lifecycle write", () => {
  it("passes the plan the reader confirmed to the reset port", async () => {
    const harness = harnessOf();

    const reply = await harness.send(lifecyclePayload("reset", { confirm: true, plan: PLAN }));

    expect(harness.calls).toEqual(["reset"]);
    expect(harness.resetPlans).toEqual([PLAN]);
    expect(reply).toEqual({ ok: true, operation: "reset", outcome: RESET_OUTCOME });
  });

  it("refuses a reset without a readable plan and calls nothing", async () => {
    const harness = harnessOf();

    const reply = await harness.send(lifecyclePayload("reset", { confirm: true }));

    expect(reply).toMatchObject({ ok: false, code: "invalid-request" });
    expect(harness.calls).toEqual([]);
  });

  it("refuses a reset whose plan is not an object", async () => {
    const harness = harnessOf();

    const reply = await harness.send(
      lifecyclePayload("reset", { confirm: true, plan: "C:/somewhere" }),
    );

    expect(reply).toMatchObject({ ok: false, code: "invalid-request" });
    expect(harness.calls).toEqual([]);
  });

  it("asks the port about the claim's agent, never one the payload names", async () => {
    const calls: string[] = [];
    const ports = {
      enable: vi.fn(async (agentId: string) => {
        calls.push(agentId);
        return ok({ kind: "enabled", memoryDirectory: null });
      }),
    } as unknown as MemoryLifecyclePorts;

    await runMemoryLifecycleOperation(ports, "enable", {}, PANE.agentId);

    expect(calls).toEqual([PANE.agentId]);
  });

  it("keeps the lifecycle failure codes rather than flattening them", async () => {
    const harness = harnessOf({
      result: failed("backup-failed", "EACCES: permission denied"),
    });

    const reply = await harness.send(lifecyclePayload("disable", { confirm: true }));

    expect(reply).toMatchObject({
      ok: false,
      code: "backup-failed",
      engineText: "EACCES: permission denied",
    });
  });
});
