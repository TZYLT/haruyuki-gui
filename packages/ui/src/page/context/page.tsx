/**
 * The context page: the figure the engine reports, its ceiling, and where the
 * context goes.
 *
 * ## What the figures are, and what they are not
 *
 * `tokens` is the engine's own report for the step. It also counts output and
 * cache reads, and a turn can report it more than once, so this page never adds
 * reports together and never presents the figure as a precise occupancy: the
 * labels say whose number it is. It also never subtracts: "remaining room" would
 * be a second number derived from one the engine may revise, and the page does
 * not print arithmetic that the host did not supply.
 *
 * ## The four sections
 *
 * 1. share -- the engine's figure, the ceiling and the percentage, drawn as one
 *    strip plus one figure each. The arrangement depends on the host's chosen
 *    presentation: `classic` keeps the qualifiers (what the total counts, and
 *    which layer supplied the ceiling) in the same grid as the figures, while
 *    `grouped` draws the strip and the three figures as one group and puts the
 *    qualifiers below it;
 * 2. parts -- the three-way estimate, `system` including memory, drawn as one bar
 *    over the engine's own total and one legend row per component. The estimate
 *    marker and sentence sit beside those figures in `grouped` and beside the
 *    total in `classic`;
 * 3. usage -- the aggregate the engine's usage receipt reported, the four billed
 *    buckets it is the sum of, and the engine's own cost estimate when it priced
 *    the reading;
 * 4. compaction -- one entry that opens the delivered panel.
 *
 * `classic` is what a host gets when it names no presentation: it is the layout
 * this page always drew, so a shell that has not asked for the grouped one is
 * never moved by a page change. Both arrangements build the same nodes from the
 * same computed figures -- the branch only decides where each node is placed --
 * so they cannot disagree about a number, a wording or an accessible name.
 *
 * The last two are injected wholesale. This page reads no engine call, opens no
 * socket and starts no compaction: a page that decided to read would be a second
 * subscription to keep in step with the host's, and a page that started a
 * compaction would be a second implementation of a panel that already exists.
 *
 * ## The honest rules, and why they live here
 *
 * - **No ceiling, no percentage.** `shareToShow` refuses to produce a share
 *   without a limit, and `UsageBar` refuses to draw one, so a malformed view
 *   cannot make a fabricated denominator reach the screen at either layer. With
 *   no ceiling the page draws the absolute figure and says the ceiling is
 *   unknown; the percentage row is not drawn at all.
 * - **The share strip is `used ÷ limit` and nothing else.** The three-part
 *   estimate is never its denominator: the three do not add up to the reported
 *   total, and they miss it in both directions, so they are never drawn as the
 *   strip's fill.
 * - **A composition bar is scaled by the measured total, never by its own sum.**
 *   The three parts and the four usage buckets are drawn as stacks, and each
 *   slice is that category's share of a figure the engine reported. A bar scaled
 *   to the sum would always look complete, which is the one thing the data does
 *   not support: the uncovered remainder stays visibly empty, and an estimate
 *   that overruns the total clips exactly as an over-100% share does.
 * - **A missing component is named.** The three parts and the four buckets are
 *   read one at a time and an absent one is called "not reported" instead of
 *   being zeroed. A report with no breakdown at all gets one sentence saying so.
 *   Zero would be a measurement; absence is not.
 * - **Two absences stay two facts.** An unknown ceiling and an unreported
 *   breakdown are separate sentences, because a reader who saw one word for both
 *   could not tell whether the engine is silent or the window is unknown.
 * - **An estimate says so.** When the view carries estimates, a badge and one
 *   sentence say what is estimated: beside the three-part breakdown in `grouped`,
 *   beside the figures in `classic`. The grouped arrangement draws it with the
 *   breakdown it qualifies, because beside the engine's total it explained a
 *   number it does not describe. With no breakdown drawn there is nothing to
 *   qualify, so the page states the absence and marks nothing.
 *
 * ## Where a request lands
 *
 * A host may open this page at a section -- the usage command does -- by passing
 * `section` in the page's params. The page then scrolls that section into view
 * and focuses it, so the reader's keyboard starts where they asked to be rather
 * than at the page's first control. No section in the params means the page
 * starts at the top and never moves the reader's focus.
 *
 * ## The four states
 *
 * Loading draws a skeleton of the real shape -- a strip, the figures, a bar and
 * its legend -- rather than one grey block, so the layout does not jump when the
 * figures arrive. The figure cells follow the presentation: four in `classic`
 * (the qualifier included), three in `grouped`. Empty explains why there is
 * nothing and what produces figures. Error quotes the engine and offers a retry
 * only when the host has one. Unavailable draws no numbers at all: a surface that
 * cannot read this must not look like a conversation that used nothing.
 *
 * ## Keyboard
 *
 * Every control on this page is a shared `Button` -- a native `<button>` -- so
 * Tab reaches it, Enter and Space run it, and the shared sheet's `:focus-visible`
 * ring is the visible focus indicator. The page adds no `outline: none`
 * anywhere, and no clickable element that is not a control. The bars are
 * pictures: nothing in them is focusable, and each one is announced through its
 * own `role="img"` summary.
 *
 * One element is focused without being a control: the section a request asked
 * the page to land on. It carries `tabIndex={-1}`, so script can focus it and Tab
 * still skips it, and it draws its own ring -- a reader who lands there has to be
 * able to see where they are.
 */

import { useId, type ReactElement } from "react";

import type { ContextView } from "@haruyuki/protocol";

import { Button, EmptyState, ErrorState, Skeleton, Tag, UsageBar } from "../../components/index.js";
import { useT } from "../../i18n/index.js";
import { PageSurface } from "../PageSurface.js";
import type { PageDefinition, PageProps } from "../types.js";

import {
  contextInstanceKey,
  contextUsageSectionId,
  shareToShow,
  type ContextPageInjection,
  type ContextPageParams,
  type ContextPagePresentation,
  type ContextPageView,
  type ContextReading,
} from "./contract.js";
import { Figure, percentText, tokensText } from "./figure.js";
import { PartsSection } from "./parts-section.js";
import { useContextPageInjection } from "./provider.js";
import { ensureContextPageStyles } from "./styles.js";
import { landingRequest, UsageSection, type UsageLanding } from "./usage-section.js";

/** The page id this definition answers to; the frozen catalogue already lists it. */
export const CONTEXT_PAGE_ID = "context" as const;

/**
 * The name of the layer that supplied the ceiling.
 *
 * `none` is in the switch on purpose: "no layer could supply a ceiling" is an
 * answer, and it is the one that explains why the percentage is absent.
 *
 * @param t the translator
 * @param source the ceiling's source
 * @returns its name
 */
function sourceLabel(t: ReturnType<typeof useT>, source: ContextView["source"]): string {
  switch (source) {
    case "conversation-override":
      return t("page.context.source.conversation");
    case "agent-config":
      return t("page.context.source.agent");
    case "model-catalog":
      return t("page.context.source.model");
    case "none":
      return t("page.context.source.none");
  }
}

/**
 * The presentation a host chose, or the shared default.
 *
 * `classic` is the default on purpose: a host that supplied an injection before
 * this choice existed, or one that simply has no opinion, must get exactly the
 * layout it drew before. The grouped arrangement is entered only by a host that
 * names it.
 *
 * @param injection the host's injection
 * @returns the arrangement to draw
 */
function presentationOf(injection: ContextPageInjection): ContextPagePresentation {
  return injection.presentation ?? "classic";
}

/**
 * The share section of a view that has one.
 *
 * The strip is driven by `used ÷ limit` alone. The three-part estimate is *not*
 * its fill and is never its denominator: the estimate's sum differs from the
 * reported total in both directions, because cache reads and output count in the
 * total only, so a strip filled with the three would claim an addition that does
 * not hold. The estimate gets its own bar in the next section, scaled by that
 * same reported total.
 *
 * ## One reading, two arrangements
 *
 * The numbers are computed and formatted once, and the nodes built from them are
 * the same nodes in both arrangements; only where they sit changes. `classic`
 * -- the default -- draws the strip, the note and one grid of four cells (the
 * source included), then the estimate marker. `grouped` draws the strip and the
 * three figures it measures as one group and puts the note and the source below
 * it as qualifiers. Because the branch runs after the figures are built, neither
 * arrangement can print a different number for the same view.
 *
 * @param props the view and the chosen arrangement
 * @returns the strip and the figures
 */
function ShareSection({
  view,
  presentation,
}: {
  readonly view: ContextPageView;
  readonly presentation: ContextPagePresentation;
}): ReactElement {
  const t = useT();
  const headingId = useId();
  const share = shareToShow(view);
  const used = view.tokens;
  const limit = view.limit;
  // One predicate for "this reading has a ceiling", and it is the strip's own: a
  // zero or negative ceiling is not a ceiling to divide by, which is what
  // `UsageBar` and the chip both enforce. Testing only for `null` made this page
  // print `0 tokens` and a source row for a view whose percentage row, bar and
  // chip all said the ceiling was never reported.
  const limitKnown = limit !== null && limit > 0;
  const usedKnown = used !== null;

  // The nodes are built once, before the arrangement chooses their placement:
  // both presentations therefore format the same view with the same rules.
  const strip = (
    <UsageBar
      used={used}
      limit={limit}
      percentage={share}
      // The accessible name is what the strip measures, not the section it
      // sits in: a reader who lands on it should hear "share of the limit".
      label={t("page.context.ratio.percentage")}
      data-testid="context-usage-bar"
    />
  );

  const usedFigure = (
    <Figure
      label={t("page.context.ratio.used")}
      value={used === null ? t("page.context.ratio.notReported") : tokensText(t, used)}
      unknown={!usedKnown}
    />
  );

  const limitFigure = (
    <Figure
      label={t("page.context.ratio.limit")}
      value={limitKnown ? tokensText(t, limit) : t("page.context.ratio.limitUnknown")}
      unknown={!limitKnown}
    />
  );

  // No ceiling means no percentage: the row is absent rather than drawn as an
  // unknown or a zero, because a percentage row is the claim that there is
  // something to be a percentage of.
  const percentageFigure = limitKnown ? (
    <Figure
      label={t("page.context.ratio.percentage")}
      value={share === null ? t("page.context.ratio.notReported") : percentText(t, share)}
      unknown={share === null}
    />
  ) : null;

  // What the figure is, in the page's own words: the engine's report also counts
  // output and cache reads, so a reader must not take it for a precise measure of
  // how full the window is.
  const note = <p className="hz-context__note">{t("page.context.ratio.usedNote")}</p>;

  // The source names which layer supplied a ceiling, resolved once: each
  // arrangement places it differently, but both print the same name. With no
  // ceiling there is no layer to name, and either node would add a word without
  // adding a fact, so both are absent rather than drawn as "none".
  const sourceName = sourceLabel(t, view.source);

  const sourceFigure = limitKnown ? (
    <Figure label={t("page.context.ratio.source")} value={sourceName} numeric={false} />
  ) : null;

  const sourceLine = limitKnown ? (
    <p className="hz-context__meta" data-testid="context-share-source">
      <span>{t("page.context.ratio.source")}</span>
      <span aria-hidden="true">·</span>
      <span>{sourceName}</span>
    </p>
  ) : null;

  // The estimate marker is drawn by the share section in the classic arrangement
  // and by the three-part breakdown in the grouped one. It is built here only in
  // the branch that places it, so the other arrangement does not carry a second
  // copy of the same claim.
  const estimateNotes = view.estimated ? (
    <div className="hz-context__notes">
      <Tag text={t("page.context.ratio.estimated")} data-testid="context-estimated-tag" />
      <p className="hz-context__note">{t("page.context.ratio.estimatedNote")}</p>
    </div>
  ) : null;

  return (
    <section
      className="hz-context__section"
      aria-labelledby={`${headingId}-heading`}
      data-testid="context-share"
    >
      <h2 className="hz-context__heading" id={`${headingId}-heading`}>
        {t("page.context.ratio.heading")}
      </h2>

      {presentation === "grouped" ? (
        <>
          {/* One visual group: the strip and the three figures it measures. Drawn
              together so "how much / out of what / how full" is one glance; the
              qualifiers below are not part of it. */}
          <div className="hz-context__primary" data-testid="context-share-primary">
            {strip}
            <dl className="hz-context__figures hz-context__figures--primary">
              {usedFigure}
              {limitFigure}
              {percentageFigure}
            </dl>
          </div>

          <div className="hz-context__secondary">
            {note}
            {sourceLine}
          </div>
        </>
      ) : (
        <>
          {strip}
          {note}
          <dl className="hz-context__figures">
            {usedFigure}
            {limitFigure}
            {percentageFigure}
            {sourceFigure}
          </dl>
          {estimateNotes}
        </>
      )}
    </section>
  );
}

/**
 * The compaction entry.
 *
 * One button into the delivered panel. The page does not know what a cut is, and
 * the sentence above the button says where the work happens so the reader knows
 * this is a doorway rather than an action.
 *
 * @param props the injected entry
 * @returns the section
 */
function CompactionSection({ entry }: { readonly entry: { open(): void } }): ReactElement {
  const t = useT();
  const headingId = useId();

  return (
    <section className="hz-context__section" aria-labelledby={`${headingId}-heading`}>
      <h2 className="hz-context__heading" id={`${headingId}-heading`}>
        {t("page.context.compaction.heading")}
      </h2>
      <p className="hz-context__note">{t("page.context.compaction.hint")}</p>
      <div className="hz-context__actions">
        <Button variant="secondary" onClick={() => entry.open()}>
          {t("page.context.compaction.open")}
        </Button>
      </div>
    </section>
  );
}

/**
 * The loading placeholder, shaped like the content it replaces.
 *
 * A strip, the figure cells -- four in `classic`, three in `grouped` -- and a bar
 * with its legend, not one grey rectangle: a skeleton whose shape differs from
 * the content causes the layout jump it exists to prevent.
 *
 * @param props the arrangement the page will draw
 * @returns the placeholder
 */
function LoadingBody({
  presentation,
}: {
  readonly presentation: ContextPagePresentation;
}): ReactElement {
  const figures = presentation === "grouped" ? 3 : 4;

  return (
    <div className="hz-context" data-testid="context-loading" data-presentation={presentation}>
      <section className="hz-context__section">
        <Skeleton width="40%" height={20} data-testid="context-loading-heading" />
        <Skeleton width="100%" height={12} radius="md" data-testid="context-loading-bar" />
        <div className="hz-context__figures">
          {Array.from({ length: figures }, (_, index) => (
            <div className="hz-context__figure" key={index}>
              <Skeleton width="60%" height={12} />
              <Skeleton width="80%" height={20} />
            </div>
          ))}
        </div>
      </section>

      <section className="hz-context__section">
        <Skeleton width="35%" height={20} />
        <Skeleton width="100%" height={16} radius="md" />
        <Skeleton width="100%" height={16} count={3} data-testid="context-loading-parts" />
      </section>
    </div>
  );
}

/**
 * Render the body for one reading.
 *
 * @param reading the reading the host supplied
 * @param retry the host's re-read, when it has one
 * @param landing where the request asked the page to land
 * @param presentation the arrangement the host asked for
 * @returns the body of the page
 */
function readingBody(
  reading: ContextReading,
  retry: (() => void) | undefined,
  landing: UsageLanding,
  presentation: ContextPagePresentation,
): ReactElement {
  switch (reading.status) {
    case "loading":
      return <LoadingBody presentation={presentation} />;
    case "empty":
      return <EmptyBody presentation={presentation} />;
    case "error":
      return (
        <ErrorBody
          detail={reading.detail}
          presentation={presentation}
          {...(retry === undefined ? {} : { onRetry: retry })}
        />
      );
    case "unavailable":
      return <UnavailableBody presentation={presentation} />;
    case "ready":
      return <ReadyBody view={reading.view} landing={landing} presentation={presentation} />;
  }
}

/**
 * Nothing to show, and why.
 *
 * An empty context is not a failure and not a zero: the sentence says what
 * produces figures, so the reader knows whether to wait or to send a message.
 *
 * @param props the arrangement the page was mounted with
 * @returns the empty state
 */
function EmptyBody({
  presentation,
}: {
  readonly presentation: ContextPagePresentation;
}): ReactElement {
  const t = useT();

  return (
    <div className="hz-context" data-presentation={presentation}>
      <EmptyState
        title={t("page.context.empty.title")}
        description={t("page.context.empty.description")}
        icon="clock"
        data-testid="context-empty"
      />
    </div>
  );
}

/**
 * A read that failed, quoted and retryable.
 *
 * @param props the engine's text, the optional retry, and the arrangement
 * @returns the error state
 */
function ErrorBody({
  detail,
  onRetry,
  presentation,
}: {
  readonly detail: string;
  readonly onRetry?: () => void;
  readonly presentation: ContextPagePresentation;
}): ReactElement {
  const t = useT();

  return (
    <div className="hz-context" data-presentation={presentation}>
      <ErrorState
        title={t("page.context.error.title")}
        detail={detail}
        data-testid="context-error"
        {...(onRetry === undefined ? {} : { onRetry })}
      />
    </div>
  );
}

/**
 * A surface that cannot read this at all.
 *
 * No numbers, no skeleton, no retry that would fail again: the state says the
 * figures are unavailable and why, which is the only honest drawing of "nobody
 * told me".
 *
 * @param props the arrangement the page was mounted with
 * @returns the unavailable state
 */
function UnavailableBody({
  presentation,
}: {
  readonly presentation: ContextPagePresentation;
}): ReactElement {
  const t = useT();

  return (
    <div className="hz-context" data-presentation={presentation}>
      <EmptyState
        title={t("page.context.unavailable.title")}
        description={t("page.context.unavailable.description")}
        icon="lock"
        data-testid="context-unavailable"
      />
    </div>
  );
}

/**
 * The four sections for a view that has figures.
 *
 * @param props the view, where the request asked to land, and the arrangement
 * @returns the page body
 */
function ReadyBody({
  view,
  landing,
  presentation,
}: {
  readonly view: ContextPageView;
  readonly landing: UsageLanding;
  readonly presentation: ContextPagePresentation;
}): ReactElement {
  const injection = useContextPageInjection();
  const { usage, compaction, retry } = injection;

  return (
    <div className="hz-context" data-presentation={presentation}>
      <ShareSection view={view} presentation={presentation} />
      <PartsSection view={view} presentation={presentation} />
      <UsageSection
        usage={usage}
        landing={landing}
        {...(retry === undefined ? {} : { onRetry: retry })}
      />
      {compaction === null ? null : <CompactionSection entry={compaction} />}
    </div>
  );
}

/**
 * The context page.
 *
 * The title comes from the catalogue, so the tab and the heading agree in both
 * languages. The surface owns the scroll: this page returns normal-flow content
 * and never grows a scroller of its own.
 *
 * The params are read here and nowhere else: `section` becomes the landing the
 * usage section acts on, and the instance id becomes that section's stable id.
 * A request only lands when the page is on screen -- moving a reader's focus
 * into a hidden tab would put it somewhere they cannot see. The params also name
 * the request: an instance that is already open can be handed new params by the
 * frame, and a set of params that asks for this section again is a new landing.
 *
 * The arrangement is the host's choice, not the params': persisted layout data
 * must not be able to move a shell onto a presentation it did not ask for.
 *
 * @param props the frame's props for this instance
 * @returns the page
 */
export function ContextPage({
  params,
  visible,
  instanceId,
}: PageProps<ContextPageParams>): ReactElement {
  ensureContextPageStyles();

  const t = useT();
  const injection = useContextPageInjection();
  const presentation = presentationOf(injection);
  const landing: UsageLanding = {
    sectionId: contextUsageSectionId(instanceId),
    focus: params.section === "usage" && visible,
    request: landingRequest(params),
  };

  return (
    <PageSurface title={t("page.context.title")} scroll="surface">
      {readingBody(injection.reading, injection.retry, landing, presentation)}
    </PageSurface>
  );
}

/** Registration for the context page. */
export const contextPage: PageDefinition<ContextPageParams> = {
  id: CONTEXT_PAGE_ID,
  titleKey: "page.context.title",
  icon: "info",
  allowMultiple: true,
  instanceKey: contextInstanceKey,
  component: ContextPage,
};
