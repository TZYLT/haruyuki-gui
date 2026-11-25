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
 * What it deliberately does not draw yet
 *   The summary overview and the cut-point table are separate deliveries. This
 *   component reserves a container for each and nothing else; the containers have
 *   no chrome of their own, so an empty one is not mistaken for a loading state.
 *   Everything else here -- states, buttons, failure sentences, the downgrade
 *   warning -- does not depend on either of them.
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
 * Why selection is not stored here yet
 *   The only cut-point row that exists today is the engine's suggestion, so the
 *   confirming call uses it and is disabled when the engine named no row this
 *   table has. The cut-point table is the next delivery: it renders inside this
 *   panel, owns the pick locally, and tells the store about it through
 *   `onSelectRow`; the confirming call will then read that pick instead of the
 *   suggestion. Storing a selection now would be a second owner with no control
 *   able to change it.
 *
 * Keyboard
 *   Every action is a native button, so Tab reaches it and Enter or Space runs
 *   it. Escape leaves the panel through the same callback as the visible way out,
 *   except while a commit is in flight, when the controls are disabled and there
 *   is nothing to leave.
 */

import type {
  CompactionFailureKind,
  CompactionPhase,
  CompactionPreviewView,
} from "@haruyuki/core/compaction";
import { useCallback, useState, type KeyboardEvent, type ReactElement } from "react";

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
   * Report a row the reader picked.
   *
   * The cut-point table is a separate delivery and is the only thing that can
   * produce a click today, so nothing calls this yet. It is declared here so that
   * delivery can report a pick without widening the panel's contract a second
   * time.
   */
  readonly onSelectRow?: (blockIndex: number) => void;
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
}: CompactionPanelProps): ReactElement | null {
  ensureCompactionPanelStyles();

  const t = useT();

  // The reader's own pick, or nothing until they make one. Not initialised from
  // the suggestion: the two answer different questions, and a pre-filled pick
  // could be confirmed without the reader having looked at the table.
  const [pickedRow, setPickedRow] = useState<number | null>(null);

  const preview = phase.kind === "preview" || phase.kind === "committing" ? phase.preview : null;

  // What the table draws as selected, and what confirm sends: the reader's pick
  // wins, the engine's suggestion is the fallback, and no suggestion means no
  // row -- the control is then disabled rather than guessing one.
  const selectedIndex = pickedRow ?? preview?.suggestionIndex ?? null;

  const selectRow = useCallback((blockIndex: number): void => {
    setPickedRow(blockIndex);
  }, []);

  if (phase.kind === "idle") return null;

  const tone: FailureTone = phase.kind === "failed" ? failureTone(phase.failure.kind) : "neutral";

  /**
   * Leave through the same path as the visible way out.
   *
   * Escape is ignored while the commit is in flight: the controls are disabled
   * in that state, and a keyboard-only reader must not be able to do what a
   * pointer cannot.
   *
   * @param event the key event
   */
  function handleKeyDown(event: KeyboardEvent<HTMLElement>): void {
    if (event.key !== "Escape" || phase.kind === "committing") return;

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
          {/* The overview is its own delivery. It will render the summary text
              with the six-line fold; this container is where it mounts. */}
          <div data-testid="compaction-overview-slot" />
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
              onSelect={selectRow}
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
          {receipt.foldedTopics === null ? null : (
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
          <Button variant="secondary" data-testid="compaction-cancel" onClick={onCancel}>
            {t("page.compaction.cancel")}
          </Button>
        ) : null}

        {phase.kind === "preview" ? (
          <>
            <Button variant="secondary" data-testid="compaction-cancel" onClick={onCancel}>
              {t("page.compaction.cancel")}
            </Button>
            <Button
              data-testid="compaction-confirm"
              disabled={selectedIndex === null}
              onClick={() => {
                if (selectedIndex !== null) {
                  onConfirm(selectedIndex);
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
            <Button variant="secondary" data-testid="compaction-close" onClick={onCancel}>
              {t("page.compaction.close")}
            </Button>
            {failureAction(phase.failure.kind) === "retry" ? (
              <Button data-testid="compaction-retry" onClick={onRetry}>
                {t("page.compaction.retry")}
              </Button>
            ) : null}
            {failureAction(phase.failure.kind) === "reprepare" ? (
              <Button data-testid="compaction-reprepare" onClick={onReprepare}>
                {t("page.compaction.reprepare")}
              </Button>
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  );
}
