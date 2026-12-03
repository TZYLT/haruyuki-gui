/**
 * The panel's drafts, in the same shape the desktop shell writes.
 *
 * Why the same core store
 *   A draft is a draft: it has a version, a corrupted copy, an atomic write and
 *   one writer. The core store already owns all four, and the two shells writing
 *   the same shape means a reader who uses both finds their unsent sentence in
 *   either. A second implementation here would be a second answer to "what is a
 *   readable draft", and the two would disagree on the first recovery.
 *
 * Why the file lives under the extension's global storage
 *   A draft has to survive the panel closing, the window closing and the editor
 *   restarting, which is exactly what global storage is for. It is not the layout
 *   document's neighbour: that one is the window's arrangement, this one is text
 *   nobody has sent yet.
 *
 * Why one file now holds more than one home's drafts
 *   The store's keys were conversation ids when one shell had one engine home.
 *   A second home allocates its own conversation ids, so an id alone no longer
 *   names one conversation: `default` is every agent's implicit conversation,
 *   and a named id can be reused by another home. The key therefore names the
 *   three things a draft actually belongs to -- the canonical home, the agent and
 *   the conversation -- and one fact is stored once, under one key. The file and
 *   its format stay the same; only the key shape is extended.
 *
 * Why the home is a hash and the generation is not part of the key
 *   The key carries an opaque token derived from the canonical home path, not
 *   the path itself: a key is also a page-visible slot, and a directory is not
 *   something the page needs to read back. The activation generation is
 *   deliberately absent from the key: an A -> B -> A round trip has to find A's
 *   drafts again. The generation is used by `draft-sync` to reject writes and
 *   answers from an older activation, which is a lifetime rule rather than a
 *   storage identity.
 */

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import {
  createDraftStore,
  createNodeLayoutFs,
  draftPath,
  legacyDefaultDraftVerdict,
  UNOWNED_DEFAULT_CONVERSATION,
  type DraftStore,
} from "@haruyuki/core";

import { canonicalHomeKey } from "./settings-first-tier.js";

/** The shell tag this store's file is named after. */
export const PANEL_SHELL = "vscode";

/** Separates the three parts of a scoped key; neither id can contain one. */
const DRAFT_KEY_SEPARATOR = "\u0000";

/** The sidecar naming the one home that owns the pre-scope entries. */
const LEGACY_OWNER_SUFFIX = ".legacy-owner.json";

/** The prefix of a home token: `vh-` and 16 lowercase hex characters. */
const HOME_TOKEN_PREFIX = "vh-";

const HOME_TOKEN_PATTERN = /^vh-[0-9a-f]{16}$/;

/**
 * What one draft belongs to on this side of the page.
 *
 * The agent is required, not optional: the page already knows the pair it is
 * showing, and a host that wrote an owned conversation's text into a slot without
 * an owner would be the cross-agent write the pair exists to prevent.
 */
export interface PanelDraftScope {
  /** The canonical engine home the draft belongs to; `""` for the legacy layout. */
  readonly home: string;
  /** The agent that owns the conversation. */
  readonly agentId: string;
}

/**
 * The panel's draft store.
 *
 * Built once per activation: a second store over the same path would be a second
 * writer, and the two would overwrite each other's file with whatever they had
 * in memory.
 */
export interface PanelDrafts {
  /**
   * The stored text, or `null` when this conversation has no draft.
   *
   * With a scope the read is scoped to that home and agent, and it may adopt one
   * provable pre-scope entry. Without one it is the legacy read: the caller has
   * not been taught the scope yet and receives exactly what the old key holds.
   */
  load(conversationId: string, scope?: PanelDraftScope): Promise<string | null>;
  /** Replace one conversation's draft; resolves once it is on disk. */
  save(conversationId: string, text: string, scope?: PanelDraftScope): Promise<void>;
  /** Flush whatever is queued, for a teardown. */
  close(): Promise<void>;
}

/** What the assembly has to supply. */
export interface PanelDraftsOptions {
  /** `context.globalStorageUri.fsPath`: the parent of the file. */
  readonly globalStorage: string;
  /** Diagnostic sink: codes and counts only, never draft text. */
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
  /**
   * The home the store writes under, read at every operation.
   *
   * Absent means the legacy single-home layout: the key still names the agent
   * and conversation, and the pre-scope owner record carries the empty token.
   */
  readonly home?: () => string;
  /**
   * The sole real agent the home lists, or `null` when it lists none or several.
   *
   * The pre-scope `default` entry has no owner recorded next to it, so handing it
   * to an agent is only defensible when exactly one agent exists. A caller that
   * cannot answer passes nothing, and then no unowned entry is adopted.
   */
  readonly soleAgent?: () => Promise<string | null>;
  /**
   * The explicit record check for an unowned `default` entry.
   *
   * Supplied by the assembly, which is the only side that can read the engine's
   * conversation record. It must accept only when that record names the asking
   * agent and is not hidden: the one-agent check alone says the text *could* be
   * this agent's, and this callback is the evidence that the engine agrees.
   * Absent means no adoption.
   */
  readonly verifyLegacyDefault?: (scope: PanelDraftScope) => Promise<boolean>;
}

/**
 * The opaque token a home is keyed by.
 *
 * `""` is the legacy single-home layout and stays distinguishable from every
 * real home. Everything else is a hash of the canonical path, so two spellings
 * of one directory (`C:\x`, `C:/x/`) produce one token and the key stays a
 * bounded string.
 *
 * @param home the engine home as the shell names it
 * @returns the token, or `""` for the legacy layout
 */
export function panelHomeToken(home: string): string {
  if (home === "") return "";

  const canonical = canonicalHomeKey(home);

  return `${HOME_TOKEN_PREFIX}${createHash("sha256").update(canonical).digest("hex").slice(0, 16)}`;
}

/**
 * The key one draft is stored under, and the slot a page reads it from.
 *
 * Memory and disk use the same string on purpose: a snapshot written by the host
 * and a confirm read by an earlier panel then name one fact, not two spellings
 * of it.
 *
 * @param scope the home and the owning agent
 * @param conversationId the engine's conversation id
 * @returns the scoped key
 */
export function panelDraftKey(scope: PanelDraftScope, conversationId: string): string {
  return [
    panelHomeToken(scope.home),
    encodeURIComponent(scope.agentId),
    encodeURIComponent(conversationId),
  ].join(DRAFT_KEY_SEPARATOR);
}

/**
 * The sidecar path beside the draft store.
 *
 * @param draftsFile the draft store's own file
 * @returns the owner record's path
 */
function legacyOwnerPath(draftsFile: string): string {
  return draftsFile.endsWith(".json")
    ? `${draftsFile.slice(0, -".json".length)}${LEGACY_OWNER_SUFFIX}`
    : `${draftsFile}${LEGACY_OWNER_SUFFIX}`;
}

/**
 * Read the recorded legacy owner, or `null` when there is no readable record.
 *
 * @param file the owner record's path
 * @returns the recorded home token, `""` included; `null` when unreadable
 */
async function readLegacyOwner(file: string): Promise<string | null> {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as unknown;

    if (typeof parsed !== "object" || parsed === null) return null;

    const home = (parsed as { home?: unknown }).home;

    if (home === "") return "";
    if (typeof home === "string" && HOME_TOKEN_PATTERN.test(home)) return home;

    return null;
  } catch {
    return null;
  }
}

/**
 * Build the panel's draft store.
 *
 * Nothing is read here: the store reads its file on the first draft operation, so
 * a session that never types pays for one closure.
 *
 * @param options the storage root, the scope providers and the diagnostic sink
 * @returns the verbs a panel page and the draft mirror call
 */
export function createPanelDrafts(options: PanelDraftsOptions): PanelDrafts {
  const draftsFile = draftPath(options.globalStorage, PANEL_SHELL);

  const store: DraftStore = createDraftStore({
    // The same filesystem seam the desktop shell passes: the panel runs inside
    // the extension host, which is Node, so it is the same `node:fs` binding.
    fs: createNodeLayoutFs(),
    draftsPath: draftsFile,
    log: options.log,
  });

  const home = options.home ?? ((): string => "");

  /** The one-time owner record, claimed lazily and once per store. */
  let ownerRecord: Promise<string | null> | null = null;

  /** The adoption already running for one scoped key, so a second read joins it. */
  const adoptions = new Map<string, Promise<string | null>>();

  async function readOwner(file: string): Promise<string | null> {
    return readLegacyOwner(file);
  }

  /** Claim the one-time record, or read the one an earlier run wrote. */
  function legacyOwner(): Promise<string | null> {
    ownerRecord ??= claimOwner();

    return ownerRecord;
  }

  async function claimOwner(): Promise<string | null> {
    const token = panelHomeToken(home());
    const file = legacyOwnerPath(draftsFile);

    try {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, `${JSON.stringify({ version: 1, home: token })}\n`, {
        flag: "wx",
      });

      return token;
    } catch (error: unknown) {
      // An existing record is the answer, not a failure: the first home that
      // wrote it remains the owner of everything that predates scoping.
      if ((error as { code?: unknown }).code === "EEXIST") return readOwner(file);

      const existing = await readOwner(file);

      if (existing !== null) return existing;

      options.log("PANEL_DRAFT_LEGACY_OWNER_FAILED", {});

      return null;
    }
  }

  /**
   * Whether an unowned entry may be handed to this scope.
   *
   * A named conversation is unique inside one home, so the home record is the
   * whole proof. The implicit `default` conversation is one per agent and the
   * pre-scope key names none of them: it needs the one-agent rule *and* the
   * engine's own record check, and anything less leaves the entry where it is.
   *
   * @param conversationId the entry's old key
   * @param scope the scope asking for it
   * @returns whether the entry is provably this scope's
   */
  async function ownershipProvable(
    conversationId: string,
    scope: PanelDraftScope,
  ): Promise<boolean> {
    if (conversationId !== UNOWNED_DEFAULT_CONVERSATION) return true;

    if (options.soleAgent === undefined || options.verifyLegacyDefault === undefined) {
      return false;
    }

    try {
      const sole = await options.soleAgent();
      const verdict = legacyDefaultDraftVerdict({
        conversationId,
        agentId: scope.agentId,
        agents: sole === null ? [] : [sole],
      });

      if (verdict !== "adopt") return false;

      return await options.verifyLegacyDefault(scope);
    } catch {
      return false;
    }
  }

  /**
   * Move one provable pre-scope entry onto its scoped key.
   *
   * The scoped write lands first and the old key is cleared only after it did:
   * a failure on either side leaves the text readable where it already was, and
   * never duplicates it into a second scope.
   *
   * @param conversationId the old key to read
   * @param scope the scope that may own it
   * @param key the scoped key it moves to
   * @returns the text when it moved, or `null` when it stays where it is
   */
  async function adoptLegacy(
    conversationId: string,
    scope: PanelDraftScope,
    key: string,
  ): Promise<string | null> {
    const legacy = await store.loadDraft(conversationId);

    if (legacy === null) return null;

    const owner = await legacyOwner();

    if (owner === null) {
      options.log("PANEL_DRAFT_LEGACY_UNPROVEN", {});

      return null;
    }

    if (owner !== panelHomeToken(scope.home)) {
      options.log("PANEL_DRAFT_LEGACY_OTHER_HOME", {});

      return null;
    }

    if (!(await ownershipProvable(conversationId, scope))) {
      options.log("PANEL_DRAFT_LEGACY_UNPROVEN", {});

      return null;
    }

    const saved = await store.saveDraft(key, legacy);

    if (!saved.ok) {
      options.log("PANEL_DRAFT_LEGACY_SAVE_FAILED", { reason: saved.code });

      return null;
    }

    const cleared = await store.clearDraft(conversationId);

    if (!cleared.ok) {
      // The text is readable under the scoped key either way; only the old copy
      // survives, and the next read returns the scoped one first.
      options.log("PANEL_DRAFT_LEGACY_CLEAR_FAILED", { reason: cleared.code });
    }

    return legacy;
  }

  /** One adoption per scoped key, so two opening panels cannot both move it. */
  function adoptOnce(
    conversationId: string,
    scope: PanelDraftScope,
    key: string,
  ): Promise<string | null> {
    const running = adoptions.get(key);

    if (running !== undefined) return running;

    const started = adoptLegacy(conversationId, scope, key).finally(() => {
      adoptions.delete(key);
    });

    adoptions.set(key, started);

    return started;
  }

  /** Log one refused write; a refusal is a lost draft, not a lost message. */
  function reportWrite(ack: { readonly ok: boolean; readonly code?: string }): void {
    if (!ack.ok) options.log("PANEL_DRAFT_REFUSED", { reason: ack.code });
  }

  return {
    async load(conversationId, scope) {
      // A caller without a scope gets the old key exactly: this is the panel
      // chat half's fallback path, and inventing a scope for it would be a
      // second mapping rather than the one the page reads.
      if (scope === undefined) return store.loadDraft(conversationId);

      const key = panelDraftKey(scope, conversationId);
      const direct = await store.loadDraft(key);

      if (direct !== null) return direct;

      return adoptOnce(conversationId, scope, key);
    },

    async save(conversationId, text, scope) {
      if (scope === undefined) {
        reportWrite(await store.saveDraft(conversationId, text));

        return;
      }

      reportWrite(await store.saveDraft(panelDraftKey(scope, conversationId), text));
    },

    close() {
      return store.close();
    },
  };
}
