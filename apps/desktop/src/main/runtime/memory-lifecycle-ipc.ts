/**
 * The store-lifecycle half of the desktop memory route.
 *
 * ## What this module owns
 *
 * `memory-ipc.ts` owns attribution: it re-resolves the pane claim, derives the
 * agent from it, and refuses anything the page did not confirm. This module owns
 * what the nine lifecycle operations mean once the agent is known: encode the
 * request for one port, run it once, and classify what came back. It contains no
 * capability literal, so the wiring that composes the shared data plane passes
 * the eight functions in and this module never reaches the engine itself.
 *
 * ## Why the preview has no confirmation and the writes do
 *
 * `plan-reset` only reads: it states the agent, the file count and the backup
 * root without creating anything, so a reader may open it freely and cancel it
 * with no effect. Every verb that changes the store — disable, reset and the four
 * remote writes — is confirmed by the page, and the route refuses an
 * unconfirmed one before a port is called.
 *
 * ## What a confirmation carries
 *
 * A reset confirmation carries the plan it was shown, so the orchestrator can
 * refuse a target that changed while the reader was deciding. The plan travels
 * as plain data through the renderer; the input is re-read and validated here
 * before it reaches the backup flow, because the payload is untrusted.
 */

import type {
  MemoryLifecycleOperation,
  MemoryLifecycleRunOutcome,
  MemoryResetRunPlan,
} from "../../shared/channels/memory.js";

/** The nine operations this half answers. */
export const MEMORY_LIFECYCLE_OPERATIONS = [
  "enable",
  "disable",
  "sync",
  "plan-reset",
  "reset",
  "remote-status",
  "remote-set",
  "remote-unset",
  "remote-push",
] as const satisfies readonly MemoryLifecycleOperation[];

/** @param value any value @returns whether it is a lifecycle operation */
export function isMemoryLifecycleOperation(value: unknown): value is MemoryLifecycleOperation {
  return (
    typeof value === "string" && (MEMORY_LIFECYCLE_OPERATIONS as readonly string[]).includes(value)
  );
}

/**
 * The lifecycle verbs that change the store.
 *
 * The page confirms every one of them; `enable`, `sync`, `plan-reset` and
 * `remote-status` do not need it (they state a store or read it).
 *
 * @param operation one lifecycle operation
 * @returns whether the route requires the page's own confirmation
 */
export function lifecycleRequiresConfirmation(operation: MemoryLifecycleOperation): boolean {
  switch (operation) {
    case "disable":
    case "reset":
    case "remote-set":
    case "remote-unset":
    case "remote-push":
      return true;
    default:
      return false;
  }
}

/** One settled lifecycle request: the facts it reported, or a refusal. */
export type MemoryLifecyclePortResult =
  | { readonly ok: true; readonly outcome: MemoryLifecycleRunOutcome }
  | { readonly ok: false; readonly code: string; readonly message: string };

/** One settled plan request. */
export type MemoryLifecyclePlanResult =
  | { readonly ok: true; readonly plan: MemoryResetRunPlan }
  | { readonly ok: false; readonly code: string; readonly message: string };

/**
 * The eight lifecycle functions the wiring composes.
 *
 * Every one is told which agent to act on by the route, never by the page. A
 * reset is told the plan it was confirmed with, so the backup flow can refuse a
 * store that moved since.
 */
export interface MemoryLifecyclePorts {
  readonly enable: (agentId: string) => Promise<MemoryLifecyclePortResult>;
  readonly disable: (agentId: string) => Promise<MemoryLifecyclePortResult>;
  readonly sync: (agentId: string) => Promise<MemoryLifecyclePortResult>;
  readonly planReset: (agentId: string) => Promise<MemoryLifecyclePlanResult>;
  readonly reset: (
    agentId: string,
    expected: MemoryResetRunPlan,
  ) => Promise<MemoryLifecyclePortResult>;
  readonly remoteStatus: (agentId: string) => Promise<MemoryLifecyclePortResult>;
  readonly remoteSet: (agentId: string, url: string) => Promise<MemoryLifecyclePortResult>;
  readonly remoteUnset: (agentId: string) => Promise<MemoryLifecyclePortResult>;
  readonly remotePush: (agentId: string) => Promise<MemoryLifecyclePortResult>;
}

/** The lifecycle reply the route forwards, before it is wrapped in an envelope. */
export type MemoryLifecycleRun =
  | {
      readonly kind: "outcome";
      readonly operation: MemoryLifecycleOperation;
      readonly outcome: MemoryLifecycleRunOutcome;
    }
  | {
      readonly kind: "plan";
      readonly operation: "plan-reset";
      readonly plan: MemoryResetRunPlan;
    }
  | { readonly kind: "failed"; readonly code: string; readonly message: string };

/** Read the plan a reset confirmation was shown, or `null` when unreadable. */
function readPlan(value: unknown): MemoryResetRunPlan | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const agentId = record["agentId"];
  const repoPresent = record["repoPresent"];
  const files = record["files"];
  const storeEnabled = record["storeEnabled"];
  const backupRoot = record["backupRoot"];
  if (typeof agentId !== "string" || agentId === "" || agentId.length > 256) return null;
  if (typeof repoPresent !== "boolean") return null;
  if (files !== null && (typeof files !== "number" || !Number.isSafeInteger(files))) return null;
  if (storeEnabled !== null && typeof storeEnabled !== "boolean") return null;
  if (typeof backupRoot !== "string" || backupRoot === "") return null;
  return { agentId, repoPresent, files, storeEnabled, backupRoot };
}

/**
 * Read the URL a remote set carries.
 *
 * The shared data plane applies the length and line rules again; this guard only
 * refuses a value that is not text at all, so a caller's mistake never reaches a
 * port as `undefined`.
 *
 * @param raw the payload's `url` member
 * @returns the text, or `null`
 */
export function readRemoteSetUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  return raw;
}

/**
 * Run one lifecycle operation once and answer with its facts.
 *
 * One attempt, no retry: a retried reset is a second store replacement the reader
 * did not confirm. A port that throws is a wiring fault and answers
 * `transport-failed` rather than escaping.
 *
 * @param ports the composed lifecycle functions
 * @param operation the decoded operation
 * @param input the operation's own members (`url` for a remote set, the plan for a reset)
 * @param agentId the agent the verified claim named
 * @returns the reply the route forwards
 */
export async function runMemoryLifecycleOperation(
  ports: MemoryLifecyclePorts,
  operation: MemoryLifecycleOperation,
  input: { readonly url?: unknown; readonly plan?: unknown },
  agentId: string,
): Promise<MemoryLifecycleRun> {
  try {
    switch (operation) {
      case "enable":
        return outcomeOf(operation, await ports.enable(agentId));
      case "disable":
        return outcomeOf(operation, await ports.disable(agentId));
      case "sync":
        return outcomeOf(operation, await ports.sync(agentId));
      case "remote-status":
        return outcomeOf(operation, await ports.remoteStatus(agentId));
      case "remote-unset":
        return outcomeOf(operation, await ports.remoteUnset(agentId));
      case "remote-push":
        return outcomeOf(operation, await ports.remotePush(agentId));
      case "remote-set": {
        const url = readRemoteSetUrl(input.url);
        if (url === null) {
          return {
            kind: "failed",
            code: "invalid-request",
            message: "a remote set needs a URL",
          };
        }
        return outcomeOf(operation, await ports.remoteSet(agentId, url));
      }
      case "plan-reset": {
        const answered = await ports.planReset(agentId);
        return answered.ok
          ? { kind: "plan", operation: "plan-reset", plan: answered.plan }
          : { kind: "failed", code: answered.code, message: answered.message };
      }
      case "reset": {
        const plan = readPlan(input.plan);
        if (plan === null) {
          return {
            kind: "failed",
            code: "invalid-request",
            message: "a reset needs the plan it was confirmed with; open the confirmation again",
          };
        }
        return outcomeOf(operation, await ports.reset(agentId, plan));
      }
    }
  } catch {
    return {
      kind: "failed",
      code: "transport-failed",
      message: "the memory lifecycle action failed before it could answer",
    };
  }
}

/** Turn one port answer into the route's reply. */
function outcomeOf(
  operation: MemoryLifecycleOperation,
  answered: MemoryLifecyclePortResult,
): MemoryLifecycleRun {
  return answered.ok
    ? { kind: "outcome", operation, outcome: answered.outcome }
    : { kind: "failed", code: answered.code, message: answered.message };
}
