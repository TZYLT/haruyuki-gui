import { useCallback, useSyncExternalStore, type ReactElement, type ReactNode } from "react";

import { useT } from "../../i18n/index.js";
import type { ConversationTransport } from "../conversation-transport.js";
import { NO_ATTACHMENTS } from "../drafts/conversation-attachments.js";
import type { SendOutcome } from "../use-composer.js";
import { ATTACHMENT_ACCEPT } from "./conversation-attachments.js";
import { ConversationAttachmentTray } from "./conversation-attachment-tray.js";
import "./conversation-files.css";

type FileTransport = NonNullable<ConversationTransport["files"]>;

export function useConversationFiles(
  files: ConversationTransport["files"],
  agentId: string | null,
  conversationId: string | null,
) {
  const subscribe = useCallback(
    (listener: () => void) =>
      files !== undefined && agentId !== null && conversationId !== null
        ? files.memory.subscribe({ agentId, conversationId }, listener)
        : () => undefined,
    [files, agentId, conversationId],
  );
  const snapshot = useCallback(
    () =>
      files !== undefined && agentId !== null && conversationId !== null
        ? files.memory.snapshot({ agentId, conversationId })
        : NO_ATTACHMENTS,
    [files, agentId, conversationId],
  );
  const state = useSyncExternalStore(subscribe, snapshot);
  const key = agentId === null || conversationId === null ? null : { agentId, conversationId };
  return { state, key, files };
}

interface ConversationFilesProps {
  readonly children: ReactNode;
  readonly state: ReturnType<typeof useConversationFiles>;
  readonly locked: boolean;
  readonly toolbar?: (attachment: ReactNode) => ReactNode;
}

export function ConversationFiles({
  children,
  state,
  locked,
  toolbar,
}: ConversationFilesProps): ReactElement {
  const t = useT();
  const { files, key } = state;
  if (files === undefined || key === null)
    return (
      <div className="hz-conversation-files">
        <div className="hz-conversation-composer-card">
          {children}
          {toolbar?.(null)}
        </div>
      </div>
    );

  const add = (items: readonly File[]) => {
    if (!locked && items.length !== 0)
      void files.memory.addFiles(key, items).catch(() => undefined);
  };
  const heading = t("page.conversation.files.attachments");
  const attachText = t("page.conversation.files.attach");
  const attach = (
    <label
      className="hz-conversation-attach"
      title={toolbar === undefined ? undefined : attachText}
    >
      {toolbar === undefined ? attachText : <span aria-hidden="true">+</span>}
      <input
        type="file"
        aria-label={toolbar === undefined ? undefined : attachText}
        multiple
        disabled={locked}
        accept={ATTACHMENT_ACCEPT}
        onChange={(event) => {
          add(Array.from(event.currentTarget.files ?? []));
          event.currentTarget.value = "";
        }}
      />
    </label>
  );
  return (
    <div
      className="hz-conversation-files"
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={(event) => {
        if (event.dataTransfer.files.length === 0) return;
        event.preventDefault();
        add(Array.from(event.dataTransfer.files));
      }}
      onPaste={(event) => {
        const images = Array.from(event.clipboardData.files).filter((file) =>
          file.type.startsWith("image/"),
        );
        if (images.length === 0) return;
        event.preventDefault();
        add(images);
      }}
    >
      <ConversationAttachmentTray
        attachments={state.state.attachments}
        notices={state.state.notices}
        disabled={locked}
        labels={{
          heading,
          remove: t("page.conversation.files.remove"),
          showFullText: t("page.conversation.files.showText"),
          hideFullText: t("page.conversation.files.hideText"),
          confirmText: t("page.conversation.files.confirmText"),
          confirmedText: t("page.conversation.files.confirmedText"),
          dismissNotices: t("page.conversation.files.dismiss"),
          imageAlt: (name) => t("page.conversation.files.image", { name }),
          formatSize: (bytes) => `${(bytes / 1024).toFixed(1)} KiB`,
          describeNotice: ({ code, fileName, detail }) => {
            if (code === "text-unconfirmed")
              return t("page.conversation.files.confirmBeforeSending");
            if (code === "send-unknown") return t("page.conversation.files.attachmentUnknown");
            if (detail !== null) return detail;
            if (code.endsWith("exceeded") || code === "image-too-large") {
              return t("page.conversation.files.attachmentLimit", { name: fileName ?? heading });
            }
            return t("page.conversation.files.attachmentInvalid", { name: fileName ?? heading });
          },
          visionNotice: () => t("page.conversation.files.vision"),
        }}
        onRemove={(id) => files.memory.remove(key, id)}
        onConfirm={(id, confirmed) => files.memory.confirm(key, id, confirmed)}
        onDismissNotices={() => files.memory.dismissNotices(key)}
      />
      {toolbar === undefined ? attach : null}
      <div className="hz-conversation-composer-card">
        {children}
        {toolbar?.(attach)}
      </div>
    </div>
  );
}

export async function sendWithConversationFiles(
  fallback: ConversationTransport["send"],
  files: FileTransport | undefined,
  key: ReturnType<typeof useConversationFiles>["key"],
  text: string,
  confirmText: string,
): Promise<SendOutcome> {
  if (files === undefined || key === null) return fallback(text);
  const prepared = files.memory.contentParts(key);
  if (!prepared.ok) return { kind: "failed", reason: confirmText };
  if (prepared.parts.length === 0) return fallback(text);
  // Everything prepared now is what this send carries. A file the reader drops
  // while the receipt is in flight was never in the message, so the receipt must
  // not take it away.
  const before = files.memory.snapshot(key);
  const sent = {
    attachmentIds: before.attachments.map((part) => part.id),
    notices: before.notices,
  };
  const { outcome, stored } = await files.send(text, prepared.parts);
  if (outcome.kind === "failed") {
    files.memory.settleSend(key, { kind: "failed", reason: outcome.reason });
    return outcome;
  }
  if (stored) files.memory.settleSend(key, { kind: "confirmed" }, sent);
  else files.memory.settleSend(key, { kind: "unknown", reason: "" });
  return stored ? outcome : { ...outcome, retainDraft: true };
}
