/**
 * The memory page's store-lifecycle direction, as the VS Code host answers it.
 *
 * ## What this module owns
 *
 * The shared page can enable, disable, validate, push and reset a memory store.
 * Those are the same commands the desktop route mounts; this module is the
 * panel-shaped transport for them: it reads one request from the document,
 * composes the shared lifecycle action over the trusted binding the host vouches
 * for, and posts exactly one answer under the same request id.
 *
 * ## Why the document never names an agent
 *
 * The panel has no way to see the conversation the host confirmed, so a request
 * names only what the reader did. Every command is sent with the binding's own
 * agent, which is the same pair the command path trusts. A panel with no
 * confirmed pair is told so and sends nothing.
 *
 * ## How a reset is mounted
 *
 * A reset needs a host-owned backup directory. When the composition supplies one
 * — `MemoryResetBackupHost` from `./memory-backup-store`, whose root is
 * `<globalStorageUri>/memory-backups` — this direction answers two extra verbs:
 *
 * - `plan-reset` sends two reads and nothing else (the folder listing for the
 *   enabled flag and the file count, and the remote-status read for whether a
 *   repository exists), so opening the confirmation cannot create the store it
 *   is about;
 * - `reset` takes the plan the reader confirmed and runs the shared orchestrator
 *   `resetMemoryWithBackup`: it re-reads the repository's presence, copies the
 *   tree to the deterministic backup directory, reads the copy back, and only
 *   then sends the engine's own reset command. A copy or verification failure
 *   stops before the store is touched, and the failure says which step refused.
 *
 * When no backup host is supplied the two verbs are not answered in a way the
 * page can draw a control from: the host announces its capabilities on the
 * panel channel, and the document only offers a reset when that announcement
 * carries one. So a build without a backup location draws no reset control
 * rather than a control that would fail.
 */

import {
  createMemoryActions,
  createMemoryLifecycleActions,
  planMemoryReset,
  resetMemoryWithBackup,
  type MemoryFailure,
  type MemoryLifecycleActions,
  type MemoryResetDeps,
  type MemoryResetPlan,
  type MemorySend,
} from "@haruyuki/core";
import type { MemoryLifecycleFailureCode, MemoryResetPlanView, MemoryScope } from "@haruyuki/ui";

import type { MemoryResetBackupHost } from "./memory-backup-store.js";
import type { TrustedBinding } from "./command-path.js";

/** The message kind this direction owns, shared with the document. */
export const MEMORY_LIFECYCLE_MESSAGE_KIND = "memory.page.lifecycle";

/**
 * The message kind the host uses to state which optional verbs it mounts.
 *
 * Separate from the binding statement: the binding says which conversation the
 * panel may act on, while this says what this build can do. The document draws a
 * reset control only when the host announced one.
 */
export const MEMORY_LIFECYCLE_CAPABILITIES_KIND = "memory.page.lifecycle.capabilities";

/** The operations this direction always mounts. */
export const MEMORY_PANEL_LIFECYCLE_ACTIONS = [
  "enable",
  "disable",
  "sync",
  "remote-status",
  "remote-set",
  "remote-unset",
  "remote-push",
] as const;

/** The operations a reset adds, mounted only when the host supplies a backup. */
export const MEMORY_PANEL_RESET_ACTIONS = ["plan-reset", "reset"] as const;

/** One operation this direction answers. */
export type MemoryPanelLifecycleAction =
  (typeof MEMORY_PANEL_LIFECYCLE_ACTIONS)[number] | (typeof MEMORY_PANEL_RESET_ACTIONS)[number];

/** Every action name this direction owns, for one membership test. */
const OWNED_ACTIONS: readonly MemoryPanelLifecycleAction[] = [
  ...MEMORY_PANEL_LIFECYCLE_ACTIONS,
  ...MEMORY_PANEL_RESET_ACTIONS,
];

/** Host to webview: which optional lifecycle verbs this build mounts. */
export interface MemoryLifecycleCapabilitiesMessage {
  readonly kind: typeof MEMORY_LIFECYCLE_CAPABILITIES_KIND;
  /** Whether `plan-reset` and `reset` are answered. */
  readonly reset: boolean;
}

/** Webview to host: one lifecycle request. */
export interface MemoryLifecycleRequestMessage {
  readonly kind: typeof MEMORY_LIFECYCLE_MESSAGE_KIND;
  readonly requestId: string;
  readonly action: MemoryPanelLifecycleAction;
  /** The URL a `remote-set` stores. */
  readonly url?: string;
  /** The plan a confirmed `reset` was decided from; absent on every other verb. */
  readonly plan?: MemoryResetPlanView;
}

/** Host to webview: one settled lifecycle request. */
export interface MemoryLifecycleAnswerMessage {
  readonly kind: typeof MEMORY_LIFECYCLE_MESSAGE_KIND;
  readonly requestId: string;
  readonly scope: MemoryScope;
  readonly action: MemoryPanelLifecycleAction;
  readonly outcome: MemoryLifecyclePanelOutcome;
}

/** The outcome facts a panel draws, in the page's own vocabulary. */
export type MemoryLifecyclePanelOutcome =
  | { readonly kind: "enabled"; readonly memoryDirectory: string | null }
  | {
      readonly kind: "disabled";
      readonly memoryDirectory: string | null;
      readonly filesKept: number;
      readonly gitHistoryKept: boolean;
      readonly commitsKept: number | null;
      readonly unavailable: readonly {
        readonly feature: "reflection" | "memory_sync";
        readonly reason: string;
      }[];
    }
  | {
      readonly kind: "synced";
      readonly memoryDirectory: string | null;
      readonly repoPresent: boolean;
      readonly initialized: boolean;
      readonly head: string | null;
      readonly branch: string | null;
      readonly dirtyFiles: number;
      readonly commits: number;
      readonly problems: readonly string[];
    }
  | { readonly kind: "reset-plan"; readonly plan: MemoryResetPlanView }
  | {
      readonly kind: "reset";
      readonly memoryDirectory: string | null;
      /** The host's verified copy; the path a reader can open. */
      readonly backupPath: string | null;
      readonly filesRemoved: number;
      readonly initialized: boolean;
      /** The engine's own backup path, when it reported one. */
      readonly engineBackupPath: string | null;
      readonly filesCopied: number;
    }
  | {
      readonly kind: "remote";
      readonly configured: boolean;
      readonly url: string | null;
      readonly pushLog: string;
      readonly repoPresent: boolean;
    }
  | { readonly kind: "remote-set"; readonly url: string | null }
  | {
      readonly kind: "remote-unset";
      readonly cleared: boolean;
      readonly previousUrl: string | null;
    }
  | {
      readonly kind: "remote-push";
      readonly ok: boolean;
      readonly branch: string | null;
      readonly url: string | null;
      readonly output: string;
    };

/** A sentence the panel draws when a request is refused. */
export interface MemoryLifecycleFailureView {
  readonly kind: "refused";
  /** The lifecycle failure code the shared page draws its heading from. */
  readonly code: MemoryLifecycleFailureCode;
  readonly message: string;
}

/** What this direction needs from its owner. */
export interface MemoryLifecycleLinkDeps {
  /** Post one answer to this panel's document. */
  readonly post: (message: unknown) => void;
  /** The conversation the host confirmed for this panel, or `null`. */
  readonly binding: () => TrustedBinding | null;
  /** Build the command sender for one confirmed pair. */
  readonly sendFor: (binding: TrustedBinding) => MemorySend;
  /** The backup location and store, when this build can reset with one. */
  readonly backup?: MemoryResetBackupHost;
  /** Diagnostic sink: codes only. */
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
}

/** The scope a panel's answers are stamped with, matching the page's own. */
function scopeOf(binding: TrustedBinding): MemoryScope {
  return { homeId: "", agentId: binding.agentId, generation: 0 };
}

/** @param value any value @returns whether it is one of the owned actions */
function isAction(value: unknown): value is MemoryPanelLifecycleAction {
  return typeof value === "string" && (OWNED_ACTIONS as readonly string[]).includes(value);
}

/** @param value any value @returns whether it is a plain record */
function readRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** @param value any value @returns a non-empty string, or `null` */
function readText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * Read the plan a reset confirmation carried.
 *
 * Every member is checked because the plan is what the reset is re-validated
 * against: a plan whose agent, repository flag or backup root was unreadable
 * could not be compared with the store it claims to describe. A plan that does
 * not read is `null`, and the reset is refused rather than guessed at.
 *
 * @param value the untrusted `plan` member
 * @returns the plan, or `null` when it cannot name one
 */
function readResetPlan(value: unknown): MemoryResetPlanView | null {
  const record = readRecord(value);
  if (record === null) return null;

  const agentId = readText(record["agentId"]);
  const backupRoot = readText(record["backupRoot"]);
  const repoPresent = record["repoPresent"];
  const files = record["files"];
  const storeEnabled = record["storeEnabled"];

  if (agentId === null || backupRoot === null || typeof repoPresent !== "boolean") return null;
  if (files !== null && (typeof files !== "number" || !Number.isSafeInteger(files) || files < 0)) {
    return null;
  }
  if (storeEnabled !== null && typeof storeEnabled !== "boolean") return null;

  return { agentId, repoPresent, files, storeEnabled, backupRoot };
}

/** Project the shared plan onto the shape the panel draws. */
function planViewOf(plan: MemoryResetPlan): MemoryResetPlanView {
  return {
    agentId: plan.agentId,
    repoPresent: plan.repoPresent,
    files: plan.files,
    storeEnabled: plan.storeEnabled,
    backupRoot: plan.backupRoot,
  };
}

/** The failure code the shared page draws, for one core failure code. */
function panelCodeOf(code: string): MemoryLifecycleFailureCode {
  switch (code) {
    case "invalid-request":
      return "invalid-request";
    case "permission-denied":
      return "permission-denied";
    case "backup-failed":
      return "backup-failed";
    case "backup-unreadable":
      return "backup-unreadable";
    case "target-changed":
      return "target-changed";
    case "unsupported":
      return "unsupported";
    case "timeout":
    case "transport-failed":
    case "TIMEOUT":
    case "NOT_CONNECTED":
    case "SEND_FAILED":
    case "AUTH_FAILED":
      return "transport";
    default:
      return "refused";
  }
}

/** Turn one core refusal into the panel's failure view. */
function refused(failure: MemoryFailure): MemoryLifecycleFailureView {
  return {
    kind: "refused",
    code: panelCodeOf(failure.code),
    message: failure.message === "" ? failure.code : failure.message,
  };
}

/** The refusal for a reset this build has no backup location for. */
function notMounted(): MemoryLifecycleFailureView {
  return {
    kind: "refused",
    code: "unsupported",
    message: "This editor window has no backup location for a memory reset, so nothing was reset.",
  };
}

/** The refusal for a confirmed reset whose plan did not read. */
function noPlan(): MemoryLifecycleFailureView {
  return {
    kind: "refused",
    code: "invalid-request",
    message: "The reset confirmation carried no readable plan, so nothing was reset.",
  };
}

/**
 * Compose the shared reset orchestrator's dependencies.
 *
 * The file-tree action is built here because the preview's first read is the
 * folder listing, which the lifecycle action does not own. The sender is the one
 * this module already built for the request, so both actions speak over the same
 * confirmed pair.
 *
 * @param send the command sender for the confirmed pair
 * @param actions the lifecycle action over that sender
 * @param backup the host's backup root, store and clock
 * @returns the dependencies the shared planner and orchestrator take
 */
function resetDepsOf(
  send: MemorySend,
  actions: MemoryLifecycleActions,
  backup: MemoryResetBackupHost,
): MemoryResetDeps {
  const memory = createMemoryActions({ send });

  return {
    reads: {
      list: (request) => memory.list(request),
      remoteStatus: (request) => actions.remoteStatus(request),
    },
    actions: { sync: actions.sync, reset: actions.reset },
    store: backup.store,
    backupRoot: backup.root,
    now: backup.now,
  };
}

/**
 * Read one lifecycle request from the document.
 *
 * @param raw whatever reached the panel's inbound subscription
 * @returns the request, `null` when this direction does not own the message
 */
export function readMemoryLifecycleRequest(raw: unknown): MemoryLifecycleRequestMessage | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (record["kind"] !== MEMORY_LIFECYCLE_MESSAGE_KIND) return null;

  const requestId = record["requestId"];
  const action = record["action"];
  const url = record["url"];
  const plan = readResetPlan(record["plan"]);

  if (typeof requestId !== "string" || requestId === "") return null;
  if (!isAction(action)) return null;
  if (action === "remote-set" && (typeof url !== "string" || url === "")) return null;

  return {
    kind: MEMORY_LIFECYCLE_MESSAGE_KIND,
    requestId,
    action,
    ...(typeof url === "string" ? { url } : {}),
    ...(plan === null ? {} : { plan }),
  };
}

/**
 * Run one lifecycle request for the panel's scope.
 *
 * @param request the decoded request
 * @param deps the panel channel, the binding and the command sender
 * @returns the answer to post, or a failure view
 */
export async function runMemoryLifecycleRequest(
  request: MemoryLifecycleRequestMessage,
  deps: MemoryLifecycleLinkDeps,
): Promise<
  | { readonly ok: true; readonly outcome: MemoryLifecyclePanelOutcome }
  | { readonly ok: false; readonly failure: MemoryLifecycleFailureView }
> {
  const binding = deps.binding();

  if (binding === null) {
    return {
      ok: false,
      failure: {
        kind: "refused",
        code: "refused",
        message: "This memory page has no confirmed conversation, so nothing was sent.",
      },
    };
  }

  const send = deps.sendFor(binding);
  const actions = createMemoryLifecycleActions({ send });
  const agentId = binding.agentId;

  switch (request.action) {
    case "enable": {
      const settled = await actions.enable({ agentId });
      return settled.ok
        ? { ok: true, outcome: { kind: "enabled", memoryDirectory: settled.value.memoryDirectory } }
        : { ok: false, failure: refused(settled.failure) };
    }
    case "disable": {
      const settled = await actions.disable({ agentId });
      return settled.ok
        ? {
            ok: true,
            outcome: {
              kind: "disabled",
              memoryDirectory: settled.value.memoryDirectory,
              filesKept: settled.value.filesKept,
              gitHistoryKept: settled.value.gitHistoryKept,
              commitsKept: settled.value.commitsKept,
              unavailable: settled.value.unavailable,
            },
          }
        : { ok: false, failure: refused(settled.failure) };
    }
    case "sync": {
      const settled = await actions.sync({ agentId });
      return settled.ok
        ? { ok: true, outcome: { kind: "synced", ...settled.value } }
        : { ok: false, failure: refused(settled.failure) };
    }
    case "remote-status": {
      const settled = await actions.remoteStatus({ agentId });
      return settled.ok
        ? { ok: true, outcome: { kind: "remote", ...settled.value } }
        : { ok: false, failure: refused(settled.failure) };
    }
    case "remote-set": {
      const settled = await actions.remoteSet({ agentId, url: request.url ?? "" });
      return settled.ok
        ? { ok: true, outcome: { kind: "remote-set", url: settled.value.url } }
        : { ok: false, failure: refused(settled.failure) };
    }
    case "remote-unset": {
      const settled = await actions.remoteUnset({ agentId });
      return settled.ok
        ? {
            ok: true,
            outcome: {
              kind: "remote-unset",
              cleared: settled.value.cleared,
              previousUrl: settled.value.previousUrl,
            },
          }
        : { ok: false, failure: refused(settled.failure) };
    }
    case "remote-push": {
      const settled = await actions.remotePush({ agentId });
      return settled.ok
        ? {
            ok: true,
            outcome: {
              kind: "remote-push",
              ok: settled.value.ok,
              branch: settled.value.branch,
              url: settled.value.url,
              output: settled.value.output,
            },
          }
        : { ok: false, failure: refused(settled.failure) };
    }
    case "plan-reset": {
      const backup = deps.backup;
      if (backup === undefined) return { ok: false, failure: notMounted() };

      const planned = await planMemoryReset(resetDepsOf(send, actions, backup), { agentId });
      return planned.ok
        ? { ok: true, outcome: { kind: "reset-plan", plan: planViewOf(planned.value) } }
        : { ok: false, failure: refused(planned.failure) };
    }
    case "reset": {
      const backup = deps.backup;
      if (backup === undefined) return { ok: false, failure: notMounted() };

      const plan = request.plan;
      if (plan === undefined) return { ok: false, failure: noPlan() };

      const outcome = await resetMemoryWithBackup(resetDepsOf(send, actions, backup), {
        agentId,
        expected: plan,
      });

      return outcome.ok
        ? {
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
          }
        : { ok: false, failure: refused(outcome.failure) };
    }
  }
}

/**
 * Answer one lifecycle message from the document.
 *
 * @param raw whatever reached the panel's inbound subscription
 * @param deps the panel channel, the binding and the command sender
 * @returns `true` when this direction owned and answered the message
 */
export function answerMemoryLifecycleRequest(raw: unknown, deps: MemoryLifecycleLinkDeps): boolean {
  const request = readMemoryLifecycleRequest(raw);
  if (request === null) return false;

  const binding = deps.binding();

  if (binding === null) {
    deps.log("MEMORY_LIFECYCLE_UNBOUND", { action: request.action });

    deps.post({
      kind: "memory.page.failed",
      requestId: request.requestId,
      scope: { homeId: "", agentId: "", generation: 0 },
      failure: {
        kind: "unsupported",
        message: "This memory page has no confirmed conversation, so nothing was sent.",
      },
    });

    return true;
  }

  const scope = scopeOf(binding);

  void (async (): Promise<void> => {
    const answered = await runMemoryLifecycleRequest(request, deps);

    if (!answered.ok) {
      deps.log("MEMORY_LIFECYCLE_REFUSED", { action: request.action });

      deps.post({
        kind: "memory.page.failed",
        requestId: request.requestId,
        scope,
        failure: {
          kind: "engine",
          code: answered.failure.code,
          message: answered.failure.message,
        },
      });

      return;
    }

    deps.post({
      kind: MEMORY_LIFECYCLE_MESSAGE_KIND,
      requestId: request.requestId,
      scope,
      action: request.action,
      outcome: answered.outcome,
    });
  })();

  return true;
}
