/**
 * The memory page's store lifecycle: the facts a lifecycle request reports, the
 * verbs a host may inject, and the sentences the panel draws from either.
 *
 * ## What lives here and what does not
 *
 * This module is a plain table: facts, failure codes and copy keys, with no
 * import of the page's scope or readings. That is deliberate — `./types` names
 * these members in the page injection, and a table that reached back into the
 * page would make that a module cycle. The derivation from the page's own state
 * lives in `./lifecycle-state`, which imports both sides.
 *
 * ## Why the requests answer with facts rather than a new state
 *
 * `memory.disable` answers what was kept and what stops running, `memory.sync`
 * answers the repository's position, `memory.reset` answers both backup paths.
 * Those are facts about the store that no read-side flag can reconstruct, so
 * each settled request carries them; the page draws the request's own answer and
 * then asks the host to re-read the list, which is what makes a re-enabled store
 * show its original files again instead of the empty list a disable left behind.
 *
 * ## What the panel never does
 *
 * A control is drawn only when its verb exists in the injection and the state
 * allows it. There is no disabled button standing in for an unwired operation:
 * a shell that cannot reset does not draw reset, and the absence is the fact.
 */

/** A feature that stops running while the agent's MemFS setting is off. */
export interface MemoryUnavailableFeature {
  readonly feature: "reflection" | "memory_sync";
  /** The gate's own sentence for why the feature needs the repository. */
  readonly reason: string;
}

/** What a read of the store said about its state. */
export type MemoryLifecycleState =
  | { readonly kind: "enabled"; readonly memoryDirectory: string | null }
  | {
      readonly kind: "disabled";
      readonly memoryDirectory: string | null;
      /** Files the engine reported still on disk; `null` when not reported. */
      readonly filesKept: number | null;
      /** Whether the engine reported the git history still on disk. */
      readonly gitHistoryKept: boolean | null;
      /** Commits still reachable, or `null` when the engine could not count. */
      readonly commitsKept: number | null;
      /** What stops running now, each with the gate's own reason. */
      readonly unavailable: readonly MemoryUnavailableFeature[];
    }
  | {
      readonly kind: "blocked";
      readonly reason: "disconnected" | "no-agent" | "cleared";
    }
  | { readonly kind: "unknown" };

/** The facts a settled lifecycle request reported, per verb. */
export type MemoryLifecycleOutcome =
  | { readonly kind: "enabled"; readonly memoryDirectory: string | null }
  | {
      readonly kind: "disabled";
      readonly memoryDirectory: string | null;
      readonly filesKept: number;
      readonly gitHistoryKept: boolean;
      readonly commitsKept: number | null;
      readonly unavailable: readonly MemoryUnavailableFeature[];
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

/** The failure codes a lifecycle request can answer with. */
export const MEMORY_LIFECYCLE_FAILURE_CODES = [
  "invalid-request",
  "refused",
  "permission-denied",
  "unsupported",
  "transport",
  /** The host could not copy the store; nothing was reset. */
  "backup-failed",
  /** The copy exists but could not be read back; nothing was reset. */
  "backup-unreadable",
  /** The store changed after the confirmation; nothing was reset. */
  "target-changed",
  "unknown",
] as const;

/** One failure code from {@link MEMORY_LIFECYCLE_FAILURE_CODES}. */
export type MemoryLifecycleFailureCode = (typeof MEMORY_LIFECYCLE_FAILURE_CODES)[number];

/** One refused lifecycle request, with the engine's own sentence when it wrote one. */
export interface MemoryLifecycleFailure {
  readonly code: MemoryLifecycleFailureCode;
  readonly message: string;
}

/** One settled lifecycle request: the facts it reported, or why it was refused. */
export type MemoryLifecycleResult =
  | { readonly ok: true; readonly outcome: MemoryLifecycleOutcome }
  | { readonly ok: false; readonly failure: MemoryLifecycleFailure };

/** The facts the panel draws on load, from the scope and the last reads. */
export interface MemoryLifecycleFacts {
  /** The memory directory the host last learned, or `null`. */
  readonly memoryDirectory: string | null;
  /** Files the engine reported kept by the last disable, or `null`. */
  readonly filesKept: number | null;
  readonly gitHistoryKept: boolean | null;
  readonly commitsKept: number | null;
  readonly unavailable: readonly MemoryUnavailableFeature[];
  /** The remote as last read, or `null` before any read. */
  readonly remote: MemoryRemoteView | null;
  /** The path a reader can open after the last reset, or `null`. */
  readonly lastBackupPath: string | null;
}

/** The remote state a reader can see. */
export interface MemoryRemoteView {
  readonly configured: boolean;
  readonly url: string | null;
  readonly pushLog: string;
  readonly repoPresent: boolean;
}

/**
 * What a reset would replace, shown before the confirmation is answered.
 *
 * These facts come from reads only. The memory directory and the copy's exact
 * path are named after the confirmation, because learning them before the reader
 * agreed could create the repository the reset is about.
 */
export interface MemoryResetPlanView {
  readonly agentId: string;
  /** Whether a git repository exists now, as the engine's status read said. */
  readonly repoPresent: boolean;
  /** Files the folder listing reported, or `null` when it reported no count. */
  readonly files: number | null;
  /** Whether the store setting is on, or `null` when it was not reported. */
  readonly storeEnabled: boolean | null;
  /** The directory the copy is written under; the stamp is named afterwards. */
  readonly backupRoot: string;
}

/** The plan a reset confirmation is decided from. */
export type MemoryResetPlanResult =
  | { readonly ok: true; readonly plan: MemoryResetPlanView }
  | { readonly ok: false; readonly failure: MemoryLifecycleFailure };

/**
 * The lifecycle verbs a host may inject.
 *
 * Every one is optional: a shell that cannot perform one does not draw its
 * control, which is how the page stays honest about what this build can do.
 */
export interface MemoryLifecycleActions {
  readonly enable?: () => Promise<MemoryLifecycleResult>;
  readonly disable?: () => Promise<MemoryLifecycleResult>;
  readonly sync?: () => Promise<MemoryLifecycleResult>;
  readonly planReset?: () => Promise<MemoryResetPlanResult>;
  readonly reset?: (plan: MemoryResetPlanView) => Promise<MemoryLifecycleResult>;
  readonly remoteStatus?: () => Promise<MemoryLifecycleResult>;
  readonly remoteSet?: (url: string) => Promise<MemoryLifecycleResult>;
  readonly remoteUnset?: () => Promise<MemoryLifecycleResult>;
  readonly remotePush?: () => Promise<MemoryLifecycleResult>;
}

/** The sentence key a failure code is drawn with. */
export type MemoryLifecycleFailureKey =
  | "page.memory.lifecycleRefused"
  | "page.memory.lifecycleInvalid"
  | "page.memory.lifecyclePermission"
  | "page.memory.lifecycleUnsupported"
  | "page.memory.lifecycleTransport"
  | "page.memory.lifecycleBackupFailed"
  | "page.memory.lifecycleBackupUnreadable"
  | "page.memory.lifecycleTargetChanged"
  | "page.memory.lifecycleFailureUnknown";

/** Map one failure code to the copy key that names it. */
export function memoryLifecycleFailureKeyOf(
  code: MemoryLifecycleFailureCode,
): MemoryLifecycleFailureKey {
  switch (code) {
    case "invalid-request":
      return "page.memory.lifecycleInvalid";
    case "permission-denied":
      return "page.memory.lifecyclePermission";
    case "unsupported":
      return "page.memory.lifecycleUnsupported";
    case "transport":
      return "page.memory.lifecycleTransport";
    case "backup-failed":
      return "page.memory.lifecycleBackupFailed";
    case "backup-unreadable":
      return "page.memory.lifecycleBackupUnreadable";
    case "target-changed":
      return "page.memory.lifecycleTargetChanged";
    case "unknown":
      return "page.memory.lifecycleFailureUnknown";
    case "refused":
      return "page.memory.lifecycleRefused";
  }
}

/** The notice a settled lifecycle request leaves behind. */
export type MemoryLifecycleNotice =
  | { readonly kind: "settled"; readonly outcome: MemoryLifecycleOutcome }
  | { readonly kind: "failed"; readonly failure: MemoryLifecycleFailure };

/**
 * One lifecycle verb.
 *
 * The four that change the store (`disable`, `reset`, `remote-set`,
 * `remote-unset`, `remote-push`) are the ones the panel asks a confirmation for;
 * `enable`, `sync` and `remote-status` are sent from their own control.
 */
export type MemoryLifecycleVerb =
  | "enable"
  | "disable"
  | "sync"
  | "reset"
  | "remote-status"
  | "remote-set"
  | "remote-unset"
  | "remote-push";

/** The verbs the panel confirms before it sends them. */
export type MemoryLifecycleArmedVerb =
  "disable" | "reset" | "remote-set" | "remote-unset" | "remote-push";

/** The words a settled outcome draws, keyed by its kind. */
export function memoryLifecycleOutcomeKey(outcome: MemoryLifecycleOutcome): MemoryNoticeKey {
  switch (outcome.kind) {
    case "enabled":
      return "page.memory.lifecycleEnabledNotice";
    case "disabled":
      return "page.memory.lifecycleDisabledNotice";
    case "synced":
      return "page.memory.lifecycleSyncedNotice";
    case "reset":
      return "page.memory.lifecycleResetNotice";
    case "remote":
      return "page.memory.lifecycleRemoteNotice";
    case "remote-set":
      return "page.memory.lifecycleRemoteSetNotice";
    case "remote-unset":
      return "page.memory.lifecycleRemoteUnsetNotice";
    case "remote-push":
      return "page.memory.lifecycleRemotePushNotice";
  }
}

/** A notice key; kept narrow so the copy table can be checked by type. */
export type MemoryNoticeKey =
  | "page.memory.lifecycleEnabledNotice"
  | "page.memory.lifecycleDisabledNotice"
  | "page.memory.lifecycleSyncedNotice"
  | "page.memory.lifecycleResetNotice"
  | "page.memory.lifecycleRemoteNotice"
  | "page.memory.lifecycleRemoteSetNotice"
  | "page.memory.lifecycleRemoteUnsetNotice"
  | "page.memory.lifecycleRemotePushNotice";
