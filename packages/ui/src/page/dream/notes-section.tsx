/**
 * The dream page's note queue: the composer, the rows and the whole-queue clear.
 *
 * The section is its own module because the queue grew a second write with its
 * own rule: a clear is one atomic operation, and the page may only paint an empty
 * queue after a read proves it. Keeping that rule beside the rows it draws -- and
 * away from the status and settings sections -- is what keeps the page body a
 * composition rather than a file that owns every rule at once.
 *
 * The composer measures the draft verbatim -- the counter is characters typed,
 * not characters after trimming -- and the add button is refused by the same rule
 * the send path applies. An over-long note is never shortened here; the reader's
 * text stays in the field so they can decide what to cut. The queue cap is drawn
 * as a standing sentence and disables the button, because the engine would refuse
 * the append anyway and a disabled control with a reason beats a failed request.
 *
 * Each row's remove button carries an excerpt in its accessible name so two notes
 * with the same wording are still distinguishable to a screen reader. The excerpt
 * is an accessible name only; the row's own text is never shortened.
 */

import { useId, type ReactElement } from "react";

import { Button, EmptyState, Skeleton } from "../../components/index.js";
import { DREAM_NOTE_MAX_CHARS, DREAM_NOTE_QUEUE_LIMIT } from "./contract.js";
import type { DreamNoteView, DreamReading } from "./contract.js";
import type { DreamTranslate } from "./copy.js";
import { Notice, ReadingError, failureLines, refusalSentence } from "./parts.js";
import { dreamQueueFull, type DreamPageState } from "./state.js";

/** Props of {@link DreamNotesSection}. */
export interface DreamNotesSectionProps {
  readonly reading: DreamReading<readonly DreamNoteView[]>;
  readonly state: DreamPageState;
  readonly copy: DreamTranslate;
  readonly formatInstant: (instant: number | string) => string;
  readonly addable: boolean;
  readonly removable: boolean;
  /** Whether a whole-queue clear has a measured, non-empty queue to act on. */
  readonly clearable: boolean;
  readonly onRefresh: () => void;
  readonly onEditText: (text: string) => void;
  readonly onAdd: () => void;
  readonly onRemove: (noteId: string) => void;
  readonly onClear: () => void;
}

/** A short excerpt for a remove button's accessible name, never for the row's text. */
function excerpt(text: string): string {
  return text.length <= 60 ? text : `${text.slice(0, 60)}…`;
}

/**
 * The notes section.
 *
 * The clear control exists only when the host answered that it can clear and the
 * queue it last read is non-empty; it never appears over an unknown or empty
 * queue, and it is never drawn once the operation is in flight. The empty queue
 * is drawn from the reading, never from the clear's receipt.
 *
 * @param props the reading, draft, wording and the page's verbs
 * @returns the section
 */
export function DreamNotesSection({
  reading,
  state,
  copy,
  formatInstant,
  addable,
  removable,
  clearable,
  onRefresh,
  onEditText,
  onAdd,
  onRemove,
  onClear,
}: DreamNotesSectionProps): ReactElement {
  const headingId = useId();
  const noteId = useId();
  const hintId = useId();
  const counterId = useId();
  const notice = state.noteNotice;
  const full = dreamQueueFull(state);
  const notes = reading.kind === "ready" ? reading.value : null;

  return (
    <section className="hz-dream__section" aria-labelledby={headingId} data-testid="dream-notes">
      <h2 className="hz-dream__heading" id={headingId}>
        {copy("notes.heading")}
      </h2>

      <p className="hz-dream__muted" id={hintId}>
        {copy("notes.hint", { limit: DREAM_NOTE_MAX_CHARS })}
      </p>

      <div className="hz-dream__field">
        <label className="hz-dream__field-label" htmlFor={noteId}>
          {copy("notes.label")}
        </label>
        <textarea
          className="hz-dream__note-input"
          id={noteId}
          value={state.noteText}
          onChange={(event) => onEditText(event.target.value)}
          placeholder={copy("notes.placeholder")}
          aria-describedby={`${hintId} ${counterId}`}
          data-testid="dream-note-input"
        />
        <p className="hz-dream__counter" id={counterId}>
          {copy("notes.counter", { used: state.noteText.length, limit: DREAM_NOTE_MAX_CHARS })}
        </p>
      </div>

      <div className="hz-dream__actions">
        <Button
          variant="primary"
          onClick={onAdd}
          disabled={!addable || state.addingNote || full}
          loading={state.addingNote}
          data-testid="dream-note-add"
        >
          {state.addingNote ? copy("notes.adding") : copy("notes.add")}
        </Button>
        <Button variant="secondary" onClick={onRefresh} loading={reading.kind === "loading"}>
          {copy("notes.refresh")}
        </Button>
        {clearable || state.clearingNotes ? (
          <Button
            variant="danger"
            onClick={onClear}
            disabled={!clearable || state.clearingNotes}
            loading={state.clearingNotes}
            data-testid="dream-notes-clear"
          >
            {state.clearingNotes ? copy("notes.clearing") : copy("notes.clear")}
          </Button>
        ) : null}
      </div>

      {!addable ? <p className="hz-dream__muted">{copy("notes.unavailable")}</p> : null}
      {full ? (
        <p className="hz-dream__muted" data-testid="dream-queue-full">
          {copy("validation.queueFull", { limit: DREAM_NOTE_QUEUE_LIMIT })}
        </p>
      ) : null}

      {notice === null ? null : notice.kind === "added" ? (
        <Notice tone="success" title={copy("notes.added")} testId="dream-notes-notice" />
      ) : notice.kind === "cleared" ? (
        <Notice
          tone="success"
          title={copy("notes.cleared", { count: notice.removed })}
          testId="dream-notes-notice"
        />
      ) : notice.kind === "already-gone" ? (
        <Notice tone="warning" title={copy("notes.alreadyGone")} testId="dream-notes-notice" />
      ) : notice.kind === "refused" ? (
        <Notice
          tone="danger"
          title={refusalSentence(copy, notice.reason)}
          testId="dream-notes-notice"
        />
      ) : (
        <Notice
          tone="danger"
          title={
            notice.action === "add"
              ? copy("notes.addFailed")
              : notice.action === "remove"
                ? copy("notes.removeFailed")
                : copy("notes.clearFailed")
          }
          detail={failureLines(copy, notice.failure)}
          testId="dream-notes-notice"
        />
      )}

      {reading.kind === "loading" ? (
        <Skeleton height={16} count={3} />
      ) : reading.kind === "error" ? (
        <ReadingError failure={reading.failure} copy={copy} onRetry={onRefresh} />
      ) : notes === null ? (
        <p className="hz-dream__muted">{copy("unknown")}</p>
      ) : notes.length === 0 ? (
        <EmptyState title={copy("notes.emptyTitle")} description={copy("notes.emptyBody")} />
      ) : (
        <ul className="hz-dream__notes" data-testid="dream-note-list">
          {notes.map((note) => (
            <li className="hz-dream__note" key={note.id}>
              <div className="hz-dream__note-body">
                <p className="hz-dream__note-text">{note.text}</p>
                <p className="hz-dream__note-meta">
                  {[note.author, formatInstant(note.createdAt), note.lastOutcome]
                    .filter((part): part is string => part !== null)
                    .join(" · ")}
                </p>
              </div>
              <span className="hz-dream__note-remove">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => onRemove(note.id)}
                  disabled={!removable || state.noteBusyId !== null}
                  loading={state.noteBusyId === note.id}
                  aria-label={`${copy("notes.remove")}: ${excerpt(note.text)}`}
                >
                  {state.noteBusyId === note.id ? copy("notes.removing") : copy("notes.remove")}
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
