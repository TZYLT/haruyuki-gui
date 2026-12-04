/**
 * The compaction panel: one footer strip that walks the reader through a cut.
 *
 * What it draws
 *   Five states, one at a time: preparing, preview, committing, receipt, failed.
 *   The `idle` arm of the core phase is the absence of the panel, so it renders
 *   nothing. The panel is a footer strip, not a dialog: it never covers the
 *   conversation, never portals, and never has an open/closed state of its own.
 *   It is in normal flow, so when it appears the messages above it get shorter
 *   rather than being painted over -- which is what keeps the page's scroll
 *   anchor where the reader left it.
 *
 * What a preview draws
 *   Both regions: the engine's overview as plain text, folded to a few lines
 *   until the reader asks for more, and the cut-point table built from the
 *   phase's own rows. Both appear in `preview` and again in
 *   `committing`, where the table is read-only because the pick is already made.
 *   Neither region has chrome of its own, so an empty one is never mistaken for a
 *   loading state; a stated-empty overview draws nothing at all. Everything else
 *   here -- states, buttons, failure sentences, the downgrade warning -- does not
 *   depend on either region.
 *
 * Why the overview fold counts source lines
 *   The engine's overview is Markdown-shaped plain text, drawn as text and never
 *   cut inside a line: a summary of six lines or fewer is shown whole, and a
 *   longer one is clamped to six rendered lines with a control that reveals the
 *   rest. The fold therefore hides nothing that cannot be shown, which a
 *   character-count truncation could not promise.
 *
 * Where it goes in the footer
 *   The footer stacks bottom-up as composer, then approval bars, then this panel.
 *   The page mounts it as the first child of that column; the panel carries the
 *   slot marker `data-footer-slot="compaction"` so a test and a reviewer can name
 *   the strip without reading styles. The stylesheet gives it no `position` and
 *   no `z-index` on purpose: the order is the column's, not a number this
 *   component could get wrong on its own.
 *
 * Why the failure arm is more than one colour
 *   `nothing-to-compact` and `cancelled` are normal outcomes, and an expired
 *   preview is a thing to redo rather than a fault. Those three keep the neutral
 *   edge. A busy engine gets the warning edge and a genuine refusal or an
 *   unreadable reply gets the danger edge. The engine's own sentence is quoted
 *   verbatim for the two fault tones and is not shown for normal outcomes, where
 *   the panel's own sentence is the required copy.
 *
 * Why selection is stored here
 *   The reader's pick answers a different question from the engine's suggestion,
 *   so it is kept locally and confirm sends it; the suggestion is only the
 *   default selection when the reader has made no pick. A pick belongs to the
 *   preview it was made against: a `prepareId` names one engine-side preview, so a
 *   new one is a new question and the pick is cleared rather than carried into a
 *   table that may not contain that row.
 *
 *   A caller may name a row before the reader has seen the table. That name is
 *   also only a default: it is drawn as selected, and it is sent only by the
 *   confirm the reader presses. A row this preview does not draw is ignored here
 *   as well, so a stale name can never pre-select a cut the table cannot show.
 *
 * Keyboard
 *   Every action is a native button, so Tab reaches it and Enter or Space runs
 *   it. Escape leaves the panel through the same callback as the visible way out,
 *   except while a commit is in flight or the shell has locked this instance, when
 *   the controls are disabled and there is nothing to leave.
 */

import type {
  CompactionFailureKind,
  CompactionPhase,
  CompactionPreviewView,
} from "@haruyuki/core/compaction";
import {
  useCallback,
  useEffect,
  useId,
  useState,
  type KeyboardEvent,
  type ReactElement,
} from "react";

import { Button } from "../../components/index.js";
import { CompactionPreviewTable } from "./preview-table.js";
import { useT, type Translator } from "../../i18n/index.js";

import { ensureCompactionPanelStyles } from "./styles.js";

/**
 * What the panel needs from its host.
 *
 * Deliberately props only: the store, the conversation id and the command path
 * all live above this component, and a panel that reached for any of them would
 * be a second place those facts could age differently.
 */
export interface CompactionPanelProps {
  /** The phase the store holds. `idle` draws nothing. */
  readonly phase: CompactionPhase;
  /** Commit the cut at `blockIndex` (1-based, the row's own index). */
  readonly onConfirm: (blockIndex: number) => void;
  /** Leave the panel. The host decides whether a cancel command is needed. */
  readonly onCancel: () => void;
  /** Prepare the preview again after a transient refusal. */
  readonly onRetry: () => void;
  /** Prepare a fresh preview after the handle expired. */
  readonly onReprepare: () => void;
  /**
   * The 1-based row a caller named as the cut point to keep, or `null`.
   *
   * It names a row of this preview's table. Only a default selection: the reader
   * still confirms, and confirm sends the row. A row this preview does not draw
   * is ignored, so the table never offers a cut it cannot send.
   */
  readonly preselectIndex?: number | null;
  /**
   * The shell says this instance must not act -- it is not the focused one.
   *
   * Two panels can draw the same conversation at once, and the engine-side
   * handle they address is single use, so the instance the reader is not looking
   * at must not be able to spend it. A locked panel draws exactly what an
   * unlocked one draws, so the preview stays readable, but its confirm, cancel,
   * retry, reprepare and row-picking controls do nothing and Escape leaves
   * nothing. Close still dismisses the instance, because a receipt or a failure
   * has nothing pending to cancel.
   */
  readonly locked?: boolean;
}

/** Failure tones: normal outcome, transient refusal, or a fault. */
type FailureTone = "neutral" | "warning" | "danger";

/** What the one primary action after a failure should be. */
type FailureAction = "retry" | "reprepare" | "dismiss";

/**
 * The tone one failure kind is drawn in.
 *
 * @param kind the classified failure
 * @returns the tone
 */
function failureTone(kind: CompactionFailureKind): FailureTone {
  switch (kind) {
    case "nothing-to-compact":
    case "cancelled":
    case "no-row-chosen":
    case "prepare-expired":
      return "neutral";
    case "busy":
      return "warning";
    case "block-index-out-of-range":
    case "backend-unsupported":
    case "unknown":
      return "danger";
  }
}

/**
 * The primary action one failure kind offers.
 *
 * A normal outcome has nothing to retry, so its only control is the way out. An
 * expired preview and an attempt with no row to name both need a fresh preview,
 * so they offer to prepare one; the other refusals are retried as they are.
 *
 * @param kind the classified failure
 * @returns the action
 */
function failureAction(kind: CompactionFailureKind): FailureAction {
  switch (kind) {
    case "nothing-to-compact":
    case "cancelled":
      return "dismiss";
    case "prepare-expired":
    case "no-row-chosen":
      return "reprepare";
    case "block-index-out-of-range":
    case "backend-unsupported":
    case "busy":
    case "unknown":
      return "retry";
  }
}

/**
 * The panel's own sentence for one failure kind.
 *
 * @param kind the classified failure
 * @param t the active translator
 * @returns the sentence
 */
function failureText(kind: CompactionFailureKind, t: Translator): string {
  switch (kind) {
    case "nothing-to-compact":
      return t("page.compaction.failure.nothingToCompact");
    case "cancelled":
      return t("page.compaction.failure.cancelled");
    case "no-row-chosen":
      return t("page.compaction.failure.noRowChosen");
    case "prepare-expired":
      return t("page.compaction.failure.prepareExpired");
    case "block-index-out-of-range":
      return t("page.compaction.failure.blockIndexOutOfRange");
    case "backend-unsupported":
      return t("page.compaction.failure.backendUnsupported");
    case "busy":
      return t("page.compaction.failure.busy");
    case "unknown":
      return t("page.compaction.failure.unknown");
  }
}

/**
 * The warning sentence for a degraded summary.
 *
 * The three kinds are three sentences: "the model refused" and "the structured
 * output was unavailable" are different problems, and merging them into one
 * "summary failed" would hide which one the reader got.
 *
 * @param kind the degraded kind
 * @param t the active translator
 * @returns the sentence
 */
function downgradeText(
  kind: NonNullable<CompactionPreviewView["degraded"]>,
  t: Translator,
): string {
  switch (kind) {
    case "refusal":
      return t("page.compaction.degraded.refusal");
    case "format":
      return t("page.compaction.degraded.format");
    case "unknown":
      return t("page.compaction.degraded.unknown");
  }
}

/**
 * How many lines a folded overview shows.
 *
 * Exported so the stylesheet's clamp and the toggle's threshold are recognisably
 * one number: a test pins the two together, because a fold that hides lines
 * without offering a way to reveal them is the defect this constant guards.
 */
export const OVERVIEW_FOLD_LINES = 6;

/** Props of {@link PreviewOverview}. */
interface PreviewOverviewProps {
  /** The engine's own text, unrewritten; newlines are significant. */
  readonly text: string;
}

/**
 * Draw the engine's overview, folded until the reader asks for the rest.
 *
 * The overview is plain text in a Markdown-like shape, not markup, and no
 * Markdown renderer is brought in for a summary the panel only has to show: the
 * text is quoted exactly as the engine wrote it, with its own line breaks. The
 * fold is a line clamp rather than a character cut, so no glyph is ever half
 * drawn: the clamp stops between rendered lines, and the stylesheet breaks an
 * unbreakable token only at a character boundary, so that it wraps instead of
 * being clipped at the edge.
 *
 * Expanded, the body is the panel's only scrolling box: the panel is capped
 * against the viewport, the rows below the overview keep their height, and the
 * body takes what is left and scrolls its own text inside it. So the overview can
 * run to any length without moving the table or the actions out of reach. The
 * toggle is a sibling of that box, never a part of it, because a control inside a
 * scroller is reachable only while it happens to be scrolled into view -- and the
 * reader who needs the toggle is the one who cannot see it.
 *
 * A stated-empty overview draws nothing. That is the engine saying there is
 * nothing to summarise yet, and an empty frame would be a claim it did not make.
 *
 * @param props the engine's text
 * @returns the region, or `null` when the overview is empty
 */
function PreviewOverview({ text }: PreviewOverviewProps): ReactElement | null {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const headingId = useId();
  const textId = useId();

  // Counted on complete source lines, with trailing newlines ignored: the unit
  // the fold reasons about is a line the engine wrote, never a character.
  const overflowing = text.trimEnd().split(/\r?\n/).length > OVERVIEW_FOLD_LINES;

  if (text.trim() === "") return null;

  const folded = overflowing && !expanded;

  return (
    <section
      className="hz-compaction-panel__overview"
      aria-labelledby={headingId}
      data-testid="compaction-overview"
    >
      <p className="hz-compaction-panel__overview-heading" id={headingId}>
        {t("page.compaction.overview.heading")}
      </p>
      <p
        className={
          folded
            ? "hz-compaction-panel__overview-text hz-compaction-panel__overview-text--folded"
            : expanded
              ? "hz-compaction-panel__overview-text hz-compaction-panel__overview-text--expanded"
              : "hz-compaction-panel__overview-text"
        }
        id={textId}
        data-testid="compaction-overview-text"
        data-folded={folded ? "true" : undefined}
      >
        {text}
      </p>
      {overflowing ? (
        <button
          type="button"
          className="hz-compaction-panel__overview-toggle"
          data-testid="compaction-overview-toggle"
          aria-expanded={expanded}
          aria-controls={textId}
          onClick={() => {
            setExpanded((value) => !value);
          }}
        >
          {expanded ? t("page.compaction.overview.collapse") : t("page.compaction.overview.expand")}
        </button>
      ) : null}
    </section>
  );
}

/**
 * Draw the compaction panel.
 *
 * @param props panel props
 * @returns the footer strip, or `null` when there is no compaction to show
 */
export function CompactionPanel({
  phase,
  onConfirm,
  onCancel,
  onRetry,
  onReprepare,
  preselectIndex = null,
  locked = false,
}: CompactionPanelProps): ReactElement | null {
  ensureCompactionPanelStyles();

  const t = useT();

  // The reader's own pick, or nothing until they make one. Not initialised from
  // the suggestion: the two answer different questions, and a pre-filled pick
  // could be confirmed without the reader having looked at the table.
  const [pickedRow, setPickedRow] = useState<number | null>(null);

  const preview = phase.kind === "preview" || phase.kind === "committing" ? phase.preview : null;
  const prepareId = preview?.prepareId ?? null;

  // A `prepareId` names one engine-side preview, and a new one is a new question.
  // A pick made against the previous table must not answer it: without this, a
  // pick of row 3 outlived a cancel and was offered again against a preview whose
  // rows were 1 and 2, so confirm sent a cut point that table never had.
  useEffect(() => {
    setPickedRow(null);
  }, [prepareId]);

  // What the table draws as selected: the reader's own pick wins, then the row a
  // command named, then the engine's suggestion. The named row is checked against
  // this preview's rows for the same reason the pick is: a number that answers a
  // table this one is not must not be drawn as its selection.
  const namedIndex =
    preselectIndex !== null &&
    preview !== null &&
    preview.blocks.some((row) => row.index === preselectIndex)
      ? preselectIndex
      : null;
  const selectedIndex = pickedRow ?? namedIndex ?? preview?.suggestionIndex ?? null;

  // What confirm may send: only a row this table actually has. The check is
  // repeated against the current rows rather than trusted from the pick, so a
  // stale number can never leave as a cut point even for a render.
  const confirmIndex =
    selectedIndex !== null &&
    preview !== null &&
    preview.blocks.some((row) => row.index === selectedIndex)
      ? selectedIndex
      : null;

  const selectRow = useCallback((blockIndex: number): void => {
    setPickedRow(blockIndex);
  }, []);

  // A table the reader may read but not pick from: the pick is already made, or
  // this instance is the one the shell has locked. A no-op keeps the rows and the
  // selection drawn while leaving neither the pointer nor the keyboard a way to
  // change them.
  const selectNothing = useCallback((): void => {}, []);

  if (phase.kind === "idle") return null;

  const tone: FailureTone = phase.kind === "failed" ? failureTone(phase.failure.kind) : "neutral";

  /**
   * Leave through the same path as the visible way out.
   *
   * Escape is ignored while the commit is in flight or while the shell has locked
   * this instance: the controls are disabled in those states, and a keyboard-only
   * reader must not be able to do what a pointer cannot.
   *
   * @param event the key event
   */
  function handleKeyDown(event: KeyboardEvent<HTMLElement>): void {
    if (event.key !== "Escape" || phase.kind === "committing" || locked) return;

    event.preventDefault();
    onCancel();
  }

  let body: ReactElement;

  switch (phase.kind) {
    case "preparing":
    case "committing": {
      const waiting =
        phase.kind === "preparing"
          ? t("page.compaction.preparing")
          : t("page.compaction.committing");

      body = (
        <>
          {phase.kind === "committing" && phase.preview.degraded !== null ? (
            <p
              className="hz-compaction-panel__downgrade"
              role="status"
              data-testid="compaction-downgrade"
              data-degraded={phase.preview.degraded}
            >
              {downgradeText(phase.preview.degraded, t)}
            </p>
          ) : null}
          {/* The preview is still the phase's own, so the overview the reader was
              reading stays above the rows while the answer travels. */}
          {phase.kind === "committing" ? (
            <PreviewOverview key={phase.preview.prepareId} text={phase.preview.overview} />
          ) : null}
          {/* The phase keeps the preview after the commit is sent, so the table
              the reader confirmed stays on screen while the answer travels. It is
              read-only here: the pick is already made and the handle is spent, so
              a second pick could not be sent anywhere. */}
          {phase.kind === "committing" ? (
            <div data-testid="compaction-table-slot">
              <CompactionPreviewTable
                blocks={phase.preview.blocks}
                selectedIndex={selectedIndex}
                suggestionIndex={phase.preview.suggestionIndex}
                onSelect={selectNothing}
              />
            </div>
          ) : null}
          <p className="hz-compaction-panel__status" role="status" data-testid="compaction-status">
            {waiting}
          </p>
        </>
      );
      break;
    }

    case "preview":
      body = (
        <>
          {phase.preview.degraded === null ? null : (
            <p
              className="hz-compaction-panel__downgrade"
              role="status"
              data-testid="compaction-downgrade"
              data-degraded={phase.preview.degraded}
            >
              {downgradeText(phase.preview.degraded, t)}
            </p>
          )}
          {/* The overview is its own region: the engine's summary of what will be
              kept, drawn above the rows because it answers "what happens to my
              context" before the table answers "where does the cut go". It is
              keyed by the preview so an expanded one does not carry into the
              next preview's text. */}
          <PreviewOverview key={phase.preview.prepareId} text={phase.preview.overview} />
          {/* The cut-point table: six columns, the suggestion mark and the
              sparse note. It is handed the phase's own rows and the reader's
              pick, and reports a pick by the row's engine index rather than by
              its position -- the two differ, and the difference decides which
              block is folded. */}
          <div data-testid="compaction-table-slot">
            <CompactionPreviewTable
              blocks={phase.preview.blocks}
              selectedIndex={selectedIndex}
              suggestionIndex={phase.preview.suggestionIndex}
              onSelect={locked ? selectNothing : selectRow}
            />
          </div>
        </>
      );
      break;

    case "receipt": {
      const { receipt } = phase;

      body = (
        <div data-testid="compaction-receipt">
          <p
            className="hz-compaction-panel__outcome"
            role="status"
            data-testid="compaction-outcome"
          >
            {receipt.executed
              ? t("page.compaction.receipt.executed")
              : t("page.compaction.receipt.notExecuted")}
          </p>
          {receipt.requestedTitle === null ? null : (
            <p className="hz-compaction-panel__fact" data-testid="compaction-requested-title">
              {t("page.compaction.receipt.requested", { title: receipt.requestedTitle })}
            </p>
          )}
          {/* An unstated list and a stated empty one both mean there is nothing
              to list. Only a stated non-empty list gets a heading, so a fold that
              folded nothing is not drawn as a heading over an empty list. */}
          {receipt.foldedTopics === null || receipt.foldedTopics.length === 0 ? null : (
            <>
              <p className="hz-compaction-panel__facts-label">
                {t("page.compaction.receipt.folded")}
              </p>
              <ul className="hz-compaction-panel__facts" data-testid="compaction-folded-topics">
                {receipt.foldedTopics.map((topic, index) => (
                  <li key={`${topic}:${String(index)}`}>{topic}</li>
                ))}
              </ul>
            </>
          )}
          {receipt.messagesBefore === null || receipt.messagesAfter === null ? null : (
            <p className="hz-compaction-panel__fact" data-testid="compaction-message-counts">
              {t("page.compaction.receipt.messages", {
                before: receipt.messagesBefore,
                after: receipt.messagesAfter,
              })}
            </p>
          )}
        </div>
      );
      break;
    }

    case "failed": {
      const { failure } = phase;

      body = (
        <>
          {tone === "neutral" ? null : (
            <h3 className="hz-compaction-panel__status" data-testid="compaction-failed-heading">
              {t("page.compaction.failedHeading")}
            </h3>
          )}
          <p
            className="hz-compaction-panel__outcome"
            role={tone === "danger" ? "alert" : "status"}
            data-testid="compaction-outcome"
          >
            {failureText(failure.kind, t)}
          </p>
          {/* The engine's sentence is quoted only where the panel is reporting a
              fault. A normal outcome has the panel's own required sentence, and
              an expired preview is a thing to redo rather than a reason to put a
              refusal in front of the reader. */}
          {tone === "neutral" || failure.engineText === null ? null : (
            <p className="hz-compaction-panel__engine-text" data-testid="compaction-engine-text">
              {failure.engineText}
            </p>
          )}
        </>
      );
      break;
    }
  }

  return (
    <section
      className="hz-compaction-panel"
      role="region"
      aria-label={t("page.compaction.title")}
      aria-busy={phase.kind === "preparing" || phase.kind === "committing" ? true : undefined}
      data-testid="compaction-panel"
      data-state={phase.kind}
      data-tone={tone}
      data-footer-slot="compaction"
      onKeyDown={handleKeyDown}
    >
      <h2 className="hz-compaction-panel__title">{t("page.compaction.title")}</h2>
      {body}
      <div className="hz-compaction-panel__actions" data-testid="compaction-actions">
        {phase.kind === "preparing" ? (
          <Button
            variant="secondary"
            data-testid="compaction-cancel"
            disabled={locked}
            onClick={onCancel}
          >
            {t("page.compaction.cancel")}
          </Button>
        ) : null}

        {phase.kind === "preview" ? (
          <>
            <Button
              variant="secondary"
              data-testid="compaction-cancel"
              disabled={locked}
              onClick={onCancel}
            >
              {t("page.compaction.cancel")}
            </Button>
            <Button
              data-testid="compaction-confirm"
              disabled={locked || confirmIndex === null}
              onClick={() => {
                if (confirmIndex !== null) {
                  onConfirm(confirmIndex);
                }
              }}
            >
              {t("page.compaction.confirm")}
            </Button>
          </>
        ) : null}

        {phase.kind === "committing" ? (
          <>
            <Button variant="secondary" data-testid="compaction-cancel" disabled>
              {t("page.compaction.cancel")}
            </Button>
            <Button data-testid="compaction-confirm" loading disabled>
              {t("page.compaction.confirm")}
            </Button>
          </>
        ) : null}

        {phase.kind === "receipt" ? (
          <Button variant="secondary" data-testid="compaction-close" onClick={onCancel}>
            {t("page.compaction.close")}
          </Button>
        ) : null}

        {phase.kind === "failed" ? (
          <>
            {/* Close has nothing pending to cancel -- a receipt or a failure is
                already over -- so this instance can still dismiss its own view
                while locked. */}
            <Button variant="secondary" data-testid="compaction-close" onClick={onCancel}>
              {t("page.compaction.close")}
            </Button>
            {failureAction(phase.failure.kind) === "retry" ? (
              <Button data-testid="compaction-retry" disabled={locked} onClick={onRetry}>
                {t("page.compaction.retry")}
              </Button>
            ) : null}
            {failureAction(phase.failure.kind) === "reprepare" ? (
              <Button data-testid="compaction-reprepare" disabled={locked} onClick={onReprepare}>
                {t("page.compaction.reprepare")}
              </Button>
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  );
}
