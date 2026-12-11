/**
 * The schedule page's create form: one typed add line, validated before it is sent.
 *
 * ## Why the form is a line of flags
 *
 * The engine client already owns one grammar for the `/schedule add` flags: the
 * flag table, the required groups, the cron dialect, the interval and `--at`
 * forms, and the IANA timezone check. A structured form here would have to restate
 * all of it -- or, worse, quietly accept values the command surface refuses. So
 * the form asks for the same line the command takes and hands it to the host,
 * which runs that one grammar; the page only draws the result.
 *
 * ## Why a refused line keeps the draft
 *
 * A refusal is not a failure and is not a cleared form. The reader's text stays in
 * the field, the grammar's own sentences are drawn beside it, and nothing was
 * written: the host validates before it sends an add, so a line the grammar
 * refuses never reaches the engine. The same is true of a failed send, which may
 * have left the task created; the draft is kept so the reader can decide.
 *
 * ## Why the example comes from the host
 *
 * A hard-coded sample line inside the page is a second copy of the flag set, and
 * a flag renamed in the grammar would leave it stale. The host passes one complete
 * line, pinned to the grammar by its own test; a host without one shows the
 * field's label and the grammar's refusals instead of an example that may be
 * wrong.
 */

import { useRef, useState, type ReactElement } from "react";

import { Alert, Button, Dialog } from "../../components/index.js";
import { SCHEDULE_FAILURE_KEYS } from "./copy.js";
import type { SchedulePageTranslate } from "./copy.js";
import type {
  SchedulePageActions,
  SchedulePageCreateAnswer,
  SchedulePageCreateIssue,
  SchedulePageFailure,
} from "./types.js";

/** What one submit produced, kept so the dialog can draw it. */
interface SubmitState {
  /** The structured refusals of the last refused line. */
  readonly issues: readonly SchedulePageCreateIssue[];
  /** Why the last submit failed before it could answer. */
  readonly failure: SchedulePageFailure | null;
}

/** Nothing has been refused yet. */
const IDLE: SubmitState = { issues: [], failure: null };

/** Props of {@link ScheduleCreateForm}. */
export interface ScheduleCreateFormProps {
  /** The injected translator. */
  readonly t: SchedulePageTranslate;
  /** The injected create port; it parses with the engine's grammar and then adds. */
  readonly create: NonNullable<SchedulePageActions["create"]>;
  /** The task the engine reported, or no task when the receipt carried none. */
  readonly onCreated: (
    answer: Extract<SchedulePageCreateAnswer, { readonly state: "created" }>,
  ) => void;
  /** Close the form without creating anything. */
  readonly onCancel: () => void;
  /** One complete add line, for the reader to copy; absent means no example. */
  readonly example?: string;
}

/**
 * The sentences one structured refusal is drawn with.
 *
 * A refusal names a flag and, for an incomplete line, the groups still missing.
 * Both are the grammar's own spelling (`--cron|--every|--at`), shown verbatim: a
 * page that prettified a group name would be describing a different flag.
 *
 * @param issue one refusal
 * @param t the injected translator
 * @returns the sentences for that refusal
 */
function issueLines(issue: SchedulePageCreateIssue, t: SchedulePageTranslate): readonly string[] {
  const lines = [issue.message];

  if (issue.flag !== null) {
    lines.push(t("page.schedule.create.flag", { flag: issue.flag }));
  }

  if (issue.missing.length > 0) {
    lines.push(t("page.schedule.create.missing", { flags: issue.missing.join(", ") }));
  }

  return lines;
}

/**
 * Render the create form.
 *
 * @param props form props
 * @returns the form dialog
 */
export function ScheduleCreateForm({
  t,
  create,
  onCreated,
  onCancel,
  example,
}: ScheduleCreateFormProps): ReactElement {
  const [line, setLine] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SubmitState>(IDLE);

  /**
   * The in-flight guard.
   *
   * A ref, not the `busy` state: two presses can be dispatched before React
   * re-renders, and the second one must not become a second task. The state above
   * mirrors this for the disabled attributes.
   */
  const submitting = useRef(false);

  /** Submit the typed line once. */
  const submit = (): void => {
    const text = line.trim();

    if (text === "" || submitting.current) {
      return;
    }

    submitting.current = true;
    setBusy(true);
    setResult(IDLE);

    void (async (): Promise<void> => {
      let answer: SchedulePageCreateAnswer;

      try {
        answer = await create(text);
      } catch {
        answer = {
          state: "failed",
          failure: {
            code: "unavailable",
            message: "the create action threw before it could answer",
            engineText: null,
          },
        };
      }

      submitting.current = false;
      setBusy(false);

      if (answer.state === "invalid") {
        // Keep the draft: the reader can fix the flag the grammar named.
        setResult({ issues: answer.issues, failure: null });
        return;
      }

      if (answer.state === "failed") {
        setResult({ issues: [], failure: answer.failure });
        return;
      }

      onCreated(answer);
    })();
  };

  const refused = result.issues.length > 0;
  const failureText =
    result.failure === null ? null : (result.failure.engineText ?? result.failure.message);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onCancel();
        }
      }}
      title={t("page.schedule.create.title")}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onCancel}>
            {t("page.schedule.action.cancel")}
          </Button>
          <Button variant="primary" loading={busy} disabled={line.trim() === ""} onClick={submit}>
            {t("page.schedule.create.submit")}
          </Button>
        </>
      }
    >
      <div className="hz-schedule__create">
        <p className="hz-schedule__notice">{t("page.schedule.create.body")}</p>
        <p className="hz-schedule__notice">{t("page.schedule.unattended.note")}</p>

        <label className="hz-schedule__createLabel" htmlFor="hz-schedule-create-line">
          {t("page.schedule.create.label")}
        </label>
        <textarea
          id="hz-schedule-create-line"
          className="hz-schedule__createLine"
          value={line}
          rows={4}
          spellCheck={false}
          autoComplete="off"
          aria-invalid={refused}
          aria-describedby="hz-schedule-create-hint"
          onChange={(event) => {
            setLine(event.target.value);
          }}
          onKeyDown={(event) => {
            // A newline belongs to the line only when it is quoted, and the
            // grammar treats it as ordinary text; Enter submits instead so a
            // reader does not have to reach for the mouse.
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              submit();
            }
          }}
        />

        <p className="hz-schedule__notice" id="hz-schedule-create-hint">
          {t("page.schedule.create.hint")}
        </p>

        {example === undefined ? null : (
          <p className="hz-schedule__notice">
            {t("page.schedule.create.example", { line: example })}
          </p>
        )}

        {refused ? (
          <Alert tone="danger" title={t("page.schedule.create.issues")}>
            <ul className="hz-schedule__issues">
              {result.issues.map((issue, index) => (
                <li key={`${issue.code}-${String(index)}`}>
                  {issueLines(issue, t).map((sentence) => (
                    <p className="hz-schedule__notice" key={sentence}>
                      {sentence}
                    </p>
                  ))}
                </li>
              ))}
            </ul>
          </Alert>
        ) : null}

        {result.failure === null ? null : (
          <Alert tone="danger" title={t(SCHEDULE_FAILURE_KEYS[result.failure.code])}>
            {failureText ?? ""}
          </Alert>
        )}
      </div>
    </Dialog>
  );
}
