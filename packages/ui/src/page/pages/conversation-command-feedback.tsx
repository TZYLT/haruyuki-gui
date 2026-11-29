import type { ReactElement } from "react";

import { Button } from "../../components/index.js";
import { useT } from "../../i18n/index.js";
import type { ConversationLive } from "./conversation-live.js";

/** Draw command feedback alongside the composer without inserting chat history. */
export function ConversationCommandFeedback({ live }: { live: ConversationLive }): ReactElement {
  const t = useT();
  const { commandIssue, reloadState } = live;
  const issueText = {
    "unknown-command": t("page.composer.slashUnknown"),
    "invalid-params": t("page.composer.slashInvalidParams"),
    unsupported: t("page.composer.slashUnsupported"),
    unconfirmed: t("page.composer.slashUnconfirmed"),
  };
  let receipt: string | null = null;

  if (reloadState !== null) {
    switch (reloadState.kind) {
      case "pending":
        receipt = t("page.composer.slashReloadPending");
        break;
      case "completed":
        receipt = reloadState.output ?? t("page.composer.slashReloadCompleted");
        break;
      case "refused":
        receipt = reloadState.reason ?? t("page.composer.slashReloadRefused");
        break;
      case "unknown":
        receipt = t("page.composer.slashReloadUnknown");
        break;
    }
  }

  return (
    <>
      {receipt === null ? null : <div role="status">{receipt}</div>}
      {commandIssue === null ? null : <div role="status">{issueText[commandIssue]}</div>}
      {commandIssue === "unknown-command" && !live.locked ? (
        <Button
          variant="secondary"
          disabled={live.composer.state === "sending" || live.composer.state === "streaming"}
          onClick={live.sendAsMessage}
        >
          {t("page.composer.slashSendAsMessage")}
        </Button>
      ) : null}
    </>
  );
}
