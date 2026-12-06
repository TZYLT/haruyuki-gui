/**
 * The core child, forked for real: the artifact must bootstrap.
 *
 * Why this test exists
 *   The message loop in `./main.ts` only runs once somebody injects its three
 *   seams, and for a while nothing in the product did: `dist/core.mjs` exported
 *   a function, ran nothing, and exited 0. The extension host forks that file and
 *   then waits for `ready`, so the symptom was a boot timeout on a machine with a
 *   working engine, and no test anywhere was red.
 *
 *   So this test does not import the entry and call it. It bundles
 *   `src/core/entry.ts` the way the build does, forks the *file*, and grades the
 *   messages that come back. A bundle that only exports fails here the same way
 *   it fails in the editor.
 *
 * What `ready` actually means
 *   `./main.ts` emits `ready` only after `startEngine` resolved; a rejected start
 *   is a `failed` status and an exit. Both halves are asserted below, because the
 *   ordering is what makes the review honest: the first case proves a start that
 *   succeeds produces `ready`, the second proves a start that cannot succeed
 *   reports `failed` instead of hanging.
 *
 * The engine in the first case is a real child process the core spawns, prints
 * `WebSocket:` from, and handshakes with. It is a double, not a stub inside the
 * core: the spawn, the token file, the port discovery and the handshake all
 * really happen.
 */

import { fork, type ChildProcess } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import {
  entryDoubleSource,
  exitOf,
  startForkedCore,
  type Arrival,
  type EntryDoubleOptions,
  type RunningCore,
} from "./support/entry-harness.js";
import { awaitRelease, RELOAD_SELECTOR } from "./support/release-barrier.js";
import {
  preconditionsMissing,
  readLogFacts,
  reloadSyncsOnNewConnections,
} from "./support/release-boundary.js";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** `apps/vscode`, this test's package root. */
const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/** Repository root, for resolving dependencies the app itself does not declare. */
const REPO_ROOT = path.resolve(APP_ROOT, "..", "..");

/** `ws` is a dependency of `@haruyuki/core`; resolved the way the build does. */
const requireFromCore = createRequire(path.join(REPO_ROOT, "packages", "core", "package.json"));

/** Scratch tree for the bundle, the engine double and the four roots. */
let root = "";

/** The bundled entry, which is what a child loads. */
let entry = "";

/** The engine double the core will spawn in the first case. */
let engineFile = "";

/** A double that reports a device status advertising `reload` and stays alive. */
let advertisingEngine = "";

/** A double that publishes one advertisement and then leaves, after `ready`. */
let exitingEngine = "";

/** A double that answers requests for the device status and records every frame. */
let viewEngine = "";

/** Where {@link viewEngine} appends the frames it received. */
let framesLog = "";

/** A double whose sockets all close when {@link lostMarker} appears. */
let lostEngine = "";

/** A double that records frames and never has an interest to answer. */
let goneEngine = "";

/** Where {@link goneEngine} appends the frames it received. */
let goneLog = "";

/** A double that records frames and closes its sockets when a file appears. */
let mirrorEngine = "";

/** Where {@link mirrorEngine} appends the frames it received. */
let mirrorLog = "";

/** The file whose appearance closes {@link mirrorEngine}'s sockets. */
let mirrorMarker = "";

/** The file whose appearance closes every socket of {@link lostEngine}. */
let lostMarker = "";

/** The file whose appearance makes the exiting double leave. */
let exitingMarker = "";

/**
 * Roots for the reload cases, apart from the shared ones.
 *
 * A token file this environment cannot always delete (see the token's read-only
 * ACL) would make the next engine in the same directory fail its rename, so the
 * reload cases each get a tree of their own. They start one engine each, so a
 * leftover from one case can never reach the next.
 */
const reloadRoots: Record<
  "before" | "after" | "view" | "lost" | "gone" | "mirror",
  { userData: string; logs: string; cache: string; temp: string }
> = {
  before: { userData: "", logs: "", cache: "", temp: "" },
  after: { userData: "", logs: "", cache: "", temp: "" },
  view: { userData: "", logs: "", cache: "", temp: "" },
  lost: { userData: "", logs: "", cache: "", temp: "" },
  gone: { userData: "", logs: "", cache: "", temp: "" },
  mirror: { userData: "", logs: "", cache: "", temp: "" },
};

/** The four roots the host would create before forking. */
let paths = { userData: "", logs: "", cache: "", temp: "" };

/** The `ws` directory the generated double resolves beside its bundle. */
const wsDir = path.dirname(requireFromCore.resolve("ws/package.json"));

/** Children that must not outlive the suite. */
const children = new Set<ChildProcess>();

/**
 * Generate one engine double into a file.
 *
 * @param options the behaviour the double is generated with
 * @returns its source, ready to be written
 */
function engineDouble(options: EntryDoubleOptions = {}): string {
  return entryDoubleSource({ engineFile, wsDir }, options);
}

/**
 * Fork the bundled entry the way the extension host does.
 *
 * @returns the child and the waits for what it sends
 */
function startCore(): RunningCore {
  return startForkedCore({ entry, root, children });
}

beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), "haruyuki-core-entry-"));
  entry = path.join(root, "entry.mjs");
  engineFile = path.join(root, "engine-double.mjs");

  paths = {
    userData: path.join(root, "roots", "userData"),
    logs: path.join(root, "roots", "logs"),
    cache: path.join(root, "roots", "cache"),
    temp: path.join(root, "roots", "temp"),
  };

  for (const dir of [paths.userData, paths.logs, paths.cache, paths.temp]) {
    mkdirSync(dir, { recursive: true });
  }

  // `packages/core/src/engine/connection.ts` loads `ws` through
  // `createRequire(import.meta.url)`, so the package is resolved next to the
  // bundle at load time and cannot be inlined by the bundler. The shipped build
  // copies it beside `dist/core.mjs` for exactly this reason; the same copy has
  // to happen here or the fork dies on its very first import instead of starting.
  const wsDir = path.dirname(requireFromCore.resolve("ws/package.json"));

  cpSync(wsDir, path.join(root, "node_modules", "ws"), { recursive: true, dereference: true });

  const { buildSync } = requireFromCore("esbuild") as {
    buildSync: (options: Record<string, unknown>) => { outputFiles: { contents: Uint8Array }[] };
  };

  const built = buildSync({
    entryPoints: [path.join(APP_ROOT, "src", "core", "entry.ts")],
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node24",
    outfile: entry,
    // `ws` stays external, exactly as the build script keeps it.
    external: ["ws"],
    logLevel: "silent",
    // The native esbuild binary is refused write access outside the workspace on
    // this host, while this test process may write anywhere. Ask esbuild for the
    // bytes and write the artifact here instead of depending on %TEMP% being
    // writable for the bundler.
    write: false,
  });
  const bundle = built.outputFiles[0];

  if (bundle === undefined) throw new Error("esbuild produced no bundle for the core entry");

  writeFileSync(entry, bundle.contents);

  writeFileSync(engineFile, engineDouble(), "utf8");

  // The two variants the reload cases need. Both are the same double with one
  // behaviour enabled, so the handshake being graded here stays the shipped one.
  advertisingEngine = path.join(root, "engine-advertising.mjs");
  writeFileSync(advertisingEngine, engineDouble({ syncDevice: true }), "utf8");

  // Every frame this double receives, so a case can prove the child asked for
  // the device status (and with which body) rather than guessing from a value.
  framesLog = path.join(root, "engine-frames.log");

  viewEngine = path.join(root, "engine-view.mjs");
  writeFileSync(viewEngine, engineDouble({ syncDevice: true, frameLog: framesLog }), "utf8");

  lostEngine = path.join(root, "engine-lost.mjs");
  lostMarker = path.join(root, "engine-lost-marker");
  writeFileSync(
    lostEngine,
    engineDouble({
      syncDevice: true,
      frameLog: path.join(root, "engine-lost-frames.log"),
      closeOnMarker: lostMarker,
    }),
    "utf8",
  );

  goneLog = path.join(root, "engine-gone-frames.log");
  goneEngine = path.join(root, "engine-gone.mjs");
  writeFileSync(goneEngine, engineDouble({ syncDevice: true, frameLog: goneLog }), "utf8");

  mirrorLog = path.join(root, "engine-mirror-frames.log");
  mirrorMarker = path.join(root, "engine-mirror-marker");
  mirrorEngine = path.join(root, "engine-mirror.mjs");
  writeFileSync(
    mirrorEngine,
    engineDouble({ syncDevice: true, frameLog: mirrorLog, closeOnMarker: mirrorMarker }),
    "utf8",
  );

  exitingEngine = path.join(root, "engine-exiting.mjs");
  exitingMarker = path.join(root, "engine-exit-case-2");

  for (const [name, roots] of Object.entries(reloadRoots)) {
    const base = path.join(root, `reload-${name}`);

    roots.userData = path.join(base, "userData");
    roots.logs = path.join(base, "logs");
    roots.cache = path.join(base, "cache");
    roots.temp = path.join(base, "temp");

    for (const dir of Object.values(roots)) mkdirSync(dir, { recursive: true });
  }
  writeFileSync(
    exitingEngine,
    engineDouble({ syncDevice: true, exitOnMarker: exitingMarker }),
    "utf8",
  );
});

afterAll(async () => {
  for (const child of children) {
    children.delete(child);

    // A polite `shutdown` first, so the child removes its own token file and
    // stops the engine it spawned; `exitOf` kills only when that is ignored.
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.send({ kind: "shutdown" });
      } catch {
        // The pipe was already closed: the child is on its way out and the exit
        // wait below is still what decides the teardown.
      }
    }

    await exitOf(child);
  }

  if (root === "") return;

  // The tree is removed only after every child above has exited. A failure here
  // is reported rather than swallowed: a leftover directory means a handle was
  // still open, which is the defect this ordering exists to prevent.
  rmSync(root, { recursive: true, force: true });
});

/**
 * Fork the bundled entry the way the extension host does.
 *
 * @returns the child and a promise for every message it sends, in order
 */
/** @param version the engine build the host claims to expect */
function initMessage(
  version: string,
  enginePath: string = engineFile,
  roots: { userData: string; logs: string; cache: string; temp: string } = paths,
): Record<string, unknown> {
  return {
    kind: "init",
    paths: roots,
    cwd: tmpdir(),
    locale: "en",
    engine: { kind: "external", dir: path.dirname(enginePath), bundlePath: enginePath },
    expectedVersion: version,
    // The capability table travels on `init`; the child refuses one without it.
    capabilities: {
      canNotify: false,
      canPopout: false,
      canFloat: false,
      canOpenExternal: false,
      canPickFiles: false,
      canReadDroppedFiles: false,
    },
  };
}

/** The agent every reload case subscribes for. */
const AGENT = "agent-a";

/** The conversation the host vouches for in these cases. */
const CONVERSATION = "conv-a";

/**
 * One subscription, framed the way the host forwards a panel's request.
 *
 * @param instanceId the subscription id this panel owns
 * @param reqId the request id, echoed on the answer
 * @returns the `session.request` message the child consumes
 */
function subscribeRequest(
  instanceId: string,
  reqId: string,
  conversationId: string = CONVERSATION,
): Record<string, unknown> {
  return {
    kind: "session.request",
    payload: JSON.stringify({
      v: 1,
      ch: "control",
      seq: 0,
      t: "session.subscribe",
      // Both ids, because the host writes them from the binding it confirmed
      // before the request ever reaches the child. A subscription carrying only
      // an agent opens the channel but cannot scope a device-status request.
      body: {
        instanceId,
        selector: RELOAD_SELECTOR,
        params: { agentId: AGENT, conversationId },
        active: true,
      },
      reqId,
    }),
  };
}

/**
 * One unsubscribe, as the panel or its host sends it on release.
 *
 * @param instanceId the subscription being released
 * @param reqId the correlation id
 * @returns the request message
 */
function unsubscribeRequest(instanceId: string, reqId: string): Record<string, unknown> {
  return {
    kind: "session.request",
    payload: JSON.stringify({
      v: 1,
      ch: "control",
      seq: 0,
      t: "session.unsubscribe",
      body: { instanceId, selector: RELOAD_SELECTOR },
      reqId,
    }),
  };
}

/**
 * The double's log as records, in file order.
 *
 * Line order is the causal order: the double appends one line per event with a
 * synchronous write, so an entry below another happened after it. The release
 * case relies on that and never on a timestamp comparison, because two events can
 * share a millisecond while their order is still known.
 *
 * @param log the frame log the double appends to
 * @returns the records, or an empty list before the file exists
 */
function mirrorLines(log: string): Record<string, unknown>[] {
  try {
    return readFileSync(log, "utf8")
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  } catch {
    return [];
  }
}

/**
 * The number of device-status requests a double has recorded so far.
 *
 * @param log the frame log the double appends to
 * @returns the count, or zero before the file exists
 */
function syncCount(log: string): number {
  try {
    return readFileSync(log, "utf8")
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((frame) => frame["type"] === "sync").length;
  } catch {
    return 0;
  }
}

/**
 * The `session.view` body one frame message carries.
 *
 * @param frame the message the child sent
 * @returns the body, or `null` when the message is not a session view
 */
function viewOf(frame: Record<string, unknown>): Record<string, unknown> | null {
  const payload = frame["payload"];

  if (typeof payload !== "string") return null;

  try {
    const parsed = JSON.parse(payload) as { t?: unknown; body?: unknown };

    if (parsed.t !== "session.view") return null;

    return typeof parsed.body === "object" && parsed.body !== null
      ? (parsed.body as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * The advertisement view for this agent carrying one value.
 *
 * @param frame the message the child sent
 * @param value the three-word answer the view must carry
 * @returns the view body, or `null` when the frame is something else
 */
function advertOf(frame: Record<string, unknown>, value: string): Record<string, unknown> | null {
  const view = viewOf(frame);

  if (view === null) return null;
  if (view["selector"] !== RELOAD_SELECTOR) return null;

  const params = view["params"];

  if (typeof params !== "object" || params === null) return null;
  if ((params as Record<string, unknown>)["agentId"] !== AGENT) return null;
  if (view["value"] !== value) return null;

  return view;
}

describe("the core child entry", () => {
  it("answers ready after a real engine handshake", async () => {
    const core = startCore();

    core.child.send(initMessage("0.6.0"));

    // `ready` is the whole point: the extension host waits for exactly this
    // message and times out when the bundle only exports the loop.
    const ready = await core.next("ready");

    expect(ready.kind).toBe("ready");

    // The status stream is what a reader watches while booting, so it must have
    // announced the start and the completion before the `ready` above.
    const phases = core.arrivals
      .filter((arrival) => arrival.kind === "status")
      .map((arrival) => arrival.at);

    expect(phases.length).toBeGreaterThanOrEqual(2);
    expect(ready.at).toBeGreaterThanOrEqual(phases[0] ?? 0);

    core.child.send({ kind: "shutdown" });
    await core.exited;
  });

  it("reports a failed start instead of hanging when the engine is missing", async () => {
    const core = startCore();

    core.child.send({
      ...initMessage("0.6.0"),
      paths: {
        userData: paths.userData,
        logs: paths.logs,
        cache: paths.cache,
        temp: paths.temp,
      },
      engine: {
        kind: "external",
        dir: path.join(root, "no-such-engine"),
        bundlePath: path.join(root, "no-such-engine", "haruyuki.js"),
      },
    });

    // A missing bundle is a spawn failure, so the child reports it and leaves.
    // It must not sit on the pipe waiting for the host's boot budget to expire.
    const { code } = await core.exited;

    expect(code).not.toBe(0);
    expect(core.arrivals.map((arrival) => arrival.kind)).toContain("status");
    expect(core.arrivals.map((arrival) => arrival.kind)).not.toContain("ready");
  });

  it("would have failed against a bundle that only exports the loop", async () => {
    // The negative control, and the reason the first case can be trusted: the
    // same fork against `./main.ts` itself produces no `ready` and no status,
    // which is precisely the shipped bug this test is here to keep from
    // returning. Without this case a passing suite would prove nothing about
    // the entry, because an exports-only bundle also exits 0 and looks calm.
    const onlyExports = path.join(root, "exports-only.mjs");

    const { buildSync } = requireFromCore("esbuild") as {
      buildSync: (options: Record<string, unknown>) => { outputFiles: { contents: Uint8Array }[] };
    };

    const built = buildSync({
      entryPoints: [path.join(APP_ROOT, "src", "core", "main.ts")],
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node24",
      outfile: onlyExports,
      logLevel: "silent",
      // Written below with `writeFileSync`: the esbuild binary cannot create
      // files under this host's default %TEMP% (see the beforeAll bundle).
      write: false,
    });
    const bundle = built.outputFiles[0];

    if (bundle === undefined) throw new Error("esbuild produced no exports-only bundle");

    writeFileSync(onlyExports, bundle.contents);

    const child = fork(onlyExports, { stdio: ["ignore", "pipe", "pipe", "ipc"], cwd: root });

    children.add(child);

    const arrivals: string[] = [];
    child.on("message", (message: { kind?: string }) => {
      arrivals.push(String(message?.kind));
    });

    const { code } = await new Promise<{ code: number | null }>((resolve) => {
      child.once("exit", (exitCode) => {
        resolve({ code: exitCode });
      });

      child.send(initMessage("0.6.0"));
    });

    expect(code).toBe(0);
    expect(arrivals).toHaveLength(0);
  });

  it("answers a subscription made before the engine existed and pushes the advertisement without a command", async () => {
    const core = startCore();

    // The order a real panel produces: the webview loads and subscribes, and the
    // host sends `init` (which starts the engine) afterwards. The child has to
    // remember that interest and open the agent's channel once the engine exists.
    core.child.send(subscribeRequest("reload-before-init", "r-1"));

    // The subscription is answered before the engine exists on a route that has
    // no outlet yet, so that answer is deliberately dropped; what matters is that
    // the interest survives and the subscription is re-answered by the
    // advertisement's publication once the engine is up.
    core.child.send(initMessage("0.6.0", advertisingEngine, reloadRoots.before));

    await core.next("ready", 30_000);

    // No `command.invoke` is sent by this case, so this value cannot be a reply
    // to a reload: it arrives because the subscription opened the agent channel
    // the engine advertises on.
    const fresh = await core.nextFrame((frame) => advertOf(frame, "supported") !== null);

    expect(advertOf(fresh, "supported")).not.toBeNull();
    // The frame answers *that* subscription, the one made before `init`: this is
    // the proof that the pre-engine interest was remembered, not a second ask.
    expect(viewOf(fresh)?.["instanceId"]).toBe("reload-before-init");

    core.child.send({ kind: "shutdown" });
    await core.exited;
  });

  it("withdraws the advertisement and starts a new generation when the engine ends after ready", async () => {
    const core = startCore();

    core.child.send(initMessage("0.6.0", exitingEngine, reloadRoots.after));

    await core.next("ready", 30_000);

    core.child.send(subscribeRequest("reload-watch", "r-2"));

    const fresh = await core.nextFrame((frame) => advertOf(frame, "supported") !== null);
    const baseEpoch = viewOf(fresh)?.["epoch"];

    expect(typeof baseEpoch).toBe("number");

    // Only now does the engine leave: the advertisement above had to arrive
    // first, so the loss is the one under test rather than a failed start.
    writeFileSync(exitingMarker, "", "utf8");

    // The core child stays up and the outlet is not disposed, so the
    // invalidation has to reach the live subscription. One socket ending
    // withdraws that agent's answer, and the generation boundary re-answers it
    // carrying the new epoch.
    const withdrawn = await core.nextFrame((frame) => {
      const view = advertOf(frame, "unknown");

      return view !== null && view["epoch"] === (baseEpoch as number) + 1;
    }, 30_000);

    expect(advertOf(withdrawn, "unknown")?.["epoch"]).toBe((baseEpoch as number) + 1);

    // A read made after the boundary is answered from the current state: the
    // withdrawn value is not resurrected, and a late frame of the old generation
    // has nothing to be applied to.
    core.child.send(subscribeRequest("reload-refresh", "r-3"));

    const refreshed = await core.nextFrame((frame) => {
      const view = viewOf(frame);

      return view !== null && view["instanceId"] === "reload-refresh";
    }, 30_000);

    expect(viewOf(refreshed)?.["value"]).toBe("unknown");

    core.child.send({ kind: "shutdown" });
    await core.exited;
  });

  it("asks the engine for the verified binding's device status once, and a second view opens on the answer", async () => {
    const core = startCore();

    // The first view of the conversation: it subscribes before the engine
    // exists, which is what a panel that loaded first looks like.
    core.child.send(subscribeRequest("reload-view-a", "r-5"));
    core.child.send(initMessage("0.6.0", viewEngine, reloadRoots.view));

    await core.next("ready", 30_000);

    // The value arrives because the child asked the engine for the device status
    // of the binding its host vouched for and the engine pushed the answer --
    // never because the reply to that question was read as an advertisement.
    const first = await core.nextFrame((frame) => advertOf(frame, "supported") !== null);

    expect(viewOf(first)?.["instanceId"]).toBe("reload-view-a");

    // The second view of the same conversation opens later and sends nothing but
    // its subscription: no reload, no command, no body. It still opens on
    // `supported`, which means the advertisement is state rather than a reply.
    core.child.send(subscribeRequest("reload-view-b", "r-6"));

    const second = await core.nextFrame((frame) => {
      const view = viewOf(frame);

      return view !== null && view["instanceId"] === "reload-view-b";
    }, 30_000);

    expect(advertOf(second, "supported")).not.toBeNull();

    // What the engine actually saw: one request for this binding's device
    // status, with the flags that keep it a read. Anything else here -- a second
    // request per view, a recovery flag, an approval sweep -- would be a cost the
    // panel never asked for.
    const received = readFileSync(framesLog, "utf8")
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line) as Record<string, unknown>);

    const syncs = received.filter((frame) => frame["type"] === "sync");

    expect(syncs).toHaveLength(1);
    // The command body is flattened into the request, which is this client's
    // wire for a scoped request: the flags are top-level fields, not a nested
    // object, and asserting them here is what proves the request is a read.
    expect(syncs[0]).toMatchObject({
      force_device_status: true,
      recover_approvals: false,
      resume_interrupted_turn: false,
    });
    expect(syncs[0]?.["runtime"]).toMatchObject({
      agent_id: AGENT,
      conversation_id: CONVERSATION,
    });

    core.child.send({ kind: "shutdown" });
    await core.exited;
  });

  it("withdraws and asks again when the agent's socket is lost, without a click", async () => {
    const core = startCore();

    core.child.send(initMessage("0.6.0", lostEngine, reloadRoots.lost));

    await core.next("ready", 30_000);

    core.child.send(subscribeRequest("reload-lost", "r-7"));

    const first = await core.nextFrame((frame) => advertOf(frame, "supported") !== null);
    const epoch = viewOf(first)?.["epoch"];

    expect(typeof epoch).toBe("number");

    // The socket ends: one connection is not the whole engine, so the value is
    // withdrawn in the same generation. Only frames after this point can be the
    // loss and the recovery -- the one already received would otherwise satisfy
    // the recovery check on its own.
    const from = core.sent.length;

    writeFileSync(lostMarker, "", "utf8");

    // What the panel has to end up with is the advertisement back on `supported`,
    // on the same generation and for the same subscription: the loss was reported
    // to the child, it asked the next connection, and a reader that never clicked
    // sees the value again.
    //
    // The intermediate `unknown` is deliberately not a precondition. The store
    // withdraws and re-reports inside one turn, so it may publish only the final
    // value and skip the withdrawn one entirely; a case that waited for it would
    // be asserting an artefact of scheduling rather than a promise the code makes.
    // The withdrawal is still checked when it *is* published, which is the most
    // that can be said without depending on the coalescing.
    const recovered = await core.nextFrameAfter(
      from,
      (frame) => {
        const view = advertOf(frame, "supported");

        return view !== null && view["epoch"] === epoch && view["instanceId"] === "reload-lost";
      },
      30_000,
    );

    expect(advertOf(recovered, "supported")?.["value"]).toBe("supported");

    const withdrawn = core.sent
      .slice(from)
      .map((message) => advertOf(message, "unknown"))
      .filter((body): body is Record<string, unknown> => body !== null)
      .filter((body) => body["epoch"] === epoch);

    for (const body of withdrawn) {
      expect(body["value"]).toBe("unknown");
      expect(body["instanceId"]).toBe("reload-lost");
    }

    core.child.send({ kind: "shutdown" });
    await core.exited;
  });

  it("does not replay an interest withdrawn before the engine existed", async () => {
    const core = startCore();

    // A panel that opened and closed before the engine started. Nothing may be
    // replayed for it: replaying would open a channel and ask for a device status
    // of a conversation no document is showing.
    core.child.send(subscribeRequest("reload-gone", "r-8"));
    core.child.send(unsubscribeRequest("reload-gone", "r-9"));
    core.child.send(initMessage("0.6.0", goneEngine, reloadRoots.gone));

    await core.next("ready", 30_000);

    // Long enough for a replay and a sync to have happened if either were going
    // to: the engine answers immediately, so silence is the assertion.
    await new Promise((resolve) => setTimeout(resolve, 1200));

    const views = core.sent
      .filter((message) => message["kind"] === "frame")
      .map((message) => viewOf(message))
      .filter((body): body is Record<string, unknown> => body !== null);

    expect(views.filter((body) => body["instanceId"] === "reload-gone")).toEqual([]);
    expect(syncCount(goneLog)).toBe(0);

    core.child.send({ kind: "shutdown" });
    await core.exited;
  });

  it("stops only when the last document releases the binding", async () => {
    const core = startCore();

    core.child.send(initMessage("0.6.0", mirrorEngine, reloadRoots.mirror));

    await core.next("ready", 30_000);

    // Two documents of one conversation, like a split view. Both see the
    // advertisement, and the pair is asked for once.
    core.child.send(subscribeRequest("reload-mirror-a", "r-10"));
    core.child.send(subscribeRequest("reload-mirror-b", "r-11"));

    await core.nextFrame((frame) => {
      const view = viewOf(frame);

      return (
        view !== null && view["instanceId"] === "reload-mirror-a" && view["value"] === "supported"
      );
    }, 30_000);
    await core.nextFrame((frame) => {
      const view = viewOf(frame);

      return (
        view !== null && view["instanceId"] === "reload-mirror-b" && view["value"] === "supported"
      );
    }, 30_000);

    const beforeRelease = syncCount(mirrorLog);

    expect(beforeRelease).toBe(1);

    // One document closes. The pair is still watched, so the socket-loss recovery
    // below still has to happen for the survivor.
    const from = core.sent.length;

    core.child.send(unsubscribeRequest("reload-mirror-a", "r-12"));

    // Same ordering as the last release below: the release has to be handled
    // before the marker makes the sockets close, or the child can see a loss for
    // an interest the host has already released and ask once more for it.
    await awaitRelease(core, "r-12-barrier", AGENT);

    writeFileSync(mirrorMarker, "", "utf8");

    // The survivor is asked again after the loss, which is what turns its value
    // back on. As in the loss case beside this one, the withdrawn value is not a
    // precondition: the store may withdraw and re-report inside one turn and
    // publish only the final value, so waiting for it would grade the scheduler.
    await core.nextFrameAfter(
      from,
      (frame) => {
        const view = viewOf(frame);

        return (
          view !== null && view["instanceId"] === "reload-mirror-b" && view["value"] === "supported"
        );
      },
      30_000,
    );

    expect(syncCount(mirrorLog)).toBeGreaterThan(beforeRelease);

    const afterRecovery = syncCount(mirrorLog);

    // The last document leaves. The sockets are still being closed by the marker,
    // so a background retry would leave a trace in the log; silence here is the
    // proof that no interest survives the release.
    core.child.send(unsubscribeRequest("reload-mirror-b", "r-13"));

    // Ordered before the marker write below, because the release travels on IPC
    // and the marker on the filesystem: without this the child may see the
    // socket close first and legitimately ask again for an interest it had not
    // been told to drop yet.
    await awaitRelease(core, "r-13-barrier", AGENT);

    // Rewriting the marker closes the sockets once more: with no interest left,
    // that must not produce another device-status request.
    writeFileSync(mirrorMarker, "again", "utf8");

    await new Promise((resolve) => setTimeout(resolve, 1200));

    // The judgement is about connections, not about a total.
    //
    // A total cannot answer this question. A request the child had already issued
    // before this point lands afterwards and the total grows by one; a request it
    // issues on a replacement connection after the loss also grows it by one. The
    // two are the same number and different facts, and a run that orders the
    // release before the marker still ended with the total one higher -- a log of
    // totals alone cannot say which of the two it counted. So the case reads the
    // double's log for the connection that carried each frame: once the marker
    // has been observed and a connection has been closed, any reload sync on a
    // *different* connection is the child answering a loss it should have been
    // released from. Frames still arriving on the closed connection were already
    // in flight and are not new requests.
    const facts = readLogFacts(mirrorLines(mirrorLog), "again");

    // Silence after the boundary is only evidence if the boundary really happened:
    // the marker was observed, every connection it covered finished closing, and
    // the boundary records the value this case wrote. A vacuous pass is a failure.
    const missing = preconditionsMissing(facts, "again");

    expect(missing, `the release boundary is not established: ${missing.join("; ")}`).toEqual([]);

    const lateReloads = reloadSyncsOnNewConnections(facts);

    expect(
      lateReloads.map((line) => ({
        connection: line["connection"] ?? null,
        marker: line["marker"] ?? null,
        at: line["at"] ?? null,
      })),
      "a reload sync was issued on a connection opened after the marker closed the last one",
    ).toEqual([]);

    // Kept as context for a reader of the log, not as an assertion: the total is
    // what used to be compared, and the comparison is what this case replaces.
    expect(afterRecovery).toBeGreaterThan(0);

    // And nothing was withdrawn on the way out: the engine's own report is not
    // this path's to take back.
    const lastForA = core.sent
      .filter((message) => message["kind"] === "frame")
      .map((message) => viewOf(message))
      .filter((body): body is Record<string, unknown> => body !== null)
      .filter((body) => body["instanceId"] === "reload-mirror-a")
      .at(-1);

    expect(lastForA?.["value"]).toBe("supported");

    core.child.send({ kind: "shutdown" });
    await core.exited;
  });
});
