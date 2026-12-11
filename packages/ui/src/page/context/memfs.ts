/**
 * The memory-statistics section's reading: three values and the honest states
 * around them.
 *
 * ## What the three values are, and are not
 *
 * The section states the size of the agent's memory store, how many commits the
 * recent window holds, and which file the newest commit touched. It deliberately
 * does not add a fourth figure: "lines added and removed in the last week" is a
 * different question about a different thing (a diff rather than a store), and a
 * section that drew both would be answering two questions under one heading.
 *
 * ## Why the shape has an arm per absence
 *
 * A store with no files, a store the reader may not read, a read that failed and
 * a host that has no route at all are four different facts, and a section that
 * merged any two of them would be telling the reader something nobody measured.
 * None of them is drawn as a zero: a size of `0` is a measured empty store, while
 * "we could not read it" has no size.
 *
 * ## Why the values are held together
 *
 * The size comes from the folder listing and the commit figures from the
 * repository history; they are two reads of one store, and a section that showed
 * a size from one read beside a commit count from another moment would be
 * quoting two different states as one. The host therefore hands over a reading
 * it assembled, and this module only decides what may be drawn.
 *
 * ## Why the words are the shared catalogue's
 *
 * The three labels already exist for the workspace rail (`page.workspace.rail.
 * memfs*`), and this section is the same three facts about the same store; a
 * second set of catalogue keys would be a second wording of one measurement. The
 * empty and unavailable sentences are the ones that already say "there is
 * nothing" and "this could not be read".
 */

/** The window the commit count covers, in days. */
export const CONTEXT_MEMFS_RECENT_WINDOW_DAYS = 7;

/**
 * One measured memory store.
 *
 * `lastFilePath` is `null` when the newest commit touched no file this build can
 * name - an empty commit, or a history that answered without a diff. The count is
 * still a measurement in that case, so the absence belongs to the one value
 * rather than to the whole reading.
 */
export interface ContextMemfsReading {
  /** Total size of the store's files, in bytes, summed from the listing. */
  readonly totalBytes: number;
  /** Commits inside {@link CONTEXT_MEMFS_RECENT_WINDOW_DAYS}, newest first counted. */
  readonly recentCommits: number;
  /** The file the newest commit involved, or `null` when it named none. */
  readonly lastFilePath: string | null;
}

/** Why there is nothing to state. */
export const CONTEXT_MEMFS_EMPTY_REASONS = ["no-files", "no-commits"] as const;

/** One reason the store has nothing to count. */
export type ContextMemfsEmptyReason = (typeof CONTEXT_MEMFS_EMPTY_REASONS)[number];

/** Why the store could not be stated. */
export const CONTEXT_MEMFS_UNAVAILABLE_REASONS = ["no-route", "permission"] as const;

/** One reason the read produced no measurement. */
export type ContextMemfsUnavailableReason = (typeof CONTEXT_MEMFS_UNAVAILABLE_REASONS)[number];

/**
 * The memory-statistics section's state.
 *
 * `hidden` is the first arm and the default a host should choose when it has no
 * route to the store: the entry is then not drawn at all, which is the required
 * treatment instead of a disabled control or a promised figure.
 */
export type ContextMemfsState =
  | { readonly status: "hidden" }
  | { readonly status: "loading" }
  | { readonly status: "empty"; readonly reason: ContextMemfsEmptyReason }
  | {
      readonly status: "unavailable";
      readonly reason: ContextMemfsUnavailableReason;
      /** The host's own sentence, when it wrote one. */
      readonly detail: string;
    }
  | { readonly status: "error"; readonly detail: string }
  | { readonly status: "ready"; readonly reading: ContextMemfsReading };

/** The state a host without the read supplies; also what an absent injection means. */
export const CONTEXT_MEMFS_HIDDEN: ContextMemfsState = Object.freeze({ status: "hidden" });

/* ------------------------------------------------------------------------- */
/* Narrowing a boundary payload                                              */
/* ------------------------------------------------------------------------- */

/** A plain record, or `null`. */
function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A reported non-negative integer, or `null`. */
function countOf(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

/** One reading off the boundary, or `null` when it is not one this build can draw. */
function readReading(value: unknown): ContextMemfsReading | null {
  const reading = recordOf(value);

  if (reading === null) return null;

  const totalBytes = countOf(reading["totalBytes"]);
  const recentCommits = countOf(reading["recentCommits"]);
  const rawPath = reading["lastFilePath"];

  if (totalBytes === null || recentCommits === null) return null;

  if (rawPath !== null && rawPath !== undefined) {
    if (typeof rawPath !== "string" || rawPath === "") return null;
  }

  return {
    totalBytes,
    recentCommits,
    lastFilePath: typeof rawPath === "string" ? rawPath : null,
  };
}

/**
 * Narrow one memory-statistics state as it crossed a process boundary.
 *
 * The panel hands this state over as JSON, so it arrives untrusted even though a
 * build produced it. A payload this build cannot read is `null` and the caller
 * hides the section: an invented size would be worse than a missing one.
 *
 * @param value the untrusted state
 * @returns the state, or `null` when it is not one this build can read
 */
export function readMemfsState(value: unknown): ContextMemfsState | null {
  const state = recordOf(value);

  if (state === null) return null;

  switch (state["status"]) {
    case "hidden":
      return CONTEXT_MEMFS_HIDDEN;
    case "loading":
      return { status: "loading" };
    case "empty": {
      const reason = state["reason"];

      return typeof reason === "string" &&
        (CONTEXT_MEMFS_EMPTY_REASONS as readonly string[]).includes(reason)
        ? { status: "empty", reason: reason as ContextMemfsEmptyReason }
        : null;
    }
    case "unavailable": {
      const reason = state["reason"];
      const detail = state["detail"];

      if (typeof reason !== "string" || typeof detail !== "string") return null;
      if (!(CONTEXT_MEMFS_UNAVAILABLE_REASONS as readonly string[]).includes(reason)) return null;

      return { status: "unavailable", reason: reason as ContextMemfsUnavailableReason, detail };
    }
    case "error": {
      const detail = state["detail"];

      return typeof detail === "string" ? { status: "error", detail } : null;
    }
    case "ready": {
      const reading = readReading(state["reading"]);

      return reading === null ? null : { status: "ready", reading };
    }
    default:
      return null;
  }
}

/**
 * One byte count in the units a reader can hold.
 *
 * Whole bytes below a kilobyte, one decimal above it: "983 B" is exact, and
 * "12.5 KB" is a size rather than a counter. The units are the file-system's
 * binary ones because this figure is a folder's size, not a network transfer's.
 *
 * @param bytes the measured size
 * @returns the text to print
 */
export function memfsBytesText(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${String(Math.round(bytes))} B`;

  const units = ["KB", "MB", "GB", "TB"] as const;
  let value = bytes / 1024;
  let unitIndex = 0;

  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }

  return `${value.toFixed(1)} ${units[unitIndex]}`;
}
