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
