/**
 * The pending-changes section: what one conversation has registered but not
 * applied.
 *
 * ## What it is, and what it is not
 *
 * The engine can compare a conversation's frozen context prefix with its live
 * declarations and answer whether a registered change is waiting. This section
 * draws that answer and nothing else: it is not a diff viewer, it does not list
 * message ids, and it does not claim which change would be applied first. The two
 * halves the report names - tool declarations and memory - are drawn separately
 * because they are compared separately, and one can differ while the other
 * matches.
 *
 * ## Why the empty and absent arms read differently
 *
 * "Nothing is waiting" and "there is no frozen prefix to compare against" are
 * different statements: the first is a comparison that found no difference, the
 * second is a conversation that has not frozen a prefix, so no comparison
 * happened. Drawing them the same way would tell a reader their conversation is
 * clean when nothing looked at it. A report that could not read its memory half is
 * a third arm again, and an uncommitted working tree is stated separately from a
 * registered change because the engine counts it separately.
 *
 * ## Why the page draws no control here
 *
 * Applying a change is a command with its own semantics - which fields, against
 * which conversation, through which transport - and this page holds none of them.
 * The section is a statement, not a door; a host that offers an apply action will
 * offer it where the command lives.
 */

import { useId, type ReactElement } from "react";

import { Skeleton, Tag } from "../../components/index.js";

import type { ContextCopyKey, ContextTranslator } from "./copy.js";
import type { ContextPendingState, PendingMemoryVerdict } from "./pending.js";
import { pendingSummaryOf } from "./pending.js";
import { useContextCopy } from "./provider.js";

/**
 * The memory half's sentence.
 *
 * `unknown` (the half could not be read) and `unattributed` (the half was read,
 * but the report does not say which half the waiting change belongs to) are
 * different facts and get different sentences: one is a failed read and the other
 * is a report that said less than it could.
 *
 * @param copy the translator
 * @param verdict what the report supports
 * @returns the sentence to print
 */
function memoryText(copy: ContextTranslator, verdict: PendingMemoryVerdict): string {
  switch (verdict) {
    case "unknown":
      return copy("page.context.pending.memoryUnknown");
    case "off":
      return copy("page.context.pending.memoryOff");
    case "pending":
      return copy("page.context.pending.memoryPending");
    case "unattributed":
      return copy("page.context.pending.memoryUnattributed");
    case "clean":
      return copy("page.context.pending.memoryClean");
  }
}

/**
 * The tool-declaration half: the change flag and the names that moved.
 *
 * The names are the report's, in the report's order; a changed declaration that
 * kept every name shows only the change sentence, because that is all the report
 * said.
 *
 * @param props the summary and the translator
 * @returns the block
 */
function ToolsBlock({
  summary,
  copy,
}: {
  readonly summary: ReturnType<typeof pendingSummaryOf>;
  readonly copy: ContextTranslator;
}): ReactElement {
  const names = (label: ContextCopyKey, entries: readonly string[]): ReactElement | null =>
    entries.length === 0 ? null : (
      <p className="hz-context__note" data-testid="context-pending-tool-names">
        {copy(label, { names: entries.join(", ") })}
      </p>
    );

  return (
    <div className="hz-context__panel" data-testid="context-pending-tools">
      <p className="hz-context__panel-title">{copy("page.context.pending.toolsHeading")}</p>
      <p className="hz-context__note" data-testid="context-pending-tools-state">
        {summary.toolsChanged
          ? copy("page.context.pending.toolsChanged")
          : copy("page.context.pending.toolsUnchanged")}
      </p>
      {names("page.context.pending.toolsAdded", summary.added)}
      {names("page.context.pending.toolsRemoved", summary.removed)}
    </div>
  );
}

/**
 * The body for one report.
 *
 * @param props the report's summary and the translator
 * @returns the body
 */
function PendingReport({
  report,
  copy,
}: {
  readonly report: Extract<ContextPendingState, { readonly status: "report" }>["report"];
  readonly copy: ContextTranslator;
}): ReactElement {
  const summary = pendingSummaryOf(report);
  // One predicate per arm, named here rather than inside the element: which
  // sentence is drawn is this branch's only decision.
  const hasSnapshot = summary.headline !== "no-snapshot";
  const waiting = summary.headline === "waiting";
  const title = !hasSnapshot
    ? copy("page.context.pending.noSnapshotTitle")
    : waiting
      ? copy("page.context.pending.waitingTitle")
      : copy("page.context.pending.clearTitle");
  const description = !hasSnapshot
    ? copy("page.context.pending.noSnapshotDescription")
    : waiting
      ? copy("page.context.pending.waitingDescription")
      : copy("page.context.pending.clearDescription");

  return (
    <div
      className="hz-context__notes"
      data-testid="context-pending-ready"
      data-headline={summary.headline}
    >
      <div className="hz-context__panel-head">
        <p className="hz-context__note" data-testid="context-pending-title">
          {title}
        </p>
        {waiting ? (
          <Tag
            text={copy("page.context.pending.waitingTitle")}
            tone="accent"
            data-testid="context-pending-waiting-tag"
          />
        ) : null}
      </div>
      <p className="hz-context__note" data-testid="context-pending-description">
        {description}
      </p>

      {/* With no frozen prefix there is nothing compared, so neither half has a
          sentence: drawing "the declarations match" would claim a comparison that
          never happened. */}
      {hasSnapshot ? (
        <>
          <ToolsBlock summary={summary} copy={copy} />
          <div className="hz-context__panel" data-testid="context-pending-memory">
            <p className="hz-context__panel-title">{copy("page.context.pending.memoryHeading")}</p>
            <p className="hz-context__note" data-testid="context-pending-memory-state">
              {memoryText(copy, summary.memory)}
            </p>
            {summary.dirty ? (
              <p className="hz-context__note" data-testid="context-pending-dirty">
                {copy("page.context.pending.dirty")}
              </p>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}

/**
 * The body for one visible state.
 *
 * @param props the state and the translator
 * @returns the body
 */
function PendingBody({
  pending,
  copy,
}: {
  readonly pending: Exclude<ContextPendingState, { readonly status: "hidden" }>;
  readonly copy: ContextTranslator;
}): ReactElement {
  switch (pending.status) {
    case "loading":
      return (
        <div className="hz-context__notes" data-testid="context-pending-loading">
          <p className="hz-context__note">{copy("page.context.pending.loading")}</p>
          <Skeleton width="100%" height={16} radius="md" />
        </div>
      );
    case "unanswered":
    case "unsupported":
    case "refused": {
      const title =
        pending.status === "unanswered"
          ? copy("page.context.pending.unansweredTitle")
          : pending.status === "unsupported"
            ? copy("page.context.pending.unsupportedTitle")
            : copy("page.context.pending.refusedTitle");

      return (
        <div
          className="hz-context__notes"
          data-testid="context-pending-unavailable"
          data-status={pending.status}
        >
          <p className="hz-context__note" data-testid="context-pending-unavailable-title">
            {title}
          </p>
          {pending.detail === "" ? null : (
            <p className="hz-context__note" data-testid="context-pending-unavailable-detail">
              {pending.detail}
            </p>
          )}
        </div>
      );
    }
    case "report":
      return <PendingReport report={pending.report} copy={copy} />;
  }
}

/**
 * The pending-changes section.
 *
 * @param props the injected state
 * @returns the section, or `null` when the host hid it
 */
export function PendingSection({
  pending,
}: {
  readonly pending: ContextPendingState;
}): ReactElement | null {
  const copy = useContextCopy();
  const headingId = useId();

  // A host with no route to the report draws nothing: the section exists only
  // where somebody can answer it.
  if (pending.status === "hidden") return null;

  return (
    <section
      className="hz-context__section"
      aria-labelledby={`${headingId}-heading`}
      data-testid="context-pending"
      data-status={pending.status}
    >
      <h2 className="hz-context__heading" id={`${headingId}-heading`}>
        {copy("page.context.pending.heading")}
      </h2>
      <PendingBody pending={pending} copy={copy} />
    </section>
  );
}
