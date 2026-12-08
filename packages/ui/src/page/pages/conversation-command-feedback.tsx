import type { ReactElement } from "react";

import { Button } from "../../components/index.js";
import { useT } from "../../i18n/index.js";
import type { ReloadCommandState } from "../conversation-transport.js";
import "./conversation-command-feedback.css";
import { conversationCommandReason } from "./conversation-command-routing.js";
import type { ConversationLive } from "./conversation-live.js";

/**
 * The words one command's state is drawn with.
 *
 * Passed in rather than looked up here so a second command can reuse the same
 * line without teaching this module its copy: the page that owns the command
 * owns the sentence the reader sees for it.
 */
export interface CommandFeedbackLabels {
  /** The command is still running. */
  readonly pending: string;
  /** It ran, and the host sent no line of its own to show. */
  readonly completed: string;
  /** It refused, and the host gave no reason to show. */
  readonly refused: string;
  /** Nobody can say whether it ran. */
  readonly unknown: string;
}

/**
 * The one visible line for a command's state.
 *
 * A host that reports its own words wins over the caller's fallback: an engine's
 * refusal is the only text that can say what to change, and a page that replaced
 * it with its own sentence would be guessing. The fallbacks exist for the two
 * arms that cannot carry text -- a completion with no output, and a state whose
 * answer was lost -- and for the pending line.
 *
 * @param state the command's state, or `null` when nothing has run
 * @param labels the words the caller supplies for each arm
 * @returns the line to draw, or `null` for nothing to say
 */
export function commandFeedbackText(
  state: ReloadCommandState | null,
  labels: CommandFeedbackLabels,
): string | null {
  if (state === null) return null;

  switch (state.kind) {
    case "pending":
      return labels.pending;
    case "completed":
      return state.output ?? labels.completed;
    case "refused":
      return state.reason ?? labels.refused;
    case "unknown":
      return labels.unknown;
  }
}

/**
 * Draw command feedback alongside the composer without inserting chat history.
 *
 * What this is not
 *   A history writer. A machine receipt is not something the agent said, and a
 *   page that copied one into the transcript would make the reader scroll past
 *   their own commands. Only a command that injects a prompt produces a message,
 *   and that is the conversation's own path, not this one.
 *
 * What it will not do with an unknown word
 *   Offer to send it. An input the command table does not know is not a message
 *   the reader chose to write, so the line stays in the box for them to fix and
 *   nothing reaches the agent on its behalf.
 */
export function ConversationCommandFeedback({ live }: { live: ConversationLive }): ReactElement {
  const t = useT();
  const { commandIssue, commandDetail, reloadState, commandState, selectRenameTarget } = live;
  const edit = live.systemPromptEdit;
  const issueText = {
    "unknown-command": t("page.composer.slashUnknown"),
    "invalid-params": t("page.composer.slashInvalidParams"),
    unsupported: t("page.composer.slashUnsupported"),
    unconfirmed: t("page.composer.slashUnconfirmed"),
  };
  const receipt = commandFeedbackText(reloadState, {
    pending: t("page.composer.slashReloadPending"),
    completed: t("page.composer.slashReloadCompleted"),
    refused: t("page.composer.slashReloadRefused"),
    unknown: t("page.composer.slashReloadUnknown"),
  });
  const commandReceipt = commandFeedbackText(commandState, {
    pending: t("page.composer.slashCommandPending"),
    completed: t("page.composer.slashCommandCompleted"),
    refused: t("page.composer.slashCommandRefused"),
    unknown: t("page.composer.slashCommandUnknown"),
  });

  return (
    <>
      {receipt === null ? null : (
        <div className="hz-command-feedback__status" role="status">
          {receipt}
        </div>
      )}
      {commandReceipt === null ? null : (
        <div className="hz-command-feedback__card">
          <div className="hz-command-feedback__body" role="status">
            {commandReceipt}
          </div>
          {commandState?.kind === "completed" && commandState.reference === "mods" ? (
            <a
              className="hz-command-feedback__link"
              href="https://github.com/TZYLT/haruyuki/blob/main/docs/commands.zh-CN.md#%E6%9C%AC%E5%9C%B0-modmods"
              target="_blank"
              rel="noopener noreferrer"
            >
              {t("page.composer.slashModsDocs")}
            </a>
          ) : null}
          {/* The one follow-up a completed receipt may offer. The host supplies
              both the words and the verb, and a receipt without one draws nothing
              here -- this page never invents a follow-up for a command. */}
          {commandState?.kind === "completed" && commandState.action !== undefined ? (
            <div className="hz-command-feedback__actions">
              <Button size="sm" onClick={commandState.action.run}>
                {commandState.action.label}
              </Button>
            </div>
          ) : null}
        </div>
      )}
      {edit.open ? (
        <div className="hz-command-feedback__editor" role="group" aria-label="/agent system">
          {/* Focus moves in when the box opens: the reader just asked to edit a
              prompt, and a box they have to find with the pointer is the one
              thing a keyboard-first surface is not allowed to do. */}
          <textarea
            className="hz-command-feedback__textarea"
            aria-label="/agent system"
            rows={4}
            value={edit.prompt}
            disabled={edit.busy}
            autoFocus
            onChange={(event) => edit.setPrompt(event.target.value)}
            onKeyDown={(event) => {
              // Escape closes the box and keeps the text; the accel applies it.
              // Both are on the box itself so a keyboard reader never needs the
              // pointer, and neither submits the composer's own line.
              if (event.key === "Escape") {
                event.preventDefault();
                edit.cancel();
                return;
              }

              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                edit.apply();
              }
            }}
          />
          <div className="hz-command-feedback__actions">
            <Button size="sm" disabled={!edit.canApply} onClick={edit.apply}>
              {t("page.conversation.model.apply")}
            </Button>
            <Button size="sm" onClick={edit.cancel}>
              {t("common.action.cancel")}
            </Button>
          </div>
        </div>
      ) : null}
      {commandIssue === null ? null : (
        <div className="hz-command-feedback__status" role="status">
          {issueText[commandIssue]}
        </div>
      )}
      {commandDetail?.rename === undefined || live.locked ? null : (
        <div
          className="hz-command-feedback__card"
          role="group"
          aria-label={t("page.composer.slashRenameTarget")}
        >
          <div className="hz-command-feedback__actions">
            <Button
              size="sm"
              disabled={live.commandReadiness("agent rename") !== undefined}
              onClick={() => selectRenameTarget("agent rename")}
            >
              {t("page.composer.slashRenameAgent")}
            </Button>
            <Button
              size="sm"
              disabled={live.commandReadiness("session rename") !== undefined}
              onClick={() => selectRenameTarget("session rename")}
            >
              {t("page.composer.slashRenameConversation")}
            </Button>
            <Button size="sm" onClick={() => selectRenameTarget(null)}>
              {t("page.composer.slashRenameCancel")}
            </Button>
          </div>
        </div>
      )}
      {commandDetail === null || commandDetail.rename !== undefined ? null : (
        <div className="hz-command-feedback__status" role="status">
          <div>
            <code>{commandDetail.text}</code>
            {commandDetail.reason === undefined
              ? null
              : ` ${conversationCommandReason(commandDetail.reason, t)}`}
            {commandDetail.replacement === undefined
              ? null
              : ` ${t("page.composer.slashTryPath", { path: `/${commandDetail.replacement}` })}`}
          </div>
        </div>
      )}
    </>
  );
}
