/**
 * A system-side notice.
 *
 * Compaction, reconnect and context-overflow lines arrive here alongside
 * background-task notifications: they are facts about the conversation, not
 * words spoken in it, so they are drawn as dense metadata instead of as a turn.
 * The category is carried on the element as a data attribute so the stylesheet
 * can give the two kinds different placement without the renderer inventing a
 * second component.
 *
 * The label is the one piece of wording this renderer owns. A task
 * notification's own summary is used when the engine supplied one; everything
 * else is displayed exactly as the block carries it.
 */

import type { NoticeBlock } from "@haruyuki/protocol";
import type { ReactElement } from "react";

import { useT } from "../../i18n/index.js";

import { ensureMessageStyles } from "./styles.js";

/** Props of {@link NoticeBlockView}. */
export interface NoticeBlockViewProps {
  /** The notice to draw. */
  readonly block: NoticeBlock;
}

/**
 * Render one notice line.
 *
 * @param props block props
 * @returns the notice element
 */
export function NoticeBlockView({ block }: NoticeBlockViewProps): ReactElement {
  ensureMessageStyles();

  const t = useT();
  // Anything that is not the one notification category is treated as a system
  // note. A new category is still shown, with the neutral treatment, rather than
  // falling through to nothing.
  const category = block.category === "task-notification" ? "task-notification" : "system";
  const title = typeof block.title === "string" && block.title.length > 0 ? block.title : null;
  const label =
    category === "task-notification"
      ? (title ?? t("component.message.noticeTask"))
      : t("component.message.noticeSystem");
  const text = typeof block.text === "string" ? block.text : "";

  return (
    <div className="hz-message-notice" data-category={category} data-testid="message-block-notice">
      <span className="hz-message-notice__label">{label}</span>
      {text.length > 0 ? <span className="hz-message-notice__text">{text}</span> : null}
    </div>
  );
}
