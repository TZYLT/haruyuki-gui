/**
 * Which draft a page is reading: one conversation, owned by one agent.
 *
 * Why the scope is a pair
 *   A conversation id alone is not unique across agents. The engine gives every
 *   agent an implicit conversation called `default`, so two agents' `default`
 *   conversations are two different conversations with one id. The pair is the
 *   smallest thing that is actually unique, and it is what the on-disk mapping
 *   of a host that scopes its implicit conversation keys reads. A host that
 *   keeps one key per conversation ignores the owner, which is the degraded
 *   path, not a second design: until a host scopes its keys, no two agents can
 *   be told apart on disk, and the store must not invent a split the host's own
 *   snapshot writes do not share.
 *
 * Why the in-memory key is the host's key
 *   The store is read by every panel of a draft and written by the host too: a
 *   host that restores a draft publishes it with `share.set(conversationId,
 *   text)`. If the page kept a private pair key, the host's snapshot would land
 *   in a slot no page reads -- silently, because a write to an unread slot is
 *   just a write. So the page takes its slot from the same mapping it asks for
 *   the file key ({@link DraftKeyOf}); the default mapping is the conversation
 *   id, which is exactly what the editor has always used.
 *
 * Why a scope with no conversation uses a sentinel
 *   There is no persisted key before a conversation exists, so the slot is
 *   {@link UNCONNECTED_DRAFT_KEY} rather than a mapped name. It is scoped by the
 *   owner when the page can name one: two agents typing before either
 *   conversation exists are still two readers with two texts.
 *
 * Why a scope change can carry text
 *   Text can be typed before the page knows where it belongs: before a
 *   conversation exists, or -- when the runtime's identity failed to arrive --
 *   before the agent is known. That text is the only copy. When the missing
 *   half arrives, the text moves to the new slot, but only into a slot nothing
 *   has read yet: a stored draft that was read first is a fact, and a mirror
 *   panel may already be showing it. Moving never happens between two named
 *   agents or between two conversations, because those are different drafts,
 *   not one draft that moved.
 */

import type { DraftShare } from "./draft-share.js";

/**
 * What one draft belongs to.
 *
 * `agentId` has three states on purpose, like {@link DraftValue}: a string names
 * the owner, `null` is this page saying it does not know yet, and `undefined` is
 * a caller that has not been taught to pass one. The last two answer the same
 * question -- "no owner to key by" -- and the default mapping gives them the
 * conversation key.
 */
export interface DraftScope {
  /** The agent that owns the conversation, when this page can name it. */
  readonly agentId: string | null | undefined;
  /** The conversation, or `null` before one exists. */
  readonly conversationId: string | null;
}

/** The pair a draft belongs to, before the host maps it to a key. */
export interface DraftPair {
  /** The owner when it is known, or `null` for a page that cannot name one. */
  readonly agentId: string | null;
  /** The conversation the draft belongs to. */
  readonly conversationId: string;
}

/**
 * How a host names a draft in its store and in its files.
 *
 * The page never decides this. The default is {@link conversationDraftKey},
 * which returns the conversation id unchanged: a host that does not inject one
 * keeps the one-key layout it always had, and its own snapshot writes keep
 * being visible to the page.
 */
export type DraftKeyOf = (pair: DraftPair) => string;

/**
 * The default key mapping: the conversation id, exactly as before.
 *
 * @param pair the draft's conversation and, when known, its owner
 * @returns the conversation id
 */
export const conversationDraftKey: DraftKeyOf = (pair) => pair.conversationId;

/**
 * The key a page uses before it has a conversation to key a draft by.
 *
 * It is not a conversation id and never goes to disk: a page whose conversation
 * has not been created yet still accepts text, and that text is handed to the
 * conversation when it appears. The value is not shaped like an engine id on
 * purpose, so it cannot collide with one.
 */
export const UNCONNECTED_DRAFT_KEY = "\u0000unconnected";

/**
 * Separates the owner from the conversation inside an unconnected key.
 *
 * NUL is the separator because neither half can contain one: agent ids come
 * from the engine's own vocabulary, and the sentinel above is the only key this
 * module writes without a separator.
 */
const SCOPE_SEPARATOR = "\u0000";

/**
 * The in-memory slot one scope reads, under the host's key mapping.
 *
 * For a conversation, this is the host's own key -- the same string its files
 * and its snapshot writes use -- so a snapshot cannot land in a slot nobody
 * reads. A page that cannot name its owner passes `null`; the default mapping
 * turns that into the conversation key, and a scoped mapping can name the
 * unowned slot itself.
 *
 * @param scope the conversation and, when it is known, the agent that owns it
 * @param keyOf the host's mapping; {@link conversationDraftKey} when omitted
 * @returns the slot key
 */
export function draftSlotKey(scope: DraftScope, keyOf: DraftKeyOf = conversationDraftKey): string {
  const conversationId = scope.conversationId;

  if (conversationId === null) {
    return scope.agentId === null || scope.agentId === undefined
      ? UNCONNECTED_DRAFT_KEY
      : `${scope.agentId}${SCOPE_SEPARATOR}${UNCONNECTED_DRAFT_KEY}`;
  }

  return keyOf({ agentId: scope.agentId ?? null, conversationId });
}

/**
 * The key a page may carry text *from* when its scope moved, or `null`.
 *
 * Three transitions carry text, and each is a case where the old slot was a
 * placeholder for the new one rather than a different draft:
 *
 *   - a conversation appeared: `{agent, null}` -> `{agent, id}`, or
 *     `{unnamed, null}` -> `{unnamed, id}`;
 *   - an owner was established: `{null, id}` -> `{agent, id}`;
 *   - an owner was established while the conversation also appeared:
 *     `{null, null}` -> `{agent, id}`.
 *
 * Two transitions deliberately do not: moving between conversations, and moving
 * from one named owner to another. Those are the two ways a carry would hand one
 * conversation's sentence to a different draft, which is the failure the pair
 * exists to prevent. An owner going away also does not carry: the text stays in
 * the pair's slot rather than leaking into the unnamed key another agent's page
 * may be using.
 *
 * A mapping that names both scopes the same key has nothing to carry: the text
 * is already in the slot the new scope reads. That is the editor's path, where
 * the owner never enters the key.
 *
 * @param previous the scope the page was reading a moment ago
 * @param next the scope it reads now
 * @param keyOf the host's mapping; {@link conversationDraftKey} when omitted
 * @returns the key to move the reader's text from, or `null` for no move
 */
export function draftCarryKey(
  previous: DraftScope,
  next: DraftScope,
  keyOf: DraftKeyOf = conversationDraftKey,
): string | null {
  const from = draftSlotKey(previous, keyOf);

  if (from === draftSlotKey(next, keyOf)) return null;

  // Nothing to carry into: the page is back to a scope with no conversation.
  if (next.conversationId === null) return null;

  // A different conversation is a different draft, even under the same owner.
  if (previous.conversationId !== null && previous.conversationId !== next.conversationId) {
    return null;
  }

  const previousNamed = previous.agentId !== null && previous.agentId !== undefined;
  const nextNamed = next.agentId !== null && next.agentId !== undefined;

  // Two named owners are two drafts. A named owner that goes away keeps its text
  // where it is rather than handing it to the unnamed key.
  if (previousNamed && (!nextNamed || previous.agentId !== next.agentId)) return null;

  return from;
}

/**
 * Move the reader's text from one slot into another, when the target is unread.
 *
 * Only text that exists moves: an empty slot carries nothing, and a target that
 * has already been read -- even as a known empty draft -- is a fact that wins,
 * because a mirror panel or a completed read put it there. The source is then
 * cleared so the placeholder cannot hand the same sentence to a later page that
 * is still in the unnamed state.
 *
 * @param share the renderer's shared drafts
 * @param from the slot to read from
 * @param to the slot to write into
 * @returns whether text moved; `false` means the target was already known
 */
export function adoptDraft(share: DraftShare, from: string, to: string): boolean {
  if (from === to) return false;

  const text = share.get(from);

  if (typeof text !== "string" || text === "") return false;

  if (share.get(to) !== undefined) return false;

  if (!share.hydrate(to, text)) return false;

  share.clear(from);

  return true;
}
