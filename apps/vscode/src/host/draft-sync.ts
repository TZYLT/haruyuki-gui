/**
 * One draft, mirrored between the panels that show it and kept on disk.
 *
 * Why the extension host owns this
 *   Two documents cannot see each other's store, and a draft typed in one has to
 *   appear in the other. This process is where they meet, so it owns the one live
 *   copy, the one debounce and the one write.
 *
 * What a draft belongs to
 *   Not a conversation id alone: `default` is every agent's implicit
 *   conversation, and a named id can be reused by another engine home. The key
 *   is the pair `{home, agent}`, read from the activation this host is serving,
 *   plus the conversation -- one fact, one slot. The home half is what keeps two
 *   homes' drafts from colliding after an adoption; the agent half is what keeps
 *   two agents' `default` conversations apart.
 *
 * Why the panel instance is tracked
 *   Two panels of one conversation are two readers of one draft, not two drafts.
 *   Each connected document is given an instance id (the panel host's own
 *   `instanceKey`, opaque here), which is what lets a closing panel flush only
 *   what it accepted and leave the neighbour's pending text alone. It also gives
 *   the action fence the same identity to dedupe by; this module never inspects
 *   the id's shape.
 *
 * Why a stale activation is refused
 *   A document keeps its binding after a home adopted another engine. The pair it
 *   still names belongs to the old home, and writing it under the new home's key
 *   would move one home's sentence into another's conversation. A write is
 *   therefore admitted only while the writing document's home is the home this
 *   host serves. The generation is checked on the answer side instead: a send
 *   that was started before a restart must not clear the draft the new child's
 *   page has typed since.
 */

import type { ConversationTarget } from "@haruyuki/core";

import { panelDraftKey, type PanelDraftScope, type PanelDrafts } from "./panel-drafts.js";

/** One draft snapshot, posted to the other panels showing the same conversation. */
interface DraftSnapshot {
  readonly kind: "draft.snapshot";
  /** The conversation, in the engine's own words; the page's fallback slot. */
  readonly conversationId: string;
  /** The agent that owns it, so a page can key by the pair rather than by id. */
  readonly agentId: string;
  /** The scoped key memory and disk share; the slot a future page should use. */
  readonly slot: string;
  readonly revision: number;
  readonly text: string;
}

/** One activation of one engine home. */
export interface DraftActivation {
  /** The canonical home the host serves; `""` for the legacy single-home mode. */
  readonly home: string;
  /** Which child start this is, from the host's own monotonically moving count. */
  readonly generation: number;
}

/** One document the mirror writes into. */
export interface DraftReader {
  /** The conversation this document currently shows, or `null` before it knows. */
  readonly target: () => ConversationTarget | null;
  /** One message to this document's own page. */
  readonly post: (message: DraftSnapshot) => void;
  /**
   * The activation this document is bound to, when it can name one.
   *
   * A document that does not report one is treated as bound to whatever this
   * host serves now, which is the behaviour every panel had before the home
   * dimension existed. The assembly supplies this once a document can be told
   * which home it was opened in.
   */
  readonly activation?: () => DraftActivation | null;
  /**
   * The panel host's stable instance key.
   *
   * Two instances of one conversation share the draft but not this id. An
   * instance without one is still tracked, by an id this module mints for the
   * connection; the id is never parsed.
   */
  readonly instanceId?: string;
}

/** Where the activation comes from when the assembly supplies one. */
export interface DraftSyncOptions {
  /**
   * The activation this host is serving now, or `null` when no home is live.
   *
   * Absent is the legacy mode: the store keeps the old unscoped key behaviour and
   * every reader is assumed current.
   */
  readonly activation?: () => DraftActivation | null;
}

/** One conversation's live draft. */
interface Entry {
  readonly scope: PanelDraftScope;
  readonly conversationId: string;
  readonly activation: DraftActivation;
  text: string;
  revision: number;
  timer: ReturnType<typeof setTimeout> | null;
  writing: boolean;
  /** The instance ids that have accepted text into this entry. */
  readonly owners: Set<string>;
}

const SAVE_DELAY_MS = 500;
const MAX_IDLE_DRAFTS = 64;

/** The activation of the legacy mode: one home, one generation, forever. */
const LEGACY_ACTIVATION: DraftActivation = { home: "", generation: 0 };

/**
 * The extension host owns live draft updates across otherwise separate documents.
 *
 * @param storage the store every accepted draft is written through
 * @param log the diagnostic sink: codes only, never draft text
 * @param options the activation source; omitted keeps the legacy key behaviour
 * @returns the mirror the page links and the panel host share
 */
export function createPanelDraftSync(
  storage: PanelDrafts,
  log: (code: string) => void,
  options: DraftSyncOptions = {},
) {
  const entries = new Map<string, Entry>();
  const readers = new Map<DraftReader, string>();
  const writes = new Set<Promise<void>>();
  const sending = new Map<string, number>();
  let revision = 0;
  let instances = 0;
  let closed = false;

  /** The activation this host serves now, or `null` when there is none. */
  function currentActivation(): DraftActivation | null {
    if (options.activation === undefined) return LEGACY_ACTIVATION;

    return options.activation();
  }

  /** The activation one document is bound to, falling back to the host's. */
  function readerActivation(reader: DraftReader): DraftActivation | null {
    return reader.activation === undefined ? currentActivation() : reader.activation();
  }

  /** The scoped key one reader's current conversation names, or `null`. */
  function keyOfReader(reader: DraftReader): string | null {
    const activation = readerActivation(reader);
    const target = reader.target();

    if (activation === null || target === null) return null;

    return panelDraftKey({ home: activation.home, agentId: target.agentId }, target.conversationId);
  }

  /** The instance id for one connected document, minting one when it has none. */
  function instanceOf(reader: DraftReader): string {
    const known = readers.get(reader);

    if (known !== undefined) return known;

    const id = reader.instanceId ?? `panel-${++instances}`;
    readers.set(reader, id);

    return id;
  }

  /** Whether the assembly supplied an activation source at all. */
  function scoped(): boolean {
    return options.activation !== undefined;
  }

  function trim(): void {
    if (entries.size <= MAX_IDLE_DRAFTS) return;

    const active = new Set<string>();

    for (const reader of readers.keys()) {
      const key = keyOfReader(reader);

      if (key !== null) active.add(key);
    }

    let idle = entries.size - active.size;

    for (const [key, entry] of entries) {
      if (idle <= MAX_IDLE_DRAFTS) return;
      if (active.has(key) || sending.has(key) || entry.timer !== null || entry.writing) continue;
      entries.delete(key);
      idle -= 1;
    }
  }

  /** Whether a document bound to one activation may write for this host. */
  function admitted(writer: DraftActivation | null, serving: DraftActivation | null): boolean {
    // The home is the identity a draft belongs to; an activation the host cannot
    // name has nothing to write under, and a document bound elsewhere names
    // another home's conversation with the same strings.
    return writer !== null && serving !== null && writer.home === serving.home;
  }

  /**
   * Write one accepted draft into the live copy, mirror it, and persist it.
   *
   * @param serving the activation the text is filed under
   * @param scope the home and agent it belongs to
   * @param conversationId the conversation it belongs to
   * @param text the whole draft
   * @param origin the document that typed it, when one did
   */
  function write(
    serving: DraftActivation,
    scope: PanelDraftScope,
    conversationId: string,
    text: string,
    origin: DraftReader | undefined,
  ): void {
    const key = panelDraftKey(scope, conversationId);
    const previous = entries.get(key);

    if (previous !== undefined && previous.text === text && origin !== undefined) {
      previous.owners.add(instanceOf(origin));

      return;
    }

    if (previous?.timer != null) clearTimeout(previous.timer);

    const entry: Entry = {
      scope,
      conversationId,
      activation: serving,
      text,
      revision: ++revision,
      timer: null,
      writing: false,
      owners: new Set(origin === undefined ? [] : [instanceOf(origin)]),
    };

    entry.timer = setTimeout(() => flush(entry), SAVE_DELAY_MS);
    entries.delete(key);
    entries.set(key, entry);

    for (const reader of readers.keys()) {
      if (reader === origin) continue;

      const current = keyOfReader(reader);

      if (current === null || current !== key) continue;

      try {
        reader.post({
          kind: "draft.snapshot",
          conversationId,
          agentId: scope.agentId,
          slot: key,
          revision: entry.revision,
          text,
        });
      } catch {
        log("PANEL_DRAFT_POST_FAILED");
      }
    }

    if (origin === undefined) flush(entry);
  }

  /** Persist whatever the debounce is holding for one entry. */
  function flush(entry: Entry): void {
    if (entry.timer === null) return;

    clearTimeout(entry.timer);
    entry.timer = null;
    entry.writing = true;

    const written = (
      scoped()
        ? storage.save(entry.conversationId, entry.text, entry.scope)
        : storage.save(entry.conversationId, entry.text)
    )
      .catch(() => log("PANEL_DRAFT_SAVE_FAILED"))
      .finally(() => {
        entry.writing = false;
        writes.delete(written);
        trim();
      });

    writes.add(written);
  }

  /** Admit one document's text, or refuse it as an old activation's write. */
  function update(target: ConversationTarget, text: string, origin?: DraftReader): void {
    if (closed) return;

    const serving = currentActivation();

    if (serving === null) {
      log("PANEL_DRAFT_STALE_WRITE");

      return;
    }

    const writer = origin === undefined ? serving : readerActivation(origin);

    if (!admitted(writer, serving)) {
      log("PANEL_DRAFT_STALE_WRITE");

      return;
    }

    write(
      serving,
      { home: serving.home, agentId: target.agentId },
      target.conversationId,
      text,
      origin,
    );
  }

  return {
    connect(reader: DraftReader): () => void {
      instanceOf(reader);

      return () => {
        const instance = readers.get(reader);

        if (instance === undefined) return;

        readers.delete(reader);

        // Only this document's accepted text is flushed, and only the write:
        // the neighbour may still be showing it, so nothing is cleared here.
        for (const entry of entries.values()) {
          if (!entry.owners.has(instance)) continue;

          if (entry.timer !== null) flush(entry);

          entry.owners.delete(instance);
        }

        trim();
      };
    },

    async read(target: ConversationTarget | null, reader?: DraftReader): Promise<string | null> {
      if (target === null) return null;

      /**
       * The activation this read is answered for, read at call time.
       *
       * Read through a function rather than once because the disk read is
       * asynchronous: the answer has to be checked against the source that names
       * it when it lands, not the one that started it.
       */
      const source = (): DraftActivation | null =>
        reader === undefined ? currentActivation() : readerActivation(reader);
      const activation = source();
      const serving = currentActivation();

      if (activation === null || serving === null || serving.home !== activation.home) return null;

      const scope = { home: activation.home, agentId: target.agentId };
      const key = panelDraftKey(scope, target.conversationId);
      const held = entries.get(key);

      if (held !== undefined) return held.text;

      const stored = scoped()
        ? await storage.load(target.conversationId, scope)
        : await storage.load(target.conversationId);

      // An answer read for one home must not be handed to a document that has
      // moved to another: the same conversation id names another conversation
      // there, and a page that kept the tab would draw one home's sentence under
      // the other home's binding. A source that is gone, or names a different
      // home now, therefore drops the answer instead of settling on it.
      //
      // The generation is deliberately not compared. It moves on every child
      // restart inside the same home, and restarts do not move the file: a read
      // that outlived one still names this conversation's draft. Writes and send
      // receipts keep the generation rule; a read has no way to retry itself.
      const after = source();
      const servingNow = currentActivation();

      if (
        after === null ||
        after.home !== activation.home ||
        servingNow === null ||
        servingNow.home !== serving.home
      ) {
        return null;
      }

      // A read is answered into the document that asked for it, and a document
      // can be re-bound while the disk is busy: another agent's conversation, or
      // another conversation of this one. Both halves are compared because the
      // pair is what a draft belongs to, and the answer was keyed for the pair
      // the read started on.
      if (reader !== undefined) {
        const bound = reader.target();

        if (
          bound === null ||
          bound.agentId !== target.agentId ||
          bound.conversationId !== target.conversationId
        ) {
          return null;
        }
      }

      return entries.get(key)?.text ?? stored;
    },

    update,

    /**
     * The draft one document's conversation holds, as a version and its text.
     *
     * Only the live copy answers. A draft that was trimmed out of memory has no
     * version to hand out, and a copy read back from disk could be cleared on a
     * revision nobody captured -- which is exactly the later keystroke the
     * capture exists to protect.
     *
     * @param target the conversation to read
     * @param bound the activation the reading document belongs to; omitted reads
     *   under the activation this host serves now
     * @returns the live version and text, or `null` when no live copy is held
     */
    snapshot(
      target: ConversationTarget,
      bound?: DraftActivation | null,
    ): { readonly version: number; readonly text: string } | null {
      if (closed) return null;

      const activation = bound === undefined ? currentActivation() : bound;

      if (activation === null) return null;

      const entry = entries.get(
        panelDraftKey({ home: activation.home, agentId: target.agentId }, target.conversationId),
      );

      return entry === undefined ? null : { version: entry.revision, text: entry.text };
    },

    /**
     * Clear one draft, but only while it is still exactly the captured one.
     *
     * The version and the whole text are compared, not merely "has a draft": the
     * reader may have typed again after pressing Enter, and that sentence is not
     * this command's to delete. A document bound to a home this host no longer
     * serves is refused the way any other stale write is: a receipt from the
     * previous child may not clear the next child's entry.
     *
     * @param target the conversation the capture was read from
     * @param version the version the capture carried
     * @param text the text the capture carried
     * @param bound the activation the clearing document belongs to; omitted uses
     *   the activation this host serves now
     * @returns whether the draft was cleared
     */
    clearIfUnchanged(
      target: ConversationTarget,
      version: number,
      text: string,
      bound?: DraftActivation | null,
    ): boolean {
      if (closed) return false;

      const serving = currentActivation();
      const writer = bound === undefined ? serving : bound;

      if (serving === null || !admitted(writer, serving)) {
        log("PANEL_DRAFT_STALE_WRITE");

        return false;
      }

      const scope = { home: serving.home, agentId: target.agentId };
      const entry = entries.get(panelDraftKey(scope, target.conversationId));

      if (entry === undefined || entry.revision !== version || entry.text !== text) return false;

      // A clear is a write like any other: the neighbours are mirrored the empty
      // text, the entry's revision moves, and the store is told rather than left
      // with the sentence the command consumed.
      write(serving, scope, target.conversationId, "", undefined);

      return true;
    },

    beginSend(target: ConversationTarget | null): (accepted: ConversationTarget | null) => void {
      const sentAt = revision;
      const startedIn = currentActivation();
      const key =
        target === null || startedIn === null
          ? null
          : panelDraftKey({ home: startedIn.home, agentId: target.agentId }, target.conversationId);
      let settled = false;

      if (key !== null) sending.set(key, (sending.get(key) ?? 0) + 1);

      return (accepted) => {
        if (settled) return;
        settled = true;

        const now = currentActivation();

        // An answer from an activation this host no longer serves is the old
        // child's news: it may not clear, or mirror, a draft the new one owns.
        const currentAnswer =
          startedIn !== null &&
          now !== null &&
          startedIn.home === now.home &&
          startedIn.generation === now.generation;

        if (accepted !== null && !currentAnswer) log("PANEL_DRAFT_STALE_RECEIPT");

        if (accepted !== null && currentAnswer) {
          const scope = { home: now.home, agentId: accepted.agentId };
          const acceptedKey = panelDraftKey(scope, accepted.conversationId);

          // A neighbour can take focus and type the next message before the
          // reply; only the version that was submitted is cleared.
          if ((entries.get(acceptedKey)?.revision ?? 0) <= sentAt) {
            write(now, scope, accepted.conversationId, "", undefined);
          }
        }

        if (key !== null) {
          const remaining = (sending.get(key) ?? 1) - 1;

          if (remaining === 0) sending.delete(key);
          else sending.set(key, remaining);
        }

        trim();
      };
    },

    async close(): Promise<void> {
      closed = true;

      for (const entry of entries.values()) flush(entry);

      await Promise.all(writes);
      await storage.close();
      entries.clear();
      readers.clear();
    },
  };
}

export type PanelDraftSync = ReturnType<typeof createPanelDraftSync>;
