/**
 * The child half of the entry test: bundle, fork, doubles, the waits that read
 * what comes back, and the wait that lets one child go.
 *
 * Why this is a module of its own
 *   The entry test grades the shipped bundle by forking it, so its harness is
 *   large: esbuild, a WebSocket double with several behaviours, a fork wrapper
 *   with four kinds of wait, and the request builders. Kept beside the cases it
 *   pushed the file past the size limit, and the rule there is to split by
 *   responsibility rather than to grow a baseline. Nothing here decides what a
 *   case asserts; the cases and their reasons stay in the test file.
 *
 * What it deliberately does not own
 *   Directories, roots and the decision that a child should go. The caller
 *   builds the tree, keeps the set of children alive, and hands both in, so this
 *   module can be used by a second test file without owning a process lifetime
 *   it did not create. The teardown wait at the bottom is the same shape: it
 *   takes the child it is given, asks nothing of the caller's bookkeeping, and
 *   never closes a child on its own initiative before the caller says so.
 */

import { fork, type ChildProcess } from "node:child_process";

/** One message the child sent, with the moment it arrived. */
export type Arrival = { readonly kind: string; readonly at: number };

/** What a started child offers its test. */
export interface RunningCore {
  readonly child: ChildProcess;
  readonly arrivals: Arrival[];
  /** Every message the child sent, whole, so a frame's payload can be read. */
  readonly sent: Record<string, unknown>[];
  readonly next: (kind: string, budgetMs?: number) => Promise<Arrival>;
  readonly nextFrame: (
    match: (frame: Record<string, unknown>) => boolean,
    budgetMs?: number,
  ) => Promise<Record<string, unknown>>;
  /**
   * Wait for a frame that was not in the log when the wait started.
   *
   * `nextFrame` searches everything the child ever sent, which is right for a
   * first arrival and wrong for a recovery: the value before the loss would
   * satisfy the predicate and the case would pass without a second advertisement.
   *
   * @param from the index in `sent` the window starts at
   * @param match the predicate
   * @param budgetMs how long to wait
   * @returns the first matching message
   */
  readonly nextFrameAfter: (
    from: number,
    match: (frame: Record<string, unknown>) => boolean,
    budgetMs?: number,
  ) => Promise<Record<string, unknown>>;
  readonly exited: Promise<{ code: number | null }>;
}

/** What the double generator is allowed to do. */
export interface EntryDoubleOptions {
  /** Push the advertisement as soon as a socket opens. */
  readonly publishDevice?: boolean;
  /** Push it after a device-status request, the way the engine reports it. */
  readonly syncDevice?: boolean;
  /** Append every frame the child sends, one JSON object per line. */
  readonly frameLog?: string;
  /** Leave the process when this file appears. */
  readonly exitOnMarker?: string;
  /** Close every socket when this file appears or changes. */
  readonly closeOnMarker?: string;
}

/** Where a generated double finds the package beside it. */
export interface EntryDoublePaths {
  readonly engineFile: string;
  readonly wsDir: string;
}

/** How to fork one child. */
export interface StartCoreOptions {
  readonly entry: string;
  readonly root: string;
  readonly children: Set<ChildProcess>;
}

export function entryDoubleSource(
  paths: EntryDoublePaths,
  options: EntryDoubleOptions = {},
): string {
  // The advertisement is the one event the reload value is folded from, so a
  // test that wants the value needs the engine to report it: no command may be
  // involved, or the case would be proving a reply rather than an advertisement.
  const device = JSON.stringify({
    type: "update_device_status",
    // The envelope is what files the advertisement under an agent: a device
    // frame without `runtime.agent_id` is folded under no agent, and the
    // subscription for this one would stay `unknown` forever.
    runtime: { agent_id: "agent-a", conversation_id: "conv-a" },
    device_status: {
      is_online: true,
      is_processing: false,
      pending_control_requests: [],
      background_processes: [],
      current_permission_mode: "standard",
      current_working_directory: "/repo",
      current_toolset_preference: "default",
      supported_commands: ["clear", "compact", "reload"],
    },
  });

  const pushDevice = options.publishDevice === true || options.syncDevice === true;

  // A request for the device status is how the child asks for its first real
  // advertisement. Answering it with a push, and not with anything in the reply,
  // is the contract the test grades: a reply proves the question was accepted,
  // never that the runtime advertises the command.
  const onRequest =
    options.syncDevice === true
      ? `\n    if (frame.type === "sync") {\n      socket.send(${JSON.stringify(device)});\n\n      // The request is answered as well as answered *with a push*: the reply is\n      // what lets the child record that it asked, and a question left hanging is\n      // a retry waiting to happen.\n      if (typeof frame.request_id === "string") {\n        socket.send(\n          JSON.stringify({ type: "sync", request_id: frame.request_id, success: true }),\n        );\n      }\n\n      return;\n    }\n`
      : "";

  // The supported loss path: the engine process goes away while the core child
  // stays up. There is no same-process engine rebuild in a deployment, so this
  // is what an invalidation test may simulate - never a rebuilt core. The trigger
  // is a file the test creates, not a timer, because a timer fires while the
  // handshake it is racing may not have completed yet.
  const imports = [
    options.exitOnMarker === undefined && options.closeOnMarker === undefined
      ? ""
      : 'import { existsSync, statSync } from "node:fs";',
    // A close boundary names the marker generation it belongs to, so the poll
    // reads the marker's content and not only its mtime.
    options.closeOnMarker === undefined ? "" : 'import { readFileSync } from "node:fs";',
    options.frameLog === undefined ? "" : 'import { appendFileSync } from "node:fs";',
  ]
    .filter((line) => line !== "")
    .join("\n");

  // The frame line, as the wire frame plus the causality fields the release case
  // needs. The wire fields are copied unchanged, so an assertion that matches a
  // frame still matches: `connection` and `marker` are additions, never renames.
  //
  // `connection` is which socket carried the frame, and it is what lets a reader
  // tell a request the child made on the closed connection from one it made on a
  // replacement. `marker` is the marker content the double had last observed when
  // the frame arrived, so a frame that races the poll is still attributed to the
  // generation it actually belongs to rather than to whichever the poll saw next.
  const logLine =
    options.frameLog === undefined
      ? ""
      : `\n    try { appendFileSync(${JSON.stringify(
          options.frameLog,
        )}, JSON.stringify({ ...frame, at: Date.now(), connection: socket.__connectionId ?? 0, marker: observedMarker }) + "\\n"); } catch {}\n`;

  /**
   * The connection lifecycle lines.
   *
   * Why they are worth two lines per connection
   *   A close is asynchronous: `close()` returns while the peer may still deliver
   *   frames it had already queued. Readers of the log therefore need to tell
   *   "the double decided to close this connection" from "this connection is
   *   finished". `closed` is the first, `close-complete` is the second, and the
   *   pair is what lets a release case exclude a late frame from the connection
   *   it belonged to instead of blaming it on a replacement.
   *
   * `open` is written before the socket can carry a frame, so every `connection`
   * value that appears on a frame line has an `open` line above it.
   */
  const openLine =
    options.frameLog === undefined
      ? ""
      : `\n  try { appendFileSync(${JSON.stringify(
          options.frameLog,
        )}, JSON.stringify({ at: Date.now(), event: "open", connection: socket.__connectionId }) + "\\n"); } catch {}\n`;

  const closeCompleteLine =
    options.frameLog === undefined
      ? ""
      : `\n    try { appendFileSync(${JSON.stringify(
          options.frameLog,
        )}, JSON.stringify({ at: Date.now(), event: "close-complete", connection: socket.__connectionId }) + "\\n"); } catch {}\n`;

  const exit =
    options.exitOnMarker === undefined
      ? ""
      : `\n  const exitPoll = setInterval(() => { if (existsSync(${JSON.stringify(
          options.exitOnMarker,
        )})) process.exit(0); }, 50);\n  exitPoll.unref?.();\n`;

  // The marker's *modification* is the trigger, not its existence: a test that
  // rewrites it closes the sockets a second time, and a close that is never
  // undone would make the recovery under test impossible.
  //
  // The boundary line is written once per observation, before any close is
  // issued, and it lists the connections being closed.
  //
  // Why one line for the batch and not one line per socket
  //   An observation that finds no open socket still happened, and it is still the
  //   boundary the case wants to measure from: the sockets may already have been
  //   closed by an earlier observation, and the frames the child sends after this
  //   rewrite are exactly the ones under judgement. A per-socket line cannot be
  //   written in that case, so the boundary would silently disappear and a reader
  //   would be unable to say whether the release was observed at all. One line per
  //   observation always exists, and it carries the marker content and the ids.
  const closeBoundary =
    options.frameLog === undefined
      ? ""
      : `\n    try { appendFileSync(${JSON.stringify(
          options.frameLog,
        )}, JSON.stringify({ at: Date.now(), event: "closed", marker: content, mtime: stamp, connections: [...sockets].map((open) => open.__connectionId) }) + "\\n"); } catch {}\n`;

  const close =
    options.closeOnMarker === undefined
      ? ""
      : `\n  let closedAt = 0;\n  const closePoll = setInterval(() => {\n    let stamp = 0;\n    let content = "";\n\n    try {\n      stamp = statSync(${JSON.stringify(options.closeOnMarker)}).mtimeMs;\n      content = readFileSync(${JSON.stringify(options.closeOnMarker)}, "utf8").trim();\n    } catch {\n      return;\n    }\n\n    if (stamp === closedAt) return;\n\n    closedAt = stamp;\n    observedMarker = content;${closeBoundary}\n    for (const open of sockets) open.close();\n  }, 50);\n  closePoll.unref?.();\n`;

  return `${imports === "" ? "" : imports + "\n"}import { createRequire } from "node:module";

const require = createRequire(${JSON.stringify(paths.engineFile)});
const { WebSocketServer } = require(${JSON.stringify(paths.wsDir)});

const sockets = new Set();
let nextConnectionId = 1;

/**
 * The marker content the double has most recently observed.
 *
 * A frame is logged with this value, not with a fresh read, so the frame line and
 * the boundary line agree about which generation a frame arrived in. Reading the
 * file per frame would make the attribution depend on how fast the child wrote.
 */
let observedMarker = "";

const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });

server.on("listening", () => {
  const { port } = server.address();

  process.stdout.write(\`WebSocket: ws://127.0.0.1:\${port}/ws\\n\`);
});

server.on("connection", (socket) => {
  socket.__connectionId = nextConnectionId++;
  sockets.add(socket);${openLine}
  socket.on("close", () => { sockets.delete(socket);${closeCompleteLine}  });${
    pushDevice && options.publishDevice === true
      ? `\n  socket.send(${JSON.stringify(device)});`
      : ""
  }
  socket.on("message", (data) => {
    let frame;

    try {
      frame = JSON.parse(data.toString("utf8"));
    } catch {
      return;
    }${logLine}
    if (frame === null || typeof frame !== "object") return;${onRequest}
    if (frame.type !== "app_server_info") return;

    socket.send(
      JSON.stringify({
        type: "app_server_info_response",
        request_id: frame.request_id,
        success: true,
        letta_code_version: "0.6.0",
        protocol_version: 1,
        backend: "local",
        capabilities: {},
      }),
    );
  });
});

${close}${exit}
setInterval(() => {}, 1000);
`;
}

export function startForkedCore(options: StartCoreOptions): RunningCore {
  const child = fork(options.entry, {
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    cwd: options.root,
  });

  options.children.add(child);

  const started = Date.now();
  const arrivals: Arrival[] = [];
  const sent: Record<string, unknown>[] = [];
  const waiters: { kind: string; resolve: (arrival: Arrival) => void; timer: NodeJS.Timeout }[] =
    [];
  const frameWaiters: {
    match: (frame: Record<string, unknown>) => boolean;
    resolve: (frame: Record<string, unknown>) => void;
    timer: NodeJS.Timeout;
  }[] = [];

  /** One frame message, or `null` for any other message. */
  const frameOf = (message: Record<string, unknown>): Record<string, unknown> | null =>
    message["kind"] === "frame" ? message : null;

  /** Poll the part of the log a wait was started at, and resolve on a hit. */
  const nextFrameAfter = (
    from: number,
    match: (frame: Record<string, unknown>) => boolean,
    budgetMs = 20_000,
  ): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      const deadline = Date.now() + budgetMs;

      const tick = (): void => {
        for (const message of sent.slice(from)) {
          const frame = frameOf(message);

          if (frame !== null && match(frame)) {
            resolve(message);

            return;
          }
        }

        if (Date.now() >= deadline) {
          reject(
            new Error(
              `no new matching frame within ${String(budgetMs)}ms; frames after the window: ` +
                JSON.stringify(
                  sent
                    .slice(from)
                    .filter((message) => message["kind"] === "frame")
                    .map((message) => String(message["payload"]).slice(0, 300)),
                ),
            ),
          );

          return;
        }

        setTimeout(tick, 25);
      };

      tick();
    });

  /** Stderr is the only place a bundle that died before subscribing explains itself. */
  let stderr = "";

  child.stderr?.on("data", (chunk) => {
    stderr += chunk.toString();
  });

  child.on("message", (message: { kind?: string }) => {
    const whole = message as Record<string, unknown>;
    const arrival = { kind: String(message?.kind), at: Date.now() - started };

    arrivals.push(arrival);
    sent.push(whole);

    for (const waiter of [...waiters]) {
      if (waiter.kind !== arrival.kind) continue;

      waiters.splice(waiters.indexOf(waiter), 1);
      clearTimeout(waiter.timer);
      waiter.resolve(arrival);
    }

    const frame = frameOf(whole);

    if (frame === null) return;

    for (const waiter of [...frameWaiters]) {
      if (!waiter.match(frame)) continue;

      frameWaiters.splice(frameWaiters.indexOf(waiter), 1);
      clearTimeout(waiter.timer);
      waiter.resolve(frame);
    }
  });

  const exited = new Promise<{ code: number | null }>((resolve) => {
    child.once("exit", (code) => {
      resolve({ code });
    });
  });

  return {
    child,
    arrivals,
    sent,
    exited,
    nextFrameAfter,
    nextFrame: (
      match: (frame: Record<string, unknown>) => boolean,
      budgetMs = 20_000,
    ): Promise<Record<string, unknown>> =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const settled = sent
          .map((message) => frameOf(message))
          .find((frame): frame is Record<string, unknown> => frame !== null && match(frame));

        if (settled !== undefined) {
          resolve(settled);
          return;
        }

        const timer = setTimeout(() => {
          reject(
            new Error(
              `no matching frame within ${String(budgetMs)}ms; received ${JSON.stringify(arrivals)}; ` +
                `frames: ${JSON.stringify(
                  sent
                    .filter((message) => message["kind"] === "frame")
                    .map((message) => String(message["payload"]).slice(0, 300)),
                )}; stderr: ${stderr.trim()}`,
            ),
          );
        }, budgetMs);

        frameWaiters.push({ match, resolve, timer });
      }),
    next: (kind: string, budgetMs = 20_000): Promise<Arrival> =>
      new Promise<Arrival>((resolve, reject) => {
        const settled = arrivals.find((arrival) => arrival.kind === kind);

        if (settled !== undefined) {
          resolve(settled);
          return;
        }

        const timer = setTimeout(() => {
          reject(
            new Error(
              `no ${kind} within ${String(budgetMs)}ms; received ${JSON.stringify(arrivals)}; ` +
                `exit ${String(child.exitCode)}; stderr: ${stderr.trim()}; ` +
                `last status: ${JSON.stringify(
                  sent.filter((message) => message["kind"] === "status").at(-1),
                )}`,
            ),
          );
        }, budgetMs);

        waiters.push({ kind, resolve, timer });
      }),
  };
}

/**
 * How long a finished child is given to leave on its own before it is killed.
 *
 * `kill` is a request, not a completed teardown: on Windows the process object
 * is reaped before every handle its tree opened is closed, so a `rmSync` issued
 * in the same tick as the kill fails with `EPERM` on the directory the child was
 * working in. Waiting for the exit event is what makes the removal reliable.
 */
export const CHILD_EXIT_BUDGET_MS = 5_000;

/**
 * How long a killed child is given to report that it is gone.
 *
 * A second budget rather than one: the first covers an orderly `shutdown`, and a
 * process that ignores `SIGKILL` is a different problem. Exceeding this one
 * fails the caller with the process ids that survived, because a removal that
 * proceeds anyway is exactly the silent leftover this ordering exists to stop.
 */
export const CHILD_KILL_BUDGET_MS = 5_000;

/**
 * Resolve once one child really has no running process behind it.
 *
 * The child is the caller's: this only waits for it and kills it as a last
 * resort, so a caller that sends a polite `shutdown` first gets the kill only
 * when the child ignored it.
 *
 * @param child the process to wait for, already asked to leave
 * @returns a promise that rejects with the surviving pid rather than resolving
 */
export function exitOf(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();

  return new Promise<void>((resolve, reject) => {
    const killed = setTimeout(() => {
      // The kill is the last resort: a child that ignored `shutdown` must not
      // hold the test open, and its exit is still awaited below.
      child.kill("SIGKILL");

      const gone = setTimeout(() => {
        reject(
          new Error(
            `core child ${String(child.pid)} was still running ${String(
              CHILD_KILL_BUDGET_MS,
            )}ms after SIGKILL; refusing to remove the tree it may still hold`,
          ),
        );
      }, CHILD_KILL_BUDGET_MS);

      child.once("exit", () => {
        clearTimeout(gone);
        resolve();
      });
    }, CHILD_EXIT_BUDGET_MS);

    child.once("exit", () => {
      clearTimeout(killed);
      resolve();
    });
  });
}
