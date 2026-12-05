import { isAbsolute } from "node:path";
import type { CommandReply } from "@haruyuki/core";

import type { WorkspaceConnection, WorkspaceRuntime } from "./controller-contract.js";
import type { CoreHost } from "./core-host.js";
import type { ShellLog } from "./log.js";
import { canonicalHomeKey } from "./settings-first-tier.js";
import { STATUS_STATES, type StatusState } from "./status.js";

interface WorkspaceRuntimeOptions {
  readonly connection: () => WorkspaceConnection;
  readonly connect: (retry?: boolean) => Promise<void>;
  readonly available: () => boolean;
  readonly core: Pick<CoreHost, "invoke" | "onFrame" | "sessionRequest" | "stampFrames">;
  readonly log: Pick<ShellLog, "failure">;
}

interface WorkspaceRuntimeAssembly extends WorkspaceRuntime {
  notify(): void;
  agentCreated(agentId: string): void;
  dispose(): void;
}

const unavailable: CommandReply = { ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE" };

/** The status words a stamp's phase is checked against. */
const STATUS_NAMES: ReadonlySet<string> = new Set<string>(STATUS_STATES);

/** @param value one word @returns whether it is a status state */
function isStatusState(value: string): value is StatusState {
  return STATUS_NAMES.has(value);
}

/**
 * Read one frame stamp back as the connection the frame was accepted under.
 *
 * The host reads the stamp when it takes the frame off the pipe, so this is the
 * connection that was live *then*. A frame can reach a listener after that
 * connection has been replaced, and it still belongs to the old one: handing it
 * the connection that is current now is the mis-stamp every listener's own
 * generation fence exists to catch.
 *
 * @param stamp the value the host read for the frame at acceptance
 * @returns the connection, or `null` when the value is not one
 */
function stampedConnection(stamp: unknown): WorkspaceConnection | null {
  if (typeof stamp !== "object" || stamp === null) return null;

  const value = stamp as Readonly<Record<string, unknown>>;
  const home = value["home"];
  const generation = value["generation"];
  const phase = value["phase"];

  if (typeof home !== "string" || home === "") return null;
  if (typeof generation !== "number" || !Number.isSafeInteger(generation) || generation < 1) {
    return null;
  }
  if (typeof phase !== "string" || !isStatusState(phase)) return null;

  return { home, generation, phase };
}

export function createWorkspaceRuntime(options: WorkspaceRuntimeOptions): WorkspaceRuntimeAssembly {
  const listeners = new Set<() => void>();
  const agentListeners = new Set<(agentId: string) => void>();

  // A frame's connection is the one that was live when the core host accepted it
  // from the pipe, not the one live when the listener runs. The host is told
  // how to read that connection here, and tags every frame with it at
  // acceptance; a frame that arrives across a reconnect is then still delivered
  // as the old connection, so each consumer's fence sees the frame it got.
  // A host without the seam keeps the older reading below the listener call.
  const releaseStamps = options.core.stampFrames?.(options.connection);

  function readyFor(home: string, connection: WorkspaceConnection): boolean {
    return (
      options.available() &&
      connection.phase === "connected" &&
      (connection.home === home || (isAbsolute(home) && connection.home === canonicalHomeKey(home)))
    );
  }

  return {
    connection: options.connection,
    async connect(retry) {
      if (options.available()) await options.connect(retry);
      return options.connection();
    },
    async invoke(home, call) {
      const before = options.connection();
      if (!readyFor(home, before)) return unavailable;

      const reply = await options.core.invoke(call);
      const after = options.connection();
      return options.available() &&
        after.phase === "connected" &&
        after.home === before.home &&
        after.generation === before.generation
        ? reply
        : unavailable;
    },
    sessionRequest(home, payload) {
      return readyFor(home, options.connection()) && options.core.sessionRequest(payload);
    },
    onConnectionChanged(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    onAgentCreated(listener) {
      agentListeners.add(listener);
      return () => {
        agentListeners.delete(listener);
      };
    },
    onFrame(listener) {
      return options.core.onFrame((frame, stamp) => {
        if (!options.available()) return;

        // A stamp that cannot be read is not a reason to fall back to the live
        // connection: that fallback is the mis-stamp this method exists to stop.
        const connection =
          releaseStamps === undefined ? options.connection() : stampedConnection(stamp);

        if (connection === null) {
          options.log.failure(
            "WORKSPACE_FRAME_STAMP_UNREADABLE",
            new Error("the core host stamped a frame with a value that is not a connection"),
          );

          return;
        }

        listener(frame, connection);
      });
    },
    notify() {
      for (const listener of [...listeners]) {
        try {
          listener();
        } catch (error) {
          options.log.failure("WORKSPACE_CONNECTION_LISTENER_FAILED", error);
        }
      }
    },
    agentCreated(agentId) {
      for (const listener of [...agentListeners]) {
        try {
          listener(agentId);
        } catch (error) {
          options.log.failure("WORKSPACE_AGENT_LISTENER_FAILED", error);
        }
      }
    },
    dispose() {
      releaseStamps?.();
      listeners.clear();
      agentListeners.clear();
    },
  };
}
