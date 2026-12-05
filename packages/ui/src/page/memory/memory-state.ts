/**
 * The memory page's state vocabulary, the rules that turn a scope into a
 * drawable block, and the small formatters the page needs.
 *
 * ## The one rule this file exists for
 *
 * Readings carry the scope they were produced for. The page is told which scope
 * it is drawing. When the two disagree -- a home switch, an agent switch, a
 * reconnect that bumped the generation -- nothing that was read may be drawn,
 * and the reason is named. This module is where that comparison lives, so the
 * page body has one branch to read instead of three.
 *
 * ## Why the comparison is on the readings, not on a remembered value
 *
 * Remembering "the scope drawn last render" in a ref would make the clear a
 * render-order effect: the first render of the new scope would still hold the
 * old list. Comparing the readings' own scope is a pure function of the props,
 * so there is no frame in which the old scope's file can be painted under the
 * new one.
 *
 * ## Why a disconnected link outranks everything
 *
 * A selected agent with stale readings and no link is still a page that cannot
 * read. The link's own sentence is the most useful thing to show, so it wins
 * over "no agent" and over a scope mismatch. The order is a total order, stated
 * once in {@link memoryBlockOf}, so two branches cannot disagree about which
 * state the page is in.
 */

import type { MemoryCopyKey, MemoryTranslator } from "./copy.js";
import type {
  MemoryCommit,
  MemoryFailure,
  MemoryFileContent,
  MemoryFileState,
  MemoryHistoryState,
  MemoryLink,
  MemoryListReading,
  MemoryListState,
  MemoryReadings,
  MemoryScope,
} from "./types.js";

/**
 * Separator used to fold a scope into one string.
 *
 * A NUL cannot appear in a home path or an engine id, so two different scopes
 * cannot collide by concatenation. It is the same trick the hidden-record
 * scope key uses, and it is kept private here because nothing outside this
 * module needs to parse the key.
 */
const SCOPE_SEPARATOR = "\u0000";

/** How many sha characters the page shows. The engine's own short id length. */
export const MEMORY_SHORT_SHA_LENGTH = 8;

/**
 * Fold a scope into a string that identifies exactly that scope.
 *
 * @param scope the home, agent and generation
 * @returns a stable key, distinct for every different scope
 */
export function memoryScopeKeyOf(scope: MemoryScope): string {
  return [scope.homeId, scope.agentId, String(scope.generation)].join(SCOPE_SEPARATOR);
}

/**
 * Why readings may not be drawn for a scope.
 *
 * `home` and `agent` are different sentences because they are different
 * mistakes: a home switch is a different folder, an agent switch is a different
 * owner of the same folder. `connection` says the home and agent are the same
 * but the link that read them is gone.
 */
export type MemoryClearReason = "home" | "agent" | "connection";

/**
 * Compare the scope the readings belong to with the scope being drawn.
 *
 * @param readingsScope the scope the readings were produced for
 * @param scope the scope the page was told to draw
 * @returns the reason the readings must not be drawn, or `null` when they match
 */
export function memoryClearReasonOf(
  readingsScope: MemoryScope,
  scope: MemoryScope,
): MemoryClearReason | null {
  if (readingsScope.homeId !== scope.homeId) {
    return "home";
  }

  if (readingsScope.agentId !== scope.agentId) {
    return "agent";
  }

  if (readingsScope.generation !== scope.generation) {
    return "connection";
  }

  return null;
}

/**
 * What the layout may draw, as one closed set.
 *
 * `no-agent` is a scope fact, not an empty folder: the page was mounted without
 * a selection and must not ask any home for "whatever files exist".
 */
export type MemoryBlock =
  | { readonly kind: "ready" }
  | { readonly kind: "no-agent" }
  | { readonly kind: "disconnected"; readonly reason: string | null }
  | { readonly kind: "cleared"; readonly reason: MemoryClearReason };

/**
 * Decide what the page may draw.
 *
 * The order is deliberate and total: a dropped link wins over a missing
 * selection, which wins over a scope mismatch, which wins over "draw".
 *
 * @param scope the scope the page was told to draw
 * @param link whether the link that produced the readings is up
 * @param readings the readings, stamped with their own scope
 * @returns the block the layout draws
 */
export function memoryBlockOf(
  scope: MemoryScope,
  link: MemoryLink,
  readings: MemoryReadings,
): MemoryBlock {
  if (link.status === "disconnected") {
    return { kind: "disconnected", reason: link.reason };
  }

  if (scope.agentId === "") {
    return { kind: "no-agent" };
  }

  const reason = memoryClearReasonOf(readings.scope, scope);

  return reason === null ? { kind: "ready" } : { kind: "cleared", reason };
}

/**
 * The path the reader currently shows, or `null` when it shows no file.
 *
 * A loading read keeps its path so the list row stays marked as the selection
 * instead of flickering to "nothing selected" while the answer is in flight. A
 * missing path is still a selection: the row is the file that was asked for.
 *
 * @param file the reader state
 * @returns the selected path, or `null`
 */
export function memoryFileSelectionOf(file: MemoryFileState): string | null {
  switch (file.kind) {
    case "idle":
      return null;
    case "loading":
    case "missing":
      return file.path;
    case "ready":
      return file.file.path;
    case "error":
      return null;
  }
}

/**
 * Format a byte count for the page's metadata line.
 *
 * Locale-neutral units, because a size is a number with a unit rather than a
 * translated sentence: every catalogue would spell these the same way and a
 * translation is a translation of nothing. The decimal point stays `.` for the
 * same reason a numeric field does -- it is digits, not prose.
 *
 * @param bytes the size the engine reported
 * @returns the size as text
 */
export function memorySizeText(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }

  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }

  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }

  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Shorten a commit sha for a history row.
 *
 * @param sha the full sha
 * @returns its first {@link MEMORY_SHORT_SHA_LENGTH} characters
 */
export function memoryShortSha(sha: string): string {
  return sha.slice(0, MEMORY_SHORT_SHA_LENGTH);
}

/** The answer to one folder listing. */
export type MemoryListResult =
  | { readonly ok: true; readonly reading: MemoryListReading }
  | { readonly ok: false; readonly failure: MemoryFailure };

/**
 * Turn a listing answer into a drawable state.
 *
 * @param result the host's answer
 * @returns the list state
 */
export function memoryListStateOf(result: MemoryListResult): MemoryListState {
  return result.ok
    ? { kind: "ready", reading: result.reading }
    : { kind: "error", failure: result.failure };
}

/**
 * The answer to one file read.
 *
 * `file: null` is the capability's own way of saying the path has no content at
 * that ref; it is a fact about the file, not a failure of the read.
 */
export type MemoryFileResult =
  | { readonly ok: true; readonly file: MemoryFileContent | null }
  | { readonly ok: false; readonly failure: MemoryFailure };

/**
 * Turn a file answer into a drawable state.
 *
 * @param path the path that was read
 * @param result the host's answer
 * @returns the reader state
 */
export function memoryFileStateOf(path: string, result: MemoryFileResult): MemoryFileState {
  if (!result.ok) {
    return { kind: "error", failure: result.failure };
  }

  if (result.file === null) {
    return { kind: "missing", path };
  }

  return { kind: "ready", file: result.file };
}

/**
 * The answer to one file history read.
 *
 * `truncated` is the host's statement that the engine had older commits than
 * the ones returned, so the empty and ready arms both carry it and the page
 * never derives completeness from the commit count alone.
 */
export type MemoryHistoryResult =
  | {
      readonly ok: true;
      readonly commits: readonly MemoryCommit[];
      readonly truncated: boolean;
    }
  | { readonly ok: false; readonly failure: MemoryFailure };

/**
 * Turn a history answer into a drawable state.
 *
 * @param path the path the history belongs to
 * @param result the host's answer
 * @returns the history state
 */
export function memoryHistoryStateOf(
  path: string,
  result: MemoryHistoryResult,
): MemoryHistoryState {
  if (!result.ok) {
    return { kind: "error", failure: result.failure };
  }

  return result.commits.length === 0
    ? { kind: "empty", path, truncated: result.truncated }
    : { kind: "ready", path, commits: result.commits, truncated: result.truncated };
}

/**
 * The heading one failure is drawn under.
 *
 * A permission refusal and a lost scope get their own headings: they are not
 * "the read failed", and a reader who retries a permission denial has been told
 * the wrong thing.
 *
 * @param failure the failure to describe
 * @param fallback the section's own failure heading
 * @param t the injected translator
 * @returns the heading
 */
export function memoryFailureTitle(
  failure: MemoryFailure,
  fallback: MemoryCopyKey,
  t: MemoryTranslator,
): string {
  if (failure.kind === "permission-denied") {
    return t("page.memory.permissionDenied");
  }

  if (failure.kind === "scope-mismatch") {
    return t("page.memory.clearedScopeTitle");
  }

  return t(fallback);
}

/**
 * The detail line one failure is drawn with.
 *
 * The engine's text is relayed unchanged; only an empty message is replaced,
 * because a blank detail under a failure heading reads as a rendering bug.
 * A scope mismatch has no engine text worth showing -- the host's guard refused
 * an answer that was never about this scope -- so it gets the clear sentence.
 *
 * @param failure the failure to describe
 * @param t the injected translator
 * @returns the detail line
 */
export function memoryFailureDetail(failure: MemoryFailure, t: MemoryTranslator): string {
  if (failure.kind === "scope-mismatch") {
    return t("page.memory.clearedBody");
  }

  return failure.message === "" ? t("page.memory.actionFailedFallback") : failure.message;
}
