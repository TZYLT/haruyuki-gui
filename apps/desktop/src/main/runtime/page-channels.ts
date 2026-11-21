/**
 * The two channels a page uses to talk: send, and the draft it is typing into.
 *
 * Why they are registered here rather than beside the runtime's own channels
 *   Both are answerable before the engine is ready, and both have to be: a page
 *   that mounts before the child is up still has to be able to read its draft,
 *   and a send it makes then must come back as a refusal it can show rather than
 *   as a missing handler. Registering them next to the runtime channels would tie
 *   their availability to the runtime's.
 *
 * Why the draft lives in the layout store's file rather than a new one
 *   The store already owns the four rules a draft needs -- a version, a corrupted
 *   copy, a debounce and a single writer -- because it already keeps the window's
 *   arrangement. A second store over a second file would reimplement them, and
 *   the two would disagree about what a corrupted file looks like.
 */

import type { IpcMain } from "electron";

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";

/** What the send channel needs from the runtime. */
export interface ConversationSendDeps {
  readonly ipc: IpcMain;
  /** The controller's own send, or `null` while the runtime is not started. */
  readonly send: (text: string) => Promise<unknown>;
}

/**
 * The draft pair's provider.
 *
 * Answering through the layout channel rather than the draft store directly is
 * what keeps one writer: that channel already owns the store's version check and
 * its refusal shapes, and a second reader of the same file would be a second
 * answer to what a readable draft is.
 */
export interface DraftDeps {
  readonly ipc: IpcMain;
  /** The layout channel's own draft verbs. */
  readonly channel: {
    handleDraftGet(conversationId: string): Promise<{ text: string | null }>;
    handleDraftSet(conversationId: string, text: string): Promise<unknown>;
  };
}

/** The refusal a page shows when the thing it needs is not up yet. */
const UNAVAILABLE = Object.freeze({ ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE" });

/**
 * The conversation a request names, or `null`.
 *
 * @param raw the untrusted request body
 * @returns the id, when it is one
 */
function conversationIdOf(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null) return null;

  const id = (raw as Record<string, unknown>)["conversationId"];

  return typeof id === "string" && id !== "" ? id : null;
}

/**
 * The text a request carries, or `null`.
 *
 * @param raw the untrusted request body
 * @returns the text, when it is a string; the empty string is legal
 */
function textOf(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null) return null;

  const text = (raw as Record<string, unknown>)["text"];

  return typeof text === "string" ? text : null;
}

/**
 * Register the send channel.
 *
 * @param deps the runtime's send and the IPC registry
 * @returns an idempotent disposer
 */
export function registerConversationSendIpc(deps: ConversationSendDeps): () => void {
  deps.ipc.handle(BRIDGE_CHANNEL_NAMES.conversationSend, async (_event, raw) => {
    const text = textOf(raw);

    // An empty or whitespace-only message is not a message. Refusing it here
    // costs nothing and keeps the engine's queue free of blanks.
    if (text === null || text.trim() === "") {
      return { ok: false, code: "COMMAND_BAD_PAYLOAD", detail: "the message is empty" };
    }

    try {
      return await deps.send(text);
    } catch (thrown: unknown) {
      return {
        ok: false,
        code: "COMMAND_CHANNEL_UNAVAILABLE",
        detail: thrown instanceof Error ? thrown.message : String(thrown),
      };
    }
  });

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    deps.ipc.removeHandler(BRIDGE_CHANNEL_NAMES.conversationSend);
  };
}

/**
 * Register the draft pair.
 *
 * @param deps the store's two verbs and the IPC registry
 * @returns an idempotent disposer
 */
export function registerDraftIpc(deps: DraftDeps): () => void {
  deps.ipc.handle(BRIDGE_CHANNEL_NAMES.draftRead, async (_event, raw) => {
    const conversationId = conversationIdOf(raw);

    if (conversationId === null) return UNAVAILABLE;

    try {
      return deps.channel.handleDraftGet(conversationId);
    } catch (thrown: unknown) {
      return {
        ok: false,
        code: "COMMAND_BAD_PAYLOAD",
        detail: thrown instanceof Error ? thrown.message : String(thrown),
      };
    }
  });

  deps.ipc.handle(BRIDGE_CHANNEL_NAMES.draftWrite, async (_event, raw) => {
    const conversationId = conversationIdOf(raw);
    const text = textOf(raw);

    if (conversationId === null || text === null) return UNAVAILABLE;

    try {
      return deps.channel.handleDraftSet(conversationId, text);
    } catch (thrown: unknown) {
      return {
        ok: false,
        code: "COMMAND_BAD_PAYLOAD",
        detail: thrown instanceof Error ? thrown.message : String(thrown),
      };
    }
  });

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    deps.ipc.removeHandler(BRIDGE_CHANNEL_NAMES.draftRead);
    deps.ipc.removeHandler(BRIDGE_CHANNEL_NAMES.draftWrite);
  };
}
