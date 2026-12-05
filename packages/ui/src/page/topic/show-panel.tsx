/**
 * The topic text preview: one marker's rebuilt span, its size, and whether the
 * preview is the whole text.
 *
 * ## What the preview is
 *
 * The host rebuilds the span from an injected paged transcript reader and hands
 * the page a reading whose preview text is already cut to its byte budget. The
 * page draws that text verbatim in a wrapping block and states three facts around
 * it: how many bytes the preview is against its budget, how large the complete
 * text is, and whether the preview is shorter than it. A reader can then decide
 * whether an export is worth opening without trusting a number the page invented.
 *
 * ## Why the page does not write the file
 *
 * The component never touches a filesystem, a download or a clipboard. When the
 * host offers an export path it receives the complete text and decides what to do
 * with it; when it does not, no export control is drawn at all. A button that
 * looks like an export and then does nothing would be worse than the absence, so
 * the control is present exactly when the action behind it is.
 *
 * ## Why truncation is a notice, not a decoration
 *
 * A preview cut at its budget looks like a complete reading until somebody counts
 * the messages. The truncation notice and the shown/total message line are drawn
 * as text beside the preview -- not as a tooltip and not as a CSS ellipsis -- so
 * the cut survives a screen reader and a copied page.
 */

import { useId, type ReactElement } from "react";

import { Alert, Button, ErrorState, Skeleton, Tag } from "../../components/index.js";
import type { TopicTranslator } from "./copy.js";
import { authorLabelKey } from "./labels.js";
import { ensureTopicPageStyles } from "./page-styles.js";
import type { TopicShowState, TopicShowView } from "./types.js";

/** Props of {@link TopicShowPanel}. */
export interface TopicShowPanelProps {
  /** The preview's state; `idle` draws nothing at all. */
  readonly state: TopicShowState;
  /** Dismiss action, when the host offers one. */
  readonly close?: () => void;
  /** Hand the complete text to the host; absent means no export control. */
  readonly exportText?: (text: string) => void;
  /** The translator. */
  readonly t: TopicTranslator;
}

/**
 * The ready body of the preview.
 *
 * @param reading the ready reading
 * @param t the translator
 * @param exportText the host's export action, when one exists
 * @returns the body
 */
function ReadyBody({
  reading,
  t,
  exportText,
}: {
  readonly reading: TopicShowView;
  readonly t: TopicTranslator;
  readonly exportText?: (text: string) => void;
}): ReactElement {
  return (
    <>
      <div className="hz-topic-row__head">
        <Tag
          text={t("page.topic.show.markerLabel", { number: reading.target.number })}
          tone="accent"
        />
        <span className="hz-topic-row__title">
          {reading.target.title === "" ? t("page.topic.show.untitled") : reading.target.title}
        </span>
      </div>
      <div className="hz-topic-row__meta">
        <span className="hz-topic-row__meta-item">{t(authorLabelKey(reading.target.author))}</span>
        <span className="hz-topic-row__meta-item">{reading.target.createdAt}</span>
      </div>
      {reading.target.evicted ? (
        <p className="hz-topic-section__note">{t("page.topic.show.evicted")}</p>
      ) : null}
      <pre className="hz-topic-show__preview" data-testid="topic-show-preview">
        {reading.text}
      </pre>
      <p className="hz-topic-show__bytes" data-testid="topic-show-bytes">
        {t("page.topic.show.bytes", { bytes: reading.bytes, budget: reading.budgetBytes })}
      </p>
      <p className="hz-topic-show__bytes" data-testid="topic-show-complete-bytes">
        {t("page.topic.show.completeBytes", { bytes: reading.completeBytes })}
      </p>
      <p className="hz-topic-show__bytes">
        {t("page.topic.show.messagesShown", {
          shown: reading.shownMessageCount,
          total: reading.messageCount,
        })}
      </p>
      {reading.truncated ? (
        <Alert
          tone="warning"
          title={t("page.topic.show.truncated")}
          data-testid="topic-show-truncated"
        />
      ) : null}
      {exportText === undefined ? null : (
        <div className="hz-topic-row__actions">
          <Button
            variant="secondary"
            iconLeft="download"
            onClick={() => exportText(reading.completeText)}
            data-testid="topic-show-export"
          >
            {t("page.topic.show.export")}
          </Button>
          <p className="hz-topic-section__note">{t("page.topic.show.exportNote")}</p>
        </div>
      )}
    </>
  );
}

/**
 * Render the preview panel.
 *
 * @param props the state, the optional actions and the translator
 * @returns the panel, or `null` when nothing has been asked for
 */
export function TopicShowPanel({
  state,
  close,
  exportText,
  t,
}: TopicShowPanelProps): ReactElement | null {
  ensureTopicPageStyles();

  if (state.kind === "idle") {
    return null;
  }

  const headingId = useId();

  return (
    <section className="hz-topic-show" data-testid="topic-show" aria-labelledby={headingId}>
      <div className="hz-topic-row__head">
        <h2 id={headingId} className="hz-topic-section__title">
          {t("page.topic.show.title")}
        </h2>
        {close === undefined ? null : (
          <Button variant="secondary" size="sm" onClick={close} data-testid="topic-show-close">
            {t("page.topic.show.close")}
          </Button>
        )}
      </div>
      {state.kind === "loading" ? (
        <div className="hz-topic-section" data-testid="topic-show-loading">
          <p role="status" className="hz-topic-section__note">
            {t("page.topic.show.loading")}
          </p>
          <Skeleton count={2} />
        </div>
      ) : null}
      {state.kind === "ready" ? (
        <ReadyBody
          reading={state.reading}
          t={t}
          {...(exportText === undefined ? {} : { exportText })}
        />
      ) : null}
      {state.kind === "failure" ? (
        <ErrorState
          data-testid="topic-show-error"
          title={
            state.failure.kind === "refused"
              ? t("page.topic.show.refusedTitle")
              : t("page.topic.show.errorTitle")
          }
          detail={state.failure.message}
        />
      ) : null}
    </section>
  );
}
