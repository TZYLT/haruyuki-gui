/**
 * The desktop adapter from the workspace data plane onto the shared file tree.
 *
 * What it maps, and what it refuses to decide
 *   The core workspace tree answers one depth-bounded read with three facts the
 *   tree itself does not speak: root-relative path spellings, a truncation verdict
 *   drawn from the engine's entry ceiling, and a closed set of failure codes that
 *   keep an operating-system refusal apart from an agent permission refusal. The
 *   shared store draws one level at a time and classifies an answer into the fixed
 *   set of states its view explains. The two vocabularies meet here, once, in the
 *   total functions below and the two source builders; neither side learns the
 *   other's spelling.
 *
 * Why the memory source is assembled from a listing rather than walked
 *   The memory route answers one flat list of the repository's files; it exposes
 *   no directory the tree could ask one level at a time. The tree is therefore
 *   assembled from that list: a row whose path continues past the folder being
 *   drawn is a folder, and a row that ends there is a file. The list is the whole
 *   repository, so every level costs one listing, and a truncated list is reported
 *   as a truncated folder -- opening a deeper folder cannot reveal what the list
 *   never returned.
 *
 * Why every unrecognised failure is one state
 *   A source answer is already a settled value in both vocabularies, so the
 *   mapping is exhaustive: the four codes the tree explains keep their own state,
 *   and every other code -- an invalid request, a refusal without a documented
 *   token, an unreadable frame, a transport fault -- becomes the generic failure
 *   the reader can retry. Nothing here parses an engine sentence.
 *
 * Why an empty answer is asked again
 *   The engine's tree read swallows a directory it could not open: a refused, a
 *   deleted or an agent-hidden folder answers with no rows and no failure, exactly
 *   like a folder that holds nothing. The tree's own answer cannot tell the two
 *   apart, so a listing with no rows is followed by one listing read of the same
 *   folder -- {@link FilesDirectoryProbe} -- and the count it reports is
 *   what the tree draws: nothing listed and nothing held is an empty folder,
 *   nothing listed while the folder reports entries is a partly unreadable one,
 *   and a probe this build cannot make leaves the emptiness unconfirmed rather
 *   than claimed.
 *
 * What this module never does
 *   It reads no file and sends no command. The project read and the listing probe
 *   are ports the host injects, which is what keeps the renderer free of a value
 *   import of the core package; the types are imported and erased. It also owns no
 *   state, so two surfaces built over the same ports cannot disagree about what a
 *   level says.
 */

import type {
  WorkspaceTreeEntry,
  WorkspaceTreeRequest,
  WorkspaceTreeResult,
  WorkspaceTreeSettled,
} from "@haruyuki/core";

import {
  filesLeafNameOf,
  filesNodeOf,
  filesParentPathOf,
  type FilesEntryType,
  type FilesTreeEntry,
  type FilesTreeFailure,
  type FilesTreeHolding,
  type FilesTreeLoad,
  type FilesTreeReading,
  type FilesTreeSource,
  type FilesTreeState,
} from "@haruyuki/ui";

/**
 * One project read, as the host performs it.
 *
 * The shape is the core data plane's own `readTree`: an injected port rather than
 * an import, because the renderer may not value-import the core package and the
 * main process is the only layer that speaks the engine channel. A host that has
 * no route for the workspace tree yet injects nothing, and the tree draws the
 * store's own "not connected" state instead of failing a click.
 */
export type FilesWorkspaceRead = (
  request: WorkspaceTreeRequest,
) => Promise<WorkspaceTreeSettled<WorkspaceTreeResult>>;

/**
 * One listing read of a folder the tree read could not describe.
 *
 * The question is asked in the core module's own terms -- one absolute directory,
 * the count of its children -- because the probe port and the tree port are the
 * same layer's business. A host with no listing route injects nothing, and the
 * tree then says the folder's contents are unconfirmed rather than empty.
 */
export type FilesDirectoryProbe = (absolutePath: string) => Promise<FilesDirectoryProbeSettled>;

/** One probe's answer: the folder's reported child count, or why it could not read. */
export type FilesDirectoryProbeSettled =
  | {
      readonly ok: true;
      /** The count the engine reported, or `null` when the reply carried none. */
      readonly total: number | null;
    }
  | { readonly ok: false; readonly failure: FilesTreeFailure };

/** The one level a project source asks for: the folder's direct children. */
const PROJECT_LEVEL_DEPTH = 1;

/* ------------------------------------------------------------------------- */
/* Project source                                                            */
/* ------------------------------------------------------------------------- */

/**
 * Turn one decoded subtree into the rows of the folder that was asked for.
 *
 * A depth-one read answers direct children only, so a path with no separator is
 * the row's own name. The defensive second rule is for an engine that answers a
 * deeper row anyway: the first segment of such a path is a folder, because a file
 * cannot contain the rest. A row seen twice keeps its stronger kind, so a folder
 * is never drawn as a file.
 *
 * @param entries the decoded rows, relative to the folder that was read
 * @returns the folder's direct children, in the order the engine wrote them
 */
export function filesTreeEntriesOf(
  entries: readonly WorkspaceTreeEntry[],
): readonly FilesTreeEntry[] {
  const rows = new Map<string, FilesEntryType>();

  for (const entry of entries) {
    // An empty name is not a row: the engine never writes one, and drawing it
    // would be a button that opens nothing.
    if (entry.path === "") continue;

    const separator = entry.path.indexOf("/");

    if (separator === -1) {
      rows.set(entry.path, entry.type);
      continue;
    }

    const folder = entry.path.slice(0, separator);
    if (rows.get(folder) !== "dir") rows.set(folder, "dir");
  }

  return [...rows].map(([path, type]) => ({ path, type }));
}

/**
 * Join an absolute root and a root-relative folder path.
 *
 * The tree's paths are root-relative by contract, and `""` is the root itself.
 * The separator is normalised to `/` because the engine writes and echoes POSIX
 * paths; a Windows root keeps its own separators before the first segment, which
 * the engine's path reader accepts.
 *
 * @param root the absolute folder the tree is rooted at
 * @param relative the root-relative folder, or `""` for the root
 * @returns the absolute path to read
 */
export function filesAbsolutePath(root: string, relative: string): string {
  const trimmed = root.replace(/[/\\]+$/, "");
  if (relative === "") return trimmed;
  return `${trimmed}/${relative.replace(/\\/g, "/")}`;
}

/**
 * Turn one project read into the tree's own reading.
 *
 * The truncation kind is the whole translation: a depth bound is the ordinary
 * lazy-load answer (opening the folder asks again), while the entry ceiling ended
 * the walk, so the folder is reported as holding more than is listed and no
 * second read of the same folder can help.
 *
 * @param result the settled read's value
 * @returns the rows, the deeper-level flag and the ceiling's evidence
 */
export function filesTreeReadingOf(result: WorkspaceTreeResult): FilesTreeReading {
  const kind = result.truncation.kind;

  return {
    entries: filesTreeEntriesOf(result.tree.entries),
    moreDepth: kind === "depth",
    truncated: kind === "entries",
    total: result.truncation.total,
  };
}

/**
 * The scope refusals this shell's workspace route states before any engine call.
 *
 * They are not engine failures: a window that may not read a directory must not
 * be told its read failed and could be retried. The tree draws them as the agent
 * layer's permission state, which offers no retry, and each keeps the route's
 * sentence as the text.
 */
const WORKSPACE_SCOPE_REFUSALS: ReadonlySet<string> = new Set([
  "unscoped",
  "unknown-home",
  "out-of-scope",
  "unsafe-path",
]);

/**
 * Classify one failed read into the state the tree explains.
 *
 * `code` is read as an untrusted string rather than as the engine client's union:
 * the reply crosses a process boundary, and this shell's own route adds refusals
 * about the window's scope that the engine vocabulary has never heard of. A scope
 * refusal is a permission answer -- not a failed read -- and every code this build
 * does not explain stays the retryable generic failure.
 *
 * @param failure the route's classified failure, with a code this side may not know
 * @returns the tree's failure, with the route's sentence kept as text
 */
export function filesTreeFailureOf(failure: {
  readonly code: string;
  readonly message: string;
}): FilesTreeFailure {
  if (WORKSPACE_SCOPE_REFUSALS.has(failure.code)) {
    return { kind: "agent-permission-denied", message: failure.message };
  }

  switch (failure.code) {
    case "os-permission-denied":
      return { kind: "os-permission-denied", message: failure.message };
    case "agent-permission-denied":
      return { kind: "agent-permission-denied", message: failure.message };
    case "not-found":
      return { kind: "not-found", message: failure.message };
    default:
      return { kind: "failed", message: failure.message };
  }
}

/**
 * Turn one settled project read into the store's load answer.
 *
 * @param settled the read's answer
 * @returns the reading or the classified failure
 */
export function filesTreeLoadOf(settled: WorkspaceTreeSettled<WorkspaceTreeResult>): FilesTreeLoad {
  return settled.ok
    ? { ok: true, reading: filesTreeReadingOf(settled.value) }
    : { ok: false, failure: filesTreeFailureOf(settled.failure) };
}

/**
 * Whether an answer with no rows leaves something for the folder's listing to say.
 *
 * Only an answer that listed nothing and stopped for no stated reason can hide a
 * folder the engine refused to walk: rows are already the answer, and a deeper
 * level or the entry ceiling is the read saying it knows more than it returned.
 *
 * @param reading one level's decoded answer
 * @returns whether the folder's own listing should be asked
 */
export function filesHoldingNeeded(reading: FilesTreeReading): boolean {
  return reading.entries.length === 0 && !reading.moreDepth && !reading.truncated;
}

/**
 * What one probe answer says a folder holds.
 *
 * A count of zero is the folder stating it holds nothing; a count above zero is
 * the folder stating rows the read did not get, and the count is kept so the
 * notice can name it. A probe that answered without a count states nothing.
 *
 * @param settled the probe's answer
 * @returns the holding the tree draws
 */
export function filesHoldingOfProbe(settled: FilesDirectoryProbeSettled): FilesTreeHolding {
  if (!settled.ok) return { kind: "unknown" };

  const total = settled.total;
  if (total === null || !Number.isSafeInteger(total) || total < 0) return { kind: "unknown" };

  return total === 0 ? { kind: "empty" } : { kind: "unreadable", known: total };
}

/**
 * Fold one probe answer into the load the tree receives.
 *
 * A permission refusal is the folder's own answer and keeps its scope, so the
 * reader is told which layer refused and the retry control stays away. A probe
 * this build cannot make is not a fault -- the read itself succeeded -- so the
 * tree says the folder's contents are unconfirmed. Every other fault is the
 * retryable failure, which is what a transport that dropped mid-question is.
 *
 * @param reading the read that listed no rows
 * @param settled the probe's answer
 * @returns the reading with its holding, or the failure the reader can retry
 */
export function filesTreeLoadOfProbe(
  reading: FilesTreeReading,
  settled: FilesDirectoryProbeSettled,
): FilesTreeLoad {
  if (settled.ok) {
    return { ok: true, reading: { ...reading, holding: filesHoldingOfProbe(settled) } };
  }

  switch (settled.failure.kind) {
    case "os-permission-denied":
    case "agent-permission-denied":
      return { ok: false, failure: settled.failure };
    case "unavailable":
      return { ok: true, reading: { ...reading, holding: { kind: "unknown" } } };
    default:
      return { ok: false, failure: { kind: "failed", message: settled.failure.message } };
  }
}

/**
 * Ask one folder's listing, folding an absent route and a thrown probe into answers.
 *
 * @param probe the injected probe, if this build has one
 * @param absolute the folder to ask about
 * @returns the probe's answer, never a rejection
 */
async function probeHolding(
  probe: FilesDirectoryProbe | undefined,
  absolute: string,
): Promise<FilesDirectoryProbeSettled> {
  if (probe === undefined) return { ok: false, failure: { kind: "unavailable", message: null } };

  try {
    return await probe(absolute);
  } catch {
    return { ok: false, failure: { kind: "failed", message: null } };
  }
}

/**
 * Build the project source: one absolute folder in, one level of rows out.
 *
 * The absolute root is this module's only configuration, and both reads are ports.
 * A read that throws is folded into the generic failure rather than left to
 * reject, and so is a probe, so an adapter bug cannot leave a folder loading
 * forever. The probe is asked only where it is the only evidence there is: an
 * answer with no rows and no stated reason.
 *
 * @param options the absolute root, the injected read and the optional listing probe
 * @returns the source the shared store reads
 */
export function createWorkspaceFilesTreeSource(options: {
  readonly root: string;
  readonly read: FilesWorkspaceRead;
  /** The listing look, or absent when this build has no listing route. */
  readonly probe?: FilesDirectoryProbe;
}): FilesTreeSource {
  return {
    readChildren: async ({ path }) => {
      const absolute = filesAbsolutePath(options.root, path);
      let settled: WorkspaceTreeSettled<WorkspaceTreeResult>;

      try {
        settled = await options.read({ path: absolute, depth: PROJECT_LEVEL_DEPTH });
      } catch {
        return { ok: false, failure: { kind: "failed", message: null } };
      }

      const load = filesTreeLoadOf(settled);

      // A failed read already says why, and an answer that listed rows or stopped
      // for a stated reason has nothing left for a listing to add.
      if (!load.ok || !filesHoldingNeeded(load.reading)) return load;

      return filesTreeLoadOfProbe(load.reading, await probeHolding(options.probe, absolute));
    },
  };
}

/* ------------------------------------------------------------------------- */
/* Memory source                                                             */
/* ------------------------------------------------------------------------- */

/**
 * One row of the memory route's flat listing.
 *
 * `kind` is the route's own word for the entry and is carried through untouched:
 * the tree draws a file as a file whatever kind it is, and a host that later
 * wants kind-specific icons has the value here rather than a second read.
 */
export interface FilesMemoryEntry {
  readonly path: string;
  readonly kind: string;
}

/** One decoded memory listing: the whole repository, as the route reported it. */
export interface FilesMemoryReading {
  readonly entries: readonly FilesMemoryEntry[];
  /** The list stopped before the tree did; the rows are a prefix, not the whole. */
  readonly truncated: boolean;
  /** The engine's own count when it reported one. */
  readonly total: number | null;
}

/** One failed memory listing, in the route's vocabulary. */
export interface FilesMemoryFailure {
  readonly code: string;
  /** The route's or the engine's sentence, or `null` when it wrote none. */
  readonly message: string | null;
}

/** One settled memory listing. */
export type FilesMemorySettled =
  | { readonly ok: true; readonly value: FilesMemoryReading }
  | { readonly ok: false; readonly failure: FilesMemoryFailure };

/** The injected memory listing. */
export type FilesMemoryList = () => Promise<FilesMemorySettled>;

/**
 * Classify one failed memory listing into the state the tree explains.
 *
 * `permission-denied` is the memory route's own guard, which is the agent layer's
 * refusal rather than the operating system's; `unsupported` means this build has
 * no memory route mounted at all, which is the tree's "not connected" state. Every
 * other code is the retryable generic failure.
 *
 * @param failure the route's classified failure
 * @returns the tree's failure
 */
export function filesMemoryFailureOf(failure: FilesMemoryFailure): FilesTreeFailure {
  switch (failure.code) {
    case "permission-denied":
      return { kind: "agent-permission-denied", message: failure.message };
    case "not-found":
      return { kind: "not-found", message: failure.message };
    case "unsupported":
      return { kind: "unavailable", message: null };
    default:
      return { kind: "failed", message: failure.message };
  }
}

/**
 * The rows of one memory folder.
 *
 * A listing row is a file path, so the folder being drawn is a prefix of it. The
 * next segment after that prefix decides the row: the segment alone is a file,
 * the segment followed by another separator is a folder. Folders are listed
 * before files and each group alphabetically, so two listings of the same tree
 * draw the same order.
 *
 * @param entries the decoded flat listing
 * @param directory the root-relative folder being drawn, `""` for the root
 * @returns the folder's direct children
 */
export function filesMemoryRowsOf(
  entries: readonly FilesMemoryEntry[],
  directory: string,
): readonly FilesTreeEntry[] {
  const prefix = directory === "" ? "" : `${directory}/`;
  const folders = new Set<string>();
  const files = new Set<string>();

  for (const entry of entries) {
    const path = entry.path.replace(/\\/g, "/");
    if (!path.startsWith(prefix)) continue;

    const rest = path.slice(prefix.length);
    if (rest === "") continue;

    const separator = rest.indexOf("/");
    if (separator === -1) files.add(rest);
    else folders.add(rest.slice(0, separator));
  }

  // A folder wins a name collision: a row with children cannot also be the file
  // those children sit in, so drawing both would offer a file that cannot open.
  const rows: FilesTreeEntry[] = [
    ...[...folders].sort().map((path) => ({ path, type: "dir" as const })),
    ...[...files]
      .filter((name) => !folders.has(name))
      .sort()
      .map((path) => ({ path, type: "file" as const })),
  ];

  return rows;
}

/**
 * Build the memory source over the injected listing.
 *
 * @param list the route's listing, already scoped to the memory repository
 * @returns the source the shared store reads
 */
export function createMemoryFilesTreeSource(list: FilesMemoryList): FilesTreeSource {
  return {
    readChildren: async ({ path: directory }) => {
      let settled: FilesMemorySettled;

      try {
        settled = await list();
      } catch {
        return { ok: false, failure: { kind: "failed", message: null } };
      }

      if (!settled.ok) return { ok: false, failure: filesMemoryFailureOf(settled.failure) };

      const entries = filesMemoryRowsOf(settled.value.entries, directory);
      // The listing is the whole repository, so a folder it does not mention was
      // read and is empty -- unless the listing itself was cut short, in which case
      // the missing rows may be exactly the ones this folder holds.
      const holding: FilesTreeHolding | undefined =
        entries.length > 0
          ? undefined
          : settled.value.truncated
            ? { kind: "unknown" }
            : { kind: "empty" };

      return {
        ok: true,
        reading: {
          entries,
          // Every folder is asked again from the same listing, so a deeper row is
          // the ordinary lazy answer; a truncated listing is the ceiling's answer.
          moreDepth: entries.some((entry) => entry.type === "dir"),
          truncated: settled.value.truncated,
          total: settled.value.total,
          ...(holding === undefined ? {} : { holding }),
        },
      };
    },
  };
}

/* ------------------------------------------------------------------------- */
/* Selection                                                                 */
/* ------------------------------------------------------------------------- */

/**
 * What the selected row is, as the folder that contains it reported it.
 *
 * A store snapshot holds only the folders that were read, so the answer for a row
 * comes from its parent's entries: a name listed as a file there is a file, and a
 * folder row is the folder itself. `null` means no answered folder contains that
 * name yet -- a selection made before its parent was read, which the surfaces must
 * not turn into an open page.
 *
 * @param state the store's snapshot
 * @param path the selected row, or `null`
 * @returns the row's kind, or `null` when the parent has not answered for it
 */
export function filesTreeEntryTypeOf(
  state: FilesTreeState,
  path: string | null,
): FilesEntryType | null {
  if (path === null || path === "") return null;

  const parent = filesNodeOf(state, filesParentPathOf(path));
  if (parent.kind !== "ready") return null;

  const name = filesLeafNameOf(path);

  return parent.entries.find((entry) => entry.path === name)?.type ?? null;
}
