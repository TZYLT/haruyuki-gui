/**
 * One engine lifetime: start it, wire the command service over it, release it.
 *
 * A ready engine has an endpoint, so the command pool is built right after the
 * start rather than on the first command. Everything that has to be released in
 * order -- the settings action host, the outlet, the service and the facade --
 * is returned as one handle whose `stop` is idempotent, because the message loop
 * releases a lifetime it may already have replaced.
 */

import { Engine } from "@haruyuki/core";
import type {
  AppServerInfo,
  HomeLockIdentity,
  MergerChange,
  ModCommandChannel,
} from "@haruyuki/core";
import { FRAME_PROTOCOL_VERSION } from "@haruyuki/protocol";

import type { VSCodeHostPortProxy } from "../host-port-proxy.js";
import { createCommandService, type CommandService } from "../command-service.js";
import { createFrameOutlet, type ServiceFrameOutlet } from "../frame-path.js";
import { explicitBackendOfHandshake } from "../ipc.js";
import type { CoreEngineBackend, CoreInit } from "../ipc.js";
import { createEngineModCommandRoute } from "../mod-command-route.js";
import { createPanelContent, type PanelContent } from "../panel-content.js";
import type { SessionChannel } from "../session-channel.js";
import { createCoreSettingsHost, type CoreSettingsHost } from "../settings-actions.js";
import { resolveSpawnSpec } from "./spawn.js";

/** Everything one engine lifetime owns, in the order it has to be released. */
export type EngineWiring = {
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
export function handshakeFacts(info: AppServerInfo | null): {
  readonly backend: CoreEngineBackend | null;
  readonly engineVersion?: string;
} {
  return {
    backend: explicitBackendOfHandshake(info?.raw ?? null),
    ...(info === null || info.engineVersion === "" ? {} : { engineVersion: info.engineVersion }),
  };
}

/**
 * The identity this child records when it claims the engine home.
 *
 * `hostPid` names the process that writes the holder record and keeps its
 * heartbeat fresh, which is this process: `Engine` runs here and its beat timer
 * runs here. The desktop shell records its own main process for the same reason.
 * Naming the parent instead would name a process that never beats -- after this
 * child died the claim would still read as alive, and the window could not
 * restart its own engine until the whole stale window elapsed.
 *
 * Exported so the choice is asserted in a test rather than living only in the
 * call site.
 *
 * @returns the identity handed to the engine's home claim
 */
export function engineHomeClaimIdentity(): HomeLockIdentity {
  return { shell: "vscode", hostPid: process.pid };
}

/**
 * Start one engine and wire the command service over it.
 *
 * @param init the host's `init`, which names the engine and its directories
 * @param port the proxy over the host pipe
 * @param session the session channel this engine's frames are folded into
 * @param generation the settings generation this lifetime is checked against
 * @param scope the pair the host verified as active
 * @param onAgentSocketClosed called when one agent's socket ends, so the shell
 *        can ask that runtime again on the next connection
 * @returns the wiring for this lifetime
 */
export async function startEngineWiring(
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
    // The claim and the beat that keeps it fresh are this process's (see
    // `engineHomeClaimIdentity`): the record names the process the holder
    // contract means, not a parent that never beats for it.
    identity: engineHomeClaimIdentity(),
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
