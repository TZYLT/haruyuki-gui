/**
 * What the shell says when it cannot run: which situation, and which answers.
 *
 * This module decides *which* of the four situations the panel is in and *which*
 * actions it offers. It renders nothing and resolves no copy: the sentences are
 * the catalogue's and belong to the component (the i18n gate only counts a key
 * when its literal appears in a `t()` call, and a table lookup here would leave
 * ten live keys looking unused). What is left is the part that has to be exactly
 * right and is therefore worth testing on its own -- the mapping from a failure
 * on the wire to the set of actions a user may take.
 *
 * Four situations reach the page, and they are four because the *answers* differ:
 *
 * | situation | what the user can do |
 * |---|---|
 * | the engine was not found | choose a directory, open the setting, read the log |
 * | the directory is not an engine | choose another directory, read the log |
 * | the build was never tested | connect anyway, choose another directory |
 * | no folder is open | open a folder, or accept the home directory |
 * | another window holds the home | retry, take it over, or use another directory |
 *
 * A page that offered the same buttons in all four cases would be a page the user
 * has to diagnose before they can use it, which is the state this replaces.
 *
 * The held-home row is the one whose answers are conditional, which is why it has
 * two members of its own below: a takeover is only offered when the claim names an
 * engine process that is not the holder's own host, and the page has to show the
 * reason instead of a button it cannot honour.
 */

/**
 * One answer the page offers.
 *
 * The name is the whole contract: it is what the panel sends as an `action`, and
 * the host answers every one of them. A view that invented a name would render a
 * button that reaches a logger and does nothing.
 */
export type ShellFaultAction =
  | "chooseEngineDir"
  | "openSettings"
  | "openLogs"
  | "openFolder"
  | "connectAnyway"
  | "useHomeDir"
  | "retry"
  | "takeOverHome"
  | "chooseHomeDir";

/**
 * Which of the four situations the page is in.
 *
 * Named for what is wrong rather than for the failure kind on the wire, because
 * one situation can arrive as more than one kind: a directory that failed its
 * structural check and a search that found nothing are both "there is no engine
 * here", and they differ only in what the page can say about the folder.
 */
export type ShellFaultSituation =
  | "engineMissing"
  | "invalidEngineDir"
  | "untestedEngine"
  | "noWorkspace"
  | "engineStopped"
  | "engineLost"
  | "coreStopped"
  | "homeInUse";

/** The failure, as the wire carries it. Structural so this module imports no core type. */
export interface FaultInput {
  readonly kind: string;
  readonly detail: string;
  readonly logPath?: string;
  readonly searchedPaths?: readonly string[];
  readonly missingEntries?: readonly string[];
  readonly candidateDir?: string;
  readonly expectedVersion?: string;
  readonly actualVersion?: string;
  readonly homeDir?: string;
  /**
   * Present when the engine refused a home another process owns.
   *
   * A field rather than a failure kind because the child has no kind for it: the
   * frozen engine taxonomy has no code for a held home, so it reports a start
   * failure and this process adds the cause. A page that switched on `kind`
   * alone could not tell this refusal from a spawn that simply failed.
   */
  readonly homeInUse?: HomeOwner;
}

/**
 * Who holds the refused home, as far as the claim records it.
 *
 * The host reads these fields out of the claim with the lock's own reader; this
 * module only narrows what arrived, so a page never re-derives `alive` or `stale`
 * and never parses a sentence. Everything but `homeDir` is optional because a
 * claim written before a field existed does not carry it -- and an invented value
 * would let the page offer a takeover the host would refuse.
 */
export interface HomeOwner {
  /** The directory the other process holds. */
  readonly homeDir: string;
  /** Shell family that holds it, or `null` when the claim does not say. */
  readonly shell?: "desktop" | "vscode" | null;
  /** The process that claimed the home; never a stop target. */
  readonly hostPid?: number;
  /** The engine that host started; the only process a takeover may stop. */
  readonly enginePid?: number;
  /** When the holder claimed the home, in epoch milliseconds. */
  readonly startedAt?: number;
  /** The holder's last beat in epoch milliseconds, or `null` when none was read. */
  readonly heartbeatAt?: number | null;
  /** Whether the holder's process existed when the claim was read. */
  readonly alive?: boolean;
  /** Whether the claim counts as reclaimable by the lock's own threshold. */
  readonly stale?: boolean;
  /** True when the record predates the engine-identity fields. */
  readonly legacy?: boolean;
}

/**
 * Why a takeover is not offered, in the takeover flow's own words.
 *
 * The two values are the refusal codes the host's flow uses, so the page and the
 * host cannot disagree about which claim is takeable: the page shows the reason
 * and disables the button, and the host would answer the same code.
 */
export type TakeOverBlock = "noEnginePid" | "enginePidIsHost";

/** What the page renders, decided once, here. */
export interface ShellFaultView {
  readonly situation: ShellFaultSituation;
  /** The answers, in the order they are offered. */
  readonly actions: readonly ShellFaultAction[];
  /** The failure itself, for the facts the component renders. */
  readonly failure: FaultInput;
  /**
   * Whether one of the answers needs a confirmation before it takes effect.
   *
   * Only the home-directory degradation does: running an engine in a directory
   * nobody chose is a decision the user has to make twice, and the page asks for
   * the second answer itself rather than leaving it to the host.
   */
  readonly confirmsHomeDir: boolean;
  /**
   * Why the takeover answer is not offered, or `null` when it is.
   *
   * The page renders the answer disabled and shows this as the reason, rather
   * than hiding it: a user who cannot see the button cannot tell whether the
   * page is missing an answer or whether this claim cannot be taken over.
   */
  readonly takeOverBlock: TakeOverBlock | null;
  /**
   * Whether the takeover answer must be confirmed before it is sent.
   *
   * Taking a directory over stops another window's engine, so the impact is
   * shown beside the button that carries it -- and only while the answer is
   * available at all.
   */
  readonly confirmsTakeOver: boolean;
}

/**
 * Which situation each failure kind means.
 *
 * Five, not four: "found and not running" is its own question because its own
 * answer is "try again". Folding it into "not found" left a crash offering only
 * the two buttons that assume the user picked the wrong directory, which is the
 * one thing a crash does not mean.
 */
const SITUATIONS: Readonly<Record<string, ShellFaultSituation>> = {
  "missing-engine": "engineMissing",
  // A directory that was inspected and refused. Distinct from "nothing was
  // found": the user has somewhere concrete to go and repair.
  "invalid-dir": "invalidEngineDir",
  "untested-engine": "untestedEngine",
  "no-workspace": "noWorkspace",
  // The engine was found and did not come up. "It is not running now", and the
  // answer is to try again -- a page that only offered "choose another
  // directory" would leave the one action the user wants unavailable.
  "start-failed": "engineStopped",
  // The engine was started and then went away. The shell is intact and the
  // panel still holds its content, so this is the disconnected sentence, not
  // the failed-to-start one.
  "engine-lost": "engineLost",
  // A folder that is there and cannot say what version it is. The page names it
  // as a bad directory rather than as a missing one: the repair is a different
  // folder, not a search.
  "version-unknown": "invalidEngineDir",
  // The shell's own child is gone. The requirement keeps this row separate from
  // the engine's: a stopped core takes the shell with it, and telling the user
  // the engine did not start would name the wrong process.
  crash: "coreStopped",
  internal: "coreStopped",
};

/** The answers per situation, in the order the page offers them. */
const ACTIONS: Readonly<Record<ShellFaultSituation, readonly ShellFaultAction[]>> = {
  // A directory to search, the setting that decides the search, and the log that
  // explains it. The three together are "where do I look next".
  engineMissing: ["chooseEngineDir", "openSettings", "openLogs"],
  // Naming the missing entries is only useful if the user can then go and pick
  // the right folder, so the picker leads here too.
  invalidEngineDir: ["chooseEngineDir", "openLogs"],
  // The override leads: the versions are shown beside it, and choosing another
  // engine is the careful answer rather than the correct one.
  untestedEngine: ["connectAnyway", "chooseEngineDir"],
  // A folder to work in, or the degradation. Neither is a default.
  noWorkspace: ["openFolder", "useHomeDir"],
  // Retry leads because it is the only answer that needs no decision: the
  // engine was the right one a moment ago. The other two are for when it is not.
  engineStopped: ["retry", "chooseEngineDir", "openLogs"],
  // The engine was the right one and the folder has not changed: retry leads and
  // the picker stays available for the case where it will not come back.
  engineLost: ["retry", "chooseEngineDir", "openLogs"],
  // Retry is the whole answer here: the core is the shell's own child, and the
  // folder has not changed.
  coreStopped: ["retry", "openLogs"],
  // The directory belongs to another live Haruyuki. Retry leads because the
  // other window may have been closed since; the takeover is the answer for a
  // holder that is still there; another directory is the answer for a user who
  // does not want to stop anything.
  homeInUse: ["retry", "takeOverHome", "chooseHomeDir"],
};

/**
 * Why a takeover of this home is not offered, if it is not.
 *
 * The rule is the takeover flow's, written out again here because a document
 * cannot import the host: a claim that names no engine process offers only its
 * host pid, and that pid is never a stop target -- stopping it would end another
 * application's process. `enginePid === hostPid` is the same refusal one step
 * further along, and both have to be visible instead of silently missing.
 *
 * @param owner the holder the failure carried, when it carried one
 * @returns the reason, or `null` when the claim names a stoppable engine
 */
function takeOverBlockOf(owner: HomeOwner | undefined): TakeOverBlock | null {
  const enginePid = owner?.enginePid;

  if (enginePid === undefined || !Number.isInteger(enginePid) || enginePid <= 0) {
    return "noEnginePid";
  }

  return enginePid === owner?.hostPid ? "enginePidIsHost" : null;
}

/**
 * Decide the page for one failure.
 *
 * @param failure the failure the host reported
 * @returns the situation, its answers, and the failure they answer
 */
export function toShellFault(failure: FaultInput): ShellFaultView {
  // The held-home marker wins over the kind: the kind is the generic start
  // failure the child could report, and the marker is the cause this process
  // observed. Reading the kind first would show the generic page for a refusal
  // the panel can name exactly.
  const situation =
    failure.homeInUse === undefined ? (SITUATIONS[failure.kind] ?? "engineMissing") : "homeInUse";

  const takeOverBlock = failure.homeInUse === undefined ? null : takeOverBlockOf(failure.homeInUse);

  return {
    situation,
    actions: ACTIONS[situation],
    failure,
    confirmsHomeDir: situation === "noWorkspace",
    takeOverBlock,
    confirmsTakeOver: situation === "homeInUse" && takeOverBlock === null,
  };
}
