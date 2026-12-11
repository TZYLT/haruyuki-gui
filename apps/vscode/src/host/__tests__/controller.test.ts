/**
 * The composition root: what it assembles, and in which order.
 *
 * Nothing here launches an editor. Every collaborator the assembly needs is
 * injected -- the panel, the core pipe, the engine resolver's inputs and the
 * secret storage -- so the whole file runs against recording doubles and asserts
 * on the sequence of calls rather than on a rendered panel.
 *
 * Why the assertions are about ORDER and COUNTS
 *
 *   The bug this file exists to prevent is invisible in the end state. The core
 *   subscribes to its engine and emits its first frame batch while it starts, so a
 *   forwarder installed after `start` loses that batch and the panel then reports
 *   itself connected while rendering nothing. "One panel, one child, one
 *   subscription" are all still true in that broken build. So the first case
 *   records the calls and asserts the forwarder was subscribed before the fork,
 *   and the lazy cases count `start` calls rather than inspecting processes.
 *
 * The engine is never really searched
 *
 *   `resolveEngine` walks the setting, then `PATH`, then a hand-picked directory,
 *   and every rung stats the filesystem. Each case therefore hands the assembly a
 *   setting the resolver refuses and an empty `PATH`, which is the same code path
 *   a machine with no engine takes -- the refusal case is a real one, not a stub.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import type { CoreFrame, CoreStatusSnapshot } from "../../core/ipc.js";
import type { CoreHost } from "../core-host.js";
import { createController, type ControllerOptions } from "../controller.js";
import type { PanelHost, PanelLink, PanelLinkFactory } from "../panel.js";
import { TESTED_ENGINE_VERSION } from "../../shared/version.js";

/** One recorded call, in the order the assembly made them. */
type Recorded = { readonly member: string; readonly args: readonly unknown[] };

/** The calls every case reads, in one place so a type cannot drift. */
const calls: Recorded[] = [];

/**
 * A core pipe that records what was asked of it.
 *
 * The three subscriptions answer an unsubscribe function, because the assembly
 * installs two of them and unwinds both on close; the frame and status emitters
 * are what let a case drive the panel through the pipe without a child process.
 */
const core = {
  startCalls: 0,
  started: [] as unknown[],
  stopCalls: 0,
  announcements: [] as { appVersion: string; bridgeVersion: string }[],
  sessionRequests: [] as string[],
  scopes: [] as (string | null)[][],
  frameListeners: new Set<(frame: CoreFrame) => void>(),
  statusListeners: new Set<(status: CoreStatusSnapshot) => void>(),
  logListeners: new Set<(entry: { kind: "log"; line: string }) => void>(),
  statusUnsubscribes: 0,

  reset(): void {
    calls.length = 0;
    core.startCalls = 0;
    core.started.length = 0;
    core.stopCalls = 0;
    core.announcements.length = 0;
    core.scopes.length = 0;
    core.frameListeners.clear();
    core.statusListeners.clear();
    core.logListeners.clear();
    core.statusUnsubscribes = 0;
  },

  emitFrame(frame: CoreFrame): void {
    for (const listener of [...core.frameListeners]) listener(frame);
  },

  emitStatus(snapshot: CoreStatusSnapshot): void {
    for (const listener of [...core.statusListeners]) listener(snapshot);
  },

  double(): CoreHost {
    return {
      async start(init): Promise<void> {
        core.startCalls += 1;
        core.started.push(init);
        calls.push({ member: "core.start", args: [init] });
      },
      async invoke(call: CommandCall): Promise<CommandReply> {
        calls.push({ member: "core.invoke", args: [call] });

        return { ok: true, completion: "answered", data: { seen: call.capability } };
      },
      async secure(): Promise<string | undefined> {
        return undefined;
      },
      async stop(): Promise<void> {
        core.stopCalls += 1;
        calls.push({ member: "core.stop", args: [] });
      },
      announce(appVersion: string, bridgeVersion: string): boolean {
        core.announcements.push({ appVersion, bridgeVersion });

        return true;
      },
      bindScope(agentId: string | null, conversationId: string | null): boolean {
        core.scopes.push([agentId, conversationId]);
        return true;
      },
      sessionRequest(payload: string): boolean {
        core.sessionRequests.push(payload);

        return true;
      },
      onFrame(listener): () => void {
        core.frameListeners.add(listener);
        calls.push({ member: "core.onFrame", args: [] });

        return () => {
          core.frameListeners.delete(listener);
        };
      },
      onStatus(listener): () => void {
        core.statusListeners.add(listener);
        calls.push({ member: "core.onStatus", args: [] });

        return () => {
          core.statusUnsubscribes += 1;
          core.statusListeners.delete(listener);
        };
      },
      onLog(listener): () => void {
        core.logListeners.add(listener);
        calls.push({ member: "core.onLog", args: [] });

        return () => {
          core.logListeners.delete(listener);
        };
      },
    };
  },
};

/** One created panel, and the counters a case reads. */
const panel = {
  openCalls: 0,
  closeCalls: 0,
  /** Every message the assembly posted, in order. */
  posted: [] as unknown[],
  /** The same messages, per document, so a case can tell two documents apart. */
  postedByDocument: new Map<string, unknown[]>(),
  /** The two directions per document, because a page may be open twice. */
  linksByDocument: new Map<string, PanelLink>(),
  /** The last page asked for, for the cases that only ever open one. */
  page: "conversation" as string,
  /** The params of the last open, so a case can read what a caller asked for. */
  params: {} as Readonly<Record<string, unknown>>,

  /** The two directions of the page this case is about, if it opened one. */
  get link(): PanelLink | null {
    return panel.linksByDocument.get(documentSlot(panel.page, panel.params)) ?? null;
  },

  reset(): void {
    panel.openCalls = 0;
    panel.closeCalls = 0;
    panel.posted.length = 0;
    panel.postedByDocument.clear();
    panel.linksByDocument.clear();
    panel.page = "conversation";
    panel.params = {};
  },

  double(link?: PanelLinkFactory): PanelHost {
    // The host the entry would have built, faithful to the real one in the two
    // ways that matter here: it builds the two directions immediately after the
    // document is filled and before anything can be posted, which is what makes
    // the forwarder exist before the child is started; and it names the document
    // it is building by page AND instance, which is what lets one page be open
    // twice.
    if (link !== undefined) links.push(link);

    return {
      open(pageId = "conversation", params: Readonly<Record<string, unknown>> = {}): void {
        panel.page = pageId;
        panel.params = params;

        const slot = documentSlot(pageId, params);

        if (!panel.linksByDocument.has(slot) && link !== undefined) {
          panel.linksByDocument.set(
            slot,
            link(
              { webview: webviewFor(slot) } as never,
              pageId as never,
              instanceKeyFor(pageId, params),
              params,
            ),
          );
        }

        panel.openCalls += 1;
        calls.push({ member: "panel.open", args: [pageId, params] });
      },
      async close(): Promise<void> {
        panel.closeCalls += 1;
        calls.push({ member: "panel.close", args: [] });
      },
    };
  },
};

/**
 * The identity of one open document, in the double's vocabulary.
 *
 * A page that may exist twice is told apart by the params it was opened with;
 * every other page is one document. The real rule lives in `../panel.ts` and is
 * tested there -- this only has to produce two different names for two different
 * documents and the same name twice for one.
 *
 * @param pageId the page
 * @param params what the caller opened with
 * @returns the slot the double files that document under
 */
function documentSlot(pageId: string, params: Readonly<Record<string, unknown>>): string {
  return `${pageId}\u0000${instanceKeyFor(pageId, params) ?? ""}`;
}

/**
 * The instance key the conversation page would resolve for a set of params.
 *
 * @param pageId the page being opened
 * @param params what the caller opened with
 * @returns the key, or `null` for a page that exists once
 */
function instanceKeyFor(pageId: string, params: Readonly<Record<string, unknown>>): string | null {
  if (pageId !== "conversation") return null;

  const conversationId = params["conversationId"];
  const base =
    params["followsWindow"] === true || typeof conversationId !== "string" || conversationId === ""
      ? "\u0000window"
      : conversationId;
  const splitOf =
    params["split"] === true && typeof params["splitOf"] === "string" && params["splitOf"] !== ""
      ? params["splitOf"]
      : null;

  return splitOf === null ? base : `${base}#split-${splitOf}`;
}

/**
 * A `WebviewPanel` whose posts are filed under one document.
 *
 * Per document rather than one shared sink, because "both tabs were told" and
 * "the last tab was told twice" look identical through a single array -- and
 * because a page can now be open twice, so the page id alone is not enough to
 * tell two documents apart.
 *
 * @param slot the document this panel shows
 * @returns the panel the link posts into
 */
function webviewFor(slot: string): { postMessage(message: unknown): void } {
  return {
    postMessage(message: unknown): void {
      panel.posted.push(message);

      const bucket = panel.postedByDocument.get(slot) ?? [];

      bucket.push(message);
      panel.postedByDocument.set(slot, bucket);
    },
  };
}

/** The link factories the assembly handed to the panel host, in order. */
const links: PanelLinkFactory[] = [];

/** A `WebviewPanel` as far as the link's own `postMessage` needs. */
const webview = webviewFor("conversation\u0000");

/** The log lines the assembly wrote, so a case can assert a refusal was logged. */
const lines: string[] = [];

/**
 * The status bar double.
 *
 * It records the state it rendered rather than only the calls it received,
 * because the assembly reads `state` back to get the one spelling of a phase it
 * puts on the wire -- a double that answered a constant would make that read
 * look correct while the real bar is doing the work.
 *
 * @param rendered where the rendered states are collected, if a case reads them
 * @returns the sink and its current state
 */
function statusDouble(rendered?: string[]): {
  state: "inactive" | "starting" | "connected" | "disconnected" | "failed";
  set(state: never, details?: never): void;
  apply(snapshot: { phase: string }): void;
} {
  const sink = {
    state: "inactive" as "inactive" | "starting" | "connected" | "disconnected" | "failed",
    set(next: string): void {
      sink.state = next as never;
      rendered?.push(next);
      calls.push({ member: "status.set", args: [next] });
    },
    apply(snapshot: { phase: string }): void {
      sink.state = snapshot.phase as never;
      rendered?.push(snapshot.phase);
      calls.push({ member: "status.apply", args: [snapshot] });
    },
  };

  return sink as never;
}

/**
 * The options every case starts from.
 *
 * `settings.read` answers a value the resolver refuses and `pathEnv` is empty, so
 * the search reaches its refusal through the real code path without touching the
 * filesystem. Cases that need a start override `settings` and `folders`.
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
    // The roots are made by the shell in production; a test has no filesystem.
    ensureDirectory: () => undefined,
    toFileUri: (absPath) => ({ toString: () => `file://${absPath}` }),
    locale: "zh-cn",
    // A workspace folder, so a case that does reach `start` has a directory to
    // run in; the refusal cases never get that far.
    folders: [{ uri: { fsPath: "/workspace" } }],
    homeDir: "/home",
    settings: {
      // A relative path: the resolver refuses it as "not an absolute path" and
      // moves on, which is the refusal every rung failing produces.
      read: async () => "not-an-absolute-path",
      write: async () => undefined,
    },
    pathEnv: "",
    log: {
      write: (line: string) => lines.push(line),
      event: (code: string) => lines.push(code),
      failure: (code: string) => lines.push(code),
      show: () => undefined,
      droppedLines: 0,
    },
    status: statusDouble(),
    createPanel: (link) => panel.double(link),
    core: core.double(),
    ...overrides,
  };
}

/**
 * Run one start against a fake engine directory.
 *
 * @param dir the engine package root the resolver should accept
 * @returns the options, already pointed at it
 */
function withEngine(dir: string): Partial<ControllerOptions> {
  return {
    settings: {
      read: async () => dir,
      write: async () => undefined,
    },
  };
}

/** Temp roots one case created, removed afterwards. */
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

/**
 * Write an engine package the resolver accepts.
 *
 * The entries are the three the check reads, and the version is the tested one so
 * the package resolves rather than asking -- a start has to actually happen for
 * the order assertion to see a fork.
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

/**
 * @returns a fresh temp root this suite owns
 */
function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "haruyuki-controller-"));

  roots.push(root);

  return root;
}

/** Yield macrotasks until the assembly's own promise chain settles. */
async function until(done: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (done()) return;

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 1);
    });
  }
}

/** The recorded calls, narrowed to the members a case cares about. */
function members(): string[] {
  return calls.map((call) => call.member);
}

describe("controller: the assembly", () => {
  beforeEach(() => {
    calls.length = 0;
    links.length = 0;
    lines.length = 0;
    core.reset();
    panel.reset();
  });

  it("subscribes the frame forwarder before the child is started", async () => {
    const engine = makeEngine(makeRoot());

    const controller = createController(options(withEngine(engine)));

    controller.open();

    await until(() => core.startCalls === 1);

    const order = members().filter(
      (member) => member === "core.onFrame" || member === "core.start",
    );

    // The one assertion this whole package exists for. The core subscribes to its
    // engine and emits its first frame batch while it starts, so a forwarder
    // installed after the fork loses that batch -- and the broken build still
    // ends up with one panel, one child and one subscription, which is why the
    // order of these two calls is the only thing that can tell them apart.
    expect(order).toEqual(["core.onFrame", "core.start"]);
  });

  it("installs the document's inbound subscription through the panel host", () => {
    const controller = createController(options());

    controller.open();

    // The link is handed to the panel host, and the host builds the two
    // directions when it creates the document -- before anything can be posted,
    // which is what makes the forwarder exist before the child is started.
    expect(links).toHaveLength(1);
    expect(panel.openCalls).toBe(1);
    expect(panel.link).not.toBeNull();
  });

  it("carries a panel message to the command path rather than dropping it", async () => {
    const controller = createController(options());

    controller.open();

    const handle = panel.link;

    expect(handle).not.toBeNull();

    // Not a command: the path answers `ignored` and the action dispatch runs.
    handle?.receive({ kind: "action", action: "openSettings" });

    // A command the pipe answers, so the round trip is exercised end to end.
    handle?.receive({
      kind: "command.invoke",
      callId: "panel-1",
      call: { capability: "session.list", body: {} },
    });

    await until(() =>
      panel.posted.some((message) => (message as { kind: string }).kind === "command.reply"),
    );

    // The reply reached the document through the outbox, which is the direction
    // a missing subscription would have silently lost.
    expect(
      panel.posted.some((message) => (message as { kind: string }).kind === "command.reply"),
    ).toBe(true);
  });

  it("creates one panel and reveals it on every later open", async () => {
    const engine = makeEngine(makeRoot());

    const controller = createController(options(withEngine(engine)));

    controller.open();
    controller.open();
    controller.open();

    await until(() => core.startCalls === 1);

    // The host is built once and its own `open` is the idempotent step: one
    // creation, then reveals. A second creation would be a second document.
    expect(links).toHaveLength(1);
    expect(panel.openCalls).toBe(3);
    expect(core.startCalls).toBe(1);
  });

  it("starts nothing on construction, once on the first open, and once only", async () => {
    const engine = makeEngine(makeRoot());

    const controller = createController(options(withEngine(engine)));

    // Nothing was started by building the assembly, which is what makes the
    // activation cost a closure rather than a forked process and an engine.
    expect(core.startCalls).toBe(0);
    expect(panel.openCalls).toBe(0);

    controller.open();

    await until(() => core.startCalls === 1);

    expect(core.startCalls).toBe(1);

    controller.open();

    await until(() => panel.openCalls === 2);

    // A second open only reveals the panel that is already there: a second child
    // would be a second engine over the same user data.
    expect(panel.openCalls).toBe(2);
    expect(core.startCalls).toBe(1);
    expect(core.started).toHaveLength(1);
    expect((core.started[0] as { settingsGeneration?: number }).settingsGeneration).toBe(1);
  });

  it("issues a new generation for a retry, never the previous stamp", async () => {
    const engine = makeEngine(makeRoot());
    const controller = createController(options(withEngine(engine)));

    controller.open();
    await until(() => core.started.length === 1);

    core.emitStatus({
      phase: "failed",
      failure: { kind: "start-failed", detail: "spawn failed" },
    });

    await controller.listConversations(null, true);
    await until(() => core.started.length === 2);

    expect((core.started[0] as { settingsGeneration?: number }).settingsGeneration).toBe(1);
    expect((core.started[1] as { settingsGeneration?: number }).settingsGeneration).toBe(2);
  });

  it("opens the panel even when there is no engine to offer", async () => {
    // The real no-engine case: nothing configured and nothing on `PATH`. The
    // search refuses, and the assembly must still show the refusal.
    const controller = createController(
      options({
        settings: { read: async () => undefined, write: async () => undefined },
      }),
    );

    controller.open();

    await until(() =>
      panel.posted.some((message) => (message as { kind: string }).kind === "status"),
    );

    expect(panel.openCalls).toBe(1);
    expect(core.startCalls).toBe(0);

    // The panel is told the shell is not connected. That is the whole of what
    // its message family can carry: one field, the phase.
    const status = panel.posted.find(
      (message) => (message as { kind: string }).kind === "status",
    ) as { kind: string; phase: string } | undefined;

    expect(status?.phase).toBe("failed");

    // The sentence explaining why is not lost, it is just on the other surface:
    // the log carries the readable half, and the status bar tooltip the details.
    expect(lines).toContain("HOST_START_REFUSED");
    expect(lines.some((line) => line.includes("no engine to start"))).toBe(true);
  });

  it("reports a configured but unusable directory as its own kind", async () => {
    // A relative setting is not a directory the child could run in. It is a
    // different answer from "nothing configured", and from "the engine did not
    // come up": the repair list is the point, and the page can only show one if
    // the kind says which question it is answering.
    const kind = vi.fn();

    const controller = createController(
      options({
        settings: { read: async () => "relative/engine", write: async () => undefined },
        log: {
          write: (line: string) => lines.push(line),
          event: (code: string, fields?: Record<string, unknown>) => {
            if (code === "HOST_START_REFUSED") kind(fields?.["kind"]);
          },
          failure: (code: string) => lines.push(code),
          show: () => undefined,
          droppedLines: 0,
        },
      }),
    );

    controller.open();

    await until(() => kind.mock.calls.length > 0);

    expect(kind).toHaveBeenCalledWith("invalid-dir");
  });
});

describe("controller: the child's phases", () => {
  beforeEach(() => {
    calls.length = 0;
    links.length = 0;
    lines.length = 0;
    core.reset();
    panel.reset();
  });

  it("maps a status snapshot onto the status bar and onto the panel", async () => {
    const rendered: string[] = [];

    const controller = createController(options({ status: statusDouble(rendered) as never }));

    controller.open();

    await until(() =>
      panel.posted.some((message) => (message as { kind: string }).kind === "status"),
    );

    panel.posted.length = 0;

    for (const listener of [...core.statusListeners]) {
      listener({ phase: "ready", engineVersion: "0.6.0", source: "external" });
    }

    // Both sinks learned the same fact: the status bar rendered the phase, and
    // the panel was told the word the bar rendered rather than a second spelling.
    expect(rendered).toContain("ready");

    const status = panel.posted.find(
      (message) => (message as { kind: string }).kind === "status",
    ) as { kind: string; phase: string } | undefined;

    expect(status?.kind).toBe("status");
    expect(status?.phase).toBe("ready");
  });

  it("re-sends the verified scope after a child restart", async () => {
    const controller = createController(options());

    // A row the reader explicitly opened is the pair settings hands off from,
    // not the feed's primary pair (which is unknown in this fake).
    controller.open("conversation", {
      agentId: "agent-a",
      conversationId: "conversation-a",
    });
    await until(() => core.scopes.length >= 1);

    expect(core.scopes.at(-1)).toEqual(["agent-a", "conversation-a"]);

    controller.open("settings");
    await until(() => core.scopes.length >= 2);

    core.emitStatus({ phase: "ready", engineVersion: "0.6.0", source: "external" });
    core.emitStatus({ phase: "stopped" });
    core.emitStatus({ phase: "ready", engineVersion: "0.6.0", source: "external" });

    await until(() => core.scopes.length >= 5);

    // A new child starts with no confirmed pair. The host repeats the selected
    // verdict rather than letting the old child's scope authorize a write.
    expect(core.scopes.slice(-2)).toEqual([
      ["agent-a", "conversation-a"],
      ["agent-a", "conversation-a"],
    ]);
  });

  it("keeps both open pages reachable when a second one opens", async () => {
    const controller = createController(options());
    const conversation = documentSlot("conversation", {});
    const tree = documentSlot("tree", {});

    controller.open("conversation");
    await until(() =>
      (panel.postedByDocument.get(conversation) ?? []).some(
        (message) => (message as { kind: string }).kind === "status",
      ),
    );

    controller.open("tree");

    // Two live links, built separately: the whole point of the per-page key.
    expect(panel.linksByDocument.size).toBe(2);

    // Snapshot each document's history, then make one change. Reading only what
    // arrived after it is what separates "both tabs were told" from "the last
    // tab was told twice" -- a bucket alone cannot.
    const seen = new Map<string, number>();

    for (const [slot, bucket] of panel.postedByDocument) seen.set(slot, bucket.length);

    for (const listener of [...core.statusListeners]) {
      listener({ phase: "ready", engineVersion: "0.6.0", source: "external" });
    }

    for (const [slot, label] of [
      [conversation, "conversation"],
      [tree, "tree"],
    ] as const) {
      const fresh = (panel.postedByDocument.get(slot) ?? []).slice(seen.get(slot) ?? 0);
      const status = fresh.find((message) => (message as { kind: string }).kind === "status") as
        { kind: string; phase: string } | undefined;

      // Without a poster per page, the page whose link was replaced hears the
      // phase it saw at mount and never this one.
      expect(status?.phase, `page ${label} missed the change`).toBe("ready");
    }
  });

  it("can be opened twice for one page without a second tab", () => {
    const controller = createController(options());

    controller.open("conversation");
    controller.open("conversation");

    // Idempotent per instance: the tab that page's default view already has is
    // revealed, and no second document is built behind it.
    expect(panel.linksByDocument.size).toBe(1);
    expect(panel.openCalls).toBe(2);
  });

  it("keeps the first document alive when a second instance of its page opens", async () => {
    const controller = createController(options());
    const first = documentSlot("conversation", {});
    const second = documentSlot("conversation", {
      conversationId: "conv-a",
      split: true,
      splitOf: "right",
    });

    controller.open("conversation");

    await until(() =>
      (panel.postedByDocument.get(first) ?? []).some(
        (message) => (message as { kind: string }).kind === "status",
      ),
    );

    controller.open("conversation", { conversationId: "conv-a", split: true, splitOf: "right" });

    // Two documents of ONE page: the bug this case exists for made the second
    // open dispose the first one's link, and the first tab then stayed on screen
    // with no forwarders and no posters.
    expect(panel.linksByDocument.size).toBe(2);
    expect(panel.linksByDocument.get(first)).not.toBe(panel.linksByDocument.get(second));

    const seen = new Map<string, number>();

    for (const [slot, bucket] of panel.postedByDocument) seen.set(slot, bucket.length);

    for (const listener of [...core.statusListeners]) {
      listener({ phase: "ready", engineVersion: "0.6.0", source: "external" });
    }

    for (const [slot, label] of [
      [first, "the first view"],
      [second, "the second view"],
    ] as const) {
      const fresh = (panel.postedByDocument.get(slot) ?? []).slice(seen.get(slot) ?? 0);
      const status = fresh.find((message) => (message as { kind: string }).kind === "status") as
        { kind: string; phase: string } | undefined;

      // Both views of the conversation describe the same conversation, so both
      // must hear its phase. A page-keyed poster leaves the first view deaf.
      expect(status?.phase, `${label} missed the change`).toBe("ready");
    }
  });

  it("passes the params a caller named through to the panel host", () => {
    const controller = createController(options());
    const params = { conversationId: "conv-a", split: true, splitOf: "right" };

    controller.open("conversation", params);

    // The params are the whole of what names a second view: the entry hands them
    // over untouched because the instance rule lives in the panel host, and a
    // copy of it here would be a second answer to "which document".
    expect(panel.params).toBe(params);
  });

  it("opens the ordinary composer for a chosen agent without creating another", async () => {
    const engine = makeEngine(makeRoot());
    const settingsOptions = options(withEngine(engine));
    const controller = createController(settingsOptions);

    controller.open("settings");

    await vi.waitFor(() => {
      expect(core.startCalls).toBe(1);
    });
    core.emitStatus({ phase: "ready", engineVersion: "0.6.0", source: "external" });
    settingsOptions.status.set("connected" as never);

    const settings = panel.link;

    expect(settings).not.toBeNull();

    settings?.receive({
      kind: "settings.action",
      requestId: "list-1",
      action: "readAgents",
      params: {},
    });

    await vi.waitFor(() => {
      expect(
        core.sessionRequests.some(
          (payload) => (JSON.parse(payload) as { requestId?: string }).requestId === "list-1",
        ),
      ).toBe(true);
    });

    core.emitFrame({
      payload: JSON.stringify({
        t: "session.result",
        body: {
          kind: "settings.action.result",
          requestId: "list-1",
          value: { ok: true, value: [{ id: "agent-ready", name: null }] },
        },
      }),
    } as CoreFrame);

    settings?.receive({
      kind: "settings.action",
      requestId: "compose-1",
      action: "openComposer",
      params: { agentId: "agent-ready" },
    });

    expect(panel.page).toBe("conversation");
    expect(panel.params).toEqual({ agentId: "agent-ready", conversationId: "default" });
    // The live hand-off path: the announcement must publish the chosen pair.
    panel.link?.receive({ kind: "ready", appVersion: "0.1.0", bridgeVersion: "1" });
    expect(panel.posted).toContainEqual({
      kind: "conversation.identity",
      agentId: "agent-ready",
      conversationId: "default",
    });

    // The hand-off must reuse the listed agent, not create a second one.
    expect(core.sessionRequests.some((payload) => payload.includes("create_agent"))).toBe(false);
  });

  it("writes the child's log lines to the shell log", () => {
    const controller = createController(options());

    controller.open();

    for (const listener of [...core.logListeners]) {
      listener({ kind: "log", line: "the engine said something" });
    }

    expect(lines.some((line) => line.includes("the engine said something"))).toBe(true);
  });

  it("unsubscribes what it installed when it is closed", async () => {
    const controller = createController(options());

    controller.open();

    const statusBefore = core.statusListeners.size;

    expect(statusBefore).toBeGreaterThan(0);

    await controller.close();

    expect(core.statusListeners.size).toBe(0);
    expect(panel.closeCalls).toBe(1);
  });

  it("keeps the panel's preferences under the storage root and flushes them on close", async () => {
    const root = makeRoot();
    const controller = createController(options({ storageRoot: root }));

    // Built on the root the entry passed -- `globalStorageUri.fsPath` -- and in
    // its own file, because this shell keeps no layout document for a display
    // choice to be saved into.
    await controller.prefs.ready;

    expect(controller.prefs.path).toBe(join(root, "layout", "prefs-vscode.json"));

    controller.prefs.set("ui.density", "compact");

    // The write is debounced, so `close` is the boundary that makes the choice
    // durable: the file has to be there when close resolves, not after a window
    // nobody is waiting for.
    await controller.close();

    const raw = JSON.parse(readFileSync(controller.prefs.path, "utf8")) as {
      version: number;
      values: Record<string, unknown>;
    };

    expect(raw.version).toBe(1);
    expect(raw.values["ui.density"]).toBe("compact");
  });

  it("names a home another process holds on the status it posts", async () => {
    // The child can only report `start-failed`; the cause is the claim it refused
    // on. A panel that received the generic kind would say "the engine did not
    // start" for a directory another live Haruyuki owns, which is an answer that
    // sends the user to retry something that cannot work.
    const root = makeRoot();

    const controller = createController(
      options({ ...withEngine(makeEngine(root)), storageRoot: root }),
    );

    controller.open();

    await until(() => core.startCalls === 1);

    const home = join(root, "userData");

    mkdirSync(join(home, ".haruyuki-engine-home-lock"), { recursive: true });

    core.emitStatus({
      phase: "failed",
      failure: { kind: "start-failed", detail: "the engine home is already in use" },
    });

    // The claim is a file: the post that names its holder waits for that read.
    await until(() => JSON.stringify(panel.posted).includes('"homeInUse"'));
    const posted = panel.posted.filter(
      (message) => (message as { kind: string }).kind === "status",
    ) as { failure?: { kind: string; homeInUse?: { homeDir: string } } }[];

    expect(posted.at(-1)?.failure?.kind).toBe("start-failed");
    expect(posted.at(-1)?.failure?.homeInUse).toEqual({ homeDir: home });
  });

  it("leaves a start failure alone when no claim holds the home", async () => {
    const root = makeRoot();

    const controller = createController(
      options({ ...withEngine(makeEngine(root)), storageRoot: root }),
    );

    controller.open();

    await until(() => core.startCalls === 1);

    core.emitStatus({
      phase: "failed",
      failure: { kind: "start-failed", detail: "spawn failed" },
    });

    const posted = panel.posted.filter(
      (message) => (message as { kind: string }).kind === "status",
    ) as { failure?: { kind: string; homeInUse?: unknown } }[];

    expect(posted.at(-1)?.failure?.kind).toBe("start-failed");
    expect(posted.at(-1)?.failure?.homeInUse).toBeUndefined();
  });
});
