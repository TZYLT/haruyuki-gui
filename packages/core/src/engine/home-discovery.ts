/**
 * The terminal runtime's standard home, and whether a shell may adopt one.
 *
 * Why this exists
 *   The engine keeps sessions, settings, agent state and provider credentials
 *   under one home directory. A desktop or editor shell starts its child with a
 *   home of its own, so a user who has already used the terminal runtime cannot
 *   see those conversations until the shell is pointed at the terminal's home.
 *   This module answers the two questions a shell asks before it changes
 *   anything: is there a terminal home at the standard path, and has the user
 *   actually chosen to adopt it?
 *
 * Path evidence
 *   The pinned 0.7.0 engine resolves its home in `src/utils/app-paths.ts`:
 *   `HARUYUKI_HOME` when it is set and non-empty after trimming, otherwise
 *   `join(HOME || USERPROFILE || os.homedir(), ".haruyuki")`. The settings file
 *   is `<home>/settings.json` (`SettingsManager.getSettingsPath`, backed by the
 *   same `appHomePath`), and initialisation creates the home directory and that
 *   file when they are missing (`SettingsManager.persistSettings`). The
 *   engine's own help text calls the same location
 *   `~/.haruyuki/settings.json`.
 *
 * What this module deliberately does not do
 *   It imports no filesystem API and reads no directory. Every fact about a
 *   candidate is passed in through {@link HomeProbe}, so a test can describe a
 *   home without touching the real one, and the model cannot accidentally open
 *   `settings.json` - which, in the engine's fallback storage mode, can hold a
 *   provider key. It also never takes the engine-home claim: the start path
 *   keeps that job, and this module only reports that the existing claim is
 *   present.
 *
 * Adoption rule
 *   The current home is the only active selection. A standard or picked
 *   candidate is offered, never enabled: it becomes the selection only when
 *   {@link decideHomeSelection} receives an explicit confirm for an adoptable
 *   candidate. Declining, or confirming a candidate that is missing,
 *   unreadable, unrecognised or occupied, keeps the current selection.
 */

import path from "node:path";

/** The environment variable through which the engine learns an explicit home. */
export const TUI_HOME_ENV = "HARUYUKI_HOME";

/** The directory name the engine appends to the user's home directory. */
export const TUI_HOME_DIR_NAME = ".haruyuki";

/**
 * Entries that mark a directory as an engine home.
 *
 * `settings.json` is the identity file: initialisation writes it at the home
 * root, so every home the engine has started in has one. The other names come
 * from the engine's own home scope (session ledger, schedule store, channel
 * accounts, transcripts, worktrees, local backend); they are kept so a home
 * whose settings file was lost is still recognisable by the data it holds.
 *
 * Generic runtime directories (`logs`, `cache`, `bin`, `artifacts`, `viewers`,
 * `notifications`) are absent on purpose: a project folder can contain names
 * like those, and reporting a project folder as the user's terminal home is a
 * worse error than asking them to choose again. The check is existence only -
 * no marker is opened.
 */
export const ENGINE_HOME_MARKERS = [
  "settings.json",
  "sessions.jsonl",
  "schedules.json",
  "channels",
  "transcripts",
  "worktrees",
  "lc-local-backend",
] as const;

/** What is at a candidate path, independently of what it contains. */
export type HomeEntryKind = "absent" | "file" | "directory";

/**
 * The narrow filesystem answer one candidate needs.
 *
 * A shell builds this from three existing observations and one list:
 *
 * - `entry`: `stat` of the path; a directory reached through a symlink counts
 *   as a directory, because the engine will follow it too;
 * - `accessible`: the engine will have to create and write files there, so a
 *   directory this process cannot write is not adoptable;
 * - `recognisable`: the directory listing contains a member of
 *   {@link ENGINE_HOME_MARKERS}; {@link hasEngineHomeMarkers} is the matching
 *   pure check;
 * - `claimed`: the shell's existing claim observation, i.e. whether
 *   `<home>/.haruyuki-engine-home-lock` exists. That directory is the claim the
 *   shared home lock already creates; it is never re-derived here, and its
 *   holder file is never read.
 *
 * A probe returns {@link HomeEntryKind} `"absent"` for a path that does not
 * exist rather than throwing, and `accessible: false` for a directory whose
 * listing or write check failed. It may be asynchronous because both shells'
 * filesystem APIs are.
 */
export type HomeProbe = (home: string) => HomeObservation | Promise<HomeObservation>;

/** The filesystem facts a probe reports about one candidate. */
export interface HomeObservation {
  /** What is at the path. */
  readonly entry: HomeEntryKind;
  /** Whether the directory can be listed and written by this process. */
  readonly accessible: boolean;
  /** Whether the directory holds at least one {@link ENGINE_HOME_MARKERS} entry. */
  readonly recognisable: boolean;
  /** Whether the engine-home claim directory already exists in it. */
  readonly claimed: boolean;
}

/** How a candidate can be used by the engine right now. */
export type HomeStatus =
  /** A directory the engine can start in and the user can adopt. */
  | "ready"
  /** Nothing exists at the path yet. */
  | "missing"
  /** The path exists but is not a directory. */
  | "not-directory"
  /** The directory exists but this process cannot use it. */
  | "unreadable"
  /** The directory exists but holds none of the engine's home entries. */
  | "unrecognised"
  /** Another engine process holds the home's claim. */
  | "occupied";

/** The inputs the engine itself uses to resolve the standard home. */
export interface TuiHomeInput {
  /** The environment the *user's* terminal runtime would see. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The operating system's home directory, normally `os.homedir()`. */
  readonly osHomeDir: string;
}

/**
 * The standard terminal home, resolved exactly as the engine resolves it.
 *
 * `HARUYUKI_HOME` wins when it is non-empty after trimming; otherwise the first
 * non-empty of `HOME`, `USERPROFILE` and `osHomeDir` is the user's home and
 * `.haruyuki` is appended. A shell must pass the user's environment, not the
 * spawn spec's: both shells write their own `HARUYUKI_HOME` into the child
 * environment, and feeding that back here would answer with the shell's home
 * instead of the terminal runtime's.
 *
 * The result is not made absolute or normalised, matching the engine: it joins
 * the same strings the same way, and changing that here could point at a
 * different directory than the child would use.
 *
 * @param input the user's environment and operating-system home
 * @returns the path the terminal runtime would use
 */
export function resolveTuiHomeDir(input: TuiHomeInput): string {
  const override = input.env[TUI_HOME_ENV]?.trim();

  if (override !== undefined && override.length > 0) {
    return override;
  }

  const userHome = firstNonEmpty(input.env.HOME, input.env.USERPROFILE) ?? input.osHomeDir;

  return path.join(userHome, TUI_HOME_DIR_NAME);
}

/**
 * Whether a directory listing contains an engine home marker.
 *
 * The listing is names only: callers pass `readdir` output and not file
 * contents, so a marker that holds provider keys is never read.
 *
 * @param entries the directory's entry names
 * @returns whether at least one name marks an engine home
 */
export function hasEngineHomeMarkers(entries: Iterable<string>): boolean {
  const present = new Set(entries);

  return ENGINE_HOME_MARKERS.some((marker) => present.has(marker));
}

/**
 * Classify one probe answer.
 *
 * Order is deliberate. "No directory" outranks everything; an unreadable
 * directory cannot be shown to contain markers, so it is unreadable rather than
 * unrecognised; an unrecognised directory cannot meaningfully be occupied by an
 * engine home, so it is unrecognised rather than occupied.
 *
 * @param observation the probe's answer
 * @returns the status a page can show
 */
export function classifyHome(observation: HomeObservation): HomeStatus {
  if (observation.entry === "absent") {
    return "missing";
  }

  if (observation.entry === "file") {
    return "not-directory";
  }

  if (!observation.accessible) {
    return "unreadable";
  }

  if (!observation.recognisable) {
    return "unrecognised";
  }

  if (observation.claimed) {
    return "occupied";
  }

  return "ready";
}

/** One candidate a page can show beside the current home. */
export interface HomeCandidateView {
  /** Which input produced the candidate. */
  readonly origin: "standard" | "picked";
  /** The path as the host supplied it, so a later write persists that string. */
  readonly path: string;
  readonly status: HomeStatus;
  /** Whether this candidate is the directory already in use. */
  readonly isCurrent: boolean;
  /** Whether an explicit confirm may adopt it. */
  readonly adoptable: boolean;
}

/** The current home and the candidates that may replace it. */
export interface HomeDiscovery {
  /** The active home. It is never replaced by inspecting the other fields. */
  readonly current: {
    readonly path: string;
    readonly status: HomeStatus;
  };
  /** The terminal runtime's home, when the host supplied one. */
  readonly standard: HomeCandidateView | null;
  /** A directory the user picked through the native chooser, before confirming. */
  readonly picked: HomeCandidateView | null;
}

/** What a shell asks the model to inspect. */
export interface HomeDiscoveryInput {
  /** The directory the shell currently writes into `HARUYUKI_HOME`. */
  readonly currentHome: string;
  /**
   * The terminal runtime's standard home, normally
   * {@link resolveTuiHomeDir}. Omitted or `null` means the shell does not offer
   * that candidate at all; a standard home that is equal to `currentHome` is
   * reported with `isCurrent: true` and cannot be adopted.
   */
  readonly standardHome?: string | null;
  /** A directory the user just picked, offered but not yet active. */
  readonly pickedHome?: string | null;
  /**
   * Whether two paths that differ only in case are the same directory.
   * Defaults to the host platform's rule; tests pass it explicitly so the same
   * assertions hold on every platform.
   */
  readonly caseInsensitivePaths?: boolean;
}

/**
 * Inspect the current home and the candidates without changing anything.
 *
 * Paths must be absolute. A relative one would resolve against the shell's
 * working directory here and against the child's cwd at spawn, which is exactly
 * the kind of disagreement that makes a chosen directory look missing.
 *
 * A host asks for one probe per unique path; a standard or picked home that is
 * the current home, or a picked home equal to the standard one, is observed
 * once rather than repeatedly. Probe failures that describe the filesystem
 * (permission denied, a vanished directory) belong in the observation; a thrown
 * value is a programming error and is not swallowed.
 *
 * @param input the current home and the candidates to review
 * @param probe the narrow filesystem answer for one directory
 * @returns the current home plus candidate views; nothing is enabled
 */
export async function discoverHomes(
  input: HomeDiscoveryInput,
  probe: HomeProbe,
): Promise<HomeDiscovery> {
  assertAbsoluteHome(input.currentHome, "currentHome");

  const standardHome = nonEmpty(input.standardHome);
  const pickedHome = nonEmpty(input.pickedHome);

  if (standardHome !== null) {
    assertAbsoluteHome(standardHome, "standardHome");
  }

  if (pickedHome !== null) {
    assertAbsoluteHome(pickedHome, "pickedHome");
  }

  const caseInsensitive = input.caseInsensitivePaths ?? process.platform === "win32";
  const observe = memoiseProbe(probe, caseInsensitive);
  const currentKey = homeKey(input.currentHome, caseInsensitive);
  const currentObservation = await observe(input.currentHome);

  const standard =
    standardHome === null
      ? null
      : await viewOf("standard", standardHome, currentKey, caseInsensitive, observe);
  const picked =
    pickedHome === null
      ? null
      : await viewOf("picked", pickedHome, currentKey, caseInsensitive, observe);

  return {
    current: {
      path: input.currentHome,
      status: classifyHome(currentObservation),
    },
    standard,
    picked,
  };
}

/** A selection that a shell may persist and restart with. */
export interface HomeSelection {
  readonly path: string;
  readonly origin: "current" | "standard" | "picked";
}

/** Why a confirmed candidate was not adopted. */
export type HomeRefusal =
  /** The path is not one of the candidates in the discovery. */
  | "not-offered"
  /** The candidate is the directory already in use. */
  | "already-current"
  | "missing"
  | "not-directory"
  | "unreadable"
  | "unrecognised"
  | "occupied";

/** What the user asked to do with the candidates. */
export type HomeDecision =
  { readonly kind: "confirm"; readonly path: string } | { readonly kind: "decline" };

/**
 * What happened to the selection.
 *
 * `adopted` carries the candidate; `kept` is an explicit decline; `refused` is
 * a confirm that could not be honoured. In both of the latter the selection is
 * the unchanged current home, which is the invariant the page relies on.
 */
export type HomeDecisionResult =
  | { readonly kind: "adopted"; readonly selection: HomeSelection }
  | { readonly kind: "kept"; readonly selection: HomeSelection }
  | { readonly kind: "refused"; readonly refusal: HomeRefusal; readonly selection: HomeSelection };

/**
 * Apply one user decision to a discovery.
 *
 * `confirm.path` must be exactly one of the candidate paths the discovery
 * returned; a page passes `candidate.path` and never a path typed by hand. This
 * is the confirmation gate: inspecting a candidate cannot adopt it, only this
 * call with `kind: "confirm"` can, and only when the candidate is `ready`, not
 * the current home, and therefore `adoptable`.
 *
 * @param discovery the view the page rendered
 * @param decision the user's confirm or decline
 * @returns the selection to keep, or the refusal that keeps the current one
 */
export function decideHomeSelection(
  discovery: HomeDiscovery,
  decision: HomeDecision,
): HomeDecisionResult {
  const kept: HomeDecisionResult = {
    kind: "kept",
    selection: currentSelection(discovery),
  };

  if (decision.kind === "decline") {
    return kept;
  }

  const candidate = [discovery.standard, discovery.picked].find(
    (view): view is HomeCandidateView => view !== null && view.path === decision.path,
  );

  if (candidate === undefined) {
    return { kind: "refused", refusal: "not-offered", selection: currentSelection(discovery) };
  }

  if (candidate.isCurrent) {
    return {
      kind: "refused",
      refusal: "already-current",
      selection: currentSelection(discovery),
    };
  }

  if (candidate.status !== "ready") {
    return {
      kind: "refused",
      refusal: refusalOf(candidate.status),
      selection: currentSelection(discovery),
    };
  }

  return {
    kind: "adopted",
    selection: { path: candidate.path, origin: candidate.origin },
  };
}

/** The first value that is a string with non-whitespace content. */
function firstNonEmpty(...values: readonly (string | undefined)[]): string | null {
  for (const value of values) {
    const trimmed = value?.trim();

    if (trimmed !== undefined && trimmed.length > 0) {
      return trimmed;
    }
  }

  return null;
}

/** Treat an omitted, `null` or whitespace-only optional path as absent. */
function nonEmpty(value: string | null | undefined): string | null {
  return firstNonEmpty(value ?? undefined);
}

/** Refuse a relative path before it can be resolved against the wrong cwd. */
function assertAbsoluteHome(home: string, label: string): void {
  if (!path.isAbsolute(home)) {
    throw new TypeError(`${label} must be an absolute path: ${home}`);
  }
}

/** A path identity that applies the chosen case rule. */
function homeKey(home: string, caseInsensitive: boolean): string {
  const resolved = path.resolve(home);

  return caseInsensitive ? resolved.toLowerCase() : resolved;
}

/** Build one candidate view from its probe answer. */
async function viewOf(
  origin: "standard" | "picked",
  home: string,
  currentKey: string,
  caseInsensitive: boolean,
  observe: (home: string) => Promise<HomeObservation>,
): Promise<HomeCandidateView> {
  const observation = await observe(home);
  const status = classifyHome(observation);
  const isCurrent = homeKey(home, caseInsensitive) === currentKey;

  return {
    origin,
    path: home,
    status,
    isCurrent,
    adoptable: status === "ready" && !isCurrent,
  };
}

/** Probe each unique path once, even when two candidates name it. */
function memoiseProbe(
  probe: HomeProbe,
  caseInsensitive: boolean,
): (home: string) => Promise<HomeObservation> {
  const answers = new Map<string, Promise<HomeObservation>>();

  return (home) => {
    const key = homeKey(home, caseInsensitive);
    const existing = answers.get(key);

    if (existing !== undefined) {
      return existing;
    }

    const pending = Promise.resolve(probe(home));
    answers.set(key, pending);

    return pending;
  };
}

/** The unchanged selection a refusal or decline reports. */
function currentSelection(discovery: HomeDiscovery): HomeSelection {
  return { path: discovery.current.path, origin: "current" };
}

/** Map a non-ready status to the reason a confirm could not be honoured. */
function refusalOf(status: Exclude<HomeStatus, "ready">): HomeRefusal {
  switch (status) {
    case "missing":
      return "missing";
    case "not-directory":
      return "not-directory";
    case "unreadable":
      return "unreadable";
    case "unrecognised":
      return "unrecognised";
    case "occupied":
      return "occupied";
  }
}
