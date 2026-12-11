/**
 * The memory-statistics section: three figures about the agent's memory store.
 *
 * ## What it draws
 *
 * The store's size, the number of commits inside the recent window, and the file
 * the newest commit involved. Those are the three facts the workspace rail
 * already states for the same store, and this section is the same three facts
 * shown on the page a reader opens to ask "how much context am I carrying": a
 * second surface for one measurement, not a second measurement.
 *
 * ## What it refuses to draw
 *
 * A store with no files, a repository with no commits, a read the host was not
 * permitted to make, a read that failed and a host with no route are told apart,
 * and none of them is drawn as a zero. The size is only printed from a completed
 * listing, and the commit figures only from a history the host actually read.
 *
 * ## Why an empty count is not drawn here
 *
 * "No commits yet" has its own sentence rather than a `0` beside the label: a
 * commit count of zero would say the repository was read and holds none, while
 * "no commits yet" is the same fact in the words a reader acts on. The size keeps
 * its figure arm untouched, because a measured `0 B` is a real size.
 *
 * ## Why the words are the catalogue's existing ones
 *
 * The three labels and the two absence sentences already exist for the workspace
 * rail's MemFS card. Reusing them is what keeps the rail and this section from
 * wording one measurement two ways; no new catalogue keys are added here.
 */

import { useId, type ReactElement } from "react";

import { ErrorState, Skeleton } from "../../components/index.js";
import { useT } from "../../i18n/index.js";

import { memfsBytesText, type ContextMemfsState } from "./memfs.js";

/** One labelled figure, in the context page's own figure grid. */
function MemfsCell({
  label,
  value,
  testId,
}: {
  readonly label: string;
  readonly value: string;
  readonly testId: string;
}): ReactElement {
  return (
    <div className="hz-context__figure" data-numeric="true">
      <dt className="hz-context__label">{label}</dt>
      <dd className="hz-context__value" data-testid={testId}>
        {value}
      </dd>
    </div>
  );
}

/**
 * The memory-statistics section.
 *
 * @param props the injected state
 * @returns the section, or `null` when the host hid it
 */
export function MemfsSection({
  memfs,
}: {
  readonly memfs: ContextMemfsState;
}): ReactElement | null {
  const t = useT();
  const headingId = useId();

  // `hidden` draws nothing at all: a host whose route is not ready must not show a
  // disabled control or a promise of one.
  if (memfs.status === "hidden") return null;

  const heading = t("page.workspace.rail.memfs");

  return (
    <section
      className="hz-context__section"
      aria-labelledby={`${headingId}-heading`}
      data-testid="context-memfs"
      data-status={memfs.status}
    >
      <h2 className="hz-context__heading" id={`${headingId}-heading`}>
        {heading}
      </h2>
      {memfs.status === "loading" ? (
        <div className="hz-context__notes" data-testid="context-memfs-loading">
          <p className="hz-context__note">{t("common.state.loading")}</p>
          <Skeleton width="100%" height={16} radius="md" />
        </div>
      ) : null}
      {memfs.status === "empty" ? (
        <div
          className="hz-context__notes"
          data-testid="context-memfs-empty"
          data-reason={memfs.reason}
        >
          {memfs.reason === "no-files" ? (
            <>
              <p className="hz-context__note" data-testid="context-memfs-empty-title">
                {t("page.memory.emptyTitle")}
              </p>
              <p className="hz-context__note">{t("page.memory.emptyDescription")}</p>
            </>
          ) : (
            <p className="hz-context__note" data-testid="context-memfs-empty-title">
              {t("page.workspace.rail.memfsNoCommits")}
            </p>
          )}
        </div>
      ) : null}
      {memfs.status === "unavailable" ? (
        <div
          className="hz-context__notes"
          data-testid="context-memfs-unavailable"
          data-reason={memfs.reason}
        >
          <p className="hz-context__note" data-testid="context-memfs-unavailable-title">
            {t("page.workspace.rail.memfsUnavailable")}
          </p>
          {memfs.detail === "" ? null : (
            <p className="hz-context__note" data-testid="context-memfs-unavailable-detail">
              {memfs.detail}
            </p>
          )}
        </div>
      ) : null}
      {memfs.status === "error" ? (
        <ErrorState
          title={t("common.state.error")}
          detail={memfs.detail}
          data-testid="context-memfs-error"
        />
      ) : null}
      {memfs.status === "ready" ? (
        <dl className="hz-context__figures" data-testid="context-memfs-ready">
          <MemfsCell
            label={t("page.workspace.rail.memfsSize")}
            value={memfsBytesText(memfs.reading.totalBytes)}
            testId="context-memfs-size"
          />
          <MemfsCell
            label={t("page.workspace.rail.memfsCommits7d")}
            value={String(memfs.reading.recentCommits)}
            testId="context-memfs-commits"
          />
          <MemfsCell
            label={t("page.workspace.rail.memfsLatest")}
            value={memfs.reading.lastFilePath ?? t("page.workspace.rail.memfsNoCommits")}
            testId="context-memfs-last-file"
          />
        </dl>
      ) : null}
    </section>
  );
}
