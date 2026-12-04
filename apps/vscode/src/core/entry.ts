/**
 * The core child's process entry: the one place the three seams of `./main.ts`
 * are injected with real implementations.
 *
 * `./main.ts` runs the message loop and deliberately starts no engine, because
 * every outside ability arrives as an argument. That keeps the lifecycle testable
 * in a plain Node process, but it also means the loop runs only once somebody
 * wires it, and nothing in the product did. This file is that wiring, and it is
 * what the build ships as `dist/core.mjs`: the extension host forks that
 * artifact and waits for `ready`, so a bundle that only *exports* the loop would
 * make the host wait out its whole boot budget and then fail.
 *
 * The three seams, and what supplies each one:
 *
 * - `startEngine` builds one `Engine` facade, asks how the engine is to be
 *   started, drives it to ready, and returns the handle `./main.ts` consumes.
 *   The question is asked through the host port proxy's `getRuntimeSpawnSpec`
 *   first. That member is the seam reserved for it, but the pipe in `./ipc.ts`
 *   carries no message for it, so the proxy has no provider and refuses by name;
 *   this file then composes the spec from the `init` the host already sent and
 *   says so where it does it.
 * - `invokeCommand` is the command service built over that same ready engine, so
 *   commands and frames travel on the engine's own endpoint instead of a second
 *   connection that could disagree with it.
 * - `secureStore` is the proxy's `secure`, forwarded unchanged: a secret only
 *   ever travels inside the correlated `secure.request` / `secure.reply` pair.
 *
 * Nothing here imports `vscode`: this file runs in the child, where that module
 * does not exist.
 */

import { createReloadAvailabilitySync, Engine } from "@haruyuki/core";
import type {
  AppServerInfo,
  CommandReply,
  EngineSpawnSpec,
  MergerChange,
  ModCommandChannel,
} from "@haruyuki/core";
import { FRAME_PROTOCOL_VERSION } from "@haruyuki/protocol";

import { createCoreSettingsHost, type CoreSettingsHost } from "./settings-actions.js";
import { createSettingsRequestBuffer } from "./settings-request-buffer.js";

import { createSessionChannel } from "./session-channel.js";
import type { ReloadInterest, SessionChannel } from "./session-channel.js";
import { fileContextWrites } from "./context-writes.js";
import { createCommandService, type CommandService } from "./command-service.js";
import { createFrameOutlet, type ServiceFrameOutlet } from "./frame-path.js";
import { createPanelContent, type PanelContent } from "./panel-content.js";
import { createUsagePort } from "./usage-port.js";
import { createEngineModCommandRoute, createModCommandInvoker } from "./mod-command-route.js";
import {
  createVSCodeHostPortProxy,
  HostPortError,
  type HostPipe,
  type VSCodeHostPortProxy,
} from "./host-port-proxy.js";
import { explicitBackendOfHandshake } from "./ipc.js";
import type { CoreEngineBackend, CoreInit, CorePaths } from "./ipc.js";
import {
  runCoreMain,
  type CommandInvoker,
  type CoreEngine,
  type EngineStarter,
  type ModCommandInvoker,
  type SecureStore,
  type SessionRequestConsumer,
} from "./main.js";

/**
 * Engine argv before the bundle path.
 *
 * Repeated from the host port rather than imported: the host's copy is private
 * to a module that owns the host half of this wiring and must not be loaded in
 * the child. The port contract tests compare every shell's prefix, so a
 * divergence shows up as a failing gate rather than as two shells that quietly
 * disagree.
 */
const ENGINE_ARGV_PREFIX: readonly string[] = [
  "server",
  "--listen",
  "ws://127.0.0.1:0",
  "--ws-auth",
  "capability-token",
  "--ws-token-file",
];

/** The environment variable the engine reads to isolate its own state. */
const ENGINE_HOME_ENV = "HARUYUKI_HOME";

/** Cap on the idle wait of a hand-run; a host-forked child never reaches it. */
const IDLE_INTERVAL_MS = 1 << 30;

/**
 * The pipe to the extension host, as the host port proxy wants it.
 *
 * `process.send` exists only when the parent forked with an `ipc` stdio slot, so
 * a missing one is a `false` refusal rather than a throw: the proxy turns that
 * into a `DISCONNECTED` error at the call site, which is the honest answer for a
 * pipe that is not there.
 *
 * @returns the transport the proxy subscribes to
 */
function hostPipe(): HostPipe {
  return {
    send(message): boolean {
      if (process.send === undefined) return false;

      try {
        return process.send(message);
      } catch {
        // A closed channel means the host is gone. The proxy's own disconnect
        // listener is what reports that; throwing here would only lose the fact.
        return false;
      }
    },
    onMessage(listener: (raw: unknown) => void): () => void {
      process.on("message", listener);

      return () => {
        process.off("message", listener);
      };
    },
    onDisconnect(listener: () => void): () => void {
      process.on("disconnect", listener);

      return () => {
        process.off("disconnect", listener);
      };
    },
  };
}

/**
 * Build the proxy over the real pipe.
 *
 * The capability table is the host's, carried on `init`. It used to be a
 * hardcoded copy here, because the pipe carried nothing that could bring it --
 * so the two tables could disagree and neither process would notice. A shell
 * that stopped offering notifications while this copy still claimed them would
 * have gone on offering an entry point that did nothing.
 *
 * `resolveSpawnSpec` is deliberately absent: the provider lives in the host
 * process, and the pipe has no message that could carry its answer here. The
 * member therefore refuses by name, which is what {@link startEngineWiring}
 * expects to hear.
 *
 * @param init the host's `init`, which carries the paths and the capabilities
 * @returns the port as this process sees it
 */
function createPort(init: CoreInit): VSCodeHostPortProxy {
  return createVSCodeHostPortProxy({
    pipe: hostPipe(),
    capabilities: init.capabilities,
    paths: init.paths,
  });
}

/**
 * The complete environment for the engine child.
 *
 * A copy of this process's own environment minus `NODE_OPTIONS`, because an
 * inherited preload is not this shell's decision. `ELECTRON_RUN_AS_NODE` is
 * added only when this process really is the Electron binary running as Node:
 * setting it in a plain Node host would name a variable nothing reads.
 *
 * @param paths the roots from `init`
 * @returns the record the spawn receives, with no `undefined` entries
 */
function engineEnvironment(paths: CorePaths): Record<string, string> {
  const env: Record<string, string> = {};

  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }

  delete env["NODE_OPTIONS"];

  if (typeof process.versions.electron === "string") {
    env["ELECTRON_RUN_AS_NODE"] = "1";
  }

  env[ENGINE_HOME_ENV] = paths.userData;

  return env;
}

/**
 * Compose the spawn spec from the `init` alone.
 *
 * This is the stand-in for the host port's `getRuntimeSpawnSpec`, and it exists
 * for one reason: the child is handed the engine source (`dir`, `bundlePath`,
 * `kind`) but not the process description, and the pipe has no message for one.
 * Every field here is therefore derived from data the host already sent - the
 * interpreter is this process's own binary, the working directory is the one the
 * host chose for this child and its engine - and the token file path is appended
 * by `Engine.start`, never the token itself.
 *
 * A host that grows a spawn-spec message can delete this function; nothing else
 * in this file reads it.
 *
 * @param init the host's `init`
 * @returns the eight-field spec `Engine.start` validates
 */
function localSpawnSpec(init: CoreInit): EngineSpawnSpec {
  return {
    exePath: process.execPath,
    env: engineEnvironment(init.paths),
    argvPrefix: [...ENGINE_ARGV_PREFIX],
    bundlePath: init.engine.bundlePath,
    cwd: init.cwd,
    stdio: "pipe",
    windowsHide: true,
    detached: false,
  };
}

/**
 * Ask the host for the spec, and compose it here only when nobody can answer.
 *
 * The single refusal that means "ask elsewhere" is the missing provider. A stale
 * engine directory or a refused workspace is a real failure and must reach
 * `./main.ts` as a failed start, because spawning a locally built spec in that
 * case would start the wrong process in a directory nobody chose.
 *
 * @param init the host's `init`
 * @param port the proxy over the host pipe
 * @returns the spec to spawn with
 */
async function resolveSpawnSpec(
  init: CoreInit,
  port: VSCodeHostPortProxy,
): Promise<EngineSpawnSpec> {
  try {
    return await port.getRuntimeSpawnSpec(init.engine);
  } catch (error) {
    const noProvider =
      error instanceof HostPortError &&
      error.code === "UNAVAILABLE" &&
      error.message.includes("spawn-spec provider");

    if (!noProvider) throw error;

    return localSpawnSpec(init);
  }
}

/**
 * The engine facts the host is told at `ready`, taken from the handshake.
 *
 * Two fields, for two different readers. The backend is what lets the host decide
 * whether a command whose meaning differs by backend may run at all, so it is
 * read from the untouched frame: the facade's normalised field falls back to
 * `"local"` for a word it does not recognise, and a fallback treated as proof
 * would enable that command on a backend nobody measured. The build is the other
 * half of the same proof, and it is the handshake's own string rather than the
 * manifest version the host read before the start.
 *
 * @param info the handshake the start resolved with, or `null`
 * @returns the backend word (or `null`) and the build, when one was reported
 */
function handshakeFacts(info: AppServerInfo | null): {
  readonly backend: CoreEngineBackend | null;
  readonly engineVersion?: string;
} {
  return {
    backend: explicitBackendOfHandshake(info?.raw ?? null),
    ...(info === null || info.engineVersion === "" ? {} : { engineVersion: info.engineVersion }),
  };
}

/** Everything one engine lifetime owns, in the order it has to be released. */
type EngineWiring = {
  readonly engine: Engine;
  readonly service: CommandService;
  readonly outlet: ServiceFrameOutlet;
  /** The settings page's engine actions, bound to this engine lifetime. */
  readonly settings: CoreSettingsHost;
  /** The runtime-declared mod commands, fenced to this engine's connection. */
  readonly mods: ModCommandChannel;
  /** The live conversation's assembly, kept so its counters reach a diagnostic. */
  readonly content: PanelContent;
  /** Release the outlet, close the pool and stop the engine. Idempotent. */
  readonly stop: () => Promise<void>;
};

/**
 * Start one engine and wire the command service over it.
 *
 * @param init the host's `init`, which names the engine and its directories
 * @param port the proxy over the host pipe
 * @returns the wiring for this lifetime
 */
async function startEngineWiring(
  init: CoreInit,
  port: VSCodeHostPortProxy,
  session: SessionChannel,
  generation: () => number,
  scope: () => { readonly agentId: string; readonly conversationId: string } | null,
  onAgentSocketClosed: (agentId: string) => void = () => undefined,
): Promise<EngineWiring> {
  const spawnSpec = await resolveSpawnSpec(init, port);
  const engine = new Engine();

  await engine.start({
    spawnSpec,
    expectedEngineVersion: init.expectedVersion,
    tokenDir: init.paths.temp,
  });

  // The one pool this engine lifetime owns, and the mod route that shares it:
  // a mod run travels on the same socket a command for that agent would use, and
  // the route resolves it at send time so a reconnect is never answered on the
  // link that declared nothing. The route reads the socket-close event from the
  // pool, so the shell's own withdrawal rides the same arrival.
  const modRoute = createEngineModCommandRoute(session, engine, {
    onAgentClosed: (agentId) => {
      session.withdrawReload(agentId);

      // The engine's own copy of this event is why the withdrawal above needs no
      // polling, and the same event is the moment to ask again: the next channel
      // is a fresh connection, and the first advertisement of a fresh connection
      // is the one a page that never clicked has to receive.
      onAgentSocketClosed(agentId);
    },
  });
  const { pool, mods } = modRoute;

  // A whole-engine ending withdraws every answer, and it does so whether or not
  // a new engine takes over: the panel drops what it was showing immediately,
  // and only a fresh frame on the next connection may turn a value back on. The
  // subscription is the child's own, so a failure nobody in the host is watching
  // still reaches the pages that were reading it.
  engine.onState((state) => {
    if (state === "closed" || state === "failed") session.rebase();
  });

  /**
   * The panel's live path, built after the outlet it sends through.
   *
   * A cell, not a `const` read from a closure: two hooks installed here run on the
   * engine's first frames, and both would read a binding whose declaration has not
   * been evaluated yet. A `const` in that position is a temporal-dead-zone throw
   * the first time a frame arrives early, which is exactly when frames arrive.
   */
  let live: PanelContent | null = null;

  /** The settings actions' view of the merger, fed from the same arrival. */
  const settingsChanges = new Set<(change: MergerChange) => void>();

  const service = createCommandService({
    engine,
    channelPool: pool,
    // The live path is built below, because it sends through the outlet and the
    // outlet is built from the service. One hop through this cell breaks that cycle
    // without a second frame route.
    onContentChange: (change) => live?.ingest(change),
    // The reload action's two gates that only the child can answer: which
    // runtime the session files a conversation under, and whether the current
    // connection advertised the command at all.
    reloadAvailabilityOf: (agentId) => session.reloadAvailabilityOf(agentId),
    conversationAgentOf: (conversationId) => session.conversationAgentOf(conversationId),
    // One agent's socket ending withdraws that agent's advertisement. The floor
    // is the child's, so the host does not have to relay a close it never sees.
    // The session store is fed from the same arrival, not a second subscription:
    // one engine event is one change, and a second listener on the channel would
    // apply it twice.
    onMergerChange: (change) => {
      session.onMergerChange(change);

      for (const listener of [...settingsChanges]) {
        try {
          listener(change);
        } catch {
          // One settings read failing must not stop the session store or the
          // next listener; the action's own timeout is its answer.
        }
      }

      // Which calls are really waiting. Every tool call is projected as an approval
      // request whether or not anybody will be asked, so the message type cannot
      // say it; the engine's pending list can, and it changes on these same frames.
      if (live === null) return;

      const waiting: string[] = [];

      for (const entity of session.pendingApprovals()) {
        if (entity.toolCallId !== null) waiting.push(entity.toolCallId);
      }

      live.applyPendingApprovals(waiting);
    },
  });

  // A ready engine has an endpoint, so this builds the pool now rather than on
  // the first command. Before it, `invoke` answers `COMMAND_CHANNEL_UNAVAILABLE`.
  service.attach();

  const outlet = createFrameOutlet(service);

  /**
   * The settings action host for this engine lifetime.
   *
   * Its answers leave as one control frame so the settings document's own
   * listener can match the id it minted. Every other panel forwards the frame
   * and ignores a type it does not draw; no conversation state is involved.
   */
  const settings = createCoreSettingsHost({
    invoke: (call) => service.invoke(call),
    changes: {
      subscribe: (callback) => {
        settingsChanges.add(callback);

        return () => {
          settingsChanges.delete(callback);
        };
      },
    },
    generation,
    // The host-confirmed active pair. A merger frame from another agent cannot
    // replace it, so a background child cannot make its own conversation the
    // one a settings write is checked against.
    scope,
    // The usage aggregate the session store holds, read on the context page's
    // behalf: the child is the process that can reach the engine, so the page's
    // request is answered from here.
    usage: () => session.usage(),
    reply: (message) => {
      // The answer travels on the existing on-demand answer frame rather than
      // adding a settings-only type to the public frame table. `session.result`
      // is the control channel's correlated answer to one request; the settings
      // answer keeps its own `kind` in the body, and the settings link accepts
      // only that body. A renderer that does not know the body ignores it, which
      // is the same contract every other control frame has.
      outlet.emit("control", {
        v: FRAME_PROTOCOL_VERSION,
        ch: "control",
        seq: 0,
        t: "session.result",
        body: message,
      });
    },
  });

  /** The panel's live path, once the outlet exists to send through. */
  live = createPanelContent({
    emit: (channel, frame) => outlet.emit(channel, frame),
    log: () => undefined,
  });

  let stopping: Promise<void> | null = null;

  const stop = (): Promise<void> => {
    stopping ??= (async () => {
      settings.dispose();
      outlet.dispose();
      await service.detach();
      // Never rejects by contract, and it is the only path that removes the
      // token file and stops the engine's child.
      await engine.stopGraceful();
    })();

    return stopping;
  };

  return { engine, service, outlet, settings, mods, content: live, stop };
}

/**
 * Build the three seams over one process lifetime.
 *
 * The port is created on the first `init`, because `init` is the only message
 * that carries the host's roots. Until then a secret request is answered with a
 * failure instead of waiting for configuration that arrives exactly once.
 *
 * @returns the injected seams
 */
function createWiring(): {
  readonly startEngine: EngineStarter;
  readonly invokeCommand: CommandInvoker;
  readonly modCommand: ModCommandInvoker;
  readonly secureStore: SecureStore;
  readonly onSessionRequest: SessionRequestConsumer;
  readonly onSessionScope: (agentId: string | null, conversationId: string | null) => void;
} {
  let port: VSCodeHostPortProxy | null = null;
  let current: EngineWiring | null = null;

  /**
   * The bindings a panel has said it is showing, as the host vouched for them.
   *
   * Remembered here, not only in the service: a panel can ask before the engine
   * has started, and that question must survive until there is a service to
   * answer it - otherwise the selected conversation's runtime is never opened,
   * never advertises, and the action stays closed for a reason nobody can see.
   *
   * Keyed by subscription id rather than by the pair: two documents of one
   * conversation are two subscriptions, and the one that goes away must be the
   * one released. The pair is still what the ask below is scoped by -- "open this
   * agent" is not enough to make an engine report one conversation's device
   * status -- so the pairs are derived from these values, deduplicated.
   */
  const reloadInterests = new Map<string, ReloadInterest>();

  /**
   * The engine generation the sync bookkeeping belongs to.
   *
   * A replaced engine advertised from scratch, so a record that this binding was
   * already asked must not survive it: the new engine would never be asked, and
   * the panel would keep the previous generation's silence.
   */
  let reloadRound = 0;

  /** Which binding generations were answered with a successful sync. */
  const reloadSyncSent = new Set<string>();

  /** Which binding generations have a request on the wire right now. */
  const reloadSyncInFlight = new Set<string>();

  /** The retries waiting for their moment, by binding generation. */
  const reloadSyncTimers = new Map<string, ReturnType<typeof setTimeout>>();

  /** How many times one saw fit to ask again; bounded so a dead engine is not retried forever. */
  const RELOAD_SYNC_MAX_ATTEMPTS = 4;

  /**
   * The waits between attempts, in order.
   *
   * Short first, because the common case is a channel that is still opening and
   * will be ready in a moment. Long later, because a channel that is not opening
   * will not open because this process asked more often.
   */
  const RELOAD_SYNC_BACKOFF_MS = [0, 250, 750, 2000] as const;

  /**
   * The failures worth asking again for.
   *
   * Only "the channel was not there": a refusal, an unknown capability or a
   * timeout is an answer, and repeating the question would cost the engine work
   * without changing it.
   */
  const RETRYABLE_SYNC_CODES: ReadonlySet<string> = new Set([
    "NOT_CONNECTED",
    "COMMAND_CHANNEL_UNAVAILABLE",
  ]);

  /** @param interest one verified binding @returns its pair key in both collections above */
  function reloadInterestKeyOf(interest: ReloadInterest): string {
    return JSON.stringify([interest.agentId, interest.conversationId]);
  }

  /** @returns the distinct pairs some live subscription is still watching */
  function reloadPairs(): ReloadInterest[] {
    const pairs = new Map<string, ReloadInterest>();

    for (const interest of reloadInterests.values()) {
      pairs.set(reloadInterestKeyOf(interest), interest);
    }

    return [...pairs.values()];
  }

  /** @param key one pair key @returns whether any live subscription still wants it */
  function hasReloadPair(key: string): boolean {
    for (const interest of reloadInterests.values()) {
      if (reloadInterestKeyOf(interest) === key) return true;
    }

    return false;
  }

  /** Stop every scheduled retry; a closed generation has no work left. */
  function clearReloadSyncTimers(): void {
    for (const timer of reloadSyncTimers.values()) clearTimeout(timer);

    reloadSyncTimers.clear();
  }

  /**
   * Ask the engine to report the device status of one verified binding.
   *
   * The call is the core's: this file never spells its capability or its body.
   * Only the answer's success matters, and even that is used for bookkeeping --
   * the advertisement itself is the device frame the engine pushes afterwards,
   * which the session store folds and the selector publishes. Nothing here
   * fabricates a `supported` value: a reply proves the *question* was accepted,
   * never that the runtime advertises the command.
   *
   * @param interest the verified binding
   * @param attempt which attempt this is, counting from zero
   */
  function sendReloadSync(interest: ReloadInterest, attempt: number): void {
    const wiring = current;

    if (wiring === null) return;
    if (interest.conversationId === null) return;

    const generation = `${String(reloadRound)}|${reloadInterestKeyOf(interest)}`;

    if (reloadSyncSent.has(generation)) return;
    if (reloadSyncInFlight.has(generation)) return;
    if (reloadSyncTimers.has(generation)) return;

    reloadSyncInFlight.add(generation);
    wiring.service.ensureAgent(interest.agentId);

    const call = createReloadAvailabilitySync({
      agent_id: interest.agentId,
      conversation_id: interest.conversationId,
    });

    void wiring.service
      .invoke(call)
      .then((reply) => {
        reloadSyncInFlight.delete(generation);

        if (reply.ok) {
          reloadSyncSent.add(generation);

          return;
        }

        if (!RETRYABLE_SYNC_CODES.has(reply.code)) return;

        const next = attempt + 1;

        if (next >= RELOAD_SYNC_MAX_ATTEMPTS) return;
        // The document may have closed while this answer was in flight. A retry
        // for an interest nobody holds any more is exactly the background work a
        // released subscription has to stop.
        if (!hasReloadPair(reloadInterestKeyOf(interest))) return;

        const delay =
          RELOAD_SYNC_BACKOFF_MS[Math.min(attempt, RELOAD_SYNC_BACKOFF_MS.length - 1)] ?? 0;
        const timer = setTimeout(() => {
          reloadSyncTimers.delete(generation);

          if (!hasReloadPair(reloadInterestKeyOf(interest))) return;

          sendReloadSync(interest, next);
        }, delay);

        reloadSyncTimers.set(generation, timer);
      })
      .catch(() => {
        // The service promises an answer arm. A throw is a service bug, and one
        // bug must not become a retry storm; the next interest asks again.
        reloadSyncInFlight.delete(generation);
      });
  }

  /**
   * One agent's socket ended: forget that it was asked and ask again.
   *
   * The withdrawal that runs beside this leaves the panel on `unknown`; asking
   * again on the next channel is what turns the advertisement back on without
   * anybody clicking. Only the entries for that agent are cleared, and the retry
   * budget starts fresh, because a new socket is a new chance rather than a
   * continuation of the old one's failures.
   *
   * @param agentId the agent whose channel closed
   */
  function reloadSocketClosed(agentId: string): void {
    for (const interest of reloadPairs()) {
      if (interest.agentId !== agentId) continue;

      const generation = `${String(reloadRound)}|${reloadInterestKeyOf(interest)}`;

      reloadSyncSent.delete(generation);
      sendReloadSync(interest, 0);
    }
  }

  /**
   * Record one interest and, when there is an engine, ask it now.
   *
   * Called after the subscription was registered in the store, which is the
   * order this whole path exists for: a question asked before anybody listens
   * would be answered into an empty room.
   *
   * @param interest the verified binding
   */
  function noteReloadInterest(interest: ReloadInterest): void {
    // One subscription, one entry: a document that rebinds replaces its own
    // interest instead of adding a second one for the conversation it left.
    reloadInterests.set(interest.instanceId, interest);

    const wiring = current;

    if (wiring === null) return;

    wiring.service.ensureAgent(interest.agentId);
    sendReloadSync(interest, 0);
  }

  /**
   * Release one subscription's interest.
   *
   * Only the background work stops: the request that opened the channel, the
   * question about the device status and any retry waiting for its moment. What
   * the live socket already reported is not touched -- a document closing is not
   * an engine ending, and turning a `supported` back into `unknown` here would
   * make the last reader of a conversation see a runtime forget itself.
   *
   * A pair another document is still watching keeps its interest, and so keeps
   * its channel and its advertisement.
   *
   * @param instanceId the subscription being released
   */
  function releaseReloadInterest(instanceId: string): void {
    const released = reloadInterests.get(instanceId);

    if (released === undefined) {
      reloadInterests.delete(instanceId);

      return;
    }

    reloadInterests.delete(instanceId);

    const key = reloadInterestKeyOf(released);

    if (hasReloadPair(key)) return;

    // Nobody wants this pair any more: a retry still waiting must not fire for a
    // conversation no document shows.
    const generation = `${String(reloadRound)}|${key}`;

    clearTimeout(reloadSyncTimers.get(generation));
    reloadSyncTimers.delete(generation);
  }

  /**
   * One session store for this process, built before any engine exists.
   *
   * It outlives the engine on purpose: a rebuilt engine is a new source of the
   * same state, and a store replaced with it would blank the panel's badges and
   * its conversation for as long as the new engine takes to re-report them.
   *
   * The route is a cell rather than the outlet itself because the outlet belongs
   * to one engine lifetime and this does not. A frame emitted while no engine is
   * running is dropped, which is correct: there is no state to describe and
   * nothing that could have subscribed.
   */
  const session: SessionChannel = createSessionChannel({
    // A page that subscribes to the reload advertisement is showing an agent,
    // and an agent's runtime advertises nothing until its channel is open. The
    // interest opens it, so the first advertisement arrives before any click.
    onAgentInterest: (interest) => {
      noteReloadInterest(interest);
    },
    onAgentUninterest: (instanceId) => {
      releaseReloadInterest(instanceId);
    },
    emit: (channel, frame) => {
      current?.outlet.emit(channel, frame);
    },
    // The engine's usage aggregate. The store holds one answer per agent and
    // reads through this port on demand; the port resolves the current command
    // service when the read happens, because this store outlives every engine.
    usagePort: createUsagePort(() => {
      const wiring = current;

      return wiring === null ? null : (call) => wiring.service.invoke(call);
    }),
  });

  /** @returns the proxy, once `init` has named the host's roots */
  function requirePort(): VSCodeHostPortProxy {
    if (port === null) {
      throw new Error("the host port is not configured until the core receives its init");
    }

    return port;
  }

  /** Requests that arrived while this start was still wiring the action host. */
  const settingsRequests = createSettingsRequestBuffer();

  /**
   * The host-issued settings generation for the running child.
   *
   * The host owns the one monotonic counter and sends it on `init`; the child
   * only checks requests against that number. No child-local counter can drift
   * from the host's after a restart, and no stamp is ever reused.
   */
  let settingsGeneration = 0;

  /**
   * The pair the host verified as active.
   *
   * Kept across an engine restart until the host sends the new pair; a restart
   * clears it, so an action cannot be checked against a conversation the host
   * has not vouched for in this generation.
   */
  let confirmedScope: { readonly agentId: string; readonly conversationId: string } | null = null;

  const startEngine: EngineStarter = async (init: CoreInit): Promise<CoreEngine> => {
    port ??= createPort(init);
    // A failed previous start may have left requests nobody could answer. They
    // belong to that generation, not this one.
    settingsRequests.clear();
    confirmedScope = null;

    // The host chose this number before it sent `init`; this child never
    // increments it. A restarted child that minted its own counter would accept
    // a stamp the previous child had already used.
    settingsGeneration = init.settingsGeneration ?? 0;

    const wiring = await startEngineWiring(
      init,
      requirePort(),
      session,
      () => settingsGeneration,
      () => confirmedScope,
      reloadSocketClosed,
    );
    current = wiring;

    // A new engine is a new generation of every interest: what the previous one
    // advertised is gone, so each binding has to be asked for again. Reset
    // before the replay, or the records of the previous generation would answer
    // for this one and the panel would keep the old engine's silence.
    reloadRound += 1;

    // The host can begin asking as soon as its document boots, while this start
    // was still building the wiring. Replay those requests only after the new
    // generation is set: a request stamped with the host's generation must agree
    // with the one this action host will check it against.
    settingsRequests.flush(wiring.settings);
    clearReloadSyncTimers();
    reloadSyncSent.clear();
    reloadSyncInFlight.clear();

    // The facade reports its own ending before the host learns of it. Bumping
    // the generation here means a late answer from the dead engine cannot mark
    // the next one as already asked.
    wiring.engine.onState((state) => {
      if (state !== "closed" && state !== "failed") return;

      reloadRound += 1;
      clearReloadSyncTimers();
      reloadSyncSent.clear();
      reloadSyncInFlight.clear();
    });

    // Every panel that asked before this engine existed now has a service to
    // open its binding on, in the order the engine needs: the service is built
    // and attached above, and this only replays the interest it never heard.
    for (const interest of reloadPairs()) {
      wiring.service.ensureAgent(interest.agentId);
      sendReloadSync(interest, 0);
    }

    // Captured with this connection and reported on the handle that owns it: the
    // host receives the backend and build the handshake named, and loses them when
    // this handle is replaced or stopped.
    const handshake = handshakeFacts(wiring.engine.appServerInfo);

    return {
      stop: async (): Promise<void> => {
        await wiring.stop();
        current = null;
        settingsRequests.clear();
        reloadRound += 1;
        clearReloadSyncTimers();
        reloadSyncSent.clear();
        reloadSyncInFlight.clear();
      },
      // The outlet already has the engine handle's signature, so no adapter is
      // needed and no frame can be re-encoded on the way out.
      onFrame: wiring.outlet.onFrame,
      // The facade is this process's child. If it stops after `ready`, nothing
      // else in the shell can see it, so the subscription is wired here rather
      // than left to a reader that may not exist.
      onState: (listener) =>
        wiring.engine.onState((state) => {
          listener(state);
        }),
      backend: handshake.backend,
      ...(handshake.engineVersion === undefined ? {} : { engineVersion: handshake.engineVersion }),
    };
  };

  const invokeCommand: CommandInvoker = async (call): Promise<CommandReply> => {
    const wiring = current;

    if (wiring === null) {
      return { ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE" };
    }

    const reply = await wiring.service.invoke(call);

    // Two replies carry facts the session store's folds cannot see: a start states
    // the conversation's ceiling layers, and a listing states each row's own
    // override. The store is the one owner of the denominator, so the reply is
    // filed here rather than carried to the panel and back.
    fileContextWrites(session, call, reply);

    return reply;
  };

  /**
   * Answer one mod command ask from the engine lifetime running now.
   *
   * The route decides nothing itself: it reads the store's catalog and asks the
   * shared actions, which own every gate. A child with no engine answers a
   * refusal rather than a fabricated reading.
   */
  const modCommand: ModCommandInvoker = createModCommandInvoker(() => current?.mods ?? null);

  const secureStore: SecureStore = {
    get: (key: string): Promise<string | undefined> => requirePort().secure.get(key),
    set: async (key: string, value: string): Promise<void> => {
      await requirePort().secure.set(key, value);
    },
    delete: async (key: string): Promise<void> => {
      await requirePort().secure.delete(key);
    },
  };

  return {
    startEngine,
    invokeCommand,
    modCommand,
    secureStore,
    // The inbound half of the panel's session channel. The wiring decides
    // ownership and the message loop only forwards, so a frame this build does
    // not answer stays on whatever path already carried it.
    onSessionScope: (agentId, conversationId) => {
      confirmedScope =
        agentId === null || conversationId === null ? null : { agentId, conversationId };

      // A binding is the moment a fresh reading becomes possible: the panel can
      // open before anything has answered for this agent, and the desktop's main
      // process refreshes on the same edge. The held state is still what a page's
      // first read sees; this read is what turns "no reading yet" into numbers.
      if (confirmedScope !== null) void session.usage()?.refresh(confirmedScope.agentId);
    },
    onSessionRequest: (payload) => {
      // The settings family is carried on this path because it is already the
      // document-to-child text channel. A payload this host does not own falls
      // through to the session store exactly as before.
      if (current?.settings.handle(payload) === true) return true;

      // No wiring yet: hold a settings action until the host exists. The host
      // waits for `ready`, but a document can still win the race by a few
      // milliseconds, and the session store must not see a frame it cannot own.
      if (current === null && settingsRequests.defer(payload)) return true;

      return session.onControlFrame(payload);
    },
  };
}

/**
 * Report a run that has no host, then stay idle.
 *
 * The extension host always forks this bundle with an IPC channel, so a missing
 * channel means somebody ran the artifact by hand. Exiting immediately with code
 * 0 is exactly the failure this entry exists to remove: a boot that did nothing
 * would be indistinguishable from a working one. The run therefore says what it
 * needs and keeps running, so an operator sees a live process and one line of
 * diagnostics instead of a silent success.
 */
function runWithoutHost(): void {
  process.stderr.write(
    "core entry: no IPC channel; this child is forked by the extension host and cannot serve a bare run\n",
  );

  setInterval(() => undefined, IDLE_INTERVAL_MS);
}

/** The process entry: a forked child runs the loop, a bare run explains itself. */
function main(): void {
  if (process.channel === undefined) {
    runWithoutHost();
    return;
  }

  runCoreMain(createWiring());
}

main();
