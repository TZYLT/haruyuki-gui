/**
 * The concurrent-work page: the subagent runs of a conversation and the turns
 * waiting behind it, in one surface.
 *
 * ## Why these two together
 *
 * They are the two answers to "what is the engine doing besides the turn on
 * screen": a delegated run is work happening elsewhere, and a queued turn is work
 * waiting to happen here. The conversation keeps a one-line summary of each; this
 * page is where a reader who follows either one gets the list, the figures and
 * the controls.
 *
 * ## What the page owns, and what it does not
 *
 * It owns the transcript overlay's open state and the promise bookkeeping around
 * a read: a click opens a panel of the existing read-only
 * {@link TranscriptOverlay}, and a later answer for a panel the reader already
 * closed is discarded by a request token rather than reopening it. It does not own
 * the readings, the subscriptions or the removal command -- those arrive through
 * {@link ConcurrencyPageInjection}. No timer is started here: the subagent list
 * moves when the host's existing subscription publishes a new reading.
 *
 * ## Four states, drawn by the sections
 *
 * A failed read, a loading read, a measured empty list and a populated list are
 * the sections' business, and each draws its own sentence. The page adds no fifth
 * "not read yet" state of its own, because a host that has not read hands over the
 * loading arm instead of an empty queue.
 *
 * ## Read-only
 *
 * The transcript is the existing panel: no input, no send control, no approval
 * bar. This page adds no way to write into a run, and the remove control on a
 * queued turn sends one command rather than editing the turn's text.
 *
 * The body draws no page title -- a native tab already names the page -- so the
 * surface carries no heading of its own and the two sections are its outline.
 */

import { useCallback, useRef, useState, type ReactElement } from "react";

import { PageSurface } from "../PageSurface.js";
import { TranscriptOverlay } from "../subagent/index.js";
import type { TranscriptRun } from "../subagent/index.js";
import type { PageDefinition, PageProps } from "../types.js";

import type { SubagentRunView, TranscriptReading } from "./contract.js";
import { CONCURRENCY_PAGE_ID } from "./contract.js";
import { useConcurrencyPageInjection } from "./provider.js";
import { QueueSection } from "./queue-section.js";
import { ensureConcurrencyStyles } from "./styles.js";
import { SubagentsSection } from "./subagents-section.js";

/**
 * What the transcript overlay is showing, or why it is closed.
 *
 * `loading` and `error` are pinned to the run the reader pressed, so the panel can
 * name what it is waiting for and what failed even before any run list arrived.
 */
type TranscriptPanel =
  | { readonly kind: "closed" }
  | { readonly kind: "loading"; readonly run: SubagentRunView }
  | {
      readonly kind: "ready";
      readonly runs: readonly TranscriptRun[];
      readonly selectedId: string;
    }
  | {
      readonly kind: "error";
      readonly run: SubagentRunView;
      readonly failure: { readonly message: string; readonly engineText: string | null };
    };

/**
 * One run as the overlay draws it while no reading has arrived.
 *
 * @param panel the loading or error panel
 * @returns the single run the panel is about
 */
function placeholderRun(
  panel: Extract<TranscriptPanel, { kind: "loading" | "error" }>,
): TranscriptRun {
  if (panel.kind === "loading") {
    return { subagentId: panel.run.subagentId, label: panel.run.label, state: "loading" };
  }

  return {
    subagentId: panel.run.subagentId,
    label: panel.run.label,
    state: "error",
    errorText: panel.failure.engineText ?? panel.failure.message,
  };
}

/**
 * Render the concurrent-work page.
 *
 * @returns the page
 */
export function ConcurrencyPage(_props: PageProps): ReactElement {
  ensureConcurrencyStyles();

  const injection = useConcurrencyPageInjection();
  const [panel, setPanel] = useState<TranscriptPanel>({ kind: "closed" });
  const request = useRef(0);

  const openTranscript = useCallback(
    (run: SubagentRunView): void => {
      const read = injection.readTranscript;

      if (read === undefined) {
        return;
      }

      const token = request.current + 1;
      request.current = token;
      setPanel({ kind: "loading", run });

      const fail = (message: string, engineText: string | null): void => {
        if (request.current === token) {
          setPanel({ kind: "error", run, failure: { message, engineText } });
        }
      };

      const failed = (error: unknown): void => {
        fail(
          injection.copy("page.concurrency.subagents.readFailed"),
          error instanceof Error ? error.message : null,
        );
      };

      try {
        read(run.subagentId).then((outcome: TranscriptReading) => {
          if (request.current !== token) {
            return;
          }

          if (outcome.ok) {
            setPanel({ kind: "ready", runs: outcome.runs, selectedId: outcome.selectedId });
          } else {
            setPanel({ kind: "error", run, failure: outcome.failure });
          }
        }, failed);
      } catch (error) {
        failed(error);
      }
    },
    [injection.readTranscript, injection.copy],
  );

  const closeTranscript = useCallback((): void => {
    request.current += 1;
    setPanel({ kind: "closed" });
  }, []);

  const selectTranscript = useCallback((subagentId: string): void => {
    setPanel((current) =>
      current.kind === "ready" ? { ...current, selectedId: subagentId } : current,
    );
  }, []);

  const queueProps = {
    reading: injection.queue,
    copy: injection.copy,
    ...(injection.refreshQueue === undefined ? {} : { onRefresh: injection.refreshQueue }),
    ...(injection.removeQueuedTurn === undefined ? {} : { onRemove: injection.removeQueuedTurn }),
  };

  const subagentProps = {
    reading: injection.subagents,
    copy: injection.copy,
    ...(injection.refreshSubagents === undefined ? {} : { onRefresh: injection.refreshSubagents }),
    ...(injection.readTranscript === undefined ? {} : { onReadTranscript: openTranscript }),
  };

  return (
    <PageSurface scroll="surface">
      <div className="hz-concurrency">
        <SubagentsSection {...subagentProps} />
        <QueueSection {...queueProps} initiallyOpen />
        {panel.kind === "closed" ? null : (
          <TranscriptOverlay
            runs={panel.kind === "ready" ? panel.runs : [placeholderRun(panel)]}
            selectedId={panel.kind === "ready" ? panel.selectedId : panel.run.subagentId}
            onSelect={selectTranscript}
            onClose={closeTranscript}
            {...(panel.kind === "error" ? { onRetry: () => openTranscript(panel.run) } : {})}
          />
        )}
      </div>
    </PageSurface>
  );
}

/**
 * The page definition a shell registers.
 *
 * The title key is the catalogue's existing name for concurrent work; the page
 * body itself draws no title. Whether a shell allows more than one instance is the
 * shell's placement decision, so none is declared here.
 */
export const concurrencyPage: PageDefinition = {
  id: CONCURRENCY_PAGE_ID,
  titleKey: "page.workspace.sidebar.concurrency",
  icon: "clock",
  component: ConcurrencyPage,
};
