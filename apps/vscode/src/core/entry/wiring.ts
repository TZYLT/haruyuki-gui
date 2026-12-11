/**
 * The three seams of the message loop, wired to this process's own machinery.
 *
 * The loop in `./main.ts` deliberately starts no engine, because every outside
 * ability arrives as an argument: that keeps the lifecycle testable in a plain
 * Node process. This module is where those arguments are built, once per
 * process, and it is also where the process-wide session store lives -- the
 * store outlives every engine on purpose, because a rebuilt engine is a new
 * source of the same state and a replaced store would blank the panel's badges
 * for as long as the new one takes to re-report them.
 *
 * The engine start itself is in `./entry/engine-wiring.ts`; this file owns the
 * lifetime boundary between it and the message loop, including which
 * generation's bookkeeping is current.
 */

import type { CommandReply } from "@haruyuki/core";

import type { CoreInit } from "../ipc.js";
import type { VSCodeHostPortProxy } from "../host-port-proxy.js";
import { createSettingsRequestBuffer } from "../settings-request-buffer.js";
import { createSessionChannel, type SessionChannel } from "../session-channel.js";
import { fileContextWrites } from "../context-writes.js";
import { createModCommandInvoker } from "../mod-command-route.js";
import { createUsagePort } from "../usage-port.js";
import type {
  CommandInvoker,
  CoreEngine,
  EngineStarter,
  ModCommandInvoker,
  SecureStore,
  SessionRequestConsumer,
} from "../main.js";
import { handshakeFacts, startEngineWiring, type EngineWiring } from "./engine-wiring.js";
import { createPort } from "./spawn.js";
import { createReloadSync } from "./reload-sync.js";

/** The seams one process lifetime hands the message loop. */
export interface CoreWiring {
  readonly startEngine: EngineStarter;
  readonly invokeCommand: CommandInvoker;
  readonly modCommand: ModCommandInvoker;
  readonly secureStore: SecureStore;
  readonly onSessionRequest: SessionRequestConsumer;
  readonly onSessionScope: (agentId: string | null, conversationId: string | null) => void;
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
export function createWiring(): CoreWiring {
  let port: VSCodeHostPortProxy | null = null;
  let current: EngineWiring | null = null;

  const reload = createReloadSync({ currentEngine: () => current });

  /**
   * One session store for this process, built before any engine exists.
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
      reload.note(interest);
    },
    onAgentUninterest: (instanceId) => {
      reload.release(instanceId);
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
      (agentId) => reload.socketClosed(agentId),
    );
    current = wiring;

    // A new engine is a new generation of every interest: what the previous one
    // advertised is gone, so each binding has to be asked for again. Reset
    // before the replay, or the records of the previous generation would answer
    // for this one and the panel would keep the old engine's silence.
    reload.beginRound();

    // The host can begin asking as soon as its document boots, while this start
    // was still building the wiring. Replay those requests only after the new
    // generation is set: a request stamped with the host's generation must agree
    // with the one this action host will check it against.
    settingsRequests.flush(wiring.settings);
    reload.clearPending();

    // The facade reports its own ending before the host learns of it. Bumping
    // the generation here means a late answer from the dead engine cannot mark
    // the next one as already asked.
    wiring.engine.onState((state) => {
      if (state !== "closed" && state !== "failed") return;

      reload.beginRound();
      reload.clearPending();
    });

    // Every panel that asked before this engine existed now has a service to
    // open its binding on, in the order the engine needs: the service is built
    // and attached above, and this only replays the interest it never heard.
    reload.replay();

    // Captured with this connection and reported on the handle that owns it: the
    // host receives the backend and build the handshake named, and loses them when
    // this handle is replaced or stopped.
    const handshake = handshakeFacts(wiring.engine.appServerInfo);

    return {
      stop: async (): Promise<void> => {
        await wiring.stop();
        current = null;
        settingsRequests.clear();
        reload.beginRound();
        reload.clearPending();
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
