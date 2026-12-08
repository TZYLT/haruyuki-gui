/**
 * Pure formatting and summary helpers for the Desktop side-rail info cards
 * (MemFS stats and Context/Turn metrics).
 */

const SEVEN_DAYS_MS = 7 * 86_400_000;
const utf8Encoder = new TextEncoder();

export interface MemfsCommitDiffStats {
  readonly added: number;
  readonly deleted: number;
}

export interface MemfsLatestCommitSummary {
  readonly sha: string;
  readonly message: string;
  readonly timestamp: string;
  readonly added: number | null;
  readonly deleted: number | null;
}

export interface MemfsCardSummary {
  readonly latestCommit: MemfsLatestCommitSummary | null;
  readonly commits7d: number;
  readonly totalBytes: number;
}

/**
 * Count added and deleted diff body lines in a unified diff output.
 * Header lines (`+++ `, `--- `, `@@`, `diff --git`) are excluded.
 */
export function parseUnifiedDiffStats(diff: string): MemfsCommitDiffStats {
  let added = 0;
  let deleted = 0;

  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("+") && !line.startsWith("+++ ")) {
      added += 1;
    } else if (line.startsWith("-") && !line.startsWith("--- ")) {
      deleted += 1;
    }
  }

  return { added, deleted };
}

/**
 * Format an exact byte count (`B`), matching the precision rule where
 * kilobyte/megabyte rounding would hide turn-to-turn memory changes.
 */
export function formatExactBytes(bytes: number): string {
  return `${Math.max(0, Math.round(bytes)).toLocaleString("en-US")} B`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function entryByteSize(entry: unknown): number {
  if (!isRecord(entry)) return 0;
  const kind = entry["kind"];
  const content = entry["content"];
  const size = entry["size"];

  if (kind === "markdown" && typeof content === "string" && content.length > 0) {
    return utf8Encoder.encode(content).byteLength;
  }

  return typeof size === "number" && Number.isFinite(size) && size > 0 ? size : 0;
}

export interface DecodedMemfsCommit {
  readonly sha: string;
  readonly message: string;
  readonly timestamp: string;
}

export function decodeMemfsCommit(raw: unknown): DecodedMemfsCommit | null {
  if (!isRecord(raw)) return null;
  const sha = typeof raw["sha"] === "string" ? raw["sha"] : "";
  const message = typeof raw["message"] === "string" ? raw["message"] : "";
  const timestamp = typeof raw["timestamp"] === "string" ? raw["timestamp"] : "";
  if (sha === "") return null;
  return { sha, message, timestamp };
}

/**
 * Derive MemFS rail metrics from memory file entries, commit history, and
 * the newest commit's unified diff.
 */
export function summarizeMemfsCard(input: {
  readonly entries: readonly unknown[];
  readonly commits: readonly unknown[];
  readonly latestDiff: string | null;
  readonly nowMs?: number;
}): MemfsCardSummary {
  const now = input.nowMs ?? Date.now();
  const cutoff = now - SEVEN_DAYS_MS;

  let totalBytes = 0;
  for (const entry of input.entries) {
    totalBytes += entryByteSize(entry);
  }

  const commits: DecodedMemfsCommit[] = [];
  let commits7d = 0;
  for (const raw of input.commits) {
    const commit = decodeMemfsCommit(raw);
    if (commit === null) continue;
    commits.push(commit);
    const parsedTime = Date.parse(commit.timestamp);
    if (Number.isFinite(parsedTime) && parsedTime >= cutoff) {
      commits7d += 1;
    }
  }

  const head = commits[0] ?? null;
  if (head === null) {
    return { latestCommit: null, commits7d, totalBytes };
  }

  const diffStats = input.latestDiff === null ? null : parseUnifiedDiffStats(input.latestDiff);

  return {
    latestCommit: {
      sha: head.sha,
      message: head.message,
      timestamp: head.timestamp,
      added: diffStats?.added ?? null,
      deleted: diffStats?.deleted ?? null,
    },
    commits7d,
    totalBytes,
  };
}

/** Format a token count concisely (`0`, `45.0k`, `1.2M`). */
export function formatRailCompactTokens(value: number): string {
  const n = Math.max(0, Math.round(value));
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    return m >= 10 || Number.isInteger(m) ? `${Math.round(m)}M` : `${m.toFixed(1)}M`;
  }
  if (n >= 1_000) {
    const k = n / 1_000;
    return k >= 10 || Number.isInteger(k) ? `${Math.round(k)}k` : `${k.toFixed(1)}k`;
  }
  return String(n);
}

/** Format an elapsed duration as `mm:ss`. */
export function formatTurnClock(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}
