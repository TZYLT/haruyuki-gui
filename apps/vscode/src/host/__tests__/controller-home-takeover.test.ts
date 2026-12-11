/**
 * The takeover wiring the composition root owns.
 *
 * Three seams are asserted here, each of which is invisible from the takeover
 * module's own tests: the start path reads the claim before the fork and hands
 * it to the flow, the status listener asks the flow whether a dead engine means
 * a taken-over window, and the controller exposes the confirmed takeover the
 * conflict command calls.
 *
 * The editor is never launched: the flow, the core pipe and the panel host are
 * recording doubles, and the engine directory is a temporary package so a start
 * reaches the fork without touching a real engine.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { CommandCall, CommandReply, HomeLockInspection } from "@haruyuki/core";

import type { CoreFrame, CoreStatusSnapshot } from "../../core/ipc.js";
import type { CoreHost } from "../core-host.js";
import { createController, type ControllerOptions } from "../controller.js";
import type { PanelHost } from "../panel.js";
import type { HomeTakeoverFlow, HomeTakeoverOutcome, TakenOverPrompt } from "../takeover-home.js";
import { TESTED_ENGINE_VERSION } from "../../shared/version.js";

/** Every status snapshot the assembled listeners received. */
const statusListeners = new Set<(snapshot: CoreStatusSnapshot) => void>();

/** How many forks the double saw. */
let starts = 0;

/** The order of the two steps the start path's claim read has to precede. */
const order: string[] = [];

/** Temp roots this file created, removed afterwards. */
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });

  statusListeners.clear();
  starts = 0;
  order.length = 0;
});

/** @returns a fresh temp root this suite owns */
function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "haruyuki-takeover-"));

  roots.push(root);

  return root;
}

/** Write an engine package the resolver accepts, as the tested version. */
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

/** A core pipe whose only job is to answer `start` and let a case emit a status. */
function coreDouble(): CoreHost {
  return {
    async start(): Promise<void> {
      starts += 1;
      order.push("start");
    },
    async invoke(call: CommandCall): Promise<CommandReply> {
      return { ok: true, completion: "answered", data: { seen: call.capability } };
    },
    async secure(): Promise<string | undefined> {
      return undefined;
    },
    async stop(): Promise<void> {
      return undefined;
    },
    announce(): boolean {
      return true;
    },
    bindScope(): boolean {
      return false;
    },
    sessionRequest(): boolean {
      return false;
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
}

/** The status bar double, whose state the wire reads back. */
function statusDouble(): {
  state: "inactive" | "starting" | "connected" | "disconnected" | "failed";
  set(state: never): void;
  apply(snapshot: { phase: string }): void;
} {
  const sink = {
    state: "inactive" as "inactive" | "starting" | "connected" | "disconnected" | "failed",
    set(next: string): void {
      sink.state = next as never;
    },
    apply(snapshot: { phase: string }): void {
      sink.state = snapshot.phase as never;
    },
  };

  return sink as never;
}

/** The panel host the assembly opens; these cases never read a document. */
function panelDouble(): PanelHost {
  return {
    open(): void {
      return undefined;
    },
    async close(): Promise<void> {
      return undefined;
    },
  };
}

/**
 * Build a flow over recording ports.
 *
 * @param request what a confirmed takeover answers
 * @param prompt what the lost-home probe answers
 * @returns the flow and the calls it recorded
 */
function flowDouble(
  request: (home: string) => Promise<HomeTakeoverOutcome>,
  prompt: TakenOverPrompt | null = null,
): {
  readonly flow: HomeTakeoverFlow;
  readonly requests: string[];
  readonly inspections: HomeLockInspection[];
  readonly probes: { wasServing: boolean; ownHostPid: number; home: string }[];
} {
  const requests: string[] = [];
  const inspections: HomeLockInspection[] = [];
  const probes: { wasServing: boolean; ownHostPid: number; home: string }[] = [];

  const flow: HomeTakeoverFlow = {
    async request(home) {
      requests.push(home);

      return request(home);
    },
    noteStart(inspection) {
      inspections.push(inspection);
      order.push("note");

      return inspection.present && inspection.stale ? "stale-lock-reclaimed" : "normal-start";
    },
    async describeTakenOver(input) {
      probes.push(input);

      return prompt;
    },
  };

  return { flow, requests, inspections, probes };
}

/** The options every case starts from, pointed at an engine and a folder. */
function options(overrides: Partial<ControllerOptions> = {}): ControllerOptions {
  const root = makeRoot();

  return {
    extensionPath: "/extension",
    secrets: {
      get: async () => undefined,
      store: async () => undefined,
      delete: async () => undefined,
    },
    storageRoot: makeRoot(),
    ensureDirectory: () => undefined,
    toFileUri: (absPath) => ({ toString: () => `file://${absPath}` }),
    locale: "zh-cn",
    folders: [{ uri: { fsPath: root } }],
    homeDir: root,
    settings: { read: async () => makeEngine(root), write: async () => undefined },
    pathEnv: "",
    log: {
      write: () => undefined,
      event: () => undefined,
      failure: () => undefined,
      show: () => undefined,
      droppedLines: 0,
    },
    status: statusDouble(),
    createPanel: () => panelDouble(),
    core: coreDouble(),
    ...overrides,
  };
}

/** Run macrotasks until the assembly's promise chain settles. */
async function until(done: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (done()) return;

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 1);
    });
  }
}

/** Wait for the one asynchronous step a taken-over probe adds. */
async function settle(): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

const PROMPT: TakenOverPrompt = {
  title: "Another Haruyuki took over this directory",
  detail:
    "This window is no longer connected to the engine because another window took the directory over. Reconnect, or choose another directory.",
  fields: [],
  actions: { reconnect: "Reconnect", choose: "Choose another directory" },
  stale: false,
};

describe("controller: the takeover wiring", () => {
  it("reads the claim before the fork and hands it to the flow", async () => {
    const test = flowDouble(async (home) => ({ outcome: "no-holder", home }));
    const controller = createController(options({ homeTakeover: test.flow }));

    await controller.workspace.connect();

    await until(() => starts === 1);

    expect(starts).toBe(1);
    expect(test.inspections).toHaveLength(1);
    expect(test.inspections[0]?.present).toBe(false);
    // The read before the fork is the whole point: a start that replaced a stale
    // claim can only be recognised from the claim as it was before.
    expect(order).toEqual(["note", "start"]);
  });

  it("performs the confirmed takeover through the cursor, then starts there", async () => {
    const test = flowDouble(async (home) => ({
      outcome: "taken-over",
      enginePid: 4300,
      staleRecovery: false,
      detail: "killed engine pid 4300",
      home,
    }));
    const controller = createController(options({ homeTakeover: test.flow }));
    const home = await controller.loadedHomePath();

    const result = await controller.takeOverHome(home);

    expect(result).toMatchObject({ kind: "started", home, enginePid: 4300 });
    expect(test.requests).toEqual([home]);
    await until(() => starts === 1);
    expect(starts).toBe(1);
  });

  it("refuses a takeover of a home this window is not about to serve", async () => {
    const test = flowDouble(async (home) => ({ outcome: "no-holder", home }));
    const controller = createController(options({ homeTakeover: test.flow }));

    await expect(controller.takeOverHome("/somewhere/else")).resolves.toMatchObject({
      kind: "kept",
      reason: "not-current",
    });
    expect(test.requests).toEqual([]);
  });

  it("answers not-configured when the build has no takeover flow", async () => {
    const controller = createController(options());

    await expect(controller.takeOverHome(await controller.loadedHomePath())).resolves.toMatchObject(
      {
        kind: "kept",
        reason: "not-configured",
      },
    );
  });

  it("turns a dead engine into the taken-over state and tells the reader", async () => {
    const test = flowDouble(async (home) => ({ outcome: "no-holder", home }), PROMPT);
    const notified: TakenOverPrompt[] = [];
    const controller = createController(
      options({
        homeTakeover: test.flow,
        notifyHomeTakenOver: (prompt) => notified.push(prompt),
      }),
    );

    await controller.workspace.connect();
    await until(() => starts === 1);

    for (const listener of [...statusListeners]) {
      listener({ phase: "failed", failure: { kind: "crash", detail: "the child exited" } });
    }

    await settle();

    expect(test.probes).toHaveLength(1);
    expect(test.probes[0]?.wasServing).toBe(true);
    expect(notified).toEqual([PROMPT]);
    expect(controller.workspace.connection().detail).toBe(PROMPT.detail);
  });

  it("keeps the child's own failure when no shell took the home", async () => {
    const test = flowDouble(async (home) => ({ outcome: "no-holder", home }), null);
    const controller = createController(options({ homeTakeover: test.flow }));

    await controller.workspace.connect();
    await until(() => starts === 1);

    for (const listener of [...statusListeners]) {
      listener({ phase: "failed", failure: { kind: "crash", detail: "the child exited" } });
    }

    await settle();

    expect(controller.workspace.connection().detail).toBe("the child exited");
  });
});
