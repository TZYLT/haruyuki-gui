/**
 * The queued turns of one conversation: the disclosure, the rows, and the remove
 * control each row carries.
 *
 * The conversation footer already says how many turns are waiting. This section
 * is what that number grew into: a list a reader can open, one row per waiting
 * turn, and a control per row that sends `queue.remove`. It is drawn here rather
 * than in the conversation page so the concurrent-work page can show the same
 * queue without a second implementation, and so the page that mounts it owns only
 * where it sits.
 *
 * Four rules shape the component:
 *
 * - **The reading is the list.** `turns` is what the host read; the section never
 *   subtracts a row optimistically. After a removal it asks the host to read the
 *   queue again, because the receipt says what one command answered and only the
 *   next reading says what is still waiting.
 * - **A removal has a receipt.** The engine may report that the entry was
 *   dequeued, cancelled, or already gone, and each gets its own sentence. A
 *   receipt with no disposition says only that the entry left -- claiming which
 *   way it left would be an invention.
 * - **No verb, no control.** A host that cannot send the command gets no remove
 *   buttons, only a sentence saying so. A disabled button would still be an
 *   affordance for behaviour nobody implemented. The same rule covers a row the
 *   engine named no removable id for: it is drawn, because the turn is really
 *   waiting, but its control is a sentence rather than a command that could only
 *   come back as "already gone".
 * - **One removal at a time.** While a command is in flight every remove button
 *   is refused, so two clicks cannot race two commands against one queue.
 *
 * The toggle is a real button with `aria-expanded`, and the list it reveals is a
 * list of text plus one control per row. Nothing in a row is clickable: a queue
 * entry has no page to open.
 */

import { useId, useState, type ReactElement } from "react";

import { Alert, Button, EmptyState, ErrorState, Tag } from "../../components/index.js";
import type { AlertTone } from "../../components/index.js";
import type { ConcurrencyTranslator } from "./copy.js";
import type { QueueReading, QueueRemovalOutcome } from "./contract.js";
import { ensureConcurrencyStyles } from "./styles.js";

/** What one removal left on screen. */
interface QueueNotice {
  readonly tone: AlertTone;
  readonly title: string;
  readonly detail: string | null;
}

/** Props of {@link QueueSection}. */
export interface QueueSectionProps {
  /** The queue as the host last read it. */
  readonly reading: QueueReading;
  /** The sentences this section draws. */
  readonly copy: ConcurrencyTranslator;
  /** Re-read the queue; used after a removal and by the error state's retry. */
  readonly onRefresh?: () => void;
  /**
   * Remove one turn by its engine id.
   *
   * Supplying it is what draws the per-row remove controls; without it the
   * section says the host cannot remove queued turns.
   */
  readonly onRemove?: (itemId: string) => Promise<QueueRemovalOutcome>;
  /** Whether the list starts open. The concurrent-work page opens it; a footer does not. */
  readonly initiallyOpen?: boolean;
}

/** A one-line excerpt for a remove button's accessible name, never for the row's text. */
function excerpt(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();

  return flat.length <= 60 ? flat : `${flat.slice(0, 60)}…`;
}

/**
 * Turn one removal outcome into the sentence a reader sees.
 *
 * @param outcome what the host's verb answered
 * @param copy the section's translator
 * @returns the notice to draw
 */
function noticeOf(outcome: QueueRemovalOutcome, copy: ConcurrencyTranslator): QueueNotice {
  switch (outcome.kind) {
    case "removed":
      return {
        tone: "success",
        title:
          outcome.disposition === "dequeued"
            ? copy("page.concurrency.queue.removedDequeued")
            : outcome.disposition === "cancelled"
              ? copy("page.concurrency.queue.removedCancelled")
              : copy("page.concurrency.queue.removedPlain"),
        detail: null,
      };
    case "already-gone":
      return { tone: "warning", title: copy("page.concurrency.queue.alreadyGone"), detail: null };
    case "failed":
      return {
        tone: "danger",
        title: copy("page.concurrency.queue.removeFailed"),
        detail: outcome.failure.engineText,
      };
  }
}

/**
 * Render the queued turns of one conversation.
 *
 * @param props the reading, the wording and the removal verb
 * @returns the section
 */
export function QueueSection({
  reading,
  copy,
  onRefresh,
  onRemove,
  initiallyOpen = false,
}: QueueSectionProps): ReactElement {
  ensureConcurrencyStyles();

  const headingId = useId();
  const listId = useId();
  // The receipt lives above the state branches on purpose: a removal that empties
  // the queue changes the reading to the empty arm, and a receipt drawn inside
  // that arm would vanish in the same paint that proved the removal worked.
  const [notice, setNotice] = useState<QueueNotice | null>(null);

  return (
    <section className="hz-concurrency__section" aria-labelledby={headingId} data-testid="queue">
      <h2 className="hz-concurrency__heading" id={headingId}>
        {copy("page.concurrency.queue.heading")}
      </h2>
      {notice === null ? null : (
        <Alert tone={notice.tone} title={notice.title} data-testid="queue-notice">
          {notice.detail === null ? undefined : (
            <span className="hz-concurrency__engine-text">{notice.detail}</span>
          )}
        </Alert>
      )}
      <QueueBody
        reading={reading}
        copy={copy}
        listId={listId}
        initiallyOpen={initiallyOpen}
        onNotice={setNotice}
        {...(onRefresh === undefined ? {} : { onRefresh })}
        {...(onRemove === undefined ? {} : { onRemove })}
      />
    </section>
  );
}

/** Props of the body; split out so the section keeps the heading and the receipt above every state. */
interface QueueBodyProps {
  readonly reading: QueueReading;
  readonly copy: ConcurrencyTranslator;
  readonly listId: string;
  readonly initiallyOpen: boolean;
  readonly onRefresh?: () => void;
  readonly onRemove?: (itemId: string) => Promise<QueueRemovalOutcome>;
  readonly onNotice: (notice: QueueNotice | null) => void;
}

/**
 * Draw one queue state: loading, a failed read, an empty queue, or the disclosure.
 *
 * @param props the reading and the verbs
 * @returns the state's content
 */
function QueueBody({
  reading,
  copy,
  listId,
  initiallyOpen,
  onRefresh,
  onRemove,
  onNotice,
}: QueueBodyProps): ReactElement {
  const [open, setOpen] = useState(initiallyOpen);
  const [removingId, setRemovingId] = useState<string | null>(null);

  if (reading.kind === "loading") {
    return (
      <p className="hz-concurrency__muted" role="status" data-testid="queue-loading">
        {copy("page.concurrency.queue.loading")}
      </p>
    );
  }

  if (reading.kind === "error") {
    const detail = reading.failure.engineText ?? reading.failure.message;

    return (
      <ErrorState
        title={copy("page.concurrency.queue.errorTitle")}
        detail={detail}
        data-testid="queue-error"
        {...(onRefresh === undefined ? {} : { onRetry: onRefresh })}
      />
    );
  }

  if (reading.turns.length === 0) {
    return (
      <EmptyState
        title={copy("page.concurrency.queue.emptyTitle")}
        description={copy("page.concurrency.queue.emptyBody")}
        data-testid="queue-empty"
      />
    );
  }

  /**
   * Remove one turn, then read the queue again.
   *
   * The notice is set before the re-read is asked for: the receipt is what the
   * reader just caused, and the reading that follows may take a frame to arrive.
   * A verb that rejects -- or throws before it returns a promise -- settles the
   * same way, so a broken bridge leaves the control usable instead of stuck in
   * flight.
   */
  const failureOf = (error: unknown): QueueRemovalOutcome => ({
    kind: "failed",
    failure: {
      kind: "transport",
      message: copy("page.concurrency.queue.removeFailed"),
      engineText: error instanceof Error ? error.message : null,
    },
  });

  const remove = (itemId: string): void => {
    if (onRemove === undefined || removingId !== null) {
      return;
    }

    setRemovingId(itemId);
    onNotice(null);

    const settle = (outcome: QueueRemovalOutcome): void => {
      setRemovingId(null);
      onNotice(noticeOf(outcome, copy));
      onRefresh?.();
    };

    try {
      onRemove(itemId).then(settle, (error: unknown) => settle(failureOf(error)));
    } catch (error) {
      settle(failureOf(error));
    }
  };

  return (
    <div className="hz-concurrency__queue">
      <Button
        variant="secondary"
        size="sm"
        aria-expanded={open}
        {...(open ? { "aria-controls": listId } : {})}
        data-testid="queue-toggle"
        onClick={() => setOpen(!open)}
      >
        {open
          ? copy("page.concurrency.queue.hide")
          : copy("page.concurrency.queue.show", { count: reading.turns.length })}
      </Button>

      {open ? (
        <>
          <ul
            className="hz-concurrency__rows"
            id={listId}
            aria-label={copy("page.concurrency.queue.heading")}
          >
            {reading.turns.map((turn, index) => {
              const itemId = turn.itemId;
              const removing = itemId !== null && removingId === itemId;

              return (
                <li
                  className="hz-concurrency__row"
                  key={`${itemId ?? "no-id"}:${String(index)}`}
                  data-testid="queue-row"
                  data-item-id={itemId ?? undefined}
                >
                  <div className="hz-concurrency__row-main">
                    <span className="hz-concurrency__row-text">{turn.text}</span>
                    {turn.paused ? (
                      <Tag text={copy("page.concurrency.queue.paused")} tone="accent" />
                    ) : null}
                  </div>
                  {onRemove === undefined ? null : itemId === null ? (
                    <p className="hz-concurrency__muted">
                      {copy("page.concurrency.queue.noRemovableId")}
                    </p>
                  ) : (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={removingId !== null}
                      loading={removing}
                      aria-label={copy("page.concurrency.queue.removeName", {
                        excerpt: excerpt(turn.text),
                      })}
                      data-testid="queue-remove"
                      onClick={() => remove(itemId)}
                    >
                      {removing
                        ? copy("page.concurrency.queue.removing")
                        : copy("page.concurrency.queue.remove")}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
          {onRemove === undefined ? (
            <p className="hz-concurrency__muted">{copy("page.concurrency.queue.unavailable")}</p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
