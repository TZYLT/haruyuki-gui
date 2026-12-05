/**
 * The marker form: one title, one validated submission, and the outcome the host
 * reported afterwards.
 *
 * ## Why the check is here and not only on the host
 *
 * The title the engine accepts is bounded -- whitespace is collapsed and the
 * result may not exceed the marker limit. A host round trip to discover that would
 * replace the reader's sentence with a refused request, so the form checks the
 * title first and leaves everything the reader typed exactly where it is. The
 * check is not the authority: {@link TopicMarkControls.submit} only ever receives
 * a title that would be written, and the host still validates what it sends.
 *
 * ## Why a successful write clears the field but a refusal does not
 *
 * A write that the engine accepted ends that turn of the form, so the next marker
 * starts from an empty field. A refusal leaves the title in place because the
 * sentence that explains it is usually the only copy of what the reader meant, and
 * clearing it would make the reader retype the thing they are trying to fix.
 *
 * ## Why the outcome is drawn from the host's state
 *
 * The form does not remember a submission as an outcome. "The engine wrote it" is
 * the host's report of a receipt, and the form draws whatever state it is handed;
 * the same panel therefore cannot claim a write that the host never confirmed.
 */

import { useEffect, useId, useState, type FormEvent, type ReactElement } from "react";

import { Alert, Button, Input } from "../../components/index.js";
import type { TopicTranslator } from "./copy.js";
import { ensureTopicPageStyles } from "./page-styles.js";
import type { TopicMarkRequestView, TopicMarkState } from "./types.js";
import { TOPIC_MARK_TITLE_MAX } from "./types.js";
import { checkTopicMarkTitle, collapseTopicTitle, type TopicTitleProblem } from "./validate.js";

/** Props of {@link TopicMarkForm}. */
export interface TopicMarkFormProps {
  /** What the host reports about the write; the form draws it, never infers it. */
  readonly state: TopicMarkState;
  /** Send one checked title. */
  readonly submit: (request: TopicMarkRequestView) => void;
  /** The translator. */
  readonly t: TopicTranslator;
}

/** A refused title, with what the sentence needs to know. */
interface FieldProblem {
  readonly problem: TopicTitleProblem;
  readonly length: number;
}

/** The outcome the host reported, when there is one. */
function Outcome({
  state,
  t,
}: {
  readonly state: TopicMarkState;
  readonly t: TopicTranslator;
}): ReactElement | null {
  if (state.kind === "saving") {
    return (
      <p role="status" className="hz-topic-section__note">
        {t("page.topic.mark.saving")}
      </p>
    );
  }

  if (state.kind === "written") {
    return (
      <Alert tone="success" title={t("page.topic.mark.written")} data-testid="topic-mark-written">
        {state.turnsSincePrevious === null
          ? t("page.topic.mark.writtenFirst", { id: state.markerId })
          : t("page.topic.mark.writtenDetail", { id: state.markerId })}
      </Alert>
    );
  }

  if (state.kind === "refused") {
    return (
      <Alert
        tone="danger"
        title={t("page.topic.mark.refusedTitle")}
        data-testid="topic-mark-refused"
      >
        {state.message}
      </Alert>
    );
  }

  if (state.kind === "failed") {
    return (
      <Alert tone="danger" title={t("page.topic.mark.failedTitle")} data-testid="topic-mark-failed">
        {state.message}
      </Alert>
    );
  }

  return null;
}

/**
 * Render the marker form.
 *
 * @param props the host's write state, its submit action and the translator
 * @returns the form section
 */
export function TopicMarkForm({ state, submit, t }: TopicMarkFormProps): ReactElement {
  ensureTopicPageStyles();

  const headingId = useId();
  const fieldId = useId();
  const countId = useId();
  const errorId = useId();
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState<FieldProblem | null>(null);

  // A confirmed write ends this turn of the form. Clearing here rather than in
  // the submit handler means the field empties when the receipt arrives, not when
  // the request leaves.
  useEffect(() => {
    if (state.kind === "written") {
      setDraft("");
      setProblem(null);
    }
  }, [state.kind]);

  const length = collapseTopicTitle(draft).length;
  const saving = state.kind === "saving";

  /**
   * Check the title and hand it to the host, or show why it was refused.
   *
   * @param event the form submission
   */
  function onSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();

    const checked = checkTopicMarkTitle(draft);

    if (!checked.ok) {
      setProblem({ problem: checked.problem, length: checked.length });
      return;
    }

    setProblem(null);
    submit({ title: checked.title });
  }

  return (
    <section className="hz-topic-mark" data-testid="topic-mark-form" aria-labelledby={headingId}>
      <h2 id={headingId} className="hz-topic-section__title">
        {t("page.topic.mark.title")}
      </h2>
      <p className="hz-topic-section__note">{t("page.topic.mark.description")}</p>
      <form className="hz-topic-mark" onSubmit={onSubmit} noValidate>
        <div className="hz-topic-mark__field">
          <label className="hz-topic-mark__label" htmlFor={fieldId}>
            {t("page.topic.mark.titleLabel")}
          </label>
          <Input
            id={fieldId}
            value={draft}
            onChange={(value) => {
              setDraft(value);
              setProblem(null);
            }}
            invalid={problem !== null}
            disabled={saving}
            autoComplete="off"
            aria-describedby={problem === null ? countId : errorId}
            data-testid="topic-mark-title"
          />
          {problem === null ? (
            <span id={countId} className="hz-topic-mark__count">
              {t("page.topic.mark.charCount", { count: length, max: TOPIC_MARK_TITLE_MAX })}
            </span>
          ) : (
            <p
              id={errorId}
              className="hz-topic-mark__error"
              role="alert"
              data-testid="topic-mark-error"
            >
              {problem.problem === "empty"
                ? t("page.topic.mark.titleEmpty")
                : t("page.topic.mark.titleTooLong", {
                    count: problem.length,
                    max: TOPIC_MARK_TITLE_MAX,
                  })}
            </p>
          )}
        </div>
        <div className="hz-topic-mark__actions">
          <Button type="submit" loading={saving} disabled={saving} data-testid="topic-mark-submit">
            {t("page.topic.mark.submit")}
          </Button>
        </div>
      </form>
      <Outcome state={state} t={t} />
    </section>
  );
}
