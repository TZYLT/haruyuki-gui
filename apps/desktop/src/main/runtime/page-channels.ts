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
import { listConversationPage, type ConversationTarget } from "@haruyuki/core";

import { currentShellConversation, type ConversationCommandInvoker } from "./conversation.js";

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";

/** What the send channel needs from the runtime. */
export interface ConversationSendDeps {
  readonly ipc: IpcMain;
  /** The controller's own send, or `null` while the runtime is not started. */
  readonly send: (text: string, target?: ConversationTarget) => Promise<unknown>;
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
      const target = (raw as Record<string, unknown>)["target"];

      if (target === undefined) return await deps.send(text);

      if (typeof target !== "object" || target === null) {
        return { ok: false, code: "COMMAND_BAD_PAYLOAD" };
      }

      const agentId = (target as Record<string, unknown>)["agentId"];
      const conversationId = conversationIdOf(target);

      if (typeof agentId !== "string" || agentId === "" || conversationId === null) {
        return { ok: false, code: "COMMAND_BAD_PAYLOAD" };
      }

      return await deps.send(text, { agentId, conversationId });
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

/** Read the active agent's conversations through the same command client as history. */
export function registerConversationListIpc(
  ipc: IpcMain,
  invoke: ConversationCommandInvoker | undefined,
): void {
  ipc.handle(BRIDGE_CHANNEL_NAMES.conversationList, async (_event, after: unknown) => {
    if (after !== null && (typeof after !== "string" || after === "")) {
      return { ok: false, reason: "Invalid conversation list cursor." };
    }

    if (invoke === undefined) return { ok: false, reason: "The engine is unavailable." };

    return listConversationPage(invoke, currentShellConversation(), after);
  });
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

/** What the renderer's diagnostic route needs. */
export interface DiagDeps {
  /** The IPC registry. */
  readonly ipc: IpcMain;
  /** The shell's log sink: a code and counters, never content. */
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
}

/**
 * Register the renderer's one-way diagnostic route.
 *
 * A page that cannot say anything leaves a defect invisible in the file a support
 * bundle collects: three separate fixes were aimed at the main process because its
 * half was the only half that could be observed, while the fault was in the
 * renderer the whole time. This is that voice, and it is deliberately narrow --
 * a code and a bag of counters, no message text, never awaited.
 *
 * @param deps the log sink and the IPC registry
 * @returns an idempotent disposer
 */
export function registerDiagIpc(deps: DiagDeps): () => void {
  deps.ipc.handle(BRIDGE_CHANNEL_NAMES.diagEvent, (_event, raw) => {
    const record =
      typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null;
    const code = record?.["code"];

    // A code is the whole point: an entry that cannot be identified in the log is
    // noise, and an unbounded string would let a page write whatever it liked.
    if (typeof code !== "string" || code === "" || code.length > 64) return { ok: false };

    const detail = record?.["detail"];
    const bag = typeof detail === "object" && detail !== null ? (detail as object) : {};

    try {
      deps.log(`renderer.${code}`, bag as Record<string, unknown>);
    } catch {
      // A log sink that throws must not cost the page its listener.
    }

    return { ok: true };
  });

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    deps.ipc.removeHandler(BRIDGE_CHANNEL_NAMES.diagEvent);
  };
}
