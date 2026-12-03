/**
 * The engine home a draft belongs to, as a key rather than as a path.
 *
 * Why this exists
 *   A draft lives beside the window's arrangement, in one file per shell under
 *   `userData`. That file was written when one shell had one engine home, so its
 *   keys name a conversation and nothing else. A second engine home has its own
 *   conversation ids -- the engine allocates them from the home's own counter --
 *   so two homes can hand out the same id, and one key would then hold one
 *   home's sentence for the other home's conversation. The scope prefix is the
 *   missing dimension: the store keeps its file and its format, and two homes
 *   simply write two different keys into it.
 *
 * Two spellings of one string
 *   The renderer's in-memory slot and the IPC request must change between two
 *   activations of *different* homes, and the disk key must not: an A -> B -> A
 *   round trip has to find A's drafts again, so the file names the home only.
 *   The renderer therefore composes `dhm:<home>:g<generation>\0<hostKey>` and
 *   the main process composes `<home>\0<hostKey>`; both carry the same opaque
 *   home token, and the generation is dropped before anything reaches disk.
 *
 * What the token is
 *   An opaque `dh-` + 16 hex characters derived by the main process from the
 *   canonical path of the home the engine child was actually started with. The
 *   renderer never sees a path, cannot name a home of its own, and cannot make
 *   two spellings of one directory look different: the derivation folds case,
 *   separators and `realpath`, which is what makes path-equivalent spellings one
 *   scope.
 *
 * Not a foreign key
 *   Nothing here validates that a token names a home that still exists. The main
 *   process owns that ledger, and it is the only side that may answer "this scope
 *   is current"; this module only states the shape.
 */

import { workspaceDraftKey } from "./workspace-draft-key.js";

/**
 * The slot the page uses for text typed before it has a conversation.
 *
 * Mirrored from `packages/ui/src/page/drafts/draft-scope.ts`, whose barrel does
 * not export it: the window revokes those slots when the home changes, and a
 * revocation needs the exact key a page would have written. The two spellings
 * are compared by the page's own tests, so a change there that is not reflected
 * here is a test failure, not a silent leak.
 */
export const DRAFT_UNCONNECTED_SLOT = "\u0000unconnected";

/**
 * The separator between the scope and the host key.
 *
 * U+0000, because neither half can contain one: a token is lowercase hex, a
 * generation is decimal, and the host key comes from engine ids the engine does
 * not write with a control character.
 */
export const DRAFT_HOME_SEPARATOR = "\u0000";

/** The archive file a legacy draft is preserved in, beside the draft store. */
export const DRAFT_HOME_ARCHIVE_SUFFIX = ".legacy-archive.json";

/**
 * The record naming the one home that owns pre-scope drafts.
 *
 * Written once, by the first home that became active, and never rewritten: the
 * file is the evidence that decides which home may adopt a legacy entry.
 */
export const DRAFT_HOME_OWNER_SUFFIX = ".legacy-owner.json";

/** A home token: `dh-` and 16 lowercase hex characters. */
const TOKEN_SOURCE = "dh-[0-9a-f]{16}";

const TOKEN_PATTERN = new RegExp(`^${TOKEN_SOURCE}$`);

const RENDERER_PATTERN = new RegExp(
  `^dhm:(${TOKEN_SOURCE}):g([1-9][0-9]*)${DRAFT_HOME_SEPARATOR}([\\s\\S]+)$`,
);

/**
 * One activation of one engine home.
 *
 * `home` is the token described in the module header. `generation` numbers the
 * activations the main process has committed: it starts at 1 on the first ready
 * runtime and moves on every committed home change, so a renderer holding an
 * older generation is holding a scope the ledger can name and fence. It is not
 * part of any disk key.
 */
export interface DraftHomeScope {
  /** The opaque home token. */
  readonly home: string;
  /** Which activation this is, from 1 upward. */
  readonly generation: number;
}

/** The pair a host mapping turns into a key: what a draft belongs to. */
export interface DraftHomePair {
  /** The agent that owns the conversation, when the page can name it. */
  readonly agentId: string | null;
  /** The conversation the draft belongs to. */
  readonly conversationId: string;
}

/**
 * Whether a value is a home token this build can carry.
 *
 * @param value any value
 * @returns whether it is `dh-` and 16 lowercase hex characters
 */
export function isDraftHomeToken(value: unknown): value is string {
  return typeof value === "string" && TOKEN_PATTERN.test(value);
}

/**
 * Whether a value is a scope this build can carry.
 *
 * The generation is required to be a positive safe integer: zero would be an
 * activation nobody committed, and a fraction or a string would be a renderer
 * bug the main process must refuse rather than round.
 *
 * @param value any value
 * @returns whether it is a `DraftHomeScope`
 */
export function isDraftHomeScope(value: unknown): value is DraftHomeScope {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;

  const record = value as Record<string, unknown>;
  const generation = record["generation"];

  return (
    isDraftHomeToken(record["home"]) &&
    typeof generation === "number" &&
    Number.isSafeInteger(generation) &&
    generation >= 1
  );
}

/**
 * The key one home's copy of one draft is stored under.
 *
 * @param home the home token
 * @param hostKey the key the shell has always used for this draft
 * @returns the scoped disk key
 */
export function draftHomeDiskKey(home: string, hostKey: string): string {
  return `${home}${DRAFT_HOME_SEPARATOR}${hostKey}`;
}

/**
 * The slot the renderer keeps one activation's draft in.
 *
 * @param scope the activation
 * @param hostKey the key the shell has always used for this draft
 * @returns the in-memory key, which is also the key the page asks the host for
 */
export function draftHomeRendererKey(scope: DraftHomeScope, hostKey: string): string {
  return `dhm:${scope.home}:g${scope.generation}${DRAFT_HOME_SEPARATOR}${hostKey}`;
}

/**
 * Read a renderer key back into the activation and the host key.
 *
 * A key without the prefix is returned as `null` rather than guessed at: it is a
 * page that has not learned its scope yet, and the host decides what an unscoped
 * request means.
 *
 * @param key one in-memory key
 * @returns the two halves, or `null` when the key is not scoped
 */
export function parseDraftHomeRendererKey(
  key: string,
): { readonly scope: DraftHomeScope; readonly hostKey: string } | null {
  const match = RENDERER_PATTERN.exec(key);

  if (match === null) return null;

  const home = match[1];
  const generation = match[2];
  const hostKey = match[3];

  if (home === undefined || generation === undefined || hostKey === undefined) return null;

  const parsed = Number(generation);

  if (!Number.isSafeInteger(parsed) || parsed < 1) return null;

  return { scope: { home, generation: parsed }, hostKey };
}

/**
 * The host's draft key mapping for one activation.
 *
 * The page takes its slot from this mapping, so memory, the IPC request and the
 * host's own snapshot writes agree by construction -- the same rule the
 * unscoped mapping states, with the home dimension added.
 *
 * @param scope the activation the page is reading
 * @returns a mapping from a draft pair to its in-memory key
 */
export function draftKeyOfForScope(scope: DraftHomeScope): (pair: DraftHomePair) => string {
  return (pair) => draftHomeRendererKey(scope, workspaceDraftKey(pair));
}

/**
 * The slots a home change revokes.
 *
 * A page that is not showing a conversation keeps its text in an unscoped slot:
 * a mere placeholder for the conversation that will appear. After a home change
 * that text belongs to no home -- it was typed before the page learned which one
 * it was in -- so it is revoked rather than carried into the new identity.
 *
 * @param agentId the owner the page knows, when it knows one
 * @returns the slots to clear
 */
export function draftUnconnectedSlots(agentId: string | null): readonly string[] {
  const owner = `${DRAFT_HOME_SEPARATOR}${DRAFT_UNCONNECTED_SLOT}`;

  return agentId === null
    ? [DRAFT_UNCONNECTED_SLOT]
    : [DRAFT_UNCONNECTED_SLOT, `${agentId}${owner}`];
}
