/**
 * The lifetime of the command path in the shell.
 *
 * The engine arrives after the window is created, so the IPC channel must exist
 * before there is a service to answer it, and the service must be rebuilt if the
 * runtime hands over a new engine. Keeping that ordering here leaves `main.ts`
 * as a composition root and keeps the "one pool per engine" rule in one place.
 *
 * The IPC registration deliberately outlives a service: a click during startup
 * gets `COMMAND_CHANNEL_UNAVAILABLE`, not a missing-handler rejection.
 */

import type { IpcMain } from "electron";

import type { Frame } from "@haruyuki/protocol";
import type {
  CommandCall,
  CommandReply,
  CommandRequest,
  CommandResult,
  MergerChange,
  ModCommandEngineFacts,
} from "@haruyuki/core";

import { createCommandService, type CommandService } from "./service.js";
import { registerCommandIpc, type CommandAuthorize } from "./register.js";
import type { EngineHost } from "../supervision/engine-host.js";

/** What the composition root supplies once per app. */
export interface CommandLifecycleOptions {
  readonly ipc: IpcMain;
  readonly send: (frame: Frame) => void;
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
  /**
   * The consumer for every merged change, forwarded to each service this
   * lifecycle builds.
   *
   * The service is rebuilt whenever the runtime hands over a new engine, so a
   * consumer installed once here is the only way the second engine's changes
   * reach it. Passing it per call instead would leave the rebuild to whoever
   * remembers.
   */
  readonly onMergerChange?: (change: MergerChange) => void;
  /**
   * The consumer that turns merged changes into drawable blocks.
   *
   * Forwarded exactly like the store's consumer above, and for the same reason:
   * the service is rebuilt whenever the shell gets a new engine, so a consumer
   * installed once here survives that rebuild and one installed per call would
   * not.
   */
  readonly onContentChange?: (change: MergerChange) => void;
  /**
   * Told when the engine this service was built for stops being usable.
   *
   * Forwarded to every service for the same reason the two consumers above are:
   * the service is rebuilt per engine, and a listener installed on the first one
   * would go silent when the second engine takes over. The lifecycle keeps the
   * invariant; the decision about what to invalidate belongs to whoever injected
   * it.
   */
  readonly onEngineGone?: (reason: "closed" | "failed") => void;
  /**
   * Told when one agent's socket closes while the engine is still up.
   *
   * Forwarded like the report above, and for the same reason: the pool that
   * reports it is built per engine, so a listener reached only through the first
   * service would stop hearing about the second engine's sockets.
   */
  readonly onAgentClosed?: (event: {
    readonly agentId: string;
    readonly reason: string;
    readonly requested: boolean;
  }) => void;
  /**
   * Consulted before the dispatcher sees an inbound call.
   *
   * Built once for the app lifetime, not per engine: the rule it encodes is about
   * which conversation a pane claims, and that fact is the shell's, not the
   * service's. Installing it per service would leave the check absent for the
   * window between one engine's disposal and the next one's build, which is
   * exactly when a stale claim could be spent.
   */
  readonly authorize?: CommandAuthorize;
  /**
   * Called at the start of every `onHost`, before the new service is built.
   *
   * The engine handover is the moment the previous engine's facts stop being
   * usable, and it happens here because this is the one call that knows a new
   * engine is taking over. Exposing it as a callback rather than reading the
   * session directly keeps this module free of the session's lifetime rules.
   */
  readonly onHostBegin?: () => void;
  /**
   * The engine became usable again inside the current host.
   *
   * Forwarded rather than interpreted: a handover ends a round here, while coming
   * back from an outage is the shell's business.
   */
  readonly onEngineReady?: () => void;
  /** Log every inbound frame before the merger reads it. */
  readonly logRawFrames?: boolean;
  /**
   * Release the rest of the shell when this lifecycle is disposed.
   *
   * This is not a command concern, and its presence here is not a design claim.
   * It exists because the shell's single teardown point (`will-quit`) already
   * calls `dispose()` on this lifecycle and on nothing else that is guaranteed
   * to exist: the layout and the bridge have their own handles, and the session
   * assembly is reachable only through the services that this lifecycle is built
   * beside. Adding a second teardown chain would mean another call in the
   * composition root, which is the file this assembly exists to keep small.
   *
   * Called once, after the service's own disposal, and only if `dispose()` was
   * not already called.
   */
  readonly onDispose?: () => void;
}

/** The handle `main.ts` keeps for the app's lifetime. */
export interface CommandLifecycle {
  /** Build the service for one engine; a previous service is disposed first. */
  onHost(host: EngineHost): void;
  /**
   * Invoke one command on the current engine.
   *
   * The renderer reaches commands through IPC; the main process needs the same
   * call for the things it does before a window exists (resolving which
   * conversation to show, for example). Refusing with the channel's own code
   * when there is no engine keeps one answer for "no command service" instead
   * of a second one owned by each caller.
   */
  invoke(call: unknown): Promise<CommandReply>;
  /**
   * Send one scoped request on the current engine's agent connection.
   *
   * The narrow sibling of {@link invoke} for the routes that need the engine's
   * own result correlated by the caller's request id (a runtime-declared mod
   * command, for one). The same reasoning applies as on
   * {@link CommandService.send}: the channel's id is preserved, and a request
   * whose connection moved while it was out is refused rather than attributed to
   * the new link.
   *
   * Answered with {@link COMMAND_SEND_UNAVAILABLE} when no engine has been
   * handed over yet, so a route registered before the runtime is up still has one
   * classified refusal instead of a missing handler.
   */
  send(request: CommandRequest): Promise<CommandResult>;
  /**
   * The live engine facts a mod command route reads.
   *
   * Built once for the app lifetime, because the route that consumes it is
   * registered once; every member resolves the current host at call time so a
   * handover or a reconnect is seen and not remembered.
   */
  readonly engineFacts: ModCommandEngineFacts;
  /** Remove the IPC handler, then dispose the service; idempotent. */
  dispose(): void;
}

/** Invoke the current service, or refuse the way the channel would. */
function invokeOrRefuse(service: CommandService | null, call: unknown): Promise<CommandReply> {
  return service === null
    ? Promise.resolve(COMMAND_UNAVAILABLE)
    : service.invoke(call as CommandCall);
}

/**
 * The refusal every caller gets when no engine has been started yet.
 *
 * Exported so the composition root can answer before there is a lifecycle at
 * all, without spelling a second refusal of its own.
 */
export const COMMAND_UNAVAILABLE: CommandReply = {
  ok: false,
  code: "COMMAND_CHANNEL_UNAVAILABLE",
};

/**
 * The refusal a channel send gives before any engine has been handed over.
 *
 * Exported for the same reason as {@link COMMAND_UNAVAILABLE}: a route that
 * exists from app start must answer with one classified value rather than reach
 * through a lifecycle that has no service yet. Frozen because it is handed to
 * callers that serialize it and must not be able to make every later refusal
 * carry their edit.
 */
export const COMMAND_SEND_UNAVAILABLE: CommandResult = Object.freeze({
  ok: false,
  error: Object.freeze({
    code: "NOT_CONNECTED",
    detail: "no engine connection is attached yet, so nothing was sent.",
  }),
});

/** Wire the command channel and its per-engine service. */
export function createCommandLifecycle(options: CommandLifecycleOptions): CommandLifecycle {
  let service: CommandService | null = null;
  /** The current host, so the engine facts read the engine that is live now. */
  let host: EngineHost | null = null;

  /**
   * The facts a mod command route reads.
   *
   * One object for the app lifetime rather than one per engine: the route is
   * registered once, and every read reaches through `host` to the engine of the
   * moment. A captured `Engine` would keep answering for a handover that already
   * happened.
   */
  const engineFacts: ModCommandEngineFacts = {
    ready: () => host?.engine.state === "ready",
    appServerInfo: () => host?.engine.appServerInfo ?? null,
  };

  const disposeIpc = registerCommandIpc({
    ipc: options.ipc,
    invoke: (call: unknown) => invokeOrRefuse(service, call),
    ...(options.authorize === undefined ? {} : { authorize: options.authorize }),
  });

  let disposed = false;

  return {
    onHost(next) {
      if (disposed) return;

      // Before the previous service is torn down and before the new one exists:
      // an engine round ends here, so anything the last round advertised is
      // invalid from this point on.
      options.onHostBegin?.();

      service?.dispose();
      host = next;
      service = createCommandService({
        engine: next.engine,
        send: options.send,
        ...(options.log === undefined ? {} : { log: options.log }),
        ...(options.onMergerChange === undefined ? {} : { onMergerChange: options.onMergerChange }),
        ...(options.onContentChange === undefined
          ? {}
          : { onContentChange: options.onContentChange }),
        ...(options.onEngineGone === undefined ? {} : { onEngineGone: options.onEngineGone }),
        ...(options.onEngineReady === undefined ? {} : { onEngineReady: options.onEngineReady }),
        ...(options.onAgentClosed === undefined ? {} : { onAgentClosed: options.onAgentClosed }),
        ...(options.logRawFrames === undefined ? {} : { logRawFrames: options.logRawFrames }),
      });
    },
    invoke(call) {
      return invokeOrRefuse(service, call);
    },
    send(request) {
      return service === null ? Promise.resolve(COMMAND_SEND_UNAVAILABLE) : service.send(request);
    },
    engineFacts,
    dispose() {
      if (disposed) return;

      disposed = true;
      disposeIpc();
      service?.dispose();
      service = null;
      host = null;

      // Last, and once: the service is already gone, so the rest of the shell
      // cannot see a half-disposed command path. `disposed` above is what makes
      // this happen exactly once, the same flag the idempotency rests on.
      options.onDispose?.();
    },
  };
}
