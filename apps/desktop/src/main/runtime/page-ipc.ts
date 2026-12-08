/**
 * The IPC registrations the runtime shell performs before it starts an engine.
 *
 * They are one helper rather than a block in `shell.ts` because that file is at
 * its size limit, and because these channels share one ordering rule: each has
 * to exist before the engine does. A renderer that mounts while the child is
 * still starting then gets the channel's own refusal, not a missing handler.
 *
 * The runtime controller is passed as the two facts this helper needs -- its
 * channel host and its home transaction -- so this module does not depend on the
 * class that owns process lifetime.
 */

import type { BrowserWindow, IpcMain } from "electron";
import {
  deleteConversationCall,
  type ConversationTarget,
  type MessageAttachments,
} from "@haruyuki/core";

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import type { FirstConversationResult } from "./first-conversation.js";
import { createWorkspaceConversationCreator } from "./workspace-conversation-create.js";
import type { RuntimeChannelHost } from "../../shared/runtime-channels.js";
import { registerRuntimeChannels } from "../../shared/runtime-channels.js";
import type { ConversationCommandInvoker } from "./conversation.js";
import { registerConversationHistoryIpc } from "./conversation-history.js";
import { registerCompactionIpc } from "./compaction-ipc.js";
import { registerTopicIpc } from "./topics.js";
import { registerApprovalAnswerIpc } from "./approval-answer.js";
import {
  registerConversationListIpc,
  registerConversationSendIpc,
  registerDiagIpc,
  registerDraftIpc,
} from "./page-channels.js";
import { readOnlyAgentId } from "./conversation.js";
import type { HomeSettings } from "./home-settings.js";
import { registerHomeSettingsIpc, showHomeDirectoryDialog } from "./settings-home-ipc.js";

/** What the runtime shell supplies to its page-facing channels. */
export interface PageIpcDeps {
  readonly ipc: IpcMain;
  /** The one window these channels serve; home settings compares its sender. */
  readonly window: BrowserWindow;
  /** The runtime's own channel surface, registered before the engine exists. */
  readonly runtime: RuntimeChannelHost;
  /** The home transaction, owned by the runtime controller. */
  readonly homes: HomeSettings;
  readonly commands: ConversationCommandInvoker | undefined;
  /**
   * The first-conversation hand-off a normal entry's new conversation needs.
   *
   * Absent means the composition root supplied no settings surface; a creation
   * then stays uninitialized exactly as before, and the send path's marker guard
   * is the only thing that answers for it.
   */
  readonly initializeConversation?: (
    agentId: string,
    conversationId: string,
    zeroHistory: boolean,
  ) => Promise<FirstConversationResult>;
  readonly send: (
    text: string,
    target?: ConversationTarget,
    files?: MessageAttachments,
  ) => Promise<unknown>;
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
  readonly resolveApproval?: (requestId: string, approved: boolean) => boolean;
  readonly drafts?: {
    handleDraftGet(conversationId: string): Promise<{ text: string | null }>;
    handleDraftSet(conversationId: string, text: string): Promise<unknown>;
    handleDraftClear?(conversationId: string): Promise<unknown>;
  };
}

/**
 * Register every channel a page can reach before the engine is ready.
 *
 * @param deps the IPC surface, the runtime and the page providers
 */
export function registerPageIpc(deps: PageIpcDeps): void {
  registerHomeSettingsIpc({
    ipc: deps.ipc,
    homes: deps.homes,
    chooseDirectory: () => showHomeDirectoryDialog(deps.window),
    isTrustedSender: (sender) => sender === deps.window.webContents,
  });

  registerConversationHistoryIpc({ ipc: deps.ipc, invoke: deps.commands });
  registerTopicIpc({ ipc: deps.ipc, invoke: deps.commands });
  registerCompactionIpc({ ipc: deps.ipc, invoke: deps.commands });

  registerConversationSendIpc({
    ipc: deps.ipc,
    send: deps.send,
  });
  registerConversationListIpc(deps.ipc, deps.commands);
  const creator =
    deps.commands === undefined
      ? null
      : createWorkspaceConversationCreator({ invoke: deps.commands });
  deps.ipc.handle(BRIDGE_CHANNEL_NAMES.conversationCreate, async (event, request: unknown) => {
    if (
      event.sender !== deps.window.webContents ||
      typeof request !== "object" ||
      request === null ||
      !("agentId" in request) ||
      typeof request.agentId !== "string" ||
      request.agentId.trim() === ""
    ) {
      return { ok: false, code: "failed", detail: "The conversation creation request is invalid." };
    }
    if (creator === null)
      return { ok: false, code: "failed", detail: "The engine is unavailable." };
    if ("retry" in request && request.retry === true) creator.refresh(request.agentId);

    const created = await creator.createOrReuse(request.agentId);

    if (!created.ok) return created;
    if (deps.initializeConversation === undefined) return created;

    // An ordinary entry created this conversation, so its agent's first hand-off
    // is run here -- before the Composer opens -- rather than left for the send
    // path to refuse. The conversation exists at this point: a refusal below is
    // reported and leaves it in place, and a retry reuses it (the creator adopts
    // the empty conversation it already made) so the hand-off runs again instead
    // of a second conversation appearing.
    const ready = await deps.initializeConversation(
      request.agentId,
      created.conversationId,
      created.zeroHistory === true,
    );

    return ready.ok ? created : { ok: false, code: "failed", detail: ready.detail };
  });

  deps.ipc.handle(BRIDGE_CHANNEL_NAMES.conversationDelete, async (event, request: unknown) => {
    if (
      event.sender !== deps.window.webContents ||
      typeof request !== "object" ||
      request === null ||
      !("conversationId" in request) ||
      typeof request.conversationId !== "string" ||
      request.conversationId.trim() === ""
    ) {
      return { ok: false, code: "failed", detail: "The conversation delete request is invalid." };
    }
    const conversationId = request.conversationId.trim();
    if (conversationId === "default") {
      return { ok: false, code: "failed", detail: "The default conversation cannot be deleted." };
    }
    if (deps.commands === undefined) {
      return { ok: false, code: "failed", detail: "The engine is unavailable." };
    }
    try {
      const reply = await deps.commands(deleteConversationCall(conversationId));
      return reply.ok
        ? { ok: true, conversationId }
        : {
            ok: false,
            code: "failed",
            detail: reply.detail ?? "The engine refused to delete the conversation.",
          };
    } catch {
      return { ok: false, code: "failed", detail: "The engine could not be reached." };
    }
  });

  registerDiagIpc({ ipc: deps.ipc, log: deps.log });
  registerApprovalAnswerIpc({
    ipc: deps.ipc,
    invoke: deps.commands,
    onDelivered: deps.resolveApproval ?? (() => undefined),
  });

  const commands = deps.commands;
  if (deps.drafts !== undefined) {
    registerDraftIpc({
      ipc: deps.ipc,
      channel: deps.drafts,
      readOnlyAgentId: () =>
        commands === undefined ? Promise.resolve(null) : readOnlyAgentId(commands),
    });
  }

  registerRuntimeChannels(deps.ipc, deps.runtime);
}
