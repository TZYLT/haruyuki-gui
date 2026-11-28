import type { ConversationTarget } from "@haruyuki/core";

import type { PanelDrafts } from "./panel-drafts.js";

interface DraftSnapshot {
  readonly kind: "draft.snapshot";
  readonly conversationId: string;
  readonly revision: number;
  readonly text: string;
}

interface DraftReader {
  readonly target: () => ConversationTarget | null;
  readonly post: (message: DraftSnapshot) => void;
}

interface Entry {
  readonly text: string;
  readonly revision: number;
  readonly conversationId: string;
  timer: ReturnType<typeof setTimeout> | null;
  writing: boolean;
}

const SAVE_DELAY_MS = 500;
const MAX_IDLE_DRAFTS = 64;

function keyOf(target: ConversationTarget): string {
  return JSON.stringify([target.agentId, target.conversationId]);
}

/** The extension host owns live draft updates across otherwise separate documents. */
export function createPanelDraftSync(storage: PanelDrafts, log: (code: string) => void) {
  const entries = new Map<string, Entry>();
  const readers = new Set<DraftReader>();
  const writes = new Set<Promise<void>>();
  const sending = new Map<string, number>();
  let revision = 0;
  let closed = false;

  function trim(): void {
    if (entries.size <= MAX_IDLE_DRAFTS) return;

    const active = new Set<string>();
    for (const reader of readers) {
      const target = reader.target();
      if (target !== null) active.add(keyOf(target));
    }

    let idle = entries.size - active.size;
    for (const [key, entry] of entries) {
      if (idle <= MAX_IDLE_DRAFTS) return;
      if (active.has(key) || sending.has(key) || entry.timer !== null || entry.writing) continue;
      entries.delete(key);
      idle -= 1;
    }
  }

  function flush(conversationId: string, entry: Entry): void {
    if (entry.timer === null) return;

    clearTimeout(entry.timer);
    entry.timer = null;
    entry.writing = true;
    const written = storage
      .save(conversationId, entry.text)
      .catch(() => log("PANEL_DRAFT_SAVE_FAILED"))
      .finally(() => {
        entry.writing = false;
        writes.delete(written);
        trim();
      });
    writes.add(written);
  }

  function update(target: ConversationTarget, text: string, origin?: DraftReader): void {
    if (closed) return;

    const key = keyOf(target);
    const previous = entries.get(key);

    if (previous?.text === text && origin !== undefined) return;
    if (previous?.timer != null) clearTimeout(previous.timer);

    const entry: Entry = {
      text,
      revision: ++revision,
      conversationId: target.conversationId,
      timer: null,
      writing: false,
    };
    entry.timer = setTimeout(() => flush(target.conversationId, entry), SAVE_DELAY_MS);
    entries.delete(key);
    entries.set(key, entry);

    for (const reader of readers) {
      const current = reader.target();
      if (reader === origin || current === null || keyOf(current) !== key) continue;

      try {
        reader.post({
          kind: "draft.snapshot",
          conversationId: target.conversationId,
          revision: entry.revision,
          text,
        });
      } catch {
        log("PANEL_DRAFT_POST_FAILED");
      }
    }

    if (origin === undefined) flush(target.conversationId, entry);
  }

  return {
    connect(reader: DraftReader): () => void {
      readers.add(reader);

      return () => {
        readers.delete(reader);
        const target = reader.target();
        if (target === null) return;

        const entry = entries.get(keyOf(target));
        if (entry !== undefined) flush(target.conversationId, entry);
        trim();
      };
    },

    async read(target: ConversationTarget | null): Promise<string | null> {
      if (target === null) return null;

      const key = keyOf(target);
      const held = entries.get(key);

      if (held !== undefined) return held.text;

      const stored = await storage.load(target.conversationId);
      return entries.get(key)?.text ?? stored;
    },

    update,
    beginSend(target: ConversationTarget | null): (accepted: ConversationTarget | null) => void {
      const sentAt = revision;
      const key = target === null ? null : keyOf(target);
      let settled = false;

      if (key !== null) sending.set(key, (sending.get(key) ?? 0) + 1);

      return (accepted) => {
        if (settled) return;
        settled = true;

        // A neighbour can take focus and type the next message before the reply.
        if (accepted !== null && (entries.get(keyOf(accepted))?.revision ?? 0) <= sentAt) {
          update(accepted, "");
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
      for (const entry of entries.values()) flush(entry.conversationId, entry);

      await Promise.all(writes);
      await storage.close();
      entries.clear();
      readers.clear();
    },
  };
}

export type PanelDraftSync = ReturnType<typeof createPanelDraftSync>;
