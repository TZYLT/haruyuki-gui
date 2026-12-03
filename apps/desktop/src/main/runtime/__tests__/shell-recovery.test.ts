/**
 * Recovery through the runtime's status channel.
 *
 * A failed start is not final: the failure page's answer is a restart, so a runtime
 * that failed once and then started has to be able to say so. The failure push is
 * what makes the page appear; the ready status is what the renderer's watch reads
 * next to start the terminal and publish the conversation pair. These cases drive
 * the controller with fake deps, because the behaviour under test is which answers
 * it publishes, not how Electron launches a process.
 */

import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply, EngineSpawnSpec } from "@haruyuki/core";

import {
  RUNTIME_CHANGED_CHANNEL,
  RUNTIME_FAILED_CHANNEL,
} from "../../../shared/runtime-channels.js";
import type {
  RuntimeConversation,
  RuntimeFailure,
  RuntimeStatus,
} from "../../../shared/runtime.js";
import type { ConversationCommandInvoker } from "../conversation.js";
import type { RuntimeLayout } from "../layout.js";
import type { EngineHost } from "../../supervision/engine-host.js";
import { RuntimeController, type RuntimeShellDeps } from "../shell.js";

/**
 * What the faked picker hands back.
 *
 * `vi.hoisted` so the mock factory below can read it: a factory is lifted above
 * the imports, where a module-level constant would not exist yet.
 */
const fakes = vi.hoisted(() => ({
  /** The directory the picker reports as chosen. */
  picked: { canceled: false as boolean, filePaths: ["D:/engine-b"] as string[] },
  /** Set by a case that needs the state write to fail. */
  writeFails: false,
  /** Set by a case that needs the candidate's spec build to fail. */
  specFails: false,
  /** Set by a case that needs the spec build for one home to fail. */
  specFailHome: "",
}));

beforeEach(() => {
  fakes.writeFails = false;
  fakes.specFails = false;
  fakes.specFailHome = "";
});

// The picker and the restart's spec build are this path's only Electron and
// filesystem touchpoints; the sequence under test is what the controller
// publishes, not what a dialog or a disk does.
vi.mock("electron", () => ({
  app: { isPackaged: false, getPath: (name: string) => `D:/user-data/${name}` },
  dialog: { showOpenDialog: async () => fakes.picked },
  shell: {},
}));

vi.mock("../selection.js", () => ({
  selectBundle: async () => ({
    kind: "selected",
    location: {
      source: "external",
      engineDir: "D:/engine-b",
      bundlePath: "D:/engine-b/haruyuki.js",
    },
  }),
}));

vi.mock("../../host-port.js", () => ({
  desktopPaths: () => ({}),
  ensurePaths: async () => undefined,
  buildSpawnSpec: async (
    _options: unknown,
    _paths: unknown,
    _exists: unknown,
    _appPath: unknown,
    home?: string,
  ) =>
    fakes.specFails || (home !== undefined && home === fakes.specFailHome)
      ? { ok: false, reason: "the watchdog is missing" }
      : { ok: true, spec: { env: home === undefined ? {} : { HARUYUKI_HOME: home } } },
}));

vi.mock("../state.js", () => ({
  readRuntimeState: async () => ({ state: { stateVersion: 1 }, recovered: false }),
  writeRuntimeState: async () => {
    if (fakes.writeFails) throw new Error("the state write was refused");
  },
}));

/** The layout the controller reads; nothing it publishes depends on these paths. */
const LAYOUT: RuntimeLayout = {
  mode: "dev",
  appRoot: "D:/app",
  resourcesRoot: "D:/app",
  engineDir: "D:/app/engine",
  bundlePath: "D:/app/engine/haruyuki.js",
  watchdogPath: "D:/app/runtime/watchdog.cjs",
  lockPath: "D:/app/runtime-lock.json",
  statePath: "D:/user-data/runtime-state.json",
  logsDir: "D:/logs",
};

/** The failure a refused start reports. */
const FAILURE: RuntimeFailure = {
  kind: "start-failed",
  detail: "The engine process exited before it was usable.",
  engineDir: "D:/app/engine",
};

/** One message the main process put on a channel. */
interface SentMessage {
  readonly channel: string;
  readonly payload: unknown;
}

/** A window that records what the controller pushes instead of delivering it. */
class FakeWindow {
  readonly sent: SentMessage[] = [];
  destroyed = false;
  readonly webContents = {
    isLoading: () => false,
    send: (channel: string, payload: unknown) => {
      this.sent.push({ channel, payload });
    },
    once: () => undefined,
  };

  isDestroyed(): boolean {
    return this.destroyed;
  }
}

/** An `answered` reply carrying one payload. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** The engine's own answers to the two questions the pair is resolved from. */
const COMMANDS: ConversationCommandInvoker = async (call: CommandCall) => {
  if (call.capability === "agent.list") return answered({ agents: [{ id: "agent-a" }] });
  if (call.capability === "conversation.list") return answered({ conversations: [] });

  return REFUSED;
};

/** What the command channel answers while it has no open connection. */
const REFUSED: CommandReply = { ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE" };

/** The window fact the shell deps carry, without importing Electron in the test. */
function asWindow(window: FakeWindow): RuntimeShellDeps["window"] {
  return window as unknown as RuntimeShellDeps["window"];
}

/** The controller stores the host; no member is read on the ready path. */
function asHost(): EngineHost {
  return {} as unknown as EngineHost;
}

/** The deps a controller needs, with the fakes this suite's cases share. */
function depsFor(window: FakeWindow): RuntimeShellDeps {
  return {
    window: asWindow(window),
    ipcMain: {} as unknown as RuntimeShellDeps["ipcMain"],
    userData: "D:/user-data",
    appVersion: "0.1.0",
    appPath: "D:/app",
    here: "D:/app/dist/main",
    logsDir: "D:/logs",
    onLog: () => undefined,
    onCrash: () => undefined,
    quitSupervisor: null,
    onHost: () => undefined,
    commands: COMMANDS,
  };
}

describe("a runtime that fails and then starts", () => {
  it("publishes the failure, then the ready status the watch reads next", async () => {
    const window = new FakeWindow();
    const controller = new RuntimeController(LAYOUT, depsFor(window));

    controller.fail(FAILURE);

    expect(window.sent).toEqual([{ channel: RUNTIME_FAILED_CHANNEL, payload: FAILURE }]);
    await expect(controller.status()).resolves.toEqual({
      phase: "failed",
      failure: FAILURE,
      appVersion: "0.1.0",
    });

    // The restart the failure page offers, landing on the controller's own ready
    // path.
    controller.ready(asHost());

    // The renderer's watch asks again after a failure; this is the answer it must
    // find, pair included, or it would start no terminal and read no history. The
    // first ready runtime also activates the home its spawn spec used, so the
    // answer names a draft scope as well; the token itself is directory-derived.
    await expect(controller.status()).resolves.toEqual({
      phase: "ready",
      appVersion: "0.1.0",
      source: "bundled",
      draftHome: expect.objectContaining({ generation: 1 }),
      conversation: { agentId: "agent-a", conversationId: "default" },
    });

    // Two pushes and no more: the failure, and the settled pair. Readiness itself
    // still travels on the status channel -- the pair is pushed because a window
    // whose watch already stopped would otherwise never learn it.
    expect(window.sent.map((message) => message.channel)).toEqual([
      RUNTIME_FAILED_CHANNEL,
      RUNTIME_CHANGED_CHANNEL,
    ]);
    expect(window.sent[1]?.payload).toMatchObject({
      phase: "ready",
      conversation: { agentId: "agent-a", conversationId: "default" },
    });
  });

  it("reports no conversation while the status is failed", async () => {
    const window = new FakeWindow();
    const controller = new RuntimeController(LAYOUT, depsFor(window));

    controller.ready(asHost());
    await controller.status();

    // A failed restart after a ready engine: the pair of the engine that is gone
    // must not ride into the failed status.
    controller.fail(FAILURE);

    await expect(controller.status()).resolves.toMatchObject({
      phase: "failed",
      appVersion: "0.1.0",
    });
  });

  it.each(["NOT_CONNECTED", "COMMAND_CHANNEL_UNAVAILABLE"] as const)(
    "asks again while the command channel is still dialling (%s)",
    async (code) => {
      const window = new FakeWindow();
      /** The first call lands before the command channel is open. */
      let dialling = true;

      const controller = new RuntimeController(LAYOUT, {
        ...depsFor(window),
        commands: async (call: CommandCall) => {
          if (dialling) {
            dialling = false;

            return { ok: false, code };
          }

          return COMMANDS(call);
        },
      });

      controller.fail(FAILURE);
      controller.ready(asHost());

      // The pair rides the ready status, so a refusal during the dial must not be
      // the answer: the next attempt is what makes the conversation page readable.
      await expect(controller.status()).resolves.toMatchObject({
        phase: "ready",
        conversation: { agentId: "agent-a", conversationId: "default" },
      });
    },
  );

  it("publishes ready without a conversation when the engine names no agent", async () => {
    const window = new FakeWindow();
    const controller = new RuntimeController(LAYOUT, {
      ...depsFor(window),
      commands: async () => answered({ agents: [] }),
    });

    controller.fail(FAILURE);
    controller.ready(asHost());

    // A settled `null` is the answer a page reports as "history unavailable"; it is
    // not the same as an absent field, and the watch publishes it either way.
    await expect(controller.status()).resolves.toMatchObject({
      phase: "ready",
      conversation: null,
    });
  });
});

/** The status payloads a controller pushed, in order. */
function pushedStatuses(window: FakeWindow): RuntimeStatus[] {
  return window.sent
    .filter((message) => message.channel === RUNTIME_CHANGED_CHANNEL)
    .map((message) => message.payload as RuntimeStatus);
}

/** The pair each pushed ready status carried, in order. */
function pushedPairs(window: FakeWindow): (RuntimeConversation | null | undefined)[] {
  return pushedStatuses(window)
    .filter((status) => status.phase === "ready")
    .map((status) => (status.phase === "ready" ? status.conversation : undefined));
}

/** A host whose restart seam answers with the given new host, as D4 does. */
function restartableHost(next: EngineHost): EngineHost {
  return {
    restartWithSpec: async () => ({ ok: true, host: next }),
  } as unknown as EngineHost;
}

/**
 * A restartable host that records every home it is asked to start.
 *
 * `refusedHome` is the one candidate whose trial fails; every other home
 * succeeds, which is what a restore after the failure needs.
 */
function switchHost(attempts: string[], refusedHome: string | null = null): EngineHost {
  const host: EngineHost = {
    restartWithSpec: async (spec: EngineSpawnSpec) => {
      const home = spec.env["HARUYUKI_HOME"] ?? "";
      attempts.push(home);

      if (home === refusedHome) {
        return {
          ok: false as const,
          reason: "start-failed" as const,
          detail: "the candidate home refused to start",
          engineHome: home,
        };
      }

      return { ok: true as const, host: switchHost(attempts, refusedHome) };
    },
  } as unknown as EngineHost;

  return host;
}

describe("a restart from a settled window", () => {
  it("pushes pair A, then starting, then pair B, without a reload", async () => {
    const window = new FakeWindow();
    /** The agent each engine lists; the pair's conversation id is always "default". */
    let agent = "agent-a";

    const controller = new RuntimeController(LAYOUT, {
      ...depsFor(window),
      commands: async (call: CommandCall) => {
        if (call.capability === "agent.list") return answered({ agents: [{ id: agent }] });
        if (call.capability === "conversation.list") return answered({ conversations: [] });

        return REFUSED;
      },
    });

    // First engine: the ready transition settles pair A and pushes it, because a
    // window that opened earlier is already listening.
    controller.ready(restartableHost(asHost()));
    await controller.status();

    expect(pushedPairs(window)).toEqual([{ agentId: "agent-a", conversationId: "default" }]);

    // The picker chooses another engine. The window's watch stopped on the ready
    // answer it already had, so these pushes are its only notice.
    agent = "agent-b";

    await expect(controller.pick()).resolves.toMatchObject({ ok: true });
    await controller.status();

    expect(pushedStatuses(window).map((status) => status.phase)).toEqual([
      "ready",
      "starting",
      "ready",
    ]);
    expect(pushedPairs(window)).toEqual([
      { agentId: "agent-a", conversationId: "default" },
      { agentId: "agent-b", conversationId: "default" },
    ]);
  });

  it("restores the previous runtime when a home candidate fails to start", async () => {
    const window = new FakeWindow();
    const candidate = path.resolve(fakes.picked.filePaths[0]!);
    const previousHome = path.join("D:/user-data", "engine-home");
    const attempts: string[] = [];

    // The restart seam stops the old engine first, exactly as `restartHost`
    // does. A failed candidate must therefore be followed by a second attempt
    // in the previous home, or the user is left with no runtime at all.
    const host = switchHost(attempts, candidate);
    const controller = new RuntimeController(LAYOUT, depsFor(window));

    controller.applyPlan({
      ok: true,
      source: "bundled",
      bundlePath: "D:/app/engine/haruyuki.js",
      watchdogPath: "D:/app/runtime/watchdog.cjs",
      state: {
        stateVersion: 1,
        lastAppVersion: "",
        lastVerifiedAt: "",
        lastResult: "missing",
      },
      treeChecked: false,
    });
    controller.ready(host);
    await controller.status();

    const result = await controller.pick({ target: "home" });

    expect(result).toMatchObject({ ok: false, failureKind: "start-failed" });
    expect(result.ok === false ? result.detail : "").toContain("candidate home refused to start");
    expect(result.ok === false ? result.detail : "").toContain("previous engine was restored");
    expect(attempts).toEqual([candidate, previousHome]);
    // A failure push would unmount the settings page that owns the refusal and
    // its Retry action, even though this trial was undone.
    expect(window.sent.filter((message) => message.channel === RUNTIME_FAILED_CHANNEL)).toEqual([]);

    await expect(controller.status()).resolves.toMatchObject({
      phase: "ready",
      conversation: { agentId: "agent-a", conversationId: "default" },
    });
  });

  it("publishes the terminal failure when the old runtime cannot be restored", async () => {
    const window = new FakeWindow();
    const candidate = path.resolve(fakes.picked.filePaths[0]!);
    const previousHome = path.join("D:/user-data", "engine-home");
    const attempts: string[] = [];

    // Every attempt fails: the trial and the restore. With no runtime left, the
    // failure page is the only honest answer.
    const host = {
      restartWithSpec: async (spec: EngineSpawnSpec) => {
        const home = spec.env["HARUYUKI_HOME"] ?? "";
        attempts.push(home);

        return {
          ok: false as const,
          reason: "start-failed" as const,
          detail: "the engine would not start",
          engineHome: home,
        };
      },
    } as unknown as EngineHost;
    const controller = new RuntimeController(LAYOUT, depsFor(window));

    controller.applyPlan({
      ok: true,
      source: "bundled",
      bundlePath: "D:/app/engine/haruyuki.js",
      watchdogPath: "D:/app/runtime/watchdog.cjs",
      state: {
        stateVersion: 1,
        lastAppVersion: "",
        lastVerifiedAt: "",
        lastResult: "missing",
      },
      treeChecked: false,
    });
    controller.ready(host);
    await controller.status();

    const result = await controller.pick({ target: "home" });

    expect(result).toMatchObject({ ok: false, failureKind: "start-failed" });
    expect(result.ok === false ? result.detail : "").toContain("could not be restored");
    expect(attempts).toEqual([candidate, previousHome]);
    expect(
      window.sent.filter((message) => message.channel === RUNTIME_FAILED_CHANNEL),
    ).toHaveLength(1);
    await expect(controller.status()).resolves.toMatchObject({ phase: "failed" });
  });

  it("keeps the previous ready status when the candidate spec cannot be built", async () => {
    const window = new FakeWindow();
    const attempts: string[] = [];
    const controller = new RuntimeController(LAYOUT, depsFor(window));

    controller.applyPlan({
      ok: true,
      source: "bundled",
      bundlePath: "D:/app/engine/haruyuki.js",
      watchdogPath: "D:/app/runtime/watchdog.cjs",
      state: {
        stateVersion: 1,
        lastAppVersion: "",
        lastVerifiedAt: "",
        lastResult: "missing",
      },
      treeChecked: false,
    });
    controller.ready(switchHost(attempts));
    await controller.status();

    fakes.specFails = true;

    const result = await controller.pick({ target: "home" });

    expect(result).toMatchObject({ ok: false, failureKind: "start-failed" });
    expect(result.ok === false ? result.detail : "").toContain("the watchdog is missing");
    // The old runtime was never stopped, so no restart was attempted and no
    // starting notice may replace its ready status.
    expect(attempts).toEqual([]);
    expect(pushedStatuses(window).filter((status) => status.phase === "starting")).toEqual([]);
    expect(window.sent.filter((message) => message.channel === RUNTIME_FAILED_CHANNEL)).toEqual([]);
    await expect(controller.status()).resolves.toMatchObject({
      phase: "ready",
      conversation: { agentId: "agent-a", conversationId: "default" },
    });
  });

  it("publishes a terminal failure when the restore spec cannot be built", async () => {
    const window = new FakeWindow();
    const candidate = path.resolve(fakes.picked.filePaths[0]!);
    const previousHome = path.join("D:/user-data", "engine-home");
    const attempts: string[] = [];
    const controller = new RuntimeController(LAYOUT, depsFor(window));

    controller.applyPlan({
      ok: true,
      source: "bundled",
      bundlePath: "D:/app/engine/haruyuki.js",
      watchdogPath: "D:/app/runtime/watchdog.cjs",
      state: {
        stateVersion: 1,
        lastAppVersion: "",
        lastVerifiedAt: "",
        lastResult: "missing",
      },
      treeChecked: false,
    });
    controller.ready(switchHost(attempts, candidate));
    await controller.status();

    // The candidate spec builds and its start fails; the restore's own spec then
    // fails. There is no runtime left, so the failure page is required.
    fakes.specFailHome = previousHome;

    const result = await controller.pick({ target: "home" });

    expect(result).toMatchObject({ ok: false, failureKind: "start-failed" });
    expect(result.ok === false ? result.detail : "").toContain("could not be restored");
    expect(attempts).toEqual([candidate]);
    expect(
      window.sent.filter((message) => message.channel === RUNTIME_FAILED_CHANNEL),
    ).toHaveLength(1);
    await expect(controller.status()).resolves.toMatchObject({ phase: "failed" });
  });

  it("restores the previous runtime when the chosen home cannot be saved", async () => {
    const window = new FakeWindow();
    const candidate = path.resolve(fakes.picked.filePaths[0]!);
    const previousHome = path.join("D:/user-data", "engine-home");
    const attempts: string[] = [];
    const controller = new RuntimeController(LAYOUT, depsFor(window));

    controller.applyPlan({
      ok: true,
      source: "bundled",
      bundlePath: "D:/app/engine/haruyuki.js",
      watchdogPath: "D:/app/runtime/watchdog.cjs",
      state: {
        stateVersion: 1,
        lastAppVersion: "",
        lastVerifiedAt: "",
        lastResult: "missing",
      },
      treeChecked: false,
    });
    controller.ready(switchHost(attempts));
    await controller.status();

    fakes.writeFails = true;

    const result = await controller.pick({ target: "home" });

    expect(result).toMatchObject({ ok: false, failureKind: "start-failed" });
    expect(result.ok === false ? result.detail : "").toContain("could not be saved");
    expect(result.ok === false ? result.detail : "").toContain("previous engine was restored");
    expect(attempts).toEqual([candidate, previousHome]);
    await expect(controller.status()).resolves.toMatchObject({ phase: "ready" });
  });
});
