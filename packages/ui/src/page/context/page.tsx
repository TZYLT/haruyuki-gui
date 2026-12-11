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
 * ## The sections
 *
 * 1. share -- the engine's figure, the ceiling and the percentage. The strip and
 *    the three figures it measures are one primary group, and the qualifiers --
 *    what the total counts, and which layer supplied the ceiling -- sit below
 *    that group as secondary lines rather than as a fourth figure;
 * 2. parts -- the three-way estimate, `system` including memory, drawn as one bar
 *    over the engine's own total and one legend row per component, with the
 *    estimate marker and sentence beside the breakdown they qualify;
 * 3. usage -- the aggregate the engine's usage receipt reported, the four billed
 *    buckets it is the sum of, and the engine's own cost estimate when it priced
 *    the reading;
 * 4. quota -- the ChatGPT plan usage the account reported: named windows, the
 *    credits beside them and the spend limit, or the state that explains why
 *    there is no figure to draw;
 * 5. pending -- what this conversation has registered but not applied, stated
 *    apart from the token figures because it is a different question;
 * 6. compaction -- one entry that opens the delivered panel.
 *
 * The body draws no page title. A native tab -- a dock panel, an editor tab --
 * already names the page it holds, so a heading here would print the same words
 * twice and leave a screen-reader user with two page titles.
 *
 * The last three sections are injected wholesale, and each carries its own
 * `hidden` arm: the page draws no section for a route its host does not have.
 * This page reads no engine call, opens no socket and starts no compaction: a
 * page that decided to read would be a second subscription to keep in step with
 * the host's, and a page that started a compaction would be a second
 * implementation of a panel that already exists.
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
 *   sentence say what is estimated, beside the three-part breakdown it qualifies,
 *   because that is the figure the estimate describes. With no breakdown drawn
 *   there is nothing to qualify, so the page states the absence and marks
 *   nothing.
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
 * Loading draws a skeleton of the real shape -- a strip, three figures, a bar and
 * its legend -- rather than one grey block, so the layout does not jump when the
 * figures arrive. Empty explains why there is nothing and what produces figures.
 * Error quotes the engine and offers a retry only when the host has one.
 * Unavailable draws no numbers at all: a surface that cannot read this must not
 * look like a conversation that used nothing.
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
  type ContextPageParams,
  type ContextConversation,
  type ContextPageView,
  type ContextReading,
  type UsageState,
} from "./contract.js";
import { Figure, percentText, tokensText } from "./figure.js";
import { MemfsSection } from "./memfs-section.js";
import { CONTEXT_MEMFS_HIDDEN, type ContextMemfsState } from "./memfs.js";
import { PartsSection } from "./parts-section.js";
import { PendingSection } from "./pending-section.js";
import { CONTEXT_PENDING_HIDDEN, type ContextPendingState } from "./pending.js";
import { useContextPageInjection } from "./provider.js";
import { QuotaSection } from "./quota-section.js";
import { CONTEXT_QUOTA_HIDDEN, type ContextQuotaState } from "./quota.js";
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
 * The share section of a view that has one.
 *
 * The strip is driven by `used ÷ limit` alone. The three-part estimate is *not*
 * its fill and is never its denominator: the estimate's sum differs from the
 * reported total in both directions, because cache reads and output count in the
 * total only, so a strip filled with the three would claim an addition that does
 * not hold. The estimate gets its own bar in the next section, scaled by that
 * same reported total.
 *
 * The strip and the three figures it measures are drawn as one primary group, so
 * "how much / out of what / how full" is one glance. The sentence about what the
 * total counts and the layer that supplied the ceiling follow as qualifiers: they
 * describe the figures without measuring anything, which is why they are not
 * cells of the same grid.
 *
 * @param props the view to draw
 * @returns the strip and the figures
 */
function ShareSection({ view }: { readonly view: ContextPageView }): ReactElement {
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

  // What the figure is, in the page's own words: the engine's report also counts
  // output and cache reads, so a reader must not take it for a precise measure of
  // how full the window is.
  const note = <p className="hz-context__note">{t("page.context.ratio.usedNote")}</p>;

  // The source names which layer supplied a ceiling. With no ceiling there is no
  // layer to name, and the line would add a word without adding a fact, so it is
  // absent rather than drawn as "none".
  const sourceName = sourceLabel(t, view.source);

  return (
    <section
      className="hz-context__section"
      aria-labelledby={`${headingId}-heading`}
      data-testid="context-share"
    >
      <h2 className="hz-context__heading" id={`${headingId}-heading`}>
        {t("page.context.ratio.heading")}
      </h2>

      <div className="hz-context__primary" data-testid="context-share-primary">
        <UsageBar
          used={used}
          limit={limit}
          percentage={share}
          // The accessible name is what the strip measures, not the section it
          // sits in: a reader who lands on it should hear "share of the limit".
          label={t("page.context.ratio.percentage")}
          data-testid="context-usage-bar"
        />
        <dl className="hz-context__figures hz-context__figures--primary">
          <Figure
            label={t("page.context.ratio.used")}
            value={used === null ? t("page.context.ratio.notReported") : tokensText(t, used)}
            unknown={!usedKnown}
          />
          <Figure
            label={t("page.context.ratio.limit")}
            value={limitKnown ? tokensText(t, limit) : t("page.context.ratio.limitUnknown")}
            unknown={!limitKnown}
          />
          {/* No ceiling means no percentage: the row is absent rather than drawn
              as an unknown or a zero, because a percentage row is the claim that
              there is something to be a percentage of. */}
          {limitKnown ? (
            <Figure
              label={t("page.context.ratio.percentage")}
              value={share === null ? t("page.context.ratio.notReported") : percentText(t, share)}
              unknown={share === null}
            />
          ) : null}
        </dl>
      </div>

      <div className="hz-context__secondary">
        {note}
        {limitKnown ? (
          <p className="hz-context__meta" data-testid="context-share-source">
            <span>{t("page.context.ratio.source")}</span>
            <span aria-hidden="true">·</span>
            <span>{sourceName}</span>
          </p>
        ) : null}
      </div>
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
      <div className="hz-context__compaction-row">
        <div className="hz-context__compaction-copy">
          <h2 className="hz-context__heading" id={`${headingId}-heading`}>
            {t("page.context.compaction.heading")}
          </h2>
          <p className="hz-context__note">{t("page.context.compaction.hint")}</p>
        </div>
        <div className="hz-context__actions">
          <Button variant="secondary" onClick={() => entry.open()}>
            {t("page.context.compaction.open")}
          </Button>
        </div>
      </div>
    </section>
  );
}

/**
 * The loading placeholder, shaped like the content it replaces.
 *
 * A strip, the three figure cells and a bar with its legend, not one grey
 * rectangle: a skeleton whose shape differs from the content causes the layout
 * jump it exists to prevent.
 *
 * @returns the placeholder
 */
function LoadingBody(): ReactElement {
  return (
    <div className="hz-context" data-testid="context-loading">
      <section className="hz-context__section">
        <Skeleton width="40%" height={20} data-testid="context-loading-heading" />
        <Skeleton width="100%" height={12} radius="md" data-testid="context-loading-bar" />
        <div className="hz-context__figures">
          {Array.from({ length: 3 }, (_, index) => (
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
 * @param usage the cost section's state
 * @param quota the plan quota section's state
 * @param pending the pending-changes section's state
 * @param memfs the memory-statistics section's state
 * @param conversation whether the tab names a conversation
 * @returns the body of the page
 */
function readingBody(
  reading: ContextReading,
  retry: (() => void) | undefined,
  landing: UsageLanding,
  usage: UsageState,
  quota: ContextQuotaState,
  pending: ContextPendingState,
  memfs: ContextMemfsState,
  conversation: ContextConversation | undefined,
): ReactElement {
  switch (reading.status) {
    case "loading":
      return <LoadingBody />;
    case "empty":
      return (
        <EmptyBody
          usage={usage}
          quota={quota}
          pending={pending}
          memfs={memfs}
          landing={landing}
          conversation={conversation}
          {...(retry === undefined ? {} : { retry })}
        />
      );
    case "error":
      return (
        <ErrorBody detail={reading.detail} {...(retry === undefined ? {} : { onRetry: retry })} />
      );
    case "unavailable":
      // Two different facts arrive as "unavailable", and only the page holds both
      // halves needed to tell them apart. A tab with no conversation had nothing
      // to ask, so the store publishes "unavailable" without any read having
      // failed: that is "this window is not bound", and the page's own
      // conversation-less arm states it. A tab that DOES name a conversation and
      // still got nothing is a surface that cannot read this, which is the arm
      // that must not claim a conversation.
      return conversation === "none" ? (
        <EmptyBody
          usage={usage}
          quota={quota}
          pending={pending}
          memfs={memfs}
          landing={landing}
          conversation={conversation}
          {...(retry === undefined ? {} : { retry })}
        />
      ) : (
        <UnavailableBody />
      );
    case "ready":
      return <ReadyBody view={reading.view} landing={landing} />;
  }
}

/**
 * Nothing to show about one conversation, and what the page can still say.
 *
 * Two different situations land here and they must not read the same way. When
 * the conversation reported no figures, the sentence says what produces them, so
 * the reader knows whether to wait or to send a message. When no conversation is
 * named at all - the page was opened from a row that could not vouch for one -
 * the page has nothing to report about a conversation and should not claim one
 * exists: the cost section is scoped to the agent, not to a conversation, so it
 * is drawn on its own and the sentence says so.
 *
 * The cost and the plan quota are the figures this page holds without a
 * conversation - both are the agent's, not a conversation's - so they are drawn
 * only in the conversation-less arm. The pending report is the opposite case: it
 * is about one conversation, so it is drawn here whatever the arm, and a host
 * with no conversation to ask about supplies its `hidden` state.
 *
 * Every section is drawn only when the host supplied more than its `hidden`
 * arm, which is the treatment for a host whose capability is not ready.
 *
 * @param props the sections' states and where the request asked to land
 * @returns the empty state
 */
function EmptyBody({
  usage,
  quota,
  pending,
  memfs,
  landing,
  conversation,
  retry,
}: {
  readonly usage: UsageState;
  readonly quota: ContextQuotaState;
  readonly pending: ContextPendingState;
  readonly memfs: ContextMemfsState;
  readonly landing: UsageLanding;
  readonly conversation: ContextConversation | undefined;
  readonly retry?: () => void;
}): ReactElement {
  const t = useT();
  // The cost-only arm is the one with no conversation to report on. A tab that is
  // told it names one says so even when its reading is empty, so the sentence
  // keeps pointing at that conversation.
  //
  // Both sentences are chosen here rather than inline in the JSX: the i18n gate
  // reads references from literal `t("key")` calls, so a key computed inside the
  // element is a key it cannot see and reports as unused.
  const costOnly = conversation === "none";
  const title = costOnly ? t("page.context.costOnly.title") : t("page.context.empty.title");
  const description = costOnly
    ? t("page.context.costOnly.description")
    : t("page.context.empty.description");

  return (
    <div className="hz-context">
      <EmptyState
        title={title}
        description={description}
        icon="clock"
        data-testid="context-empty"
      />
      {costOnly && usage.status !== "hidden" ? (
        <UsageSection usage={usage} landing={landing} />
      ) : null}
      {costOnly ? (
        <QuotaSection quota={quota} {...(retry === undefined ? {} : { onRetry: retry })} />
      ) : null}
      {costOnly ? <MemfsSection memfs={memfs} /> : null}
      <PendingSection pending={pending} />
    </div>
  );
}

/**
 * A read that failed, quoted and retryable.
 *
 * @param props the engine's text and the optional retry
 * @returns the error state
 */
function ErrorBody({
  detail,
  onRetry,
}: {
  readonly detail: string;
  readonly onRetry?: () => void;
}): ReactElement {
  const t = useT();

  return (
    <div className="hz-context">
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
 * @returns the unavailable state
 */
function UnavailableBody(): ReactElement {
  const t = useT();

  return (
    <div className="hz-context">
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
 * The sections for a view that has figures.
 *
 * @param props the view and where the request asked to land
 * @returns the page body
 */
function ReadyBody({
  view,
  landing,
}: {
  readonly view: ContextPageView;
  readonly landing: UsageLanding;
}): ReactElement {
  const injection = useContextPageInjection();
  const { usage, quota, pending, memfs, compaction, retry } = injection;

  return (
    <div className="hz-context">
      <ShareSection view={view} />
      <PartsSection view={view} />
      <UsageSection
        usage={usage}
        landing={landing}
        {...(retry === undefined ? {} : { onRetry: retry })}
      />
      <QuotaSection
        quota={quota ?? CONTEXT_QUOTA_HIDDEN}
        {...(retry === undefined ? {} : { onRetry: retry })}
      />
      <PendingSection pending={pending ?? CONTEXT_PENDING_HIDDEN} />
      <MemfsSection memfs={memfs ?? CONTEXT_MEMFS_HIDDEN} />
      {compaction === null ? null : <CompactionSection entry={compaction} />}
    </div>
  );
}

/**
 * The context page.
 *
 * The surface owns the scroll: this page returns normal-flow content and never
 * grows a scroller of its own. It draws no title of its own, because every host
 * that mounts it does so under a native tab that already names it.
 *
 * The params are read here and nowhere else: `section` becomes the landing the
 * usage section acts on, and the instance id becomes that section's stable id.
 * A request only lands when the page is on screen -- moving a reader's focus
 * into a hidden tab would put it somewhere they cannot see. The params also name
 * the request: an instance that is already open can be handed new params by the
 * frame, and a set of params that asks for this section again is a new landing.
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

  const injection = useContextPageInjection();
  const landing: UsageLanding = {
    sectionId: contextUsageSectionId(instanceId),
    focus: params.section === "usage" && visible,
    request: landingRequest(params),
  };
  // An absent section state is that section's own `hidden` arm, so a host that has
  // not wired a route draws nothing there instead of drawing a reading it never
  // received.
  const quota = injection.quota ?? CONTEXT_QUOTA_HIDDEN;
  const pending = injection.pending ?? CONTEXT_PENDING_HIDDEN;
  const memfs = injection.memfs ?? CONTEXT_MEMFS_HIDDEN;

  return (
    <PageSurface scroll="surface">
      {readingBody(
        injection.reading,
        injection.retry,
        landing,
        injection.usage,
        quota,
        pending,
        memfs,
        injection.conversation,
      )}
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
