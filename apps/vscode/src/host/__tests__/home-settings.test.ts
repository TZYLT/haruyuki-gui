/**
 * Adopting a terminal runtime's home in the editor shell.
 *
 * The tests cover the three legs that can each go wrong on their own:
 *
 *   the setting      a machine-scoped path is read and written in one place;
 *   the spawn spec   the chosen home is what the child will see as
 *                    `HARUYUKI_HOME`, while the shell's own roots stay put;
 *   the start path   nothing is written before a child reaches `ready`, and a
 *                    refused candidate or a failed write restores the home the
 *                    user already had.
 *
 * The filesystem is real here on purpose. `inspectEngineHome` is the shared
 * observer, so a fake would test the fake's idea of a marker instead of the
 * engine's. Every directory is created under the runner's temp root and removed
 * afterwards, and the isolated `TEMP`/`TMP` the gate passes keeps the two shells'
 * probes apart.
 */

import { readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";
import type { HomeDiscovery } from "@haruyuki/core/engine";

import type { CoreStatusSnapshot } from "../../core/ipc.js";
import type { CoreHost, CoreHostInit } from "../core-host.js";
import { TESTED_ENGINE_VERSION } from "../../shared/version.js";
import { createController, type ControllerOptions } from "../controller.js";
import type { HomeSettingsPort } from "../home-settings.js";
import { createVSCodeHomeSettings, HOME_SETTING_KEY } from "../home-settings.js";
import { createVSCodeHostPort, defaultEngineHome } from "../host-port.js";
import type { PanelHost, PanelLink, PanelLinkFactory } from "../panel.js";
import type { StatusBar } from "../status.js";

/** Directories this file created, removed after each case. */
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

/** @returns a fresh temporary directory this file owns */
function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "haruyuki-vscode-home-"));

  roots.push(root);

  return root;
}

/**
 * Create an engine home the shared observer recognises.
 *
 * `settings.json` is the identity marker the engine writes on initialisation;
 * the directory is writable because the observer also asks whether this process
 * could write there.
 *
 * @param claimed whether the engine's lock directory is already present
 * @returns the absolute home
 */
function makeHome(claimed = false): string {
  const home = makeRoot();

  writeFileSync(join(home, "settings.json"), "{}\n", "utf8");

  if (claimed) mkdirSync(join(home, ".haruyuki-engine-home-lock"), { recursive: true });

  return home;
}

/**
 * Write an engine package the resolver accepts.
 *
 * @param parent the directory to create it under
 * @returns the absolute package directory
 */
function makeEngine(parent: string): string {
  const dir = join(parent, "engine");

  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "haruyuki.js"), "// entry\n", "utf8");
  mkdirSync(join(dir, "node_modules"), { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "haruyuki", version: TESTED_ENGINE_VERSION }),
    "utf8",
  );

  return dir;
}

/** The calls a case made, so an order assertion can see the start before the write. */
const logLines: string[] = [];
const panel = { opens: 0, closes: 0, closedPages: [] as string[] };
/** Every message the controller posted into the one panel a case opened. */
const posted: unknown[] = [];
/** The document's two directions from the last panel this case opened. */
let pageLink: PanelLink | null = null;
/** The settings document's directions, when a case opens that page. */
let settingsLink: PanelLink | null = null;

/** One start the fake child was asked to make. */
type Started = { readonly home: string; readonly init: CoreHostInit };

/**
 * A core pipe whose starts succeed unless a named home is set to fail.
 *
 * The real pipe forks a process and waits for `ready`; this one records the
 * `init` and settles at once, which is the same success the assembly acts on.
 */
function fakeCore(): {
  readonly starts: Started[];
  stops: number;
  invokes: number;
  failHome: string | null;
  holdStart: Promise<void> | null;
  beforeStart: ((home: string) => void) | null;
  emitStatus(snapshot: CoreStatusSnapshot): void;
  host(): CoreHost;
} {
  const statusListeners = new Set<(snapshot: CoreStatusSnapshot) => void>();

  const fake = {
    starts: [] as Started[],
    stops: 0,
    invokes: 0,
    failHome: null as string | null,
    holdStart: null as Promise<void> | null,
    beforeStart: null as ((home: string) => void) | null,
    emitStatus(snapshot: CoreStatusSnapshot): void {
      for (const listener of [...statusListeners]) listener(snapshot);
    },
    host(): CoreHost {
      return {
        async start(init): Promise<void> {
          fake.starts.push({ home: init.paths.userData, init });

          // A narrow hook for the race a real engine can lose: the home was
          // usable when it was inspected and another process claimed it before
          // the child started.
          fake.beforeStart?.(init.paths.userData);

          if (fake.holdStart !== null) await fake.holdStart;

          if (fake.failHome !== null && init.paths.userData === fake.failHome) {
            throw new Error("the trial home could not be started");
          }
        },
        async invoke(call: CommandCall): Promise<CommandReply> {
          fake.invokes += 1;
          return { ok: true, completion: "answered", data: { seen: call.capability } };
        },
        async secure(): Promise<string | undefined> {
          return undefined;
        },
        async stop(): Promise<void> {
          fake.stops += 1;
        },
        announce(): boolean {
          return true;
        },
        sessionRequest(): boolean {
          return true;
        },
        onFrame(): () => void {
          return () => undefined;
        },
        onStatus(listener): () => void {
          statusListeners.add(listener);

          return () => {
            statusListeners.delete(listener);
          };
        },
        onLog(): () => void {
          return () => undefined;
        },
      };
    },
  };

  return fake;
}

let core = fakeCore();

/**
 * A panel host that builds the document's two directions once, like the real
 * host. The link posts into {@link posted}, which is how a status assertion sees
 * what the controller told the document.
 */
function panelHost(link?: PanelLinkFactory): PanelHost {
  const links = new Map<string, PanelLink>();

  return {
    open(pageId = "conversation", params = {}): void {
      panel.opens += 1;

      if (!links.has(pageId) && link !== undefined) {
        const document = link(
          { webview: { postMessage: (message: unknown) => posted.push(message) } } as never,
          pageId as never,
          null,
          params,
        );

        links.set(pageId, document);

        if (pageId === "settings") settingsLink = document;
        else pageLink = document;
      }
    },
    activeConversation(): undefined {
      return undefined;
    },
    closePage(pageId): void {
      panel.closedPages.push(pageId);
    },
    async close(): Promise<void> {
      panel.closes += 1;
    },
  };
}

/** The status bar double. `set` records the phase the assembly rendered. */
function statusDouble(): Pick<StatusBar, "set" | "apply" | "state"> {
  const sink = {
    state: "inactive" as StatusBar["state"],
    set(state: StatusBar["state"]): void {
      sink.state = state;
    },
    apply(snapshot: { phase: string }): void {
      sink.state = snapshot.phase as StatusBar["state"];
    },
  };

  return sink;
}

/** The persisted setting, with the writes a case can inspect. */
function fakeHomeStore(initial?: string): {
  readonly writes: string[];
  readonly store: HomeSettingsPort;
  readonly stored: () => string | undefined;
  holdWrite(promise: Promise<void>): void;
} {
  let stored = initial;
  let hold: Promise<void> | null = null;
  const writes: string[] = [];

  return {
    writes,
    stored: () => stored,
    holdWrite(promise): void {
      hold = promise;
    },
    store: {
      async read(): Promise<string | undefined> {
        return stored;
      },
      async write(home: string): Promise<void> {
        writes.push(home);

        if (hold !== null) await hold;

        stored = home;
      },
    },
  };
}

/**
 * The options every case starts from.
 *
 * The engine setting is a relative path, so a case that does not supply a real
 * engine takes the refusal path without touching the disk. `env` and `homeDir`
 * are a synthetic user home, so the standard candidate is deterministic and is
 * never the runner's real home.
 */
function options(overrides: Partial<ControllerOptions> = {}): ControllerOptions {
  return {
    extensionPath: "/extension",
    secrets: {
      get: async () => undefined,
      store: async () => undefined,
      delete: async () => undefined,
    },
    storageRoot: "/storage",
    ensureDirectory: () => undefined,
    toFileUri: (absPath) => ({ toString: () => `file://${absPath}` }),
    locale: "en",
    folders: [{ uri: { fsPath: "/workspace" } }],
    homeDir: "/home",
    env: { HOME: "/home", USERPROFILE: "/home" },
    settings: {
      read: async () => "relative/engine",
      write: async () => undefined,
    },
    pathEnv: "",
    log: {
      write: (line: string) => logLines.push(line),
      event: (code: string) => logLines.push(code),
      failure: (code: string) => logLines.push(code),
      show: () => undefined,
      droppedLines: 0,
    },
    status: statusDouble(),
    createPanel: (link) => panelHost(link),
    core: core.host(),
    ...overrides,
  };
}

/** Point the engine setting at a real package so a start can happen. */
function withEngine(dir: string): Partial<ControllerOptions> {
  return {
    settings: {
      read: async () => dir,
      write: async () => undefined,
    },
  };
}

/**
 * Wait for the assembly's promise chains to run out.
 *
 * @param done the condition to wait for
 */
async function until(done: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (done()) return;

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 1);
    });
  }
}

/** One configuration fake, recording every update. */
function configurationDouble(initial = ""): {
  readonly updates: { readonly value: string; readonly target: number | undefined }[];
  readonly config: {
    get<T>(section: string, defaultValue: T): T;
    update(section: string, value: string, target?: number): PromiseLike<void>;
  };
} {
  let value = initial;
  const updates: { value: string; target: number | undefined }[] = [];

  return {
    updates,
    config: {
      get<T>(_section: string, defaultValue: T): T {
        return (value === "" ? defaultValue : value) as T;
      },
      update(_section: string, next: string, target?: number): PromiseLike<void> {
        updates.push({ value: next, target });
        value = next;

        return Promise.resolve();
      },
    },
  };
}

describe("the persisted home setting", () => {
  it("is declared machine-scoped with an empty default", () => {
    const manifest = JSON.parse(
      readFileSync(fileURLToPath(new URL("../../../package.json", import.meta.url)), "utf8"),
    ) as {
      contributes: {
        configuration: {
          properties: Record<string, { default?: unknown; scope?: string }>;
        };
      };
    };

    const declared = manifest.contributes.configuration.properties[`haruyuki.${HOME_SETTING_KEY}`];

    expect(declared?.default).toBe("");
    // A home is local to one machine. A synchronized setting would point the
    // engine at a directory that does not exist on the other machine.
    expect(declared?.scope).toBe("machine");
  });

  it("trims a stored value and treats an empty one as no choice", async () => {
    const nonEmpty = configurationDouble("  /homes/terminal  \n");
    const empty = configurationDouble("   ");

    await expect(createVSCodeHomeSettings(() => nonEmpty.config).read()).resolves.toBe(
      "/homes/terminal",
    );
    await expect(createVSCodeHomeSettings(() => empty.config).read()).resolves.toBeUndefined();
  });

  it("writes the global target, and an empty value restores the default", async () => {
    const fake = configurationDouble();
    const settings = createVSCodeHomeSettings(() => fake.config);

    await settings.write("/homes/terminal");
    await settings.write("");

    expect(fake.updates).toEqual([
      { value: "/homes/terminal", target: 1 },
      { value: "", target: 1 },
    ]);
  });

  it("refuses a relative home rather than resolving it twice", async () => {
    const fake = configurationDouble();
    const settings = createVSCodeHomeSettings(() => fake.config);

    await expect(settings.write("relative/home")).rejects.toThrow(TypeError);
    expect(fake.updates).toEqual([]);
  });

  it("composes the default from the storage root", () => {
    expect(defaultEngineHome("/storage")).toBe(join("/storage", "userData"));
  });
});

describe("the spawn spec and the engine home", () => {
  it("reads the active home at spawn time and leaves the shell roots alone", async () => {
    let active = "/storage/userData";

    const port = createVSCodeHostPort({
      secrets: {
        get: async () => undefined,
        store: async () => undefined,
        delete: async () => undefined,
      },
      storageRoot: "/storage",
      ensureDirectory: () => undefined,
      toFileUri: (absPath) => ({ toString: () => absPath }),
      env: { PATH: "" },
      engineHome: () => active,
    });

    const engine = { kind: "bundled" as const, dir: "/engine", bundlePath: "/engine/haruyuki.js" };
    const first = await port.getRuntimeSpawnSpec(engine);

    active = "/homes/terminal";

    const second = await port.getRuntimeSpawnSpec(engine);

    expect(first.env["HARUYUKI_HOME"]).toBe("/storage/userData");
    expect(second.env["HARUYUKI_HOME"]).toBe("/homes/terminal");
    expect(port.paths.userData).toBe(join("/storage", "userData"));
  });
});

describe("the controller's home path", () => {
  beforeEach(() => {
    core = fakeCore();
    logLines.length = 0;
    posted.length = 0;
    panel.opens = 0;
    panel.closes = 0;
    panel.closedPages.length = 0;
    pageLink = null;
    settingsLink = null;
  });

  it("starts in the persisted home and does not write it back", async () => {
    const engine = makeEngine(makeRoot());
    const home = makeHome();
    const homes = fakeHomeStore(home);

    const controller = createController(
      options({ ...withEngine(engine), homeSettings: homes.store }),
    );

    controller.open();
    await until(() => core.starts.length === 1);

    expect(core.starts[0]?.home).toBe(home);
    expect(homes.writes).toEqual([]);
  });

  it("blocks an open page's verbs while a trial child is starting", async () => {
    const engine = makeEngine(makeRoot());
    const home = makeHome();
    const target = makeHome();
    const homes = fakeHomeStore(home);
    const controller = createController(
      options({ ...withEngine(engine), homeSettings: homes.store }),
    );

    controller.open("conversation", {
      agentId: "agent-a",
      conversationId: "conversation-a",
    });
    await until(() => pageLink !== null && core.starts.length === 1);

    controller.open("settings");

    let closedBeforeCandidate = -1;

    core.beforeStart = (startedHome) => {
      if (startedHome === target) closedBeforeCandidate = panel.closedPages.length;
    };

    let release!: () => void;

    core.holdStart = new Promise<void>((resolve) => {
      release = resolve;
    });

    const selecting = controller.selectHome(target);

    await until(() => core.starts.length === 2);
    expect(core.starts[1]?.home).toBe(target);

    // The old conversation tab is gone before the candidate child starts; the
    // settings tab is not touched.
    expect(closedBeforeCandidate).toBe(1);
    expect(panel.closedPages).toEqual(["conversation"]);

    // The trial child already serves the candidate home, while activeHome is
    // still the old one. The page opened against the old home must not send,
    // stop or touch drafts through the new engine.
    core.invokes = 0;
    pageLink?.receive({ kind: "conversation.send", text: "hello" });
    pageLink?.receive({ kind: "conversation.stop" });
    pageLink?.receive({ kind: "draft.read" });
    pageLink?.receive({ kind: "draft.write", text: "draft" });

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 20);
    });

    expect(core.invokes).toBe(0);

    release();
    await selecting;

    // After adoption the old page's ids still belong to the previous home.
    core.invokes = 0;
    pageLink?.receive({ kind: "conversation.send", text: "still old" });
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 20);
    });
    expect(core.invokes).toBe(0);
  });

  it("ignores a relative persisted home and starts in the default", async () => {
    const engine = makeEngine(makeRoot());
    const homes = fakeHomeStore("relative/home");

    const controller = createController(
      options({ ...withEngine(engine), homeSettings: homes.store }),
    );

    controller.open();
    await until(() => core.starts.length === 1);

    expect(core.starts[0]?.home).toBe(join("/storage", "userData"));
    expect(logLines).toContain("HOST_HOME_SETTING_IGNORED");
  });

  it("inspects the active home and candidates without starting or writing", async () => {
    const home = makeHome();
    const picked = makeHome();
    const homes = fakeHomeStore(home);

    const controller = createController(options({ homeSettings: homes.store }));
    const discovery: HomeDiscovery = await controller.inspectHomes(picked);

    expect(discovery.current).toEqual({ path: home, status: "ready" });
    expect(discovery.picked?.status).toBe("ready");
    expect(discovery.picked?.adoptable).toBe(true);
    expect(discovery.standard?.path).toBe(join("/home", ".haruyuki"));
    expect(core.starts).toEqual([]);
    expect(homes.writes).toEqual([]);
    expect(controller.homePath()).toBe(home);
  });

  it("keeps a running child in place while a candidate is only inspected", async () => {
    const engine = makeEngine(makeRoot());
    const first = makeHome();
    const second = makeHome();
    const homes = fakeHomeStore(first);

    const controller = createController(
      options({ ...withEngine(engine), homeSettings: homes.store }),
    );

    controller.open();
    await until(() => core.starts.length === 1);

    const discovery = await controller.inspectHomes(second);

    expect(discovery.picked?.status).toBe("ready");
    expect(core.starts).toHaveLength(1);
    expect(core.stops).toBe(0);
    expect(homes.writes).toEqual([]);
    expect(controller.homePath()).toBe(first);
  });

  it("adopts a confirmed candidate only after the child started there", async () => {
    const engine = makeEngine(makeRoot());
    const first = makeHome();
    const second = makeHome();
    const homes = fakeHomeStore(first);
    let startsWhenSaved = -1;

    const recording: HomeSettingsPort = {
      read: homes.store.read,
      async write(home: string): Promise<void> {
        // The trial child must already be in `core.starts` here; a setting
        // written before the start would be the save-first order this test
        // exists to reject.
        startsWhenSaved = core.starts.length;
        await homes.store.write(home);
      },
    };

    const controller = createController(
      options({ ...withEngine(engine), homeSettings: recording }),
    );

    controller.open();
    await until(() => core.starts.length === 1);

    const outcome = await controller.selectHome(second);

    expect(outcome).toEqual({ kind: "adopted", home: second });
    expect(core.starts.map((start) => start.home)).toEqual([first, second]);
    expect(core.starts.map((start) => start.init.settingsGeneration)).toEqual([1, 2]);
    // The write follows the successful start; it is not what enables it.
    expect(homes.writes).toEqual([second]);
    expect(startsWhenSaved).toBe(2);
    expect(controller.homePath()).toBe(second);
    expect(core.stops).toBe(1);
  });

  it("refuses an occupied candidate before stopping or writing anything", async () => {
    const engine = makeEngine(makeRoot());
    const first = makeHome();
    const occupied = makeHome(true);
    const homes = fakeHomeStore(first);

    const controller = createController(
      options({ ...withEngine(engine), homeSettings: homes.store }),
    );

    controller.open();
    await until(() => core.starts.length === 1);

    const outcome = await controller.selectHome(occupied);

    expect(outcome).toEqual({ kind: "kept", reason: "occupied", home: first });
    expect(core.starts.map((start) => start.home)).toEqual([first]);
    expect(core.stops).toBe(0);
    expect(homes.writes).toEqual([]);
  });

  it("refuses a directory that is not an engine home", async () => {
    const engine = makeEngine(makeRoot());
    const first = makeHome();
    const empty = makeRoot();
    const homes = fakeHomeStore(first);

    const controller = createController(
      options({ ...withEngine(engine), homeSettings: homes.store }),
    );

    controller.open();
    await until(() => core.starts.length === 1);

    const outcome = await controller.selectHome(empty);

    expect(outcome).toEqual({ kind: "kept", reason: "unrecognised", home: first });
    expect(core.starts).toHaveLength(1);
    expect(homes.writes).toEqual([]);
  });

  it("restores the previous home when the trial start fails", async () => {
    const engine = makeEngine(makeRoot());
    const first = makeHome();
    const second = makeHome();
    const homes = fakeHomeStore(first);
    core.failHome = second;

    const controller = createController(
      options({ ...withEngine(engine), homeSettings: homes.store }),
    );

    controller.open("conversation", { agentId: "agent-a", conversationId: "conversation-a" });
    await until(() => core.starts.length === 1);
    controller.open("settings");

    let release!: () => void;

    core.holdStart = new Promise<void>((resolve) => {
      release = resolve;
    });

    const selecting = controller.selectHome(second);

    await until(() => core.starts.length === 2);

    // A conversation opened while the trial owns the core must not become a tab
    // that survives the failed start and receives the restored child's frames.
    const opens = panel.opens;

    controller.open("conversation", { agentId: "candidate", conversationId: "default" });

    expect(panel.opens).toBe(opens);

    const overlapping = await controller.selectHome(makeHome());

    expect(overlapping).toMatchObject({ kind: "kept", reason: "busy", home: first });

    const acquired = [...posted]
      .reverse()
      .find((message) => (message as { kind?: unknown }).kind === "settings.context");

    expect(acquired).toMatchObject({ scope: null });

    // Candidate ready must not publish the previous home's pair to Settings.
    core.emitStatus({ phase: "ready", engineVersion: "0.6.0", source: "external" });
    const context = [...posted]
      .reverse()
      .find((message) => (message as { kind?: unknown }).kind === "settings.context");

    expect(context).toMatchObject({ scope: null });

    release();

    const outcome = await selecting;

    expect(outcome.kind).toBe("kept");
    expect(outcome.kind === "kept" ? outcome.reason : "").toBe("start-failed");
    expect(outcome.kind === "kept" ? outcome.detail : undefined).toContain(
      "the trial home could not be started",
    );
    expect(core.starts.map((start) => start.home)).toEqual([first, second, first]);
    // The failed trial and the rollback each forked a child, so each consumed a
    // generation; the restored child never reuses the trial's stamp.
    expect(core.starts.map((start) => start.init.settingsGeneration)).toEqual([1, 2, 3]);
    expect(homes.writes).toEqual([]);
    expect(controller.homePath()).toBe(first);
    expect(panel.closedPages).toEqual(["conversation"]);

    // Release republishes the restored home's pair; no fresh conversation is
    // needed to make Settings usable again.
    const restored = [...posted]
      .reverse()
      .find((message) => (message as { kind?: unknown }).kind === "settings.context");

    expect(restored).toMatchObject({
      scope: { agentId: "agent-a", conversationId: "conversation-a" },
    });

    // The transition is over, so the restored home opens a conversation again.
    controller.open("conversation", { agentId: "agent-a", conversationId: "default" });
    expect(panel.opens).toBe(opens + 1);
  });

  it("keeps the transition closed while persistence is pending", async () => {
    const engine = makeEngine(makeRoot());
    const first = makeHome();
    const target = makeHome();
    const homes = fakeHomeStore(first);
    const controller = createController(
      options({ ...withEngine(engine), homeSettings: homes.store }),
    );

    controller.open("conversation", { agentId: "agent-a", conversationId: "conversation-a" });
    await until(() => core.starts.length === 1);
    controller.open("settings");

    let release!: () => void;

    homes.holdWrite(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );

    const selecting = controller.selectHome(target);

    await until(() => homes.writes.includes(target));

    const opens = panel.opens;

    controller.open("conversation", { agentId: "candidate", conversationId: "default" });
    expect(panel.opens).toBe(opens);

    core.emitStatus({ phase: "ready", engineVersion: "0.6.0", source: "external" });
    const context = [...posted]
      .reverse()
      .find((message) => (message as { kind?: unknown }).kind === "settings.context");

    expect(context).toMatchObject({ scope: null });

    const invokes = core.invokes;

    settingsLink?.receive({
      kind: "settings.action",
      requestId: "held-create-1",
      action: "createAgent",
      params: { personality: "memo", modelHandle: "deepseek/flash" },
    });

    await until(() =>
      posted.some(
        (message) =>
          (message as { kind?: unknown; requestId?: unknown }).kind === "settings.action.failed" &&
          (message as { requestId?: unknown }).requestId === "held-create-1",
      ),
    );
    expect(core.invokes).toBe(invokes);

    release();

    expect(await selecting).toMatchObject({ kind: "adopted", home: target });
    expect(controller.homePath()).toBe(target);

    controller.open("conversation", { agentId: "candidate", conversationId: "default" });
    expect(panel.opens).toBe(opens + 1);
  });

  it("restores the previous home when the setting write fails", async () => {
    const engine = makeEngine(makeRoot());
    const first = makeHome();
    const second = makeHome();

    const writes: string[] = [];
    const failing: HomeSettingsPort = {
      async read(): Promise<string | undefined> {
        return first;
      },
      async write(home: string): Promise<void> {
        writes.push(home);
        throw new Error("the setting write was refused");
      },
    };

    const controller = createController(options({ ...withEngine(engine), homeSettings: failing }));

    controller.open();
    await until(() => core.starts.length === 1);

    const outcome = await controller.selectHome(second);

    expect(outcome).toEqual({ kind: "kept", reason: "save-failed", home: first });
    expect(core.starts.map((start) => start.home)).toEqual([first, second, first]);
    expect(core.starts.map((start) => start.init.settingsGeneration)).toEqual([1, 2, 3]);
    // The candidate write and the best-effort restoration of the previous home.
    expect(writes).toEqual([second, first]);
    expect(controller.homePath()).toBe(first);
  });

  it("finds the terminal runtime's standard home as an adoptable candidate", async () => {
    const engine = makeEngine(makeRoot());
    const userHome = makeRoot();
    const standard = join(userHome, ".haruyuki");

    mkdirSync(standard);
    writeFileSync(join(standard, "settings.json"), "{}\n", "utf8");

    const homes = fakeHomeStore();

    const controller = createController(
      options({
        ...withEngine(engine),
        homeSettings: homes.store,
        homeDir: userHome,
        env: { HOME: userHome, USERPROFILE: userHome },
      }),
    );

    const discovery = await controller.inspectHomes();

    expect(discovery.standard?.path).toBe(standard);
    expect(discovery.standard?.status).toBe("ready");
    expect(discovery.standard?.adoptable).toBe(true);

    controller.open();
    await until(() => core.starts.length === 1);

    const outcome = await controller.selectHome(standard);

    expect(outcome).toEqual({ kind: "adopted", home: standard });
    expect(homes.writes).toEqual([standard]);
  });

  it("keeps the setting and the active home when a confirmation is cancelled", async () => {
    const first = makeHome();
    const homes = fakeHomeStore(first);

    const controller = createController(options({ homeSettings: homes.store }));

    const outcome = await controller.selectHome("");

    expect(outcome).toEqual({ kind: "kept", reason: "cancelled", home: first });
    expect(core.starts).toEqual([]);
    expect(homes.writes).toEqual([]);
  });

  it("reports a confirmed home as not configured when no store is wired", async () => {
    const candidate = makeHome();

    const controller = createController(options());

    const outcome = await controller.selectHome(candidate);

    expect(outcome).toEqual({
      kind: "kept",
      reason: "not-configured",
      home: join("/storage", "userData"),
    });
    expect(core.starts).toEqual([]);
  });

  it("names the trial home when a claim appears between inspection and start", async () => {
    const engine = makeEngine(makeRoot());
    const first = makeHome();
    const second = makeHome();
    const homes = fakeHomeStore(first);

    const controller = createController(
      options({ ...withEngine(engine), homeSettings: homes.store }),
    );

    controller.open();
    await until(() => core.starts.length === 1);

    // The candidate passed the read-only inspection; the claim arrives only as
    // the trial child is being started.
    core.beforeStart = (home: string): void => {
      if (home !== second) return;

      mkdirSync(join(second, ".haruyuki-engine-home-lock"), { recursive: true });
      core.emitStatus({
        phase: "failed",
        failure: { kind: "start-failed", detail: "the engine home is already in use" },
      });
    };
    core.failHome = second;

    const outcome = await controller.selectHome(second);

    expect(outcome.kind).toBe("kept");

    const statuses = posted.filter(
      (
        message,
      ): message is {
        readonly kind: string;
        readonly failure?: { readonly homeInUse?: { readonly homeDir: string } };
      } => typeof message === "object" && message !== null && "kind" in message,
    );

    expect(statuses.some((status) => status.failure?.homeInUse?.homeDir === second)).toBe(true);
  });

  it("names the active home, not the default, when its claim refused the start", async () => {
    const engine = makeEngine(makeRoot());
    const first = makeHome();
    const second = makeHome();
    const homes = fakeHomeStore(first);

    const controller = createController(
      options({ ...withEngine(engine), homeSettings: homes.store }),
    );

    controller.open();
    await until(() => core.starts.length === 1);

    await controller.selectHome(second);

    mkdirSync(join(second, ".haruyuki-engine-home-lock"), { recursive: true });
    core.emitStatus({
      phase: "failed",
      failure: { kind: "start-failed", detail: "the engine home is already in use" },
    });

    // The claim is a file, so the status that names its holder is posted once that
    // read settles.
    await until(() => JSON.stringify(posted).includes('"homeInUse"'));

    const last = posted.at(-1) as {
      readonly failure?: { readonly homeInUse?: { readonly homeDir: string } };
    };

    expect(last.failure?.homeInUse).toEqual({ homeDir: second });
    expect(controller.homePath()).toBe(second);
  });
});
