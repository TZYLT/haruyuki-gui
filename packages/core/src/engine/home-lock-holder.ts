/**
 * The `holder.json` record of an engine-home claim: its on-disk shape and the
 * structured view a caller reads.
 *
 * The record is written by the claiming process and read by every other process
 * that wants the same home, so the field names and their meaning are a
 * compatibility contract, not an implementation detail. Fields may only grow:
 * {@link parseHolderRecord} accepts a record that carries nothing but `nonce`,
 * `pid` and `startedAt` (the first shipped format) and reports it as
 * `legacy: true`, so an older build's claim is still honoured - and still
 * reclaimable - by a newer build.
 *
 * Two identities are recorded deliberately. `hostPid` is the process that
 * claimed the home and the one whose heartbeat keeps it fresh; `enginePid` is
 * the child engine that host started, and it is the only pid a later takeover
 * may kill. They are separate fields because the two processes die
 * independently: a crashed host leaves an engine that still writes the home.
 * `pid` mirrors `hostPid` so a build from before the split keeps reading the
 * record correctly.
 *
 * Writing is atomic (a sibling temporary file, then a rename over the target)
 * because the record is refreshed while other processes are reading it: a
 * half-written JSON file would turn a live claim into "no holder" for a reader.
 */

import { rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

/** Which shell process holds a home. */
export type HomeLockShell = "desktop" | "vscode";

/** Name of the holder file inside the claim directory. */
export const HOLDER_FILE_NAME = "holder.json";

/**
 * Sibling temporary file used to replace {@link HOLDER_FILE_NAME} atomically.
 *
 * One fixed name is enough because a claim directory has exactly one owner at a
 * time, and the reclaim guard serialises a replacement against that owner.
 */
export const HOLDER_TEMP_FILE_NAME = `${HOLDER_FILE_NAME}.tmp`;

/** Who is claiming a home; recorded so a later process can identify the pair. */
export type HomeLockIdentity = {
  /** Process id of the claiming host; defaults to `process.pid`. */
  readonly hostPid?: number;
  /** Child engine this host started; may also be recorded after the claim exists. */
  readonly enginePid?: number;
  /** Shell family the host belongs to. */
  readonly shell?: HomeLockShell | null;
};

/** What a caller learns about the holder of a home. */
export type HomeLockHolder = {
  /** Host process id; the same value as {@link hostPid}. */
  readonly pid: number;
  readonly hostPid: number;
  /** Child engine of that host; absent when the claim records none yet. */
  readonly enginePid?: number;
  /** Shell family, or `null` when the record does not name one. */
  readonly shell: HomeLockShell | null;
  /** `Date.now()` when the holder claimed the home. */
  readonly startedAt: number;
  /** The last beat, or `null` when neither the file nor the record carries one. */
  readonly heartbeatAt: number | null;
  /** Whether the host process still exists at the moment of the read. */
  readonly alive: boolean;
  /** Whether the claim counts as reclaimable by the caller's threshold. */
  readonly stale: boolean;
  /** True when the record was written before the identity fields existed. */
  readonly legacy: boolean;
};

/**
 * The on-disk record.
 *
 * Only `nonce`, `pid` and `startedAt` are required: they are the first shipped
 * format. Every other field is optional because a reader may be looking at a
 * file written by a build that did not have it.
 */
export type HolderRecord = {
  readonly nonce: string;
  readonly pid: number;
  readonly startedAt: number;
  /** Host process id; absent in a legacy record, where `pid` holds the same value. */
  readonly hostPid?: number;
  /** Child engine of the host; absent until the host records it. */
  readonly enginePid?: number;
  /** Shell family; absent in a legacy record and in one that did not say. */
  readonly shell?: HomeLockShell;
  /** Mirror of the last beat; the heartbeat file's mtime stays authoritative. */
  readonly heartbeatAt?: number;
};

/** Facts about the process and heartbeat that the record itself cannot carry. */
export type HolderFacts = {
  readonly heartbeatAt: number | null;
  readonly alive: boolean;
  readonly stale: boolean;
};

/** Input for a brand-new record; the caller owns the nonce. */
export type NewHolderRecord = {
  readonly nonce: string;
  readonly hostPid: number;
  readonly startedAt: number;
  readonly shell: HomeLockShell | null;
  readonly enginePid?: number;
  readonly heartbeatAt: number;
};

/** True only for the two shells this product ships. */
export function isHomeLockShell(value: unknown): value is HomeLockShell {
  return value === "desktop" || value === "vscode";
}

/** True for a positive integer pid; anything else cannot name a process. */
export function isUsablePid(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

/** True for a finite `Date.now()`-comparable instant. */
export function isUsableInstant(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Build the record a fresh claim writes.
 *
 * `enginePid` equal to `hostPid` is dropped instead of written: a takeover that
 * honoured it would kill the host that is holding the claim.
 */
export function createHolderRecord(input: NewHolderRecord): HolderRecord {
  const enginePid =
    input.enginePid !== undefined &&
    isUsablePid(input.enginePid) &&
    input.enginePid !== input.hostPid
      ? input.enginePid
      : undefined;

  return {
    nonce: input.nonce,
    pid: input.hostPid,
    hostPid: input.hostPid,
    startedAt: input.startedAt,
    heartbeatAt: input.heartbeatAt,
    ...(input.shell === null ? {} : { shell: input.shell }),
    ...(enginePid === undefined ? {} : { enginePid }),
  };
}

/**
 * Parse one record, or `null` when the mandatory fields are not usable.
 *
 * A malformed optional field is dropped rather than rejecting the record: the
 * host identity and the heartbeat are still enough to honour the claim, and
 * dropping an optional field can only make a takeover more conservative.
 */
export function parseHolderRecord(text: string): HolderRecord | null {
  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }

  const record = parsed as Record<string, unknown>;

  if (typeof record.nonce !== "string" || record.nonce.length === 0) {
    return null;
  }

  if (!isUsablePid(record.pid)) {
    return null;
  }

  if (!isUsableInstant(record.startedAt)) {
    return null;
  }

  const hostPid = isUsablePid(record.hostPid) ? record.hostPid : undefined;
  const enginePid = isUsablePid(record.enginePid) ? record.enginePid : undefined;
  const shell = isHomeLockShell(record.shell) ? record.shell : undefined;
  const heartbeatAt = isUsableInstant(record.heartbeatAt) ? record.heartbeatAt : undefined;

  return {
    nonce: record.nonce,
    pid: record.pid,
    startedAt: record.startedAt,
    ...(hostPid === undefined ? {} : { hostPid }),
    ...(enginePid === undefined ? {} : { enginePid }),
    ...(shell === undefined ? {} : { shell }),
    ...(heartbeatAt === undefined ? {} : { heartbeatAt }),
  };
}

/**
 * True when the record predates the host/engine/shell fields.
 *
 * A new build always writes `hostPid`, even when it knows no engine yet, so the
 * absence of all three fields identifies an old record unambiguously.
 */
export function isLegacyHolderRecord(record: HolderRecord): boolean {
  return (
    record.hostPid === undefined &&
    record.enginePid === undefined &&
    record.shell === undefined &&
    record.heartbeatAt === undefined
  );
}

/**
 * Project a record plus the facts read beside it onto the public holder view.
 *
 * The same projection serves the local owner (whose claim is fresh by
 * definition), a foreign reader and the refusal error, so all three agree about
 * what a field means.
 */
export function holderView(record: HolderRecord, facts: HolderFacts): HomeLockHolder {
  const hostPid = record.hostPid ?? record.pid;
  const enginePid = record.enginePid;

  return {
    pid: hostPid,
    hostPid,
    ...(enginePid === undefined ? {} : { enginePid }),
    shell: record.shell ?? null,
    startedAt: record.startedAt,
    heartbeatAt: facts.heartbeatAt ?? record.heartbeatAt ?? null,
    alive: facts.alive,
    stale: facts.stale,
    legacy: isLegacyHolderRecord(record),
  };
}

/**
 * The human sentence a refusal carries.
 *
 * It lives beside the holder view because every clause is a field of it: the
 * host pid, when it started, when it last beat, whether it is alive, and which
 * shell holds it. `message` is prose for a person; nothing branches on it.
 */
export function holderConflictMessage(home: string, holder: HomeLockHolder | null): string {
  const base = `the engine home "${home}" is already in use by another process`;

  if (holder === null) {
    return `${base} (its claim is still being written); choose another directory`;
  }

  const started = new Date(holder.startedAt).toISOString();
  const beat = holder.heartbeatAt === null ? "never" : new Date(holder.heartbeatAt).toISOString();
  const liveness = holder.alive ? "the process is alive" : "the process is gone";
  const shell = holder.shell === null ? "" : ` from the ${holder.shell} shell`;
  const engine = holder.enginePid === undefined ? "" : `, engine pid ${holder.enginePid}`;

  return (
    `${base}: pid ${holder.pid}${shell}${engine}, started ${started}, ` +
    `last heartbeat ${beat} (${liveness}); choose another directory`
  );
}

/**
 * Replace the holder file with `record`, atomically.
 *
 * The temporary file is removed on failure; a reader therefore sees either the
 * previous record, the new one, or no file at all - never a truncated one.
 */
export async function writeHolderRecord(directory: string, record: HolderRecord): Promise<void> {
  const target = path.join(directory, HOLDER_FILE_NAME);
  const temporary = path.join(directory, HOLDER_TEMP_FILE_NAME);

  await writeFile(temporary, JSON.stringify(record), "utf8");

  try {
    await rename(temporary, target);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
}
