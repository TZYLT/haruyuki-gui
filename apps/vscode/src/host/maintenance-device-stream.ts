/**
 * The extension host's device-process change stream: one control frame in, one
 * `MergerChange` out, for the shared maintenance projection.
 *
 * Why this adapter exists
 *   `readBackgroundProcesses` in `@haruyuki/core` projects a background-process
 *   list from a `state.device` change, and that is exactly what the desktop's
 *   main process hands it. In this shell the merger lives in the core child, so
 *   the child forwards the one device view that route needs as a control frame
 *   (`../shared/device-processes-frame.ts`). This module restores the change the
 *   projection expects and publishes it as the stream the maintenance wiring
 *   already takes. The projection stays the only reader of the payload: nothing
 *   here decodes a process, sorts a row or invents an empty list.
 *
 * Why a frame from another connection is dropped
 *   The pipe outlives a child restart. A device update that arrived on the
 *   child before the current one belongs to a connection the route is no longer
 *   fenced against, so answering a fresh read with it would describe an engine
 *   that is gone. The frame carries no generation of its own; the connection it
 *   arrived on is the handle (`onFrame` hands both), and it is compared with the
 *   live connection before the change is published. The workspace runtime reads
 *   that connection where the host accepts the frame, so a frame delivered after
 *   a restart is still named by the connection it actually came on.
 *
 * Why a malformed frame publishes nothing
 *   A frame that is not JSON, not this type, or lacking the pair this host files
 *   changes under is not evidence of anything. The forced replay's deadline is
 *   then the answer, which the shared projection reports as unknown -- never as
 *   a list.
 */

import type { BackgroundChangeStream, MergerChange } from "@haruyuki/core";

import {
  DEVICE_PROCESSES_FRAME_TYPE,
  deviceProcessesBodyOf,
} from "../shared/device-processes-frame.js";
import {
  messageOf,
  type AgentCommandConnection,
  type AgentCommandFrame,
  type AgentCommandLog,
} from "./agent-command-wire.js";

/** The live connection this host is serving, as the adapter fences frames by. */
export interface DeviceStreamConnection {
  readonly home: string;
  readonly generation: number;
}

/** What the adapter needs from the extension host. */
export interface DeviceProcessesStreamDeps {
  /** Observe the child's control frames, with the connection they arrived on. */
  readonly onFrame: (
    listener: (frame: AgentCommandFrame, connection: AgentCommandConnection) => void,
  ) => () => void;
  /** The connection this host is serving now, or `null` before one is live. */
  readonly current: () => DeviceStreamConnection | null;
  /** Diagnostic sink; codes only. */
  readonly log?: AgentCommandLog;
}

/** The stream the maintenance route reads, with its teardown. */
export interface DeviceProcessesStream {
  /** The change stream `readBackgroundProcesses` subscribes to. */
  readonly changes: BackgroundChangeStream;
  /** Release the frame subscription and forget every listener. */
  dispose(): void;
}

/** @param connection a frame's connection @returns whether it names a real activation */
function isUsable(connection: AgentCommandConnection): boolean {
  return (
    typeof connection.home === "string" &&
    connection.home !== "" &&
    Number.isSafeInteger(connection.generation) &&
    connection.generation >= 1
  );
}

/**
 * Build the device-process change stream over this host's frame pipe.
 *
 * @param deps the frame subscription, the live connection and the log sink
 * @returns the stream and its teardown
 */
export function createDeviceProcessesStream(
  deps: DeviceProcessesStreamDeps,
): DeviceProcessesStream {
  const listeners = new Set<(change: MergerChange) => void>();
  let disposed = false;

  const report = (code: string): void => {
    try {
      deps.log?.(code, {});
    } catch {
      // A diagnostic sink must never cost a frame.
    }
  };

  const off = deps.onFrame((frame, connection) => {
    if (disposed) return;

    const message = messageOf(frame);

    if (message === null || message["t"] !== DEVICE_PROCESSES_FRAME_TYPE) return;

    const body = deviceProcessesBodyOf(message["body"]);

    if (body === null) {
      report("MAINTENANCE_DEVICE_FRAME_UNREADABLE");

      return;
    }

    const live = deps.current();

    if (
      live === null ||
      !isUsable(connection) ||
      connection.home !== live.home ||
      connection.generation !== live.generation
    ) {
      // A frame from a replaced child cannot answer a read made on this one.
      report("MAINTENANCE_DEVICE_FRAME_STALE");

      return;
    }

    // The change the child's merger would have published for this frame: the
    // same kind and the same value, with the base fields filed under the pair
    // the frame names. The projection reads only `kind` and `value`.
    const change = {
      authorAgentId: body.runtime.agent_id,
      runtimeAgentId: body.runtime.agent_id,
      subagentId: null,
      conversationId: body.runtime.conversation_id,
      at: Date.now(),
      kind: "state.device",
      value: body,
    } as MergerChange;

    for (const listener of [...listeners]) {
      try {
        listener(change);
      } catch {
        // One subscriber's failure must not cost the next subscriber the frame.
      }
    }
  });

  return {
    changes: {
      subscribe(callback: (change: MergerChange) => void): () => void {
        listeners.add(callback);

        return () => {
          listeners.delete(callback);
        };
      },
    },

    dispose(): void {
      if (disposed) return;

      disposed = true;
      off();
      listeners.clear();
    },
  };
}
