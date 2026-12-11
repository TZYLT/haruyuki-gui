/**
 * The child's reports mapped onto the shell's facts.
 *
 * The listeners are tested through recording ports: one status snapshot in, and
 * the assertions read which sinks were told, what the status bar applied and
 * what the panels were posted. The status bar's own rendering and the clear
 * verdict are other modules with their own tests, so this file pins only the
 * wiring -- including the one rule that a failure keeps every fact the child
 * sent it.
 */

import { describe, expect, it } from "vitest";

import type { CoreStatusSnapshot } from "../../core/ipc.js";
import { createCoreReportListeners, type CoreReportDeps } from "../controller-core-status.js";
import type { StatusMessage } from "../panel-messages.js";
import type { ShellLog } from "../log.js";
import type { StatusState } from "../status.js";

/** One line the log received. */
type LogLine = { readonly code: string; readonly fields?: Record<string, unknown> };

/** One listener pair and everything it told. */
interface Harness {
  readonly listeners: ReturnType<typeof createCoreReportListeners>;
  readonly calls: string[];
  readonly posted: StatusMessage[];
  readonly logLines: LogLine[];
  readonly written: string[];
}

/** Build the listeners over recording sinks. */
function harness(overrides: Partial<CoreReportDeps> = {}): Harness {
  const calls: string[] = [];
  const posted: StatusMessage[] = [];
  const logLines: LogLine[] = [];
  const written: string[] = [];
  let snapshot: CoreStatusSnapshot | undefined;

  const log: ShellLog = {
    write: (line) => {
      written.push(line);
      calls.push("write");
    },
    event: (code, fields) => {
      logLines.push(fields === undefined ? { code } : { code, fields });
    },
    failure: (code) => calls.push(code),
    show: () => undefined,
    droppedLines: 0,
  };

  const deps: CoreReportDeps = {
    log,
    status: {
      apply: () => calls.push("apply"),
      state: "connected" as StatusState,
    },
    servedHome: () => "/engine/home",
    rememberSnapshot: (value) => {
      snapshot = value;
      calls.push("remember");
    },
    lastSnapshot: () => snapshot,
    markStopped: () => calls.push("mark-stopped"),
    resetChats: () => calls.push("reset-chats"),
    abandonPendingCommands: () => calls.push("abandon-pending"),
    notifySettings: () => calls.push("notify-settings"),
    postStatus: (message) => posted.push(message),
    // The window had a live child in every existing case; the taken-over case
    // overrides this to pin what the probe is told.
    serving: () => true,
    ...overrides,
  };

  return { listeners: createCoreReportListeners(deps), calls, posted, logLines, written };
}

describe("the status listener", () => {
  it("renders a ready edge without treating it as an ending", () => {
    const { listeners, calls, posted, logLines } = harness();

    listeners.onStatus({ phase: "ready", engineVersion: "9.9.9", source: "external" });

    expect(calls).toEqual(["remember", "notify-settings", "apply"]);
    expect(logLines).toContainEqual({
      code: "CORE_STATUS",
      fields: { phase: "ready" },
    });
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ kind: "status", phase: "connected" });
    expect(posted[0]?.clear).toBeDefined();
    expect(posted[0]?.failure).toBeUndefined();
  });

  it("treats a failure as both an ending and a fact the panel renders", () => {
    const { listeners, calls, posted, logLines } = harness();
    const failure = { kind: "crash" as const, detail: "the engine stopped mid-turn" };

    listeners.onStatus({ phase: "failed", failure });

    expect(calls).toEqual([
      "remember",
      "mark-stopped",
      "reset-chats",
      "abandon-pending",
      "notify-settings",
      "apply",
    ]);
    expect(logLines).toContainEqual({
      code: "CORE_STATUS",
      fields: { phase: "failed", kind: "crash" },
    });
    expect(posted[0]).toMatchObject({ failure });
    expect(posted[0]?.failure?.homeInUse).toBeUndefined();
  });

  it("treats a stop as an ending without resetting the chats twice", () => {
    const { listeners, calls } = harness();

    listeners.onStatus({ phase: "stopped" });

    expect(calls).toEqual([
      "remember",
      "mark-stopped",
      "abandon-pending",
      "notify-settings",
      "apply",
    ]);
  });
});

describe("the log listener", () => {
  it("tags the child's line so a pasted log names its source", () => {
    const { listeners, calls, written } = harness();

    listeners.onLog({ kind: "log", line: "engine ready in 10 ms" });

    expect(calls).toEqual(["write"]);
    expect(written).toEqual(["[core] engine ready in 10 ms"]);
  });
});

/** Wait for the one asynchronous step the taken-over probe adds. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("the taken-over ending", () => {
  const prompt = {
    title: "Another Haruyuki took over this directory",
    detail:
      "This window is no longer connected to the engine because another window took the directory over. Reconnect, or choose another directory.",
    fields: [],
    actions: { reconnect: "Reconnect", choose: "Choose another directory" },
    stale: false,
  };

  it("posts the disconnected state instead of the crash the child reported", async () => {
    const notified: unknown[] = [];
    const { listeners, posted, logLines } = harness({
      takenOver: async (wasServing) => {
        expect(wasServing).toBe(true);

        return prompt;
      },
      notifyTakenOver: (value) => notified.push(value),
    });

    listeners.onStatus({ phase: "failed", failure: { kind: "crash", detail: "the child exited" } });

    expect(posted).toEqual([]);

    await settle();

    expect(posted).toHaveLength(1);
    expect(posted[0]?.failure).toEqual({ kind: "engine-lost", detail: prompt.detail });
    expect(notified).toEqual([prompt]);
    expect(logLines).toContainEqual({
      code: "CORE_STATUS_TAKEN_OVER",
      fields: { home: "/engine/home", stale: false },
    });
  });

  it("keeps the child's own failure when the claim is still this window's", async () => {
    const notified: unknown[] = [];
    const failure = { kind: "crash" as const, detail: "the child exited" };
    const { listeners, posted } = harness({
      takenOver: async () => null,
      notifyTakenOver: (value) => notified.push(value),
    });

    listeners.onStatus({ phase: "failed", failure });

    await settle();

    expect(posted[0]?.failure).toEqual(failure);
    expect(notified).toEqual([]);
  });

  it("keeps the child's own failure when the claim cannot be read, and logs why", async () => {
    const { listeners, posted, calls } = harness({
      takenOver: async () => {
        throw new Error("the lock directory could not be opened");
      },
    });

    listeners.onStatus({ phase: "stopped" });

    await settle();

    expect(posted[0]?.failure).toBeUndefined();
    expect(calls).toContain("CORE_STATUS_TAKEN_OVER_FAILED");
  });

  it("tells the probe this window was not serving after a refused start", async () => {
    const seen: boolean[] = [];
    const { listeners } = harness({
      serving: () => false,
      takenOver: async (wasServing) => {
        seen.push(wasServing);

        return null;
      },
    });

    listeners.onStatus({ phase: "failed", failure: { kind: "start-failed", detail: "no engine" } });

    await settle();

    expect(seen).toEqual([false]);
  });
});
