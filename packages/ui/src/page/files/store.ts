/**
 * The shared file tree store: which folders are open, which path is selected,
 * which of the two sources is drawn, and what each folder's last read said.
 *
 * Why one store and not two
 *   The narrow card and the middle-area page draw the same tree. A reader who
 *   expands a folder in one of them must not see it collapsed in the other, and a
 *   card that read the tree again on mount would issue a second read of the same
 *   directory. So both surfaces are handed this store and read one snapshot; the
 *   density they draw it at is their own business, and the store has no opinion
 *   about it.
 *
 * What it owns
 *   The expansion set, the selected path, the source switch, and the node state
 *   that each read produced. Nothing here draws, styles, or formats a sentence.
 *   The words for a state come from `./copy`, and the two sources are injected:
 *   the store names neither an engine command nor an absolute directory path. A
 *   source is asked for one level at a time and answers with a reading or a
 *   classified failure, so the adapter decides how a wire answer maps onto these
 *   two shapes.
 *
 * Why a level is read on demand and never eagerly
 *   The tree is lazy: the root is read once, and a folder's children are read when
 *   it is expanded. Reading the whole subtree on mount would spend the engine's
 *   entry ceiling on the first folder of a large project and would draw rows the
 *   reader never asked for.
 *
 * Why the root path is the empty string
 *   A tree path here is root-relative, because that is the spelling the engine's
 *   tree uses. `""` is the root itself, so one key space covers every level and a
 *   snapshot stays a plain object. An absolute path, a `..` segment or a leading
 *   separator is refused by {@link normalizeFilesTreePath} rather than normalised
 *   into something outside the tree.
 *
 * Why a late answer is dropped
 *   A host may switch the source, or a reader may retry a folder, while a read is
 *   travelling. An answer that arrives afterwards describes a tree that is no
 *   longer drawn, so it is dropped instead of overwriting the new state. The guard
 *   is a generation counter for source switches and refreshes plus a per-path
 *   epoch for retries, which is why a retried folder does not silently discard the
 *   other branches' pending reads.
 *
 * Why "ready" and "truncated" are one arm
 *   A read that reached the engine's entry ceiling still returns rows. Splitting
 *   it into a separate state would make the view draw either the rows or the
 *   notice, when the reader needs both: what was found, and that the folder holds
 *   more than is listed. So `ready` carries `truncated`, and
 *   {@link filesNodeNoticeOf} derives the notice from it.
 *
 * Why "no rows" is three states rather than one
 *   The engine's tree read swallows a directory it cannot open: a folder that was
 *   refused by the system, that no longer exists, or that the agent may not read
 *   answers with no rows and no failure, exactly like a folder that holds nothing.
 *   Drawing all of them as "this folder is empty" tells the reader a fact nobody
 *   established. So a listing with no rows carries what the source asked of the
 *   folder's own listing -- {@link FilesTreeHolding} -- and the store keeps the
 *   three answers apart: `empty` when the folder was asked and holds nothing,
 *   `unreadable` when it reports entries the tree did not list (and how many),
 *   and `unknown` when no listing could be asked for. A source that states
 *   nothing is taken to have read the level completely, which is how a source
 *   with one route and no separate listing keeps its old behaviour.
 */

/** The two data sources the tree can draw. */
export type FilesSourceId = "project" | "memory";

/** Every source, in the order the switch offers them. */
export const FILES_SOURCE_IDS = ["project", "memory"] as const satisfies readonly FilesSourceId[];

/** The key of the tree's own root. */
export const FILES_TREE_ROOT = "";

/** The two entry kinds the tree draws. */
export type FilesEntryType = "file" | "dir";

/**
 * One row of a decoded directory level.
 *
 * `path` is the row's name *inside the directory it was read from*, not a path
 * from the tree's root: the store composes the two, so a level read in isolation
 * needs no knowledge of where it hangs. A caller holding root-relative paths (the
 * engine's own tree spelling) contributes through {@link filesParentPathOf} at the
 * adapter, once, instead of every subtree read knowing the root.
 */
export interface FilesTreeEntry {
  readonly path: string;
  readonly type: FilesEntryType;
}

/**
 * What a source established about a folder whose read listed no rows.
 *
 * Only meaningful for an answer with an empty `entries`: a read that returned rows
 * has shown the reader what the folder holds. The distinction exists because the
 * engine's tree read answers a directory it could not open the same way it answers
 * an empty one -- successfully, with no rows -- so the source has to say which of
 * the two it is, and whether it could ask at all.
 */
export type FilesTreeHolding =
  /** The folder was asked and holds nothing. */
  | { readonly kind: "empty" }
  /** The folder reports `known` entries that the read did not list. */
  | { readonly kind: "unreadable"; readonly known: number }
  /** Nothing confirmed either way: no listing could be asked for. */
  | { readonly kind: "unknown" };

/** One level's answer from a source. */
export interface FilesTreeReading {
  readonly entries: readonly FilesTreeEntry[];
  /** A deeper level exists; opening a folder asks again. */
  readonly moreDepth: boolean;
  /** The engine's entry ceiling ended this read: opening a folder cannot help. */
  readonly truncated: boolean;
  /** The engine's own count when it reported one. */
  readonly total: number | null;
  /**
   * What the folder holds, when this read listed no rows.
   *
   * Absent means the source read the level completely and the folder holds
   * nothing: a source with a single route that cannot ask the folder's listing
   * makes no stronger claim than the read itself did.
   */
  readonly holding?: FilesTreeHolding;
}

/** Why one level could not be read, as the branch key a surface draws. */
export type FilesTreeFailureKind =
  | "os-permission-denied"
  | "agent-permission-denied"
  | "not-found"
  /** No source is wired for this id. */
  | "unavailable"
  /** Anything else: a transport fault, a refusal without a documented token. */
  | "failed";

/** One failed read; `message` is the source's own sentence when it had one. */
export interface FilesTreeFailure {
  readonly kind: FilesTreeFailureKind;
  readonly message: string | null;
}

/** A source's answer for one level. */
export type FilesTreeLoad =
  | { readonly ok: true; readonly reading: FilesTreeReading }
  | { readonly ok: false; readonly failure: FilesTreeFailure };

/** What a source is asked for: one root-relative directory, `""` for the root. */
export interface FilesChildrenRequest {
  readonly path: string;
}

/**
 * One data source, as the tree needs it.
 *
 * The adapter owns the absolute root and the command: this side only names a
 * root-relative directory. Each entry it answers with names the row *inside the
 * requested directory* (`FilesTreeEntry.path`), so adapting a reply that carries
 * root-relative paths is one prefix computation in the adapter rather than a rule
 * this store would have to apply to every level. A source that cannot read at all
 * answers the failure arm rather than throwing; a thrown read is folded into
 * `failed` anyway, so an adapter bug cannot leave the tree loading forever.
 */
export interface FilesTreeSource {
  readonly readChildren: (request: FilesChildrenRequest) => Promise<FilesTreeLoad>;
}

/** The sources a store may draw, by id. */
export type FilesTreeSources = Partial<Record<FilesSourceId, FilesTreeSource>>;

/** One directory's state in the tree. */
export type FilesNodeState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | {
      readonly kind: "ready";
      readonly entries: readonly FilesTreeEntry[];
      readonly moreDepth: boolean;
      readonly truncated: boolean;
      readonly total: number | null;
    }
  /** Read, and nothing was withheld: the folder holds nothing. */
  | { readonly kind: "empty" }
  /** Read, and the folder reports `known` entries the read did not list. */
  | { readonly kind: "unreadable"; readonly known: number }
  /** Read, but nothing confirmed whether the folder holds anything. */
  | { readonly kind: "unknown" }
  | {
      readonly kind: "permission-denied";
      readonly scope: "os" | "agent";
      readonly message: string | null;
    }
  | { readonly kind: "failed"; readonly message: string | null }
  | { readonly kind: "unavailable" };

/**
 * What a directory's state says to the reader, as one closed vocabulary.
 *
 * `none` is "there is nothing to explain": an idle folder draws nothing, and a
 * ready folder with rows draws its rows. The explanation states are `empty`,
 * `unreadable`, `unknown`, `permission-denied`, `truncated` and `failed`;
 * `loading` and `unavailable` are the two facts about the read itself.
 */
export type FilesNodeNotice =
  | { readonly kind: "none" }
  | { readonly kind: "loading" }
  | { readonly kind: "empty" }
  | { readonly kind: "unreadable"; readonly known: number }
  | { readonly kind: "unknown" }
  | { readonly kind: "truncated"; readonly total: number | null }
  | { readonly kind: "permission-denied"; readonly scope: "os" | "agent" }
  | { readonly kind: "failed" }
  | { readonly kind: "unavailable" };

/** The whole tree, as one immutable snapshot. */
export interface FilesTreeState {
  readonly source: FilesSourceId;
  /** Expanded directory paths, in the order they were opened; the root is first. */
  readonly expanded: readonly string[];
  readonly selected: string | null;
  /** Every directory that has been asked about, keyed by path. */
  readonly nodes: Readonly<Record<string, FilesNodeState>>;
  /** Bumped on every change, so a consumer can tell two snapshots apart. */
  readonly revision: number;
}

/** Why a reveal stopped short. */
export type FilesRevealResult =
  | { readonly kind: "revealed"; readonly path: string }
  | { readonly kind: "missing"; readonly path: string; readonly at: string }
  | {
      readonly kind: "failed";
      readonly path: string;
      readonly at: string;
      readonly failure: FilesTreeFailure;
    }
  | { readonly kind: "invalid"; readonly path: string };

/** What a store needs to be built. */
export interface FilesTreeStoreOptions {
  readonly sources: FilesTreeSources;
  /** Defaults to `project`. */
  readonly initialSource?: FilesSourceId;
}

/** The shared tree store the two surfaces read. */
export interface FilesTreeStore {
  /** The current snapshot; stable while nothing changed. */
  readonly getSnapshot: () => FilesTreeState;
  readonly subscribe: (listener: () => void) => () => void;
  /** Switch sources; everything read for the previous one is cleared. */
  readonly setSource: (source: FilesSourceId) => void;
  /** Read one level unless it already has a state; `""` is the root. */
  readonly load: (path?: string) => Promise<void>;
  /** Read a directory if needed, then open it. */
  readonly expand: (path: string) => Promise<void>;
  /** Close a directory. The root stays open. */
  readonly collapse: (path: string) => void;
  readonly toggle: (path: string) => Promise<void>;
  readonly select: (path: string | null) => void;
  /** Open every ancestor of a root-relative path and select it. */
  readonly revealPath: (path: string) => Promise<FilesRevealResult>;
  /** Clear everything and re-read the root. */
  readonly refresh: () => Promise<void>;
  /** Re-read one directory, dropping an answer still in flight for it. */
  readonly retry: (path: string) => Promise<void>;
}

/* ------------------------------------------------------------------------- */
/* Paths                                                                     */
/* ------------------------------------------------------------------------- */

/**
 * Normalise one root-relative tree path.
 *
 * Accepted: `src`, `src/page/files`, `src\\page`, `./src/page`. Refused: an empty
 * string, an absolute path, a drive letter, and any `..` segment. The refusal is
 * deliberate rather than a normalisation: a path that names something above the
 * tree cannot be revealed by a tree, and silently stripping the segment would
 * select a different row than the caller named.
 *
 * @param value the caller's path
 * @returns the canonical path, or `null` when it does not name a row in the tree
 */
export function normalizeFilesTreePath(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;

  const slashed = trimmed.replace(/\\/g, "/");
  if (slashed.startsWith("/")) return null;
  if (/^[A-Za-z]:/.test(slashed)) return null;

  const parts: string[] = [];
  for (const part of slashed.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") return null;
    parts.push(part);
  }

  return parts.length === 0 ? null : parts.join("/");
}

/** The proper ancestors of a path, root first; the path itself is excluded. */
export function filesAncestorPathsOf(path: string): string[] {
  const ancestors = [FILES_TREE_ROOT];
  let prefix = FILES_TREE_ROOT;
  const segments = path.split("/");
  for (const segment of segments.slice(0, -1)) {
    prefix = prefix === FILES_TREE_ROOT ? segment : `${prefix}/${segment}`;
    ancestors.push(prefix);
  }
  return ancestors;
}

/** The directory one path sits in; `""` for a top-level row. */
export function filesParentPathOf(path: string): string {
  const index = path.lastIndexOf("/");
  return index === -1 ? FILES_TREE_ROOT : path.slice(0, index);
}

/** The last segment of a path, which is the row's own name. */
export function filesLeafNameOf(path: string): string {
  const index = path.lastIndexOf("/");
  return index === -1 ? path : path.slice(index + 1);
}

/* ------------------------------------------------------------------------- */
/* Derivation                                                                */
/* ------------------------------------------------------------------------- */

/** One path's state, treating a path nobody asked about as idle. */
export function filesNodeOf(state: FilesTreeState, path: string): FilesNodeState {
  return state.nodes[path] ?? { kind: "idle" };
}

/** Whether a directory is open in one snapshot. */
export function isFilesPathExpanded(state: FilesTreeState, path: string): boolean {
  return state.expanded.includes(path);
}

/**
 * What one state explains.
 *
 * @param node a directory's state
 * @returns the notice the view draws, or `none`
 */
export function filesNodeNoticeOf(node: FilesNodeState): FilesNodeNotice {
  switch (node.kind) {
    case "idle":
      return { kind: "none" };
    case "loading":
      return { kind: "loading" };
    case "empty":
      return { kind: "empty" };
    case "unreadable":
      return { kind: "unreadable", known: node.known };
    case "unknown":
      return { kind: "unknown" };
    case "unavailable":
      return { kind: "unavailable" };
    case "permission-denied":
      return { kind: "permission-denied", scope: node.scope };
    case "failed":
      return { kind: "failed" };
    case "ready":
      return node.truncated ? { kind: "truncated", total: node.total } : { kind: "none" };
  }
}

/* ------------------------------------------------------------------------- */
/* The store                                                                 */
/* ------------------------------------------------------------------------- */

/** Turn one settled read into the node state it describes. */
function nodeOfReading(reading: FilesTreeReading): FilesNodeState {
  // A capped read always stops after at least one entry, so the held-back case is
  // never a whole level; what an empty answer means is decided by what the source
  // asked the folder's listing, not by the rows alone.
  if (reading.entries.length === 0) {
    const holding = reading.holding ?? { kind: "empty" };

    switch (holding.kind) {
      case "empty":
        return { kind: "empty" };
      case "unreadable":
        return { kind: "unreadable", known: holding.known };
      case "unknown":
        return { kind: "unknown" };
    }
  }

  return {
    kind: "ready",
    entries: reading.entries,
    moreDepth: reading.moreDepth,
    truncated: reading.truncated,
    total: reading.total,
  };
}

/** Turn one classified failure into the node state it describes. */
function nodeOfFailure(failure: FilesTreeFailure): FilesNodeState {
  switch (failure.kind) {
    case "os-permission-denied":
      return { kind: "permission-denied", scope: "os", message: failure.message };
    case "agent-permission-denied":
      return { kind: "permission-denied", scope: "agent", message: failure.message };
    case "unavailable":
      return { kind: "unavailable" };
    case "not-found":
    case "failed":
      return { kind: "failed", message: failure.message };
  }
}

/** The failure a node state stands for, for a reveal that stopped there. */
function failureOfNode(node: FilesNodeState): FilesTreeFailure {
  if (node.kind === "permission-denied") {
    return {
      kind: node.scope === "os" ? "os-permission-denied" : "agent-permission-denied",
      message: node.message,
    };
  }
  if (node.kind === "unavailable") return { kind: "unavailable", message: null };
  // A level that answered with nothing to list cannot be walked into: the rows a
  // reveal would need are exactly what the read did not get, whatever the reason.
  return { kind: "failed", message: node.kind === "failed" ? node.message : null };
}

/** Whether a level was read but has no rows to draw. */
function hasNoRows(node: FilesNodeState): boolean {
  return node.kind === "empty" || node.kind === "unreadable" || node.kind === "unknown";
}

/**
 * Whether a level was read, so opening it draws either its rows or its notice.
 *
 * A folder that answered with no rows must still open: the notice explaining why
 * belongs to that folder, and a click that did nothing would be a second silence.
 *
 * @param node a directory's state
 * @returns whether the folder can be opened
 */
function isOpenable(node: FilesNodeState): boolean {
  return node.kind === "ready" || hasNoRows(node);
}

/**
 * Build a tree store over the injected sources.
 *
 * @param options the sources and the source to draw first
 * @returns a store whose snapshots are immutable values
 */
export function createFilesTreeStore(options: FilesTreeStoreOptions): FilesTreeStore {
  let source: FilesSourceId = options.initialSource ?? "project";
  let expanded: string[] = [FILES_TREE_ROOT];
  let selected: string | null = null;
  let nodes: Record<string, FilesNodeState> = { [FILES_TREE_ROOT]: { kind: "idle" } };
  let revision = 0;
  let generation = 0;

  const epoch = new Map<string, number>();
  /** The read of each folder that is in flight, so a second caller awaits it. */
  const pending = new Map<string, Promise<FilesNodeState>>();
  const listeners = new Set<() => void>();

  function build(): FilesTreeState {
    return Object.freeze({
      source,
      expanded: Object.freeze([...expanded]),
      selected,
      nodes: Object.freeze({ ...nodes }),
      revision,
    });
  }

  let snapshot = build();

  function commit(): void {
    revision += 1;
    snapshot = build();
    for (const listener of [...listeners]) listener();
  }

  function setNode(path: string, node: FilesNodeState): void {
    nodes = { ...nodes, [path]: node };
  }

  function bumpEpoch(path: string): number {
    const next = (epoch.get(path) ?? 0) + 1;
    epoch.set(path, next);
    return next;
  }

  function open(path: string): void {
    if (expanded.includes(path)) return;
    expanded = [...expanded, path];
  }

  /**
   * Read one level unless it already has a state other than `idle`.
   *
   * A second caller -- a reveal arriving while the root is still being read, or
   * two surfaces mounting at once -- awaits the read in flight instead of being
   * handed `loading`. A promise rather than the current state is what makes the
   * distinction possible, and it is also what stops a second command for the same
   * folder.
   */
  function ensureLoaded(path: string): Promise<FilesNodeState> {
    const inFlight = pending.get(path);
    if (inFlight !== undefined) return inFlight;

    const current = nodes[path];
    if (current !== undefined && current.kind !== "idle") return Promise.resolve(current);

    let task: Promise<FilesNodeState>;
    task = loadLevel(path).finally(() => {
      if (pending.get(path) === task) pending.delete(path);
    });
    pending.set(path, task);
    return task;
  }

  /** Read one level and apply its answer unless it was superseded. */
  async function loadLevel(path: string): Promise<FilesNodeState> {
    const adapter = options.sources[source];
    if (adapter === undefined) {
      setNode(path, { kind: "unavailable" });
      commit();
      return nodes[path] ?? { kind: "unavailable" };
    }

    setNode(path, { kind: "loading" });
    commit();

    const token = bumpEpoch(path);
    const sentIn = generation;

    let settled: FilesTreeLoad;
    try {
      settled = await adapter.readChildren({ path });
    } catch {
      settled = { ok: false, failure: { kind: "failed", message: null } };
    }

    // The source switched or the tree was reset while this read travelled.
    if (sentIn !== generation) return nodes[path] ?? { kind: "idle" };
    // The same folder was retried while this answer travelled.
    if ((epoch.get(path) ?? 0) !== token) return nodes[path] ?? { kind: "idle" };

    const next = settled.ok ? nodeOfReading(settled.reading) : nodeOfFailure(settled.failure);
    setNode(path, next);
    commit();
    return next;
  }

  async function expand(path: string): Promise<void> {
    const node = await ensureLoaded(path);
    if (!isOpenable(node)) return;
    if (expanded.includes(path)) return;
    open(path);
    commit();
  }

  function collapse(path: string): void {
    // The root is the tree's spine: closing it would leave the surface with
    // nothing to draw and no way back, so it stays open.
    if (path === FILES_TREE_ROOT) return;
    if (!expanded.includes(path)) return;
    expanded = expanded.filter((candidate) => candidate !== path);
    commit();
  }

  function select(path: string | null): void {
    if (selected === path) return;
    selected = path;
    commit();
  }

  async function revealPath(rawPath: string): Promise<FilesRevealResult> {
    const path = normalizeFilesTreePath(rawPath);
    if (path === null) return { kind: "invalid", path: rawPath };

    const segments = path.split("/");
    const ancestors = filesAncestorPathsOf(path);

    for (let index = 0; index < ancestors.length; index += 1) {
      const ancestor = ancestors[index] ?? FILES_TREE_ROOT;
      const node = await ensureLoaded(ancestor);
      if (node.kind !== "ready" && node.kind !== "empty") {
        return { kind: "failed", path, at: ancestor, failure: failureOfNode(node) };
      }

      const wasOpen = expanded.includes(ancestor);
      open(ancestor);
      if (!wasOpen) commit();

      // The next segment is the one this level must contain: another ancestor, or
      // the target itself at the last level.
      const nextName = segments[index] ?? "";
      const nextIsTarget = index === ancestors.length - 1;
      const next =
        node.kind === "ready" ? node.entries.find((entry) => entry.path === nextName) : undefined;

      if (next === undefined) return { kind: "missing", path, at: ancestor };
      // A file cannot contain the remaining segments, so the tree does not hold
      // the path even when the name matched at a level above it.
      if (!nextIsTarget && next.type !== "dir") return { kind: "missing", path, at: ancestor };
    }

    select(path);
    return { kind: "revealed", path };
  }

  async function refresh(): Promise<void> {
    generation += 1;
    epoch.clear();
    pending.clear();
    expanded = [FILES_TREE_ROOT];
    selected = null;
    nodes = { [FILES_TREE_ROOT]: { kind: "idle" } };
    commit();
    await ensureLoaded(FILES_TREE_ROOT);
  }

  async function retry(path: string): Promise<void> {
    pending.delete(path);
    bumpEpoch(path);
    setNode(path, { kind: "idle" });
    commit();
    await ensureLoaded(path);
  }

  function setSource(next: FilesSourceId): void {
    if (next === source) return;
    source = next;
    generation += 1;
    epoch.clear();
    pending.clear();
    expanded = [FILES_TREE_ROOT];
    selected = null;
    nodes = { [FILES_TREE_ROOT]: { kind: "idle" } };
    commit();
  }

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setSource,
    load: async (path) => {
      await ensureLoaded(path ?? FILES_TREE_ROOT);
    },
    expand,
    collapse,
    toggle: async (path) => {
      if (expanded.includes(path)) collapse(path);
      else await expand(path);
    },
    select,
    revealPath,
    refresh,
    retry,
  };
}
