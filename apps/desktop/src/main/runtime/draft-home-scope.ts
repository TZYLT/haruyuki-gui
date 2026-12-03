/**
 * Which engine home a draft read or write belongs to, and the scoped channel the
 * draft IPC pair talks through.
 *
 * Why this is a Desktop module rather than a store option
 *   The draft store is one file per shell, and its format was signed before a
 *   shell could have two engine homes. The store therefore keeps its file and
 *   its version: the home dimension is added above it, as a key prefix, by an
 *   adapter the desktop wraps around the layout channel it already owns. Nothing
 *   in `@haruyuki/core`, `@haruyuki/protocol` or the editor shell learns about
 *   homes, and a store with no adapter keeps writing the keys it always wrote.
 *
 * Why the ledger, and not a hash of "the directory the picker showed"
 *   A home is a fact about a runtime that reached ready and a choice that was
 *   written, not about a string a page is looking at. The ledger is told when the
 *   first runtime came up and when a choice was committed; only the last of those
 *   issues a generation a page may carry. A candidate that is only being tried
 *   never moves it -- its ready runs while the previous home is still in force --
 *   so a page keeps writing to the home its text belongs to until the choice is
 *   written, and a scope this process never issued is refused instead of guessed
 *   at.
 *
 * Why there is no fallback for a request without a scope
 *   A page that has not learned its scope yet is a page that does not know which
 *   home it is typing into. Answering it from "whichever home is current" is how
 *   a write queued under one activation lands in the next one: the scope is the
 *   only thing that makes a late write attributable, so its absence is refused.
 *
 * Legacy drafts, and why they need an owner record
 *   Entries written before this module existed carry no home. The format allows
 *   exactly one owner, and the decision cannot be deferred to "the first home
 *   that happens to read it": a shell that boots on A, never opens a draft, and
 *   then switches to B would hand A's text to B. So the first home that becomes
 *   *active* writes a one-time owner record beside the store, and only that home
 *   -- across restarts -- may take a legacy entry over. Without a record (the
 *   write failed, or the record is unreadable) nothing is adopted and the raw
 *   file is archived instead; the archive is the recovery path, and a second home
 *   never sees the raw entry.
 *
 * Archive and adoption are re-entrant
 *   A run can die between "archived", "copied to the scoped key" and "cleared the
 *   legacy key". Each step is therefore idempotent: an existing archive counts as
 *   done, a scoped entry that already exists makes the next read clear a leftover
 *   legacy entry, and a failed step leaves the legacy entry untouched so the next
 *   read retries. Writes for one key are serialised through the adapter, so an
 *   adoption cannot overwrite a newer scoped write that is already queued.
 */

import { createHash } from "node:crypto";
import { copyFile, constants as fsConstants } from "node:fs/promises";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  draftHomeDiskKey,
  DRAFT_HOME_OWNER_SUFFIX,
  type DraftHomeScope,
} from "../../shared/draft-home.js";

/** The refusal code the protocol already has for a draft it will not write. */
export const DRAFT_INVALID = "DRAFT_INVALID" as const;

/** The frozen refusal a fenced or unroutable request answers with. */
export const DRAFT_SCOPE_REFUSAL = Object.freeze({ ok: false as const, code: DRAFT_INVALID });

/** Why the scoped channel refused or deferred something; codes only, no content. */
export const DRAFT_SCOPE_LOG = {
  /** A scope this process never issued, or a generation it never handed out. */
  refused: "draft.home.scope-refused",
  /** A generation older than one this home already accepted a write for. */
  stale: "draft.home.stale-write",
  /** The one-time copy of the raw file could not be written. */
  archiveFailed: "draft.home.archive-failed",
  /** A legacy entry was taken over by the home the owner record names. */
  adopted: "draft.home.adopted",
  /** The one-time owner record could not be written, so nothing will be adopted. */
  ownerUnrecorded: "draft.home.owner-unrecorded",
} as const;

/** The three draft verbs the layout channel already offers, without a scope. */
export interface DraftChannelLike {
  handleDraftGet(conversationId: string): Promise<{ text: string | null }>;
  handleDraftSet(conversationId: string, text: string): Promise<unknown>;
  handleDraftClear?(conversationId: string): Promise<unknown>;
}

/** What a scoped read answers: text, none, or a refusal the page must not store. */
export type ScopedDraftAnswer =
  { readonly text: string | null } | { readonly ok: false; readonly code: typeof DRAFT_INVALID };

/** The draft verbs with the home dimension added. */
export interface ScopedDraftChannel {
  /** Read one home's copy of a draft; a refusal keeps the page's slot unread. */
  handleDraftGet(hostKey: string, scope?: DraftHomeScope): Promise<ScopedDraftAnswer>;
  /** Write one home's copy; `DRAFT_INVALID` means nothing was written. */
  handleDraftSet(hostKey: string, text: string, scope?: DraftHomeScope): Promise<unknown>;
  /** Remove one home's copy; other homes are untouched. */
  handleDraftClear(hostKey: string, scope?: DraftHomeScope): Promise<unknown>;
}

/** Where a request was routed, and whether that home is the active one. */
export interface DraftHomeRoute {
  /** The home token the request belongs to. */
  readonly home: string;
  /** Whether that home is the one this process last committed. */
  readonly active: boolean;
}

/** The transitions the runtime is allowed to report. */
export interface DraftHomeLedger {
  /** The first runtime came up with this home: activation 1. */
  ready(home: string): DraftHomeScope;
  /** A committed home change: the next generation, and the active scope. */
  commit(home: string): DraftHomeScope;
  /** The scope the window should currently be told about, or `null`. */
  active(): DraftHomeScope | null;
  /** Where one request goes, or `null` when the fence refuses it. */
  route(scope?: DraftHomeScope | null): DraftHomeRoute | null;
  /**
   * Whether one write may land: a routed scope at the activation this home is
   * currently on. An older activation of the same home is refused, so a late
   * write cannot overwrite the text a reloaded page has just typed.
   */
  writable(scope?: DraftHomeScope | null): boolean;
}

/** One home's issued generations and the newest one it is allowed to write at. */
interface HomeRecord {
  readonly generations: Set<number>;
  floor: number;
}

/**
 * Turn one engine home into the token the draft keys carry.
 *
 * The argument must be the home the engine child was actually started with --
 * the spawn spec's value, not the directory a picker is showing. Resolution and
 * `realpath` fold the spellings the engine itself would treat as one directory;
 * when the directory cannot be resolved (it does not exist yet) the resolved
 * spelling is hashed instead, so a token still exists and stays stable for that
 * path until the directory appears.
 *
 * @param home an absolute engine home
 * @returns `dh-` and sixteen hex characters
 */
export function canonicalDraftHome(home: string): string {
  const resolved = path.resolve(home);
  let real = resolved;

  try {
    real = realpathSync.native(resolved);
  } catch {
    // A home that does not exist yet is still a name; the spawn would create it.
    real = resolved;
  }

  let normalised = real.replace(/\\/g, "/");

  while (normalised.length > 1 && normalised.endsWith("/")) {
    normalised = normalised.slice(0, -1);
  }

  if (process.platform === "win32") normalised = normalised.toLowerCase();

  return `dh-${createHash("sha256").update(normalised, "utf8").digest("hex").slice(0, 16)}`;
}

/**
 * The home ledger one runtime process owns.
 *
 * One instance per shell: a second one would have a second idea about which home
 * is active and could issue a second generation for the same transition.
 *
 * @returns the ledger, starting with no home at all
 */
export function createDraftHomeLedger(): DraftHomeLedger {
  const records = new Map<string, HomeRecord>();
  let current: DraftHomeScope | null = null;

  /** Remember a home this process has heard of; every transition does. */
  function remember(token: string): HomeRecord {
    const known = records.get(token);

    if (known !== undefined) return known;

    const created: HomeRecord = { generations: new Set(), floor: 0 };

    records.set(token, created);

    return created;
  }

  function routeOne(scope?: DraftHomeScope | null): DraftHomeRoute | null {
    if (scope === null || scope === undefined) return null;

    const record = records.get(scope.home);

    // A home never seen, or a generation never issued for it, is a request this
    // process cannot attribute to a store: refuse rather than pick the nearest.
    if (record === undefined || !record.generations.has(scope.generation)) return null;

    return { home: scope.home, active: scope.home === current?.home };
  }

  return {
    ready(home: string): DraftHomeScope {
      if (current !== null) return current;

      const token = canonicalDraftHome(home);

      const record = remember(token);

      current = { home: token, generation: 1 };
      record.generations.add(1);
      record.floor = 1;

      return current;
    },

    commit(home: string): DraftHomeScope {
      const token = canonicalDraftHome(home);
      const record = remember(token);

      // A commit of the home already active is not a new activation: the window
      // keeps the scope it has and an in-flight write keeps its generation.
      if (current !== null && current.home === token) return current;

      const generation = (current?.generation ?? 0) + 1;

      current = { home: token, generation };
      record.generations.add(generation);
      // A reloaded home starts a new activation: writes carrying an older one
      // are stale from this moment, whether or not the page has typed yet.
      record.floor = generation;

      return current;
    },

    active(): DraftHomeScope | null {
      return current;
    },

    route: routeOne,

    writable(scope?: DraftHomeScope | null): boolean {
      const routed = routeOne(scope);

      if (routed === null || scope === null || scope === undefined) return false;

      return scope.generation >= (records.get(scope.home)?.floor ?? Number.POSITIVE_INFINITY);
    },
  };
}

/** What the scoped channel is built from. */
export interface ScopedDraftChannelOptions {
  /** The one ledger this process owns. */
  readonly ledger: DraftHomeLedger;
  /** The layout channel's unscoped verbs. */
  readonly channel: DraftChannelLike;
  /** The draft store's file; legacy adoption and its archive live beside it. */
  readonly draftsPath?: string;
  /**
   * Copy the raw draft file aside, once, before anything is taken over.
   *
   * `null` means no copy could be made; the adoption is then abandoned so the
   * original stays exactly where it is.
   */
  readonly archive?: (draftsPath: string) => Promise<string | null>;
  /** Reason codes and counts only; never draft text and never a path. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/**
 * Wrap the layout channel's draft verbs with the home dimension.
 *
 * @param options the ledger, the raw verbs and the archive seam
 * @returns the verbs the draft IPC pair calls
 */
export function createScopedDraftChannel(options: ScopedDraftChannelOptions): ScopedDraftChannel {
  const { ledger, channel, draftsPath } = options;

  /** Set once the raw file has been copied aside; the copy is the recovery path. */
  let archived = false;

  /** One tail per host key, so an adoption cannot interleave with a scoped write. */
  const tails = new Map<string, Promise<unknown>>();

  function serialise<T>(hostKey: string, task: () => Promise<T>): Promise<T> {
    const run = (tails.get(hostKey) ?? Promise.resolve()).then(task, task);

    tails.set(
      hostKey,
      run.then(
        () => undefined,
        () => undefined,
      ),
    );

    return run;
  }

  function refuse(code: string, scope: DraftHomeScope | undefined | null): void {
    options.log?.(code, {
      ...(scope === undefined || scope === null ? {} : { generation: scope.generation }),
    });
  }

  /** The home the one-time owner record names, or `null` when there is none. */
  function owner(): string | null {
    return draftsPath === undefined ? null : readDraftLegacyOwner(draftsPath);
  }

  async function archiveOnce(): Promise<boolean> {
    if (archived) return true;
    if (draftsPath === undefined) return true;
    if (options.archive === undefined) return false;

    const target = await options.archive(draftsPath);

    if (target === null) {
      options.log?.(DRAFT_SCOPE_LOG.archiveFailed);

      return false;
    }

    archived = true;

    return true;
  }

  return {
    handleDraftGet(hostKey: string, scope?: DraftHomeScope): Promise<ScopedDraftAnswer> {
      const routed = ledger.route(scope);

      if (routed === null || scope === undefined) {
        refuse(DRAFT_SCOPE_LOG.refused, scope);

        return Promise.resolve(DRAFT_SCOPE_REFUSAL);
      }

      return serialise(hostKey, async () => {
        const scopedKey = draftHomeDiskKey(routed.home, hostKey);
        const scoped = await channel.handleDraftGet(scopedKey);

        // Only the home the owner record names may take a legacy entry over, and
        // only from an activation that may still write that home. A late read
        // from A's older activation after a switch to B is still A's read, so it
        // may finish A's adoption; a home the record does not name may not decide
        // what an unowned entry means at all.
        const mayAdopt = ledger.writable(scope) && owner() === routed.home;

        if (scoped.text !== null) {
          // A previous attempt wrote the scoped copy and could not clear the
          // legacy one; finish that now so no second home can see it either.
          if (mayAdopt) await dropLegacy(hostKey);

          return scoped;
        }

        if (!mayAdopt) return scoped;

        const legacy = await channel.handleDraftGet(hostKey);

        if (legacy.text === null) return scoped;

        if (!(await archiveOnce())) return legacy;

        const saved = await channel.handleDraftSet(scopedKey, legacy.text);

        if (!isAccepted(saved)) {
          // Nothing moved: the reader still sees the text and a later read
          // retries the copy instead of losing it.
          options.log?.(DRAFT_SCOPE_LOG.archiveFailed, { step: "adopt-write" });

          return legacy;
        }

        options.log?.(DRAFT_SCOPE_LOG.adopted, { entries: 1 });

        await dropLegacy(hostKey);

        return legacy;
      });
    },

    handleDraftSet(hostKey: string, text: string, scope?: DraftHomeScope): Promise<unknown> {
      const routed = ledger.route(scope);

      if (routed === null || scope === undefined || !ledger.writable(scope)) {
        refuse(DRAFT_SCOPE_LOG.stale, scope);

        return Promise.resolve(DRAFT_SCOPE_REFUSAL);
      }

      return serialise(hostKey, () =>
        channel.handleDraftSet(draftHomeDiskKey(routed.home, hostKey), text),
      );
    },

    handleDraftClear(hostKey: string, scope?: DraftHomeScope): Promise<unknown> {
      const routed = ledger.route(scope);

      if (routed === null || scope === undefined || !ledger.writable(scope)) {
        refuse(DRAFT_SCOPE_LOG.stale, scope);

        return Promise.resolve(DRAFT_SCOPE_REFUSAL);
      }

      return serialise(hostKey, () =>
        channel.handleDraftClear === undefined
          ? Promise.resolve({ ok: true })
          : channel.handleDraftClear(draftHomeDiskKey(routed.home, hostKey)),
      );
    },
  };

  /** Clear a legacy entry once its scoped copy is known to be written. */
  async function dropLegacy(hostKey: string): Promise<void> {
    if (channel.handleDraftClear === undefined) return;

    try {
      const cleared = await channel.handleDraftClear(hostKey);

      if (!isAccepted(cleared))
        options.log?.(DRAFT_SCOPE_LOG.archiveFailed, { step: "adopt-clear" });
    } catch {
      // The scoped copy is the record that wins; a leftover legacy entry is
      // cleaned by the next read rather than reported as data loss.
      options.log?.(DRAFT_SCOPE_LOG.archiveFailed, { step: "adopt-clear" });
    }
  }
}

/**
 * Whether the layout channel reported a successful write.
 *
 * @param value the channel's answer
 * @returns whether the write landed
 */
function isAccepted(value: unknown): boolean {
  return typeof value === "object" && value !== null && (value as { ok?: unknown }).ok === true;
}

/** The owner record's file, beside the draft store. */
export function draftLegacyOwnerPath(draftsPath: string, suffix: string): string {
  return besideDraftStore(draftsPath, suffix);
}

/** The archive's file, beside the draft store. */
export function draftLegacyArchivePath(draftsPath: string, suffix: string): string {
  return besideDraftStore(draftsPath, suffix);
}

/** Add a suffix to the draft store's own name. */
function besideDraftStore(draftsPath: string, suffix: string): string {
  return draftsPath.endsWith(".json")
    ? `${draftsPath.slice(0, -".json".length)}${suffix}`
    : `${draftsPath}${suffix}`;
}

/**
 * The home that owns the pre-scope entries, as the one-time record states it.
 *
 * A missing, unreadable or malformed record answers `null`: no evidence, so
 * nothing may be adopted.
 *
 * @param draftsPath the draft store's file
 * @returns the owner's home token, or `null`
 */
export function readDraftLegacyOwner(draftsPath: string): string | null {
  const ownerPath = draftLegacyOwnerPath(draftsPath, DRAFT_HOME_OWNER_SUFFIX);

  try {
    if (!existsSync(ownerPath)) return null;

    const parsed: unknown = JSON.parse(readFileSync(ownerPath, "utf8"));

    if (typeof parsed !== "object" || parsed === null) return null;

    const home = (parsed as { home?: unknown }).home;

    return typeof home === "string" && /^dh-[0-9a-f]{16}$/.test(home) ? home : null;
  } catch {
    return null;
  }
}

/**
 * Record the owner of the pre-scope entries, once.
 *
 * Exclusive creation is the whole point: the record is written by the first home
 * that becomes active and never rewritten, so a later home cannot claim entries
 * whose origin the file does not state. An existing record is left alone.
 *
 * @param draftsPath the draft store's file
 * @param home the home token of the first active home
 * @returns whether a record now exists
 */
export function claimDraftLegacyOwner(draftsPath: string, home: string): boolean {
  const ownerPath = draftLegacyOwnerPath(draftsPath, DRAFT_HOME_OWNER_SUFFIX);

  try {
    writeFileSync(ownerPath, `${JSON.stringify({ version: 1, home })}\n`, { flag: "wx" });

    return true;
  } catch (error: unknown) {
    // Already recorded -- by an earlier run or by this one -- is success: the
    // record is the thing being asked for, not the write.
    if ((error as { code?: unknown }).code === "EEXIST")
      return readDraftLegacyOwner(draftsPath) !== null;

    return existsSync(ownerPath) && readDraftLegacyOwner(draftsPath) !== null;
  }
}

/**
 * Copy the raw draft file aside, once and re-entrantly.
 *
 * An archive that already exists is the copy this call would make: a crash
 * before the adoption finished must not turn the credential into a permanent
 * failure. The copy is exclusive, so two processes racing produce one file.
 *
 * @param draftsPath the draft store's file
 * @param suffix the archive's suffix
 * @returns the archive path, or `null` when no copy exists and none could be made
 */
export async function archiveDraftFile(draftsPath: string, suffix: string): Promise<string | null> {
  const target = draftLegacyArchivePath(draftsPath, suffix);

  if (existsSync(target)) return target;
  if (!existsSync(draftsPath)) return target;

  try {
    await copyFile(draftsPath, target, fsConstants.COPYFILE_EXCL);

    return target;
  } catch (error: unknown) {
    if ((error as { code?: unknown }).code === "EEXIST") return target;

    return null;
  }
}
