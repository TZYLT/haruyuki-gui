/**
 * The home cursor: the persisted choice, the refusals, and the trial a confirmed
 * move runs.
 *
 * Every effect the sequence can have on the assembly is a recorded port here, so
 * the assertions are about what it read, stopped, started, persisted and
 * notified -- never about a real child. The discovery views are hand-built for
 * the same reason: the shared model that decides them is tested beside its own
 * module, and this file is about what the cursor does with a decision.
 */

import { describe, expect, it } from "vitest";

import type { HomeDiscovery, HomeStatus } from "@haruyuki/core/engine";

import type { HomeSettingsPort } from "../home-settings.js";
import type { ShellLog } from "../log.js";
import { createHomeSelection, type HomeSelectionRuntime } from "../controller-home-selection.js";
import type { HomeTakeoverOutcome } from "../takeover-home.js";

/** The codes one case's log received, in order. */
type Calls = string[];

/** A log that records codes and writes into the same list. */
function makeLog(calls: Calls): ShellLog {
  return {
    write: (line) => calls.push(`write:${line}`),
    event: (code) => calls.push(code),
    failure: (code) => calls.push(code),
    show: () => undefined,
    droppedLines: 0,
  };
}

/** A discovery view with one candidate under `picked`. */
function viewOf(
  current: string,
  picked?: { path: string; status?: HomeStatus; isCurrent?: boolean },
): HomeDiscovery {
  return {
    current: { path: current, status: "ready" },
    standard: null,
    picked:
      picked === undefined
        ? null
        : {
            origin: "picked",
            path: picked.path,
            status: picked.status ?? "ready",
            isCurrent: picked.isCurrent ?? false,
            adoptable: true,
          },
  };
}

/** What one case configured. */
interface Options {
  readonly store?: HomeSettingsPort;
  /** The build under test offers no persisted store at all. */
  readonly noStore?: boolean;
  readonly defaultHome?: string;
  readonly discovery?: HomeDiscovery;
  readonly inspectHomes?: (picked?: string) => Promise<HomeDiscovery>;
  readonly startOnce?: (home: string) => Promise<boolean>;
  readonly started?: boolean;
  readonly closed?: boolean;
  readonly detail?: string;
  /** The confirmed takeover, when the build under test offers one. */
  readonly takeoverRequest?: (home: string) => Promise<HomeTakeoverOutcome>;
}

/** One cursor, its recorded port calls and the start cells it shares. */
interface Harness {
  readonly home: ReturnType<typeof createHomeSelection>;
  readonly calls: Calls;
  readonly state: { coreStarted: boolean; starting: Promise<void> | null };
  /** Every value the cursor asked the store to persist. */
  readonly writes: string[];
  readonly readCalls: { count: number };
}

/** Build a cursor over recording ports. */
function harness(options: Options = {}): Harness {
  const calls: Calls = [];
  const writes: string[] = [];
  const readCalls = { count: 0 };
  const defaultHome = options.defaultHome ?? "/engine/default";

  // A build without a store answers no persisted choice at all; every other case
  // starts from a store that answers nothing, so the shell default is the state
  // under test without asserting a read it did not ask for.
  const store: HomeSettingsPort | undefined = options.noStore
    ? undefined
    : {
        read: async () => {
          readCalls.count += 1;

          return options.store?.read();
        },
        write: async (home) => {
          writes.push(home);

          await options.store?.write(home);
        },
      };

  const state = { coreStarted: options.started ?? false, starting: null as Promise<void> | null };

  const runtime: HomeSelectionRuntime = {
    started: () => state.coreStarted,
    setStarted: (value) => {
      state.coreStarted = value;
    },
    starting: () => state.starting,
    setStarting: (value) => {
      state.starting = value;
    },
  };

  const home = createHomeSelection({
    log: makeLog(calls),
    store,
    defaultHome,
    inspectHomes: async (picked) =>
      options.inspectHomes?.(picked) ??
      options.discovery ??
      viewOf(defaultHome, { path: "/engine/picked" }),
    startOnce: async (target) => {
      calls.push(`start:${target}`);

      return options.startOnce?.(target) ?? true;
    },
    stopCore: async () => {
      calls.push("stop");
    },
    isClosed: () => options.closed ?? false,
    markStartAttempted: () => {
      calls.push("start-attempted");
    },
    statusDetail: () => options.detail,
    closeConversationPage: () => {
      calls.push("close-conversation-page");
    },
    resetChats: () => {
      calls.push("reset-chats");
    },
    abandonPendingCommands: () => {
      calls.push("abandon-pending");
    },
    resetSettingsSubject: () => {
      calls.push("reset-settings-subject");
    },
    notifyWorkspace: () => {
      calls.push("notify-workspace");
    },
    notifySettings: () => {
      calls.push("notify-settings");
    },
    runtime,
    ...(options.takeoverRequest === undefined
      ? {}
      : { takeover: { request: options.takeoverRequest } }),
  });

  return { home, calls, state, writes, readCalls };
}

describe("the home cursor before a choice", () => {
  it("names the default home for every query", () => {
    const { home } = harness({ defaultHome: "/engine/default" });

    expect(home.path()).toBe("/engine/default");
    expect(home.served()).toBe("/engine/default");
    expect(home.initial()).toBe("/engine/default");
    expect(home.transitioning()).toBe(false);
    expect(home.unavailable()).toBe(false);
  });

  it("adopts the persisted absolute choice and reads it once", async () => {
    const { home, readCalls } = harness({
      store: { read: async () => "/engine/adopted", write: async () => undefined },
      defaultHome: "/engine/default",
    });

    await home.ensureLoaded();
    await home.ensureLoaded();

    expect(home.path()).toBe("/engine/adopted");
    expect(home.initial()).toBe("/engine/adopted");
    expect(readCalls.count).toBe(1);
  });

  it("ignores a relative persisted choice and keeps the default", async () => {
    const { home, calls } = harness({
      store: { read: async () => "relative/home", write: async () => undefined },
      defaultHome: "/engine/default",
    });

    await home.ensureLoaded();

    expect(home.path()).toBe("/engine/default");
    expect(calls).toContain("HOST_HOME_SETTING_IGNORED");
  });

  it("inspects read-only and refuses a relative path", async () => {
    const { home, calls } = harness({ defaultHome: "/engine/default" });

    await expect(home.inspect("/engine/default")).resolves.toMatchObject({
      current: { path: "/engine/default" },
    });
    await expect(home.inspect("relative/home")).rejects.toBeInstanceOf(TypeError);
    expect(calls.some((call) => call.startsWith("start:"))).toBe(false);
  });
});

describe("the refusals a selection can answer", () => {
  it("keeps the current home when the choice names nothing", async () => {
    const { home, calls } = harness();

    await expect(home.select("")).resolves.toEqual({
      kind: "kept",
      reason: "cancelled",
      home: "/engine/default",
    });
    await expect(home.select("relative/home")).resolves.toEqual({
      kind: "kept",
      reason: "not-offered",
      home: "/engine/default",
    });
    expect(calls).not.toContain("start-attempted");
  });

  it("reports not-configured when no store can remember the choice", async () => {
    const { home, calls } = harness({ noStore: true });

    await expect(home.select("/engine/picked")).resolves.toEqual({
      kind: "kept",
      reason: "not-configured",
      home: "/engine/default",
    });
    expect(calls).not.toContain("start-attempted");
  });

  it("keeps the current home after teardown", async () => {
    const { home, calls } = harness({ closed: true });

    await expect(home.select("/engine/picked")).resolves.toEqual({
      kind: "kept",
      reason: "closed",
      home: "/engine/default",
    });
    expect(calls).not.toContain("start-attempted");
  });

  it("reports the discovery's refusal rather than moving", async () => {
    const { home, calls } = harness({
      discovery: viewOf("/engine/default", { path: "/engine/default", isCurrent: true }),
    });

    await expect(home.select("/engine/default")).resolves.toEqual({
      kind: "kept",
      reason: "already-current",
      home: "/engine/default",
    });
    expect(calls).not.toContain("start-attempted");
  });

  it("answers busy while another confirmed selection is running", async () => {
    let release: (discovery: HomeDiscovery) => void = () => undefined;
    const pending = new Promise<HomeDiscovery>((resolve) => {
      release = resolve;
    });
    const { home } = harness({ inspectHomes: async () => pending });

    const first = home.select("/engine/picked");

    await expect(home.select("/engine/picked")).resolves.toEqual({
      kind: "kept",
      reason: "busy",
      home: "/engine/default",
    });

    release(viewOf("/engine/default", { path: "/engine/picked" }));

    await expect(first).resolves.toEqual({ kind: "adopted", home: "/engine/picked" });
  });
});

describe("the confirmed move", () => {
  it("starts the candidate, then persists the adoption", async () => {
    const { home, calls, state, writes } = harness({
      discovery: viewOf("/engine/default", { path: "/engine/picked" }),
    });

    await expect(home.select("/engine/picked")).resolves.toEqual({
      kind: "adopted",
      home: "/engine/picked",
    });

    expect(home.path()).toBe("/engine/picked");
    expect(state.coreStarted).toBe(true);
    expect(writes).toEqual(["/engine/picked"]);
    expect(calls).toEqual([
      "notify-workspace",
      "notify-settings",
      "start-attempted",
      "close-conversation-page",
      "start:/engine/picked",
      "reset-settings-subject",
      "reset-chats",
      "notify-settings",
      "notify-workspace",
    ]);
  });

  it("writes the default as empty so a moved storage root stays usable", async () => {
    const { home, writes } = harness({
      store: { read: async () => "/engine/adopted", write: async () => undefined },
      defaultHome: "/engine/default",
      discovery: viewOf("/engine/adopted", { path: "/engine/default" }),
    });

    await expect(home.select("/engine/default")).resolves.toEqual({
      kind: "adopted",
      home: "/engine/default",
    });
    expect(writes).toEqual([""]);
  });

  it("stops the old child before the trial and rolls back when it refuses", async () => {
    const { home, calls, state } = harness({
      started: true,
      detail: "the candidate home is occupied",
      discovery: viewOf("/engine/default", { path: "/engine/picked" }),
      startOnce: async (target) => target === "/engine/default",
    });

    await expect(home.select("/engine/picked")).resolves.toEqual({
      kind: "kept",
      reason: "start-failed",
      home: "/engine/default",
      detail: "the candidate home is occupied",
    });

    expect(home.path()).toBe("/engine/default");
    expect(state.coreStarted).toBe(true);
    expect(calls).toEqual([
      "notify-workspace",
      "notify-settings",
      "start-attempted",
      "stop",
      "reset-chats",
      "abandon-pending",
      "close-conversation-page",
      "start:/engine/picked",
      "start:/engine/default",
      "notify-settings",
      "notify-workspace",
    ]);
  });

  it("reports no live core when a failed rollback leaves none", async () => {
    const { home } = harness({
      started: true,
      discovery: viewOf("/engine/default", { path: "/engine/picked" }),
      startOnce: async (target) => {
        if (target === "/engine/default") throw new Error("the previous child is gone");

        return false;
      },
    });

    await home.select("/engine/picked");

    expect(home.unavailable()).toBe(true);
  });
});

describe("confirming a takeover of a held home", () => {
  it("answers an unconfigured flow instead of reaching for a process", async () => {
    const { home, calls } = harness();

    await expect(home.takeOver("/engine/default")).resolves.toEqual({
      kind: "kept",
      reason: "not-configured",
      home: "/engine/default",
    });
    expect(calls.join(",")).not.toContain("start:");
  });

  it("refuses a home this cursor is not about to serve", async () => {
    const requests: string[] = [];
    const { home } = harness({
      takeoverRequest: async (target) => {
        requests.push(target);

        return { outcome: "cancelled", home: target };
      },
    });

    await expect(home.takeOver("/engine/other")).resolves.toEqual({
      kind: "kept",
      reason: "not-current",
      home: "/engine/default",
    });
    expect(requests).toEqual([]);
  });

  it("starts the child after a confirmed takeover and reports what was stopped", async () => {
    const started: string[] = [];
    const { home, calls, state } = harness({
      takeoverRequest: async (target) => ({
        outcome: "taken-over",
        home: target,
        enginePid: 4300,
        staleRecovery: true,
        detail: "killed engine pid 4300 after its identity was proven",
      }),
      startOnce: async (target) => {
        started.push(target);

        return true;
      },
    });

    await expect(home.takeOver("/engine/default")).resolves.toEqual({
      kind: "started",
      home: "/engine/default",
      enginePid: 4300,
      staleRecovery: true,
    });
    expect(started).toEqual(["/engine/default"]);
    expect(state.coreStarted).toBe(true);
    expect(calls).toContain("start-attempted");
    expect(home.transitioning()).toBe(false);
  });

  it("keeps the home and starts nothing when the reader cancels", async () => {
    const { home, calls } = harness({
      takeoverRequest: async (target) => ({ outcome: "cancelled", home: target }),
    });

    await expect(home.takeOver("/engine/default")).resolves.toEqual({
      kind: "kept",
      reason: "cancelled",
      home: "/engine/default",
    });
    expect(calls.join(",")).not.toContain("start:");
  });

  it("reports a refused takeover without starting", async () => {
    const { home, calls } = harness({
      takeoverRequest: async (target) => ({
        outcome: "unavailable",
        code: "no-engine-pid",
        detail: "the claim records no engine process",
        home: target,
      }),
    });

    await expect(home.takeOver("/engine/default")).resolves.toEqual({
      kind: "kept",
      reason: "refused",
      home: "/engine/default",
      detail: "the claim records no engine process",
      code: "no-engine-pid",
    });
    expect(calls.join(",")).not.toContain("start:");
  });

  it("reports a start that failed after the takeover freed the home", async () => {
    const { home, state } = harness({
      detail: "the engine did not start",
      takeoverRequest: async (target) => ({
        outcome: "already-gone",
        home: target,
        enginePid: 4300,
        staleRecovery: false,
        detail: "the recorded engine is already gone",
      }),
      startOnce: async () => false,
    });

    await expect(home.takeOver("/engine/default")).resolves.toEqual({
      kind: "kept",
      reason: "start-failed",
      home: "/engine/default",
      detail: "the engine did not start",
    });
    expect(state.coreStarted).toBe(false);
  });

  it("answers a request that arrives while one is already running as busy", async () => {
    let release: (outcome: HomeTakeoverOutcome) => void = () => undefined;
    let entered: () => void = () => undefined;
    const entry = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const pending = new Promise<HomeTakeoverOutcome>((resolve) => {
      release = resolve;
    });

    const { home } = harness({
      takeoverRequest: async (target) => {
        entered();

        return pending.then((outcome) => ({ ...outcome, home: target }));
      },
    });

    const first = home.takeOver("/engine/default");

    await entry;

    await expect(home.takeOver("/engine/default")).resolves.toEqual({
      kind: "kept",
      reason: "busy",
      home: "/engine/default",
    });

    release({
      outcome: "already-gone",
      home: "/engine/default",
      enginePid: null,
      staleRecovery: false,
      detail: "gone",
    });

    await first;
  });
});
