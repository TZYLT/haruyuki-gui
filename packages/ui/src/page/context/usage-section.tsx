/**
 * The usage section: the aggregate an agent's receipt rolled up, and what it is
 * made of.
 *
 * `total` is the host's figure, not this page's addition. The four billed buckets
 * beside it are the host's own reading of the same receipt, so the bar and the
 * number are one claim: the host summed the buckets, the page draws them.
 *
 * `hidden` draws nothing at all: a host whose usage capability is not ready must
 * not show a disabled control or a promise of one. The remaining arms mirror the
 * page's own four states, scoped to this section.
 *
 * ## Why an unpriced reading is stated
 *
 * The engine reports a money estimate only when it has a price for the model, so
 * the row is drawn from `costToShow` and is absent otherwise. The absence is
 * spoken where the row would be: an unexplained gap beside a token total reads as
 * "cost nothing", and neither an omission nor a `$ 0.00` may say that -- the
 * tokens were spent, the engine just had no price to report. The sentence says
 * which fact happened, so an unpriced reading and a zero-priced one are never
 * read as a free one.
 *
 * ## Why the source and the dimensions are words
 *
 * The figure crosses three layers (engine capability, host state, page contract),
 * and a reader is entitled to know which one it is: the source line names the
 * ledger capability, and the dimension lines name the grain. The per-run grain is
 * stated as *absent* when the host cannot say (`includesPerRun: null`) rather
 * than drawn as an empty table, because this build's ledger keeps a session id
 * and records no run id.
 *
 * ## Why this section can be focused
 *
 * A request may open the page at this section, and scrolling alone would leave
 * the keyboard where it was -- in the composer that typed the command -- so the
 * next Tab would walk from the page's first control instead of from here. The
 * section therefore takes focus once, when the request asked for it and the page
 * is on screen, and carries an id that does not change across mounts so a host
 * or a test can name it without reading a generated one.
 */

import { useEffect, useId, useMemo, useRef, useState, type ReactElement } from "react";

import { EmptyState, ErrorState, Skeleton } from "../../components/index.js";
import { useT, type Translator } from "../../i18n/index.js";

import { bucketRows, compositionSummary } from "./composition.js";
import { costText, costToShow, type UsageState } from "./contract.js";
import { Figure, tokensText } from "./figure.js";
import { CompositionLegend } from "./legend.js";
import { formatHitRate, summarizeUsageAnalytics } from "./usage-analytics.js";
import { UsageCostTable } from "./usage-cost-table.js";
import { UsageHeatmap } from "./usage-heatmap.js";
import { UsageHistory } from "./usage-history.js";
import { UsageProportionBar } from "./usage-proportion-bar.js";

/** The two tabs of the Usage section, mirroring TUI Overview / Detail. */
type UsageTab = "overview" | "detail";

/** The ready arm: the only one that carries figures. */
type ReadyUsage = Extract<UsageState, { readonly status: "ready" }>;

/**
 * Where a request asked the page to land: the section's id, whether to take
 * focus there, and which request this render belongs to.
 *
 * The three travel together because they are one answer: a landing that scrolled
 * without an id would be untestable, an id nobody scrolls to would be a fragment
 * target with no command behind it, and a request with no identity could not tell
 * a second landing from the same one drawn again.
 */
export type UsageLanding = {
  /** The section's element id, scoped to the page instance. */
  readonly sectionId: string;
  /** Whether the reader asked to land here. */
  readonly focus: boolean;
  /** The identity of the request this render carries; see {@link landingRequest}. */
  readonly request: string;
};

/**
 * The identity of a landing request.
 *
 * A frame may open a page that is already open with new params, and the page
 * then reads them on the next render -- so "the request changed" cannot be the
 * `params` object's identity: the host builds a fresh record whenever it hands
 * the page its params. It is not "a render happened" either, because a tab
 * switched to, a pane shown again and a second click on the same menu entry all
 * render, and none of them asked to move the reader.
 *
 * The identity is therefore the params' *values*: one landing per distinct set.
 * Keys are sorted first, so two records that say the same thing name the same
 * request even when the host built them in a different order.
 *
 * @param value a params value, at any depth
 * @returns a stable string naming it
 */
export function landingRequest(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(landingRequest).join(",")}]`;

  if (value !== null && typeof value === "object") {
    const record = value as Readonly<Record<string, unknown>>;
    const keys = Object.keys(record).sort();

    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${landingRequest(record[key])}`)
      .join(",")}}`;
  }

  // A params record is persisted layout data, so a function or a symbol never
  // arrives here; spelling "nothing" keeps the answer total instead of throwing
  // on a value the type cannot rule out.
  return JSON.stringify(value) ?? "absent";
}

/**
 * The usage section.
 *
 * @param props the injected state, the optional retry, and where to land
 * @returns the section, or `null` when the host hid it
 */
export function UsageSection({
  usage,
  onRetry,
  landing,
}: {
  readonly usage: UsageState;
  readonly onRetry?: () => void;
  readonly landing: UsageLanding;
}): ReactElement | null {
  const t = useT();
  const headingId = useId();
  const section = useRef<HTMLElement | null>(null);
  // The landing is one event per request, not a mode: a reader who tabs away and
  // comes back must not be pulled to the anchor again, and neither must a pane
  // that was hidden and shown. A request the host re-sends with the same params
  // is the same event, so asking for this section twice with nothing else
  // changed moves the reader once.
  //
  // The ref holds the identity of the last request that landed. `null` means no
  // request has landed yet. The comparison runs before the request's `focus` is
  // consulted, because that flag folds in whether the pane is on screen: hiding a
  // pane is not a new request, and forgetting the landing on every hide made each
  // tab switch scroll to this anchor and steal focus again. A *different* request
  // that asks for no landing here does forget the previous one, so leaving this
  // section and asking for it again remains a new event.
  const landed = useRef<string | null>(null);

  const [tab, setTab] = useState<UsageTab>("overview");

  useEffect(() => {
    // The same request drawn again -- a second render, a tab switched to, a pane
    // shown again -- was already honoured, and moving the reader twice for one
    // request is the defect this guard exists to prevent.
    if (landed.current === landing.request) return;

    if (!landing.focus) {
      // A different request that asks for no landing here: none was performed, so
      // nothing is remembered, and the next request that does ask is new.
      landed.current = null;
      return;
    }

    const target = section.current;

    if (target === null) return;

    landed.current = landing.request;
    target.focus();
    target.scrollIntoView({ block: "start" });
  });

  if (usage.status === "hidden") return null;

  return (
    <section
      className="hz-context__section"
      id={landing.sectionId}
      // Focusable by script and skipped by Tab: the section is a landmark, not
      // a control, so putting it in the tab order would add a stop with no
      // action behind it.
      tabIndex={-1}
      ref={section}
      aria-labelledby={`${headingId}-heading`}
    >
      <div className="hz-context__section-head">
        <h2 className="hz-context__heading" id={`${headingId}-heading`}>
          {t("page.context.usage.heading")}
        </h2>

        {usage.status === "ready" ? (
          <div
            className="hz-context__tabs"
            role="tablist"
            aria-label={t("page.context.usage.tabsLabel")}
          >
            <button
              type="button"
              role="tab"
              aria-selected={tab === "overview"}
              className="hz-context__tab"
              data-active={tab === "overview" ? "true" : undefined}
              data-testid="context-usage-tab-overview"
              onClick={() => setTab("overview")}
            >
              {t("page.context.usage.tabOverview")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "detail"}
              className="hz-context__tab"
              data-active={tab === "detail" ? "true" : undefined}
              data-testid="context-usage-tab-detail"
              onClick={() => setTab("detail")}
            >
              {t("page.context.usage.tabDetail")}
            </button>
          </div>
        ) : null}
      </div>

      {/* The source is stated in every arm, including the ones with no figure:
          "which ledger did not answer" is part of the answer. */}
      <p className="hz-context__note" data-testid="context-usage-source">
        {t("page.context.usage.source")}
      </p>

      {usage.status === "loading" ? (
        <Skeleton width="60%" height={16} count={2} data-testid="context-usage-skeleton" />
      ) : null}

      {usage.status === "empty" ? (
        <EmptyState
          title={t("page.context.usage.empty")}
          description={t("page.context.usage.emptyHint")}
          icon="clock"
          data-testid="context-usage-empty"
        />
      ) : null}

      {usage.status === "error" ? (
        <ErrorState
          title={t("page.context.usage.error")}
          detail={usage.detail}
          data-testid="context-usage-error"
          {...(onRetry === undefined ? {} : { onRetry })}
        />
      ) : null}

      {usage.status === "ready" ? <UsageReady usage={usage} tab={tab} /> : null}
    </section>
  );
}

/**
 * The sentence for the per-run dimension.
 *
 * `null` is the host's "cannot say", which is where every producing host stands
 * today: the aggregate carries no run list this page could draw, so the absence
 * is stated instead of leaving an empty table. A host that can answer says which
 * way its total treats the runs.
 *
 * @param t the translator
 * @param includesPerRun the host's answer, or `null` when it cannot give one
 * @returns the sentence for the dimension row
 */
function runDimensionText(t: Translator, includesPerRun: boolean | null): string {
  if (includesPerRun === null) return t("page.context.usage.runsUnrecorded");

  return includesPerRun
    ? t("page.context.usage.runsIncluded")
    : t("page.context.usage.runsExcluded");
}

/**
 * The figures, the composition and the price of one ready reading.
 *
 * The order is the reading's own: the aggregate first, because that is the
 * figure the section exists for; then the two dimension sentences, which say
 * what the figure is a figure of; then the bar that says what it is made of, with
 * its legend; then the estimate, which is the only figure here that is money
 * rather than tokens and therefore belongs after the composition rather than in
 * the middle of it.
 *
 * @param props the ready reading
 * @returns the section's body
 */
function UsageReady({
  usage,
  tab,
}: {
  readonly usage: ReadyUsage;
  readonly tab: UsageTab;
}): ReactElement {
  const t = useT();
  const rows = bucketRows(t, usage.buckets, usage.total);
  const cost = costToShow(usage.cost);
  const hasHourly = usage.hourlyBuckets !== undefined && usage.hourlyBuckets.length > 0;
  const analytics = useMemo(
    () =>
      summarizeUsageAnalytics({
        ...(usage.buckets === undefined ? {} : { buckets: usage.buckets }),
        ...(usage.hourlyBuckets === undefined ? {} : { hourlyBuckets: usage.hourlyBuckets }),
      }),
    [usage.buckets, usage.hourlyBuckets],
  );
  const hasKpiStrip =
    hasHourly || analytics.overallCacheHitRate !== null || usage.turns !== undefined;

  if (tab === "detail") {
    return (
      <>
        <UsageCostTable
          total={usage.total}
          buckets={usage.buckets}
          cost={usage.cost}
          costBreakdown={usage.costBreakdown}
          turns={usage.turns}
          steps={usage.steps}
          reasoning={usage.reasoning}
          wallMs={usage.wallMs}
          apiMs={usage.apiMs}
        />
        <UsageHistory
          chartDays={analytics.chartDays}
          tableDays={analytics.tableDays}
          maxDayTokens={analytics.maxChartDayTokens}
        />
        <div className="hz-context__secondary">
          <p className="hz-context__note" data-testid="context-usage-dimension">
            {t("page.context.usage.dimension")}
          </p>
          <p className="hz-context__note" data-testid="context-usage-run-dimension">
            {runDimensionText(t, usage.includesPerRun)}
          </p>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="hz-context__usage-hero">
        <dl className="hz-context__hero-figure">
          <dt className="hz-context__hero-label">{t("page.context.usage.total")}</dt>
          <dd className="hz-context__hero-value">{tokensText(t, usage.total)}</dd>
        </dl>
      </div>

      {hasKpiStrip ? (
        <dl className="hz-context__kpi-strip">
          {hasHourly ? (
            <Figure
              label={t("page.context.usage.todayTokens")}
              value={tokensText(t, analytics.todayTokens)}
            />
          ) : null}
          {analytics.overallCacheHitRate !== null ? (
            <Figure
              label={t("page.context.usage.hitRate")}
              value={formatHitRate(analytics.overallCacheHitRate)}
            />
          ) : null}
          {hasHourly ? (
            <Figure
              label={t("page.context.usage.streak")}
              value={t("page.context.usage.daysUnit", { count: analytics.streakDays })}
            />
          ) : null}
          {usage.turns !== undefined ? (
            <Figure label={t("page.context.usage.turns")} value={`${usage.turns}`} />
          ) : null}
        </dl>
      ) : null}

      {hasHourly ? <UsageHeatmap heatmap={analytics.heatmap} /> : null}

      {/* No breakdown, no bar: a host that read only the aggregate has nothing to
          split, and an empty strip would say the four buckets summed to nothing. */}
      {usage.buckets === undefined ? null : (
        <>
          <UsageProportionBar
            rows={rows}
            total={usage.total}
            label={compositionSummary(t("page.context.usage.chart"), rows)}
            data-testid="context-usage-buckets-bar"
          />
          <CompositionLegend rows={rows} data-testid="context-usage-buckets" />
        </>
      )}

      {/* The price is the engine's, and the note says so beside it: a figure this
          small would otherwise read as this page's arithmetic. When the engine
          reported no price, the sentence says so in the row's place -- an
          omission would read as "cost nothing", which is the claim a `$ 0.00`
          would make and this page may not make. */}
      {cost === null ? (
        <p className="hz-context__note" data-testid="context-usage-unbilled">
          {t("page.context.usage.unbilled")}
        </p>
      ) : (
        <div className="hz-context__cost" data-testid="context-usage-cost">
          <dl className="hz-context__figures">
            <Figure label={t("page.context.usage.cost")} value={costText(cost)} />
          </dl>
          <p className="hz-context__note">{t("page.context.usage.costNote")}</p>
        </div>
      )}

      <div className="hz-context__secondary">
        <p className="hz-context__note" data-testid="context-usage-dimension">
          {t("page.context.usage.dimension")}
        </p>
        <p className="hz-context__note" data-testid="context-usage-run-dimension">
          {runDimensionText(t, usage.includesPerRun)}
        </p>
      </div>
    </>
  );
}
