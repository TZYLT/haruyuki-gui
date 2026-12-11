/**
 * The rail's concurrent-work card: what the engine is doing besides the turn on
 * screen, in two figures.
 *
 * ## What the card is, and what it is not
 *
 * The middle-area page is where a reader works the queue and the subagent list; the
 * narrow card is the glance that says whether opening it is worth a click. It
 * therefore draws two counts and the page's title, and nothing that would need the
 * width the rail does not have.
 *
 * ## Why the card owns its own subscriptions
 *
 * The conversation pane's stores follow the pane. This card is mounted by the rail,
 * which may be drawing while no conversation pane is focused, so it follows the
 * conversation this window is showing on its own. The two figures come from the
 * same selectors the page reads, so a glance and a page cannot disagree.
 *
 * ## Why an unread figure is a dash and not a zero
 *
 * Zero is a measured empty queue or an empty run list. Before either answer lands
 * there is no figure at all, and printing `0` would be a claim nobody made; the
 * card draws a placeholder instead.
 */

import { useEffect, useMemo, useSyncExternalStore, type ReactElement } from "react";

import { useT } from "@haruyuki/ui";

import { shellBridge } from "./boot.js";
import { reportDiagnostic } from "./diagnostics.js";
import { createQueueTurnsStore } from "./queue-turns.js";
import { subscribeConversationFrames } from "./stores.js";
import { createSubagentsStore } from "./subagents.js";

/** The card's id in the rail layout document. */
export const CONCURRENCY_RAIL_CARD_ID = "concurrency";

/** What the card needs: the conversation it describes and the host's open verb. */
export interface WorkspaceConcurrencyCardProps {
  /** The conversation the window is showing, or `null` before one is resolved. */
  readonly conversationId: string | null;
  /** Opens the middle-area page; omitted leaves the card a pure glance. */
  readonly openPage?: (pageId: string, params?: Record<string, unknown>) => void;
}

/** The one page id the card promotes to. */
const CONCURRENCY_PAGE_ID = "concurrency";

/** @param value a count or `null` @returns the digits, or a dash for "not read yet" */
function figureOf(value: number | null): string {
  return value === null ? "—" : String(value);
}

/**
 * The card.
 *
 * @param props the conversation and the host's open verb
 * @returns the two figures
 */
export function WorkspaceConcurrencyCard(props: WorkspaceConcurrencyCardProps): ReactElement {
  const t = useT();
  const bridge = shellBridge ?? null;
  const conversationId = props.conversationId;

  const stores = useMemo(
    () => ({
      subagents: createSubagentsStore({
        bridge,
        instanceId: "rail-concurrency:subagents",
        log: reportDiagnostic,
      }),
      queue: createQueueTurnsStore({
        bridge,
        instanceId: "rail-concurrency:queue",
        log: reportDiagnostic,
      }),
    }),
    [bridge],
  );

  useEffect(
    () =>
      subscribeConversationFrames((payload) => {
        stores.subagents.receive(payload);
        stores.queue.receive(payload);
      }),
    [stores],
  );

  useEffect(() => {
    if (conversationId === null) {
      stores.subagents.clear();
      stores.queue.watch(null);

      return;
    }

    stores.subagents.watch(conversationId);
    stores.queue.watch(conversationId);

    return () => {
      stores.subagents.clear();
      stores.queue.watch(null);
    };
  }, [conversationId, stores]);

  const subagents = useSyncExternalStore(stores.subagents.subscribe, stores.subagents.get);
  const queue = useSyncExternalStore(stores.queue.subscribe, stores.queue.get);

  const queued = queue.kind === "ready" ? queue.turns.length : null;
  const runs = subagents === null ? null : subagents.length;

  return (
    <div className="hz-rail-card__stack" data-testid="rail-concurrency">
      <div className="hz-rail-card__row">
        <span className="hz-rail-card__section-label">
          {t("page.workspace.sidebar.concurrency")}
        </span>
        {props.openPage === undefined ? null : (
          <button
            type="button"
            className="hz-rail-card__refresh"
            data-testid="rail-concurrency-open"
            aria-label={t("page.workspace.sidebar.concurrency")}
            title={t("page.workspace.sidebar.concurrency")}
            onClick={() => props.openPage?.(CONCURRENCY_PAGE_ID)}
          >
            {"↗"}
          </button>
        )}
      </div>
      <div className="hz-rail-card__muted" data-testid="rail-concurrency-queue">
        {t("page.concurrency.queue.heading")} {figureOf(queued)}
      </div>
      <div className="hz-rail-card__muted" data-testid="rail-concurrency-subagents">
        {t("page.concurrency.subagents.heading")} {figureOf(runs)}
      </div>
    </div>
  );
}

/** The rail-card descriptor this shell registers for concurrent work. */
export interface ConcurrencyRailCard {
  readonly id: typeof CONCURRENCY_RAIL_CARD_ID;
  readonly title: string;
  readonly content: ReactElement;
  readonly pageId: typeof CONCURRENCY_PAGE_ID;
}

/**
 * Build the rail's concurrent-work card.
 *
 * @param options the title and the host's verbs
 * @returns the card the rail's content list carries
 */
export function concurrencyRailCard(options: {
  readonly title: string;
  readonly conversationId: string | null;
  readonly openPage?: (pageId: string, params?: Record<string, unknown>) => void;
}): ConcurrencyRailCard {
  const { title, ...card } = options;

  return {
    id: CONCURRENCY_RAIL_CARD_ID,
    title,
    content: <WorkspaceConcurrencyCard {...card} />,
    pageId: CONCURRENCY_PAGE_ID,
  };
}
