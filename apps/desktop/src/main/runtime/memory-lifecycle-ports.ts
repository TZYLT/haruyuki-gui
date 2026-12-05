/**
 * The desktop's composition of the memory store-lifecycle data plane.
 *
 * ## What this module owns
 *
 * The shared lifecycle action owns what each request says and how its answer is
 * decoded; the shared backup flow owns the order of a reset (re-validate, copy,
 * read the copy back, reset). What neither owns is the host's pieces: the
 * filesystem store that takes the copy, the directory backups live under, and the
 * clock the deterministic path is derived from. This module joins them and hands
 * the route eight functions, so the route never names a capability and the shared
 * modules never import the shell.
 *
 * ## Why the preview and the reset read different things
 *
 * `planReset` sends two reads and nothing else, which is what makes opening the
 * confirmation free of side effects. `reset` is given the plan the reader
 * confirmed and re-validates the store against it before it copies anything, so a
 * store that moved in the meantime is refused instead of replaced.
 *
 * ## What a failure keeps
 *
 * Every failure is a value: the shared action's code and the engine's own
 * sentence travel to the route, which classifies them once. A reset that failed
 * after the copy keeps the copy's path in its answer, because that path is the
 * recoverable one.
 */

import {
  createMemoryLifecycleActions,
  planMemoryReset,
  resetMemoryWithBackup,
  type MemoryActions,
  type MemoryBackupStore,
  type MemoryFailure,
  type MemoryLifecycleActions,
  type MemoryResetDeps,
  type MemoryResetPlan,
  type MemorySend,
} from "@haruyuki/core";

import type {
  MemoryLifecycleOperation,
  MemoryLifecycleRunOutcome,
  MemoryResetRunPlan,
} from "../../shared/channels/memory.js";
import type {
  MemoryLifecyclePlanResult,
  MemoryLifecyclePortResult,
  MemoryLifecyclePorts,
} from "./memory-lifecycle-ipc.js";

/** What the composition needs from the process that owns it. */
export interface MemoryLifecyclePortsInput {
  /** The file-tree action, for the one read the reset preview reuses. */
  readonly memory: Pick<MemoryActions, "list">;
  /** The command sender every capability goes through. */
  readonly send: MemorySend;
  /** The directory backups are written under. */
  readonly backupRoot: string;
  /** The host's copy and read-back. */
  readonly store: MemoryBackupStore;
  /** The clock; defaults to the system one. */
  readonly now?: () => Date;
  /** Diagnostic sink; codes only, never a path or a claim. */
  readonly log?: (code: string) => void;
}

/** Turn one shared failure into the route's port shape. */
function failed(failure: MemoryFailure): MemoryLifecyclePortResult {
  return { ok: false, code: failure.code, message: failure.message };
}

/** Map one settled reading through its outcome projection. */
function mapped<T>(
  settled:
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly failure: MemoryFailure },
  project: (value: T) => MemoryLifecycleRunOutcome,
): MemoryLifecyclePortResult {
  return settled.ok ? { ok: true, outcome: project(settled.value) } : failed(settled.failure);
}

/**
 * Compose the eight lifecycle functions over the shared data plane.
 *
 * @param input the sender, the file action, the backup store and its root
 * @returns the functions the memory route mounts
 */
export function createMemoryLifecyclePorts(input: MemoryLifecyclePortsInput): MemoryLifecyclePorts {
  const log = input.log ?? ((): void => undefined);
  const now = input.now ?? ((): Date => new Date());
  const actions: MemoryLifecycleActions = createMemoryLifecycleActions({ send: input.send });

  const deps: MemoryResetDeps = {
    reads: {
      list: (request) => input.memory.list(request),
      remoteStatus: (request) => actions.remoteStatus(request),
    },
    actions: { sync: actions.sync, reset: actions.reset },
    store: input.store,
    backupRoot: input.backupRoot,
    now,
  };

  /** Project one shared plan into the payload the confirmation states. */
  const planOf = (plan: MemoryResetPlan): MemoryResetRunPlan => ({
    agentId: plan.agentId,
    repoPresent: plan.repoPresent,
    files: plan.files,
    storeEnabled: plan.storeEnabled,
    backupRoot: plan.backupRoot,
  });

  return {
    async enable(agentId) {
      return mapped(await actions.enable({ agentId }), (value) => ({
        kind: "enabled",
        memoryDirectory: value.memoryDirectory,
      }));
    },

    async disable(agentId) {
      return mapped(await actions.disable({ agentId }), (value) => ({
        kind: "disabled",
        memoryDirectory: value.memoryDirectory,
        filesKept: value.filesKept,
        gitHistoryKept: value.gitHistoryKept,
        commitsKept: value.commitsKept,
        unavailable: value.unavailable,
      }));
    },

    async sync(agentId) {
      return mapped(await actions.sync({ agentId }), (value) => ({
        kind: "synced",
        memoryDirectory: value.memoryDirectory,
        repoPresent: value.repoPresent,
        initialized: value.initialized,
        head: value.head,
        branch: value.branch,
        dirtyFiles: value.dirtyFiles,
        commits: value.commits,
        problems: value.problems,
      }));
    },

    async planReset(agentId): Promise<MemoryLifecyclePlanResult> {
      const settled = await planMemoryReset(deps, { agentId });
      return settled.ok
        ? { ok: true, plan: planOf(settled.value) }
        : { ok: false, code: settled.failure.code, message: settled.failure.message };
    },

    async reset(agentId, expected) {
      const outcome = await resetMemoryWithBackup(deps, { agentId, expected });

      if (!outcome.ok) {
        log("memory.lifecycle.reset-failed");
        return failed(outcome.failure);
      }

      return {
        ok: true,
        outcome: {
          kind: "reset",
          memoryDirectory: outcome.memoryDirectory,
          backupPath: outcome.backupPath,
          filesRemoved: outcome.reading.filesRemoved,
          initialized: outcome.reading.initialized,
          engineBackupPath: outcome.engineBackupPath,
          filesCopied: outcome.filesCopied,
        },
      };
    },

    async remoteStatus(agentId) {
      return mapped(await actions.remoteStatus({ agentId }), (value) => ({
        kind: "remote",
        configured: value.configured,
        url: value.url,
        pushLog: value.pushLog,
        repoPresent: value.repoPresent,
      }));
    },

    async remoteSet(agentId, url) {
      return mapped(await actions.remoteSet({ agentId, url }), (value) => ({
        kind: "remote-set",
        url: value.url,
      }));
    },

    async remoteUnset(agentId) {
      return mapped(await actions.remoteUnset({ agentId }), (value) => ({
        kind: "remote-unset",
        cleared: value.cleared,
        previousUrl: value.previousUrl,
      }));
    },

    async remotePush(agentId) {
      return mapped(await actions.remotePush({ agentId }), (value) => ({
        kind: "remote-push",
        ok: value.ok,
        branch: value.branch,
        url: value.url,
        output: value.output,
      }));
    },
  };
}

/** The operations this composition answers, for a caller that mounts a subset. */
export const MEMORY_LIFECYCLE_PORT_OPERATIONS: readonly MemoryLifecycleOperation[] = [
  "enable",
  "disable",
  "sync",
  "plan-reset",
  "reset",
  "remote-status",
  "remote-set",
  "remote-unset",
  "remote-push",
];
