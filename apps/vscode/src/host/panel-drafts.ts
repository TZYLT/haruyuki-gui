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
 */

import { createDraftStore, createNodeLayoutFs, draftPath, type DraftStore } from "@haruyuki/core";

/** The shell tag this store's file is named after. */
export const PANEL_SHELL = "vscode";

/**
 * The panel's draft store.
 *
 * Built once per activation: a second store over the same path would be a second
 * writer, and the two would overwrite each other's file with whatever they had
 * in memory.
 */
export interface PanelDrafts {
  /** The stored text, or `null` when this conversation has no draft. */
  load(conversationId: string): Promise<string | null>;
  /** Replace one conversation's draft; resolves once it is on disk. */
  save(conversationId: string, text: string): Promise<void>;
  /** Flush whatever is queued, for a teardown. */
  close(): Promise<void>;
}

/** What the assembly has to supply. */
export interface PanelDraftsOptions {
  /** `context.globalStorageUri.fsPath`: the parent of the file. */
  readonly globalStorage: string;
  /** Diagnostic sink: codes and counts only, never draft text. */
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
}

/**
 * Build the panel's draft store.
 *
 * Nothing is read here: the store reads its file on the first draft operation, so
 * a session that never types pays for one closure.
 *
 * @param options the storage root and the diagnostic sink
 * @returns the two verbs a panel page calls
 */
export function createPanelDrafts(options: PanelDraftsOptions): PanelDrafts {
  const store: DraftStore = createDraftStore({
    // The same filesystem seam the desktop shell passes: the panel runs inside
    // the extension host, which is Node, so it is the same `node:fs` binding.
    fs: createNodeLayoutFs(),
    draftsPath: draftPath(options.globalStorage, PANEL_SHELL),
    log: options.log,
  });

  return {
    load(conversationId) {
      return store.loadDraft(conversationId);
    },
    async save(conversationId, text) {
      const ack = await store.saveDraft(conversationId, text);

      // A refused write is a lost draft, not a lost message: the reader still has
      // the text on screen. It is counted where a support bundle can see it.
      if (!ack.ok) options.log("PANEL_DRAFT_REFUSED", { reason: ack.code });
    },
    close() {
      return store.close();
    },
  };
}
