/**
 * The renderer's lifecycle verbs, built over the pane's transport.
 *
 * ## Why this mapping exists
 *
 * The transport forwards the route's facts as unread records; the page draws typed
 * values. This module is the one place that turns one into the other, and it
 * refuses to guess: a member of the wrong type is an unreadable answer, not a
 * zero and not an empty string. That is the same rule the file readings follow.
 *
 * ## What a shell without the route gets
 *
 * The transport's lifecycle methods are optional. When none of them is present —
 * an older build, or a test double for the file tree alone — this module answers
 * `undefined` and the page draws no lifecycle section at all. A control is never
 * drawn disabled to stand in for a missing route.
 *
 * ## Why the reset plan is carried through unchanged
 *
 * The plan is what the confirmation states and what the host re-validates a reset
 * against. It is not re-derived here; a member that cannot be read refuses the
 * confirmation rather than producing a plan the host never stated.
 */

import type {
  MemoryLifecycleActions,
  MemoryLifecycleFailure,
  MemoryLifecycleFailureCode,
  MemoryLifecycleOutcome,
  MemoryLifecycleResult,
  MemoryResetPlanResult,
  MemoryResetPlanView,
} from "@haruyuki/ui";

import type {
  MemoryLifecycleTransportReply,
  MemoryResetPlanTransportReply,
  MemoryTransport,
  MemoryTransportFailure,
} from "./memory-transport.js";

/** The sentence for an answer whose facts could not be read. */
const UNREADABLE_FACT_TEXT = "the memory store answer could not be read";

/** @param value any value @returns whether it is a plain record */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns a string, or `null` */
function textOf(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** @param value any value @returns an optional string: `undefined` is omitted */
function optionalText(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  return value === null || typeof value === "string" ? value : undefined;
}

/** @param value any value @returns a non-negative integer, or `null` */
function countOf(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** Map one transport refusal onto the page's failure codes. */
function failureOf(failure: MemoryTransportFailure): MemoryLifecycleFailure {
  const message = failure.engineText ?? failure.detail;

  switch (failure.code) {
    case "invalid-request":
    case "invalid-path":
    case "outside-root":
      return { code: "invalid-request", message };
    case "permission-denied":
      return { code: "permission-denied", message };
    case "unsupported":
      return { code: "unsupported", message };
    case "backup-failed":
      return { code: "backup-failed", message };
    case "backup-unreadable":
      return { code: "backup-unreadable", message };
    case "target-changed":
      return { code: "target-changed", message };
    case "timeout":
    case "disconnected":
    case "transport-failed":
      return { code: "transport", message };
    default:
      return { code: "refused", message };
  }
}

/** Read one failure out of a settled transport answer. */
function resultOf(reply: MemoryLifecycleTransportReply): MemoryLifecycleResult {
  if (!reply.ok) return { ok: false, failure: failureOf(reply) };

  const outcome = outcomeOf(reply.outcome);
  return outcome === null
    ? { ok: false, failure: { code: "unknown", message: UNREADABLE_FACT_TEXT } }
    : { ok: true, outcome };
}

/**
 * Decode one outcome record into the facts the panel draws.
 *
 * @param raw the route's forwarded outcome
 * @returns the facts, or `null` when the shape is not one this build knows
 */
function outcomeOf(raw: Record<string, unknown>): MemoryLifecycleOutcome | null {
  const kind = raw["kind"];

  switch (kind) {
    case "enabled": {
      const directory = optionalText(raw["memoryDirectory"]);
      return directory === undefined ? null : { kind: "enabled", memoryDirectory: directory };
    }
    case "disabled": {
      const directory = optionalText(raw["memoryDirectory"]);
      const filesKept = countOf(raw["filesKept"]);
      const gitHistoryKept = raw["gitHistoryKept"];
      const commitsKept = raw["commitsKept"] === null ? null : countOf(raw["commitsKept"]);
      if (directory === undefined || filesKept === null || typeof gitHistoryKept !== "boolean") {
        return null;
      }
      if (raw["commitsKept"] !== null && commitsKept === null) return null;
      const unavailable = featuresOf(raw["unavailable"]);
      if (unavailable === null) return null;
      return {
        kind: "disabled",
        memoryDirectory: directory,
        filesKept,
        gitHistoryKept,
        commitsKept,
        unavailable,
      };
    }
    case "synced": {
      const directory = optionalText(raw["memoryDirectory"]);
      const repoPresent = raw["repoPresent"];
      const initialized = raw["initialized"];
      const head = optionalText(raw["head"]);
      const branch = optionalText(raw["branch"]);
      const dirtyFiles = countOf(raw["dirtyFiles"]);
      const commits = countOf(raw["commits"]);
      const problems = raw["problems"];
      if (directory === undefined || head === undefined || branch === undefined) return null;
      if (
        typeof repoPresent !== "boolean" ||
        typeof initialized !== "boolean" ||
        dirtyFiles === null ||
        commits === null ||
        !Array.isArray(problems) ||
        !problems.every((item) => typeof item === "string")
      ) {
        return null;
      }
      return {
        kind: "synced",
        memoryDirectory: directory,
        repoPresent,
        initialized,
        head,
        branch,
        dirtyFiles,
        commits,
        problems: problems as readonly string[],
      };
    }
    case "reset": {
      const directory = optionalText(raw["memoryDirectory"]);
      const backupPath = optionalText(raw["backupPath"]);
      const filesRemoved = countOf(raw["filesRemoved"]);
      const initialized = raw["initialized"];
      const engineBackupPath = optionalText(raw["engineBackupPath"]);
      const filesCopied = countOf(raw["filesCopied"]);
      if (
        directory === undefined ||
        backupPath === undefined ||
        engineBackupPath === undefined ||
        filesRemoved === null ||
        filesCopied === null ||
        typeof initialized !== "boolean"
      ) {
        return null;
      }
      return {
        kind: "reset",
        memoryDirectory: directory,
        backupPath,
        filesRemoved,
        initialized,
        engineBackupPath,
        filesCopied,
      };
    }
    case "remote": {
      const configured = raw["configured"];
      const url = optionalText(raw["url"]);
      const pushLog = textOf(raw["pushLog"]);
      const repoPresent = raw["repoPresent"];
      if (
        typeof configured !== "boolean" ||
        url === undefined ||
        pushLog === null ||
        typeof repoPresent !== "boolean"
      ) {
        return null;
      }
      return { kind: "remote", configured, url, pushLog, repoPresent };
    }
    case "remote-set": {
      const url = optionalText(raw["url"]);
      return url === undefined ? null : { kind: "remote-set", url };
    }
    case "remote-unset": {
      const cleared = raw["cleared"];
      const previousUrl = optionalText(raw["previousUrl"]);
      if (typeof cleared !== "boolean" || previousUrl === undefined) return null;
      return { kind: "remote-unset", cleared, previousUrl };
    }
    case "remote-push": {
      const ok = raw["ok"];
      const branch = optionalText(raw["branch"]);
      const url = optionalText(raw["url"]);
      const output = textOf(raw["output"]);
      if (typeof ok !== "boolean" || branch === undefined || url === undefined || output === null) {
        return null;
      }
      return { kind: "remote-push", ok, branch, url, output };
    }
    default:
      return null;
  }
}

/** Decode the unavailable-feature list. */
function featuresOf(
  raw: unknown,
): readonly { readonly feature: "reflection" | "memory_sync"; readonly reason: string }[] | null {
  if (!Array.isArray(raw)) return null;
  const features: { feature: "reflection" | "memory_sync"; reason: string }[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) return null;
    const feature = entry["feature"];
    const reason = entry["reason"];
    if ((feature !== "reflection" && feature !== "memory_sync") || typeof reason !== "string") {
      return null;
    }
    features.push({ feature, reason });
  }
  return features;
}

/** Decode one reset plan. */
function planOf(reply: MemoryResetPlanTransportReply): MemoryResetPlanResult {
  if (!reply.ok) return { ok: false, failure: failureOf(reply) };

  const plan = reply.plan;
  const agentId = textOf(plan["agentId"]);
  const repoPresent = plan["repoPresent"];
  const files = plan["files"] === null ? null : countOf(plan["files"]);
  const storeEnabledRaw = plan["storeEnabled"];
  const backupRoot = textOf(plan["backupRoot"]);

  const rejected = (): MemoryResetPlanResult => ({
    ok: false,
    failure: { code: "unknown", message: UNREADABLE_FACT_TEXT },
  });

  if (typeof repoPresent !== "boolean") return rejected();
  if (plan["files"] !== null && files === null) return rejected();
  if (storeEnabledRaw !== null && typeof storeEnabledRaw !== "boolean") return rejected();
  if (agentId === null || backupRoot === null) return rejected();
  const storeEnabled = storeEnabledRaw === null ? null : storeEnabledRaw;

  const view: MemoryResetPlanView = {
    agentId,
    repoPresent,
    files,
    storeEnabled,
    backupRoot,
  };
  return { ok: true, plan: view };
}

/** The failure code a method the transport does not carry would produce. */
export const NO_LIFECYCLE_ROUTE: MemoryLifecycleFailureCode = "unsupported";

/**
 * Build the page's lifecycle verbs over one pane's transport.
 *
 * @param transport the pane's transport
 * @returns the verbs, or `undefined` when this build's transport carries none
 */
export function memoryLifecycleActionsOf(
  transport: MemoryTransport,
): MemoryLifecycleActions | undefined {
  const {
    enable,
    disable,
    sync,
    planReset,
    reset,
    remoteStatus,
    remoteSet,
    remoteUnset,
    remotePush,
  } = transport;

  if (
    enable === undefined &&
    disable === undefined &&
    sync === undefined &&
    planReset === undefined &&
    reset === undefined &&
    remoteStatus === undefined &&
    remoteSet === undefined &&
    remoteUnset === undefined &&
    remotePush === undefined
  ) {
    return undefined;
  }

  // Assignment rather than an object literal: a verb this transport does not
  // carry is left out entirely, never present as `undefined`.
  type MutableVerbs = {
    -readonly [K in keyof MemoryLifecycleActions]: MemoryLifecycleActions[K];
  };
  const verbs: MutableVerbs = {};

  if (enable !== undefined) verbs.enable = async () => resultOf(await enable());
  if (disable !== undefined) verbs.disable = async () => resultOf(await disable(true));
  if (sync !== undefined) verbs.sync = async () => resultOf(await sync());
  if (planReset !== undefined) {
    verbs.planReset = async (): Promise<MemoryResetPlanResult> => planOf(await planReset());
  }
  if (reset !== undefined) {
    verbs.reset = async (plan: MemoryResetPlanView) =>
      resultOf(
        await reset(
          {
            agentId: plan.agentId,
            repoPresent: plan.repoPresent,
            files: plan.files,
            storeEnabled: plan.storeEnabled,
            backupRoot: plan.backupRoot,
          },
          true,
        ),
      );
  }
  if (remoteStatus !== undefined) {
    verbs.remoteStatus = async () => resultOf(await remoteStatus());
  }
  if (remoteSet !== undefined) {
    verbs.remoteSet = async (url: string) => resultOf(await remoteSet(url, true));
  }
  if (remoteUnset !== undefined) {
    verbs.remoteUnset = async () => resultOf(await remoteUnset(true));
  }
  if (remotePush !== undefined) {
    verbs.remotePush = async () => resultOf(await remotePush(true));
  }

  return verbs;
}
