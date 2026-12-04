/**
 * The child's mod command route: the catalog it reads and the socket it writes on.
 *
 * Why this is beside the entry rather than in it
 *   The route is a composition, and the entry already composes five others. What
 *   the route needs is narrow -- the session store's catalog, the engine facade's
 *   live readiness and handshake answer, and the one channel pool the engine
 *   lifetime owns -- so keeping it here leaves the entry to do what only it does:
 *   start the engine, wire the command service and answer the pipe's messages.
 *
 * Why the pool is returned with the channel
 *   The command service and this route must share one pool: a second pool would
 *   be a second socket per agent, and the mod command would travel on a
 *   connection the dispatcher never opened. The route builds the pool and hands
 *   it back, so the caller passes the same object to both.
 *
 * Why readiness and the handshake answer are functions
 *   `mod.command.receipts` is a fact about the *current* connection. A captured
 *   boolean would let a run proceed on an engine build that has since been
 *   replaced, or wait for an answer only the old build promised. Both are read at
 *   the moment the shared actions ask, never remembered.
 *
 * What this module deliberately does not do
 *   It decides nothing: the shared actions own every gate and the outcome's three
 *   states. It opens no timer, retries nothing and holds no request id.
 */

import {
  createModCommandChannel,
  createWiredChannelPool,
  type ChannelPool,
  type Engine,
  type ModCatalog,
  type ModCatalogSnapshot,
  type ModCommandChannel,
} from "@haruyuki/core";

import type { SessionChannel } from "./session-channel.js";
import type { ModCommandAnswer, ModCommandInvoker } from "./main.js";
import type { ModCommandInvoke } from "./mod-command-messages.js";

/**
 * The catalog this route reads when the session store has not been built.
 *
 * The store creates its catalog during construction and the channel hands it out
 * before any engine starts, so this is a guard for a wiring fault rather than a
 * state the product reaches. It answers "nothing declared" and never throws.
 */
const NO_MOD_CATALOG: ModCatalog = Object.freeze({
  connection: 0,
  snapshotOf: () => null,
  subscribe: (
    _target: { readonly agentId: string; readonly conversationId: string },
    listener: (snapshot: ModCatalogSnapshot | null) => void,
  ) => {
    listener(null);

    return () => undefined;
  },
});

/** What one engine lifetime's mod route owns. */
export interface EngineModCommandRoute {
  /** The pool both the command service and the mod route travel on. */
  readonly pool: ChannelPool;
  /** The route itself, fenced to this engine's connection. */
  readonly mods: ModCommandChannel;
}

/** What the route needs from the lifetime that owns it. */
export interface EngineModCommandRouteOptions {
  /**
   * Called when one agent's socket closes, after its declarations are withdrawn.
   *
   * The shell's own withdrawal -- the reload advertisement, a fresh device-status
   * ask -- is composed here rather than inside this file: the route owns the mod
   * half only, and the pool's close event is the one arrival both halves read.
   */
  readonly onAgentClosed?: (agentId: string) => void;
}

/**
 * Build the route over one started engine.
 *
 * @param session the process's session channel, which owns the catalog
 * @param engine the running facade, read for readiness and the handshake answer
 * @param options the shell's own close handling
 * @returns the shared pool and the route
 */
export function createEngineModCommandRoute(
  session: Pick<SessionChannel, "modCatalog">,
  engine: Engine,
  options: EngineModCommandRouteOptions = {},
): EngineModCommandRoute {
  /** A cell: the pool's close callback can fire before the channel is assigned. */
  let mods: ModCommandChannel | null = null;

  const pool = createWiredChannelPool(engine, {
    onClosed: (event) => {
      // The declarations this agent stated end with its socket, and a run already
      // in flight belongs to that ended link: withdrawing settles it as unknown
      // instead of reporting it as the current connection's answer.
      mods?.withdraw(event.agentId);
      options.onAgentClosed?.(event.agentId);
    },
  });

  mods = createModCommandChannel({
    catalog: session.modCatalog() ?? NO_MOD_CATALOG,
    engine: {
      ready: () => engine.state === "ready" && engine.appServerInfo !== null,
      appServerInfo: () => engine.appServerInfo,
    },
    // Resolved at send time, never at composition: a pool that outlived one
    // socket would otherwise keep writing onto the link that declared nothing.
    getChannel: (agentId) => pool.getChannel(agentId),
  });

  return { pool, mods };
}

/**
 * Answer one mod command ask from the route that is running now.
 *
 * The ask names the operation; the channel decides every gate and the shared
 * outcome carries the verdict. A child with no engine answers a refusal rather
 * than a fabricated reading, which is the one thing this seam may not do.
 *
 * @param mods the current engine lifetime's route, or `null` when none runs
 * @param invoke the narrowed ask
 * @returns the answer this process can state
 */
export async function answerModCommand(
  mods: ModCommandChannel | null,
  invoke: ModCommandInvoke,
): Promise<ModCommandAnswer> {
  if (mods === null) {
    return { ok: false, op: invoke.op, reason: "no engine is running in this child" };
  }

  if (invoke.op === "read") {
    const reading = mods.read(invoke.target);

    return {
      ok: true,
      op: "read",
      // The channel's "none" and the pipe family's "unstated" are the same fact
      // under two names; the page's three states are what crosses.
      reading: reading.kind === "none" ? { kind: "unstated" } : reading,
    };
  }

  return {
    ok: true,
    op: "run",
    outcome: await mods.run(
      {
        agentId: invoke.target.agentId,
        conversationId: invoke.target.conversationId,
        connection: invoke.connection,
      },
      invoke.declaration,
      invoke.args,
    ),
  };
}

/**
 * Build the seam the message loop injects.
 *
 * @param current reads the running engine's route, or `null` when none is
 * @returns the invite handler
 */
export function createModCommandInvoker(
  current: () => ModCommandChannel | null,
): ModCommandInvoker {
  return (invoke: ModCommandInvoke): Promise<ModCommandAnswer> =>
    answerModCommand(current(), invoke);
}
