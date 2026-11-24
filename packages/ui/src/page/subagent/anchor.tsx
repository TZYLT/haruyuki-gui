/**
 * The one-line anchor for delegated subagent runs.
 *
 * Delegation must not turn the conversation into a tree. Whatever the engine
 * reports -- one child, five, five hundred -- the main stream gets exactly one
 * line: how many runs were delegated and how many of them are still working.
 * The children's own messages are reachable through that line, not laid out
 * below it.
 *
 * Four decisions shape the implementation rather than the copy:
 *
 * - **One line, by construction.** The component renders a single element with a
 *   single sentence. It does not map over the runs, it does not group them by
 *   parent, and it does not print a label per child; a list here is the tree
 *   this line exists to replace.
 * - **A pending run counts as running.** `pending` and `running` are the same
 *   fact to a reader: the work has not finished. Counting only `running` would
 *   report "1 running" beside four queued children and let the line look idle
 *   while four fifths of the delegation is outstanding.
 * - **The line is a control only when somebody can act on it.** An `onOpen`
 *   callback is the host saying "I can show you these runs"; without one the
 *   line is a plain element with no cursor, no button role and no key handler.
 *   A line that looks clickable and does nothing is worse than a line that does
 *   not look clickable, because the reader spends a click finding out.
 * - **A click opens one run, and the rule is stated.** The first unfinished run
 *   is the one a reader is most likely to want (it is the work that is still
 *   happening); when every run has finished, the first run is the one the
 *   engine reported first. The host receives an id and decides what to show.
 *
 * `aria-expanded` is always `false` here. This component does not own the
 * transcript panel -- the host does -- so it reports the state it can actually
 * vouch for: the line names a panel that this component does not draw. Tracking
 * the panel's open state here would make the anchor a second owner of it, and a
 * second owner is how the attribute and the panel drift apart.
 *
 * It imports an entity type and one callback, and no engine vocabulary: no wire
 * names, no transport, no status codes beyond the four the entity declares.
 */

import type { SubagentEntity } from "@haruyuki/protocol";
import type { ReactElement } from "react";

import { useT } from "../../i18n/index.js";

import { ensureSubagentStyles } from "./styles.js";

/**
 * Whether a run is still work in progress.
 *
 * `pending` is queued, not finished, so it counts exactly like `running`.
 *
 * @param status the engine's status for one run
 * @returns true when the run has not finished
 */
function isUnfinished(status: SubagentEntity["status"]): boolean {
  return status === "running" || status === "pending";
}

/** Props of {@link SubagentAnchor}. */
export interface SubagentAnchorProps {
  /** Every run delegated for the message or turn this line stands in for. */
  readonly subagents: readonly SubagentEntity[];
  /**
   * Called with the run whose transcript the host should open.
   *
   * Supplying it is what makes the line a button. It receives the first
   * unfinished run's id, or the first run's id when every run has finished; the
   * host is expected to open that run's transcript.
   */
  readonly onOpen?: (subagentId: string) => void;
}

/**
 * Render the delegation anchor.
 *
 * @param props the runs and the optional open callback
 * @returns the one line, or `null` when nothing was delegated
 */
export function SubagentAnchor({ subagents, onOpen }: SubagentAnchorProps): ReactElement | null {
  // The hook runs before the empty check, not after it: a list that grows from
  // empty to non-empty must not change the number of hooks called, and React
  // reports that change as a crash rather than as a stale line.
  const t = useT();

  // Nothing to report and nothing to open. Drawing an empty line would claim a
  // delegation that did not happen.
  if (subagents.length === 0) return null;

  ensureSubagentStyles();

  const total = subagents.length;
  const unfinished = subagents.filter((run) => isUnfinished(run.status));
  const running = unfinished.length;
  const sentence =
    running > 0
      ? t("component.message.subagentAnchor", { total, running })
      : t("component.message.subagentAnchorIdle", { total });

  // The click target: outstanding work first, otherwise the run the engine
  // reported first. The array is known to be non-empty above; the guard keeps
  // the indexed access honest under `noUncheckedIndexedAccess` without a cast.
  const target = unfinished[0] ?? subagents[0];

  if (target === undefined) return null;

  if (onOpen === undefined) {
    return (
      <div className="hz-subagent-anchor" data-testid="subagent-anchor" data-clickable="false">
        <span className="hz-subagent-anchor__text">{sentence}</span>
      </div>
    );
  }

  return (
    <button
      type="button"
      className="hz-subagent-anchor"
      data-testid="subagent-anchor"
      data-clickable="true"
      aria-expanded="false"
      onClick={() => onOpen(target.subagentId)}
    >
      <span className="hz-subagent-anchor__text">{sentence}</span>
    </button>
  );
}
