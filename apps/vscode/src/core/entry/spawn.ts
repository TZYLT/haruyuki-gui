/**
 * How this child process starts, and how it reaches, the engine it owns.
 *
 * The host hands the child the engine source (`dir`, `bundlePath`, `kind`) but
 * not the process description, and the pipe carries no message for one. Every
 * field of the spawn spec is therefore derived from data the host already sent:
 * the interpreter is this process's own binary, the working directory is the one
 * the host chose for this child and its engine, and the token file path is
 * appended by `Engine.start`, never the token itself.
 *
 * The host port proxy is built here too, over the real pipe. Its
 * `resolveSpawnSpec` member refuses by name because the provider lives in the
 * host process, and that refusal is what tells {@link resolveSpawnSpec} to
 * compose the spec locally.
 */

import type { EngineSpawnSpec } from "@haruyuki/core";

import {
  createVSCodeHostPortProxy,
  HostPortError,
  type HostPipe,
  type VSCodeHostPortProxy,
} from "../host-port-proxy.js";
import type { CoreInit, CorePaths } from "../ipc.js";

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
 * member therefore refuses by name, which is what {@link resolveSpawnSpec}
 * expects to hear.
 *
 * @param init the host's `init`, which carries the paths and the capabilities
 * @returns the port as this process sees it
 */
export function createPort(init: CoreInit): VSCodeHostPortProxy {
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
 * for one reason: the child is handed the engine source but not the process
 * description, and the pipe has no message for one. Every field here is
 * therefore derived from data the host already sent -- the interpreter is this
 * process's own binary, the working directory is the one the host chose for this
 * child and its engine -- and the token file path is appended by `Engine.start`,
 * never the token itself.
 *
 * A host that grows a spawn-spec message can delete this function; nothing else
 * reads it.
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
 * engine directory or a refused workspace is a real failure and must reach the
 * message loop as a failed start, because spawning a locally built spec in that
 * case would start the wrong process in a directory nobody chose.
 *
 * @param init the host's `init`
 * @param port the proxy over the host pipe
 * @returns the spec to spawn with
 */
export async function resolveSpawnSpec(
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
