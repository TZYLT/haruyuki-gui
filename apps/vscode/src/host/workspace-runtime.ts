import { isAbsolute } from "node:path";
import type { CommandReply } from "@haruyuki/core";

import type { WorkspaceConnection, WorkspaceRuntime } from "./controller-contract.js";
import type { CoreHost } from "./core-host.js";
import type { ShellLog } from "./log.js";
import { canonicalHomeKey } from "./settings-first-tier.js";

interface WorkspaceRuntimeOptions {
  readonly connection: () => WorkspaceConnection;
  readonly connect: (retry?: boolean) => Promise<void>;
  readonly available: () => boolean;
  readonly core: Pick<CoreHost, "invoke" | "onFrame">;
  readonly log: Pick<ShellLog, "failure">;
}

interface WorkspaceRuntimeAssembly extends WorkspaceRuntime {
  notify(): void;
  dispose(): void;
}

const unavailable: CommandReply = { ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE" };

export function createWorkspaceRuntime(options: WorkspaceRuntimeOptions): WorkspaceRuntimeAssembly {
  const listeners = new Set<() => void>();

  return {
    connection: options.connection,
    async connect(retry) {
      if (options.available()) await options.connect(retry);
      return options.connection();
    },
    async invoke(home, call) {
      const before = options.connection();
      if (
        !options.available() ||
        before.phase !== "connected" ||
        (before.home !== home && (!isAbsolute(home) || before.home !== canonicalHomeKey(home)))
      ) {
        return unavailable;
      }

      const reply = await options.core.invoke(call);
      const after = options.connection();
      return options.available() &&
        after.phase === "connected" &&
        after.home === before.home &&
        after.generation === before.generation
        ? reply
        : unavailable;
    },
    onConnectionChanged(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    onFrame(listener) {
      return options.core.onFrame((frame) => {
        if (options.available()) listener(frame, options.connection());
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
    dispose() {
      listeners.clear();
    },
  };
}
