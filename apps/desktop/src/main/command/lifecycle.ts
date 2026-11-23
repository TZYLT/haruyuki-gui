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
import type { CommandCall, CommandReply, MergerChange } from "@haruyuki/core";

import { createCommandService, type CommandService } from "./service.js";
import { registerCommandIpc } from "./register.js";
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

/** Wire the command channel and its per-engine service. */
export function createCommandLifecycle(options: CommandLifecycleOptions): CommandLifecycle {
  let service: CommandService | null = null;

  const disposeIpc = registerCommandIpc({
    ipc: options.ipc,
    invoke: (call: unknown) => invokeOrRefuse(service, call),
  });

  let disposed = false;

  return {
    onHost(host) {
      if (disposed) return;

      service?.dispose();
      service = createCommandService({
        engine: host.engine,
        send: options.send,
        ...(options.log === undefined ? {} : { log: options.log }),
        ...(options.onMergerChange === undefined ? {} : { onMergerChange: options.onMergerChange }),
        ...(options.onContentChange === undefined
          ? {}
          : { onContentChange: options.onContentChange }),
        ...(options.logRawFrames === undefined ? {} : { logRawFrames: options.logRawFrames }),
      });
    },
    invoke(call) {
      return invokeOrRefuse(service, call);
    },
    dispose() {
      if (disposed) return;

      disposed = true;
      disposeIpc();
      service?.dispose();
      service = null;

      // Last, and once: the service is already gone, so the rest of the shell
      // cannot see a half-disposed command path. `disposed` above is what makes
      // this happen exactly once, the same flag the idempotency rests on.
      options.onDispose?.();
    },
  };
}
