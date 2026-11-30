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
 * 1. share -- the engine's figure, the ceiling, the percentage and which layer
 *    supplied the ceiling, drawn as one strip plus one figure each;
 * 2. parts -- the three-way estimate, `system` including memory;
 * 3. usage -- the aggregate the engine's usage receipt reported;
 * 4. compaction -- one entry that opens the delivered panel.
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
 * - **The strip is `used ÷ limit` and nothing else.** The three-part estimate is
 *   never its denominator and never a stacked fill: the three do not add up to
 *   the reported total, and they miss it in both directions, so a stack would
 *   claim a partition that does not hold.
 * - **A missing component is named.** The three parts are read one at a time and
 *   an absent one is called "not reported" instead of being zeroed. A report
 *   with no breakdown at all gets one sentence saying so. Zero would be a
 *   measurement; absence is not.
 * - **Two absences stay two facts.** An unknown ceiling and an unreported
 *   breakdown are separate sentences, because a reader who saw one word for both
 *   could not tell whether the engine is silent or the window is unknown.
 * - **An estimate says so.** When the view carries estimates, a badge and one
 *   sentence say what is estimated, because a reader who takes an estimate for a
 *   measurement draws the wrong conclusion about their remaining room.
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
 * Loading draws a skeleton of the real shape -- a strip, four figure cells, three
 * part rows -- rather than one grey block, so the layout does not jump when the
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
 * anywhere, and no clickable element that is not a control.
 *
 * One element is focused without being a control: the section a request asked
 * the page to land on. It carries `tabIndex={-1}`, so script can focus it and Tab
 * still skips it, and it draws its own ring -- a reader who lands there has to be
 * able to see where they are.
 */

import { useEffect, useId, useRef, type ReactElement } from "react";

import type { ContextView } from "@haruyuki/protocol";

import { Button, EmptyState, ErrorState, Skeleton, Tag, UsageBar } from "../../components/index.js";
import { useT } from "../../i18n/index.js";
import { PageSurface } from "../PageSurface.js";
import type { PageDefinition, PageProps } from "../types.js";

import {
  CONTEXT_PART_NAMES,
  contextInstanceKey,
  contextUsageSectionId,
  missingParts,
  partFigure,
  partShareOf,
  printedPercent,
  shareToShow,
  type ContextPageParams,
  type ContextPageView,
  type ContextPartName,
  type ContextReading,
  type UsageState,
} from "./contract.js";
import { useContextPageInjection } from "./provider.js";
import { ensureContextPageStyles } from "./styles.js";

/** The page id this definition answers to; the frozen catalogue already lists it. */
export const CONTEXT_PAGE_ID = "context" as const;

/**
 * One part's name.
 *
 * A switch rather than a table from the part to its catalogue id: the catalogue
 * gate only counts a literal reference, so a table would leave these keys looking
 * declared-but-unused, and the alternative -- repeating the literal at each call
 * site -- is the second spelling this indirection exists to avoid.
 *
 * @param t the translator
 * @param name the component
 * @returns its name
 */
function partLabel(t: ReturnType<typeof useT>, name: ContextPartName): string {
  switch (name) {
    case "system":
      return t("page.context.parts.system");
    case "tools":
      return t("page.context.parts.tools");
    case "messages":
      return t("page.context.parts.messages");
  }
}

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
 * Render a count through the catalogue, so the digits and the noun stay one
 * message and a translation decides both.
 *
 * @param t the translator
 * @param value a token count
 * @returns the formatted sentence
 */
function tokensText(t: ReturnType<typeof useT>, value: number): string {
  return t("page.context.unit.tokens", { value });
}

/**
 * Render a share through the catalogue.
 *
 * Rounded by `printedPercent`, the contract's own rule, rather than here: the
 * context chip prints the same share and imports the same function, so the two
 * texts cannot drift apart. See that function for why the rounding is outside
 * the message and why the value is not clipped.
 *
 * @param t the translator
 * @param value a percentage, 0-100 or above
 * @returns the formatted sentence
 */
function percentText(t: ReturnType<typeof useT>, value: number): string {
  return t("page.context.unit.percent", { value: printedPercent(value) });
}

/**
 * One label/value pair.
 *
 * A `<dl>` with a wrapper per pair: the label is the term and the figure is the
 * definition, which is what these are. The `unknown` flag is a markup-level
 * marker so the stylesheet can set "not reported" apart from a measured figure
 * without the component guessing from the text.
 *
 * @param props the pair and whether its figure is a figure at all
 * @returns one figure cell
 */
function Figure({
  label,
  value,
  unknown = false,
  numeric = true,
}: {
  readonly label: string;
  readonly value: string;
  readonly unknown?: boolean;
  /** Whether the value is a number, which is set in the code face. */
  readonly numeric?: boolean;
}): ReactElement {
  return (
    <div className="hz-context__figure" data-numeric={numeric ? "true" : "false"}>
      <dt className="hz-context__label">{label}</dt>
      <dd className="hz-context__value" data-unknown={unknown ? "true" : undefined}>
        {value}
      </dd>
    </div>
  );
}

/**
 * The share section of a view that has one.
 *
 * The strip is driven by `used ÷ limit` alone. The three-part estimate is *not*
 * a stack under it and is never its denominator: the estimate's sum differs from
 * the reported total in both directions, because cache reads and output count in
 * the total only, so drawing the three as a stacked bar would claim an addition
 * that does not hold.
 *
 * @param props the view, the translator
 * @returns the strip and the figures
 */
function ShareSection({
  view,
  estimated,
}: {
  readonly view: ContextPageView;
  readonly estimated: boolean;
}): ReactElement {
  const t = useT();
  const headingId = useId();
  const share = shareToShow(view);
  const used = view.tokens;
  const limit = view.limit;
  const limitKnown = limit !== null;
  const usedKnown = used !== null;

  return (
    <section
      className="hz-context__section"
      aria-labelledby={`${headingId}-heading`}
      data-testid="context-share"
    >
      <h2 className="hz-context__heading" id={`${headingId}-heading`}>
        {t("page.context.ratio.heading")}
      </h2>

      <UsageBar
        used={used}
        limit={limit}
        percentage={share}
        // The accessible name is what the strip measures, not the section it
        // sits in: a reader who lands on it should hear "share of the limit".
        label={t("page.context.ratio.percentage")}
        data-testid="context-usage-bar"
      />

      {/* What the figure is, in the page's own words: the engine's report also
          counts output and cache reads, so a reader must not take it for a
          precise measure of how full the window is. */}
      <p className="hz-context__note">{t("page.context.ratio.usedNote")}</p>

      <dl className="hz-context__figures">
        <Figure
          label={t("page.context.ratio.used")}
          value={used === null ? t("page.context.ratio.notReported") : tokensText(t, used)}
          unknown={!usedKnown}
        />
        <Figure
          label={t("page.context.ratio.limit")}
          value={limit === null ? t("page.context.ratio.limitUnknown") : tokensText(t, limit)}
          unknown={!limitKnown}
        />
        {/* No ceiling means no percentage: the row is absent rather than drawn as
            an unknown or a zero, because a percentage row is the claim that
            there is something to be a percentage of. */}
        {limitKnown ? (
          <Figure
            label={t("page.context.ratio.percentage")}
            value={share === null ? t("page.context.ratio.notReported") : percentText(t, share)}
            unknown={share === null}
          />
        ) : null}
        {/* The source names which layer supplied a ceiling. With no ceiling there
            is no layer to name, and the row would add a word without adding a
            fact, so it is absent rather than drawn as "none". */}
        {limitKnown ? (
          <Figure
            label={t("page.context.ratio.source")}
            value={sourceLabel(t, view.source)}
            numeric={false}
          />
        ) : null}
      </dl>

      {estimated ? (
        <div className="hz-context__notes">
          <Tag text={t("page.context.ratio.estimated")} data-testid="context-estimated-tag" />
          <p className="hz-context__note">{t("page.context.ratio.estimatedNote")}</p>
        </div>
      ) : null}
    </section>
  );
}

/**
 * The three-way breakdown.
 *
 * Each part is read on its own so a report carrying two of the three names the
 * third instead of zeroing it, and each row carries its own share of the
 * reported total. That share is a ratio against `tokens`, never against the sum
 * of the three: the total also carries output and cache reads, so the sum is
 * neither the total nor consistently larger than it. The sentence under the rows
 * says so, because a reader who assumes the three add up would do arithmetic
 * that does not hold.
 *
 * Which components were reported is read from the group itself, one name at a
 * time: a key the view does not carry keeps its label while its cell says it was
 * not reported, and a key that carries a measured zero still draws that zero.
 *
 * No stacked bar is drawn for the same reason: a stack claims that its segments
 * partition a whole, and these three do not partition anything.
 *
 * @param props the view
 * @returns the three rows and the difference note
 */
function PartsSection({ view }: { readonly view: ContextPageView }): ReactElement {
  const t = useT();
  const headingId = useId();
  const { parts, tokens } = view;
  // The components the view does not carry, in reading order.
  const unreported = new Set(missingParts(parts));
  // Cells that carry a figure. The difference sentence is only true beside
  // figures: with nothing reported there is nothing that could fail to add up.
  const reported = CONTEXT_PART_NAMES.filter(
    (name) => !unreported.has(name) && partFigure(parts, name) !== null,
  );

  return (
    <section className="hz-context__section" aria-labelledby={`${headingId}-heading`}>
      <h2 className="hz-context__heading" id={`${headingId}-heading`}>
        {t("page.context.parts.heading")}
      </h2>

      {/* A report with no breakdown at all is its own sentence: three rows each
          saying "not reported" would repeat the same fact. A report that
          answered with filled-in zeroes is still a report about these three
          components, so it is drawn as three rows and the cells say which ones
          the report was silent about. */}
      {parts === null ? (
        <p className="hz-context__note" data-testid="context-parts-missing">
          {t("page.context.parts.absent")}
        </p>
      ) : (
        <ul className="hz-context__parts" data-testid="context-parts">
          {CONTEXT_PART_NAMES.map((name) => {
            const figure = unreported.has(name) ? null : partFigure(parts, name);
            const share = partShareOf(tokens, figure);

            return (
              <li className="hz-context__part" key={name} data-part={name}>
                <span className="hz-context__part-label">{partLabel(t, name)}</span>
                <span className="hz-context__part-figures">
                  <span
                    className="hz-context__part-value"
                    data-unknown={figure === null ? "true" : undefined}
                  >
                    {/* The row's own label already names the component, so the
                        figure cell only has to say it was not reported; writing
                        the name twice would read as two separate gaps. */}
                    {figure === null ? t("page.context.ratio.notReported") : tokensText(t, figure)}
                  </span>
                  {share === null ? null : (
                    <span className="hz-context__part-share">{percentText(t, share)}</span>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}

      {/* The difference sentence only makes sense beside the three figures: with
          no breakdown there is nothing that could fail to add up, and showing it
          would explain an absence instead of stating it. */}
      {reported.length === 0 ? null : (
        <p className="hz-context__note">{t("page.context.parts.difference")}</p>
      )}
    </section>
  );
}

/**
 * Where a request asked the page to land: the section's id, whether to take
 * focus there, and which request this render belongs to.
 *
 * The three travel together because they are one answer: a landing that scrolled
 * without an id would be untestable, an id nobody scrolls to would be a fragment
 * target with no command behind it, and a request with no identity could not tell
 * a second landing from the same one drawn again.
 */
type UsageLanding = {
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
function landingRequest(value: unknown): string {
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
 * `hidden` draws nothing at all: a host whose usage capability is not ready must
 * not show a disabled control or a promise of one. The remaining arms mirror the
 * page's own four states, scoped to this section.
 *
 * ## Why this section can be focused
 *
 * A request may open the page at this section, and scrolling alone would leave
 * the keyboard where it was -- in the composer that typed the command -- so the
 * next Tab would walk from the page's first control instead of from here. The
 * section therefore takes focus once, when the request asked for it and the page
 * is on screen, and carries an id that does not change across mounts so a host
 * or a test can name it without reading a generated one.
 *
 * @param props the injected state, the optional retry, and where to land
 * @returns the section, or `null` when the host hid it
 */
function UsageSection({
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
  // request has landed yet; a render whose params ask for no landing forgets the
  // previous one, so a reader who leaves this section and asks for it again gets
  // a new landing, while merely drawing the page again does not.
  const landed = useRef<string | null>(null);

  // No dependency list on purpose: whether a render is a new request is what the
  // guard below answers, and the params value it compares is a fresh record on
  // every render. The section can also be absent while the host has no figures
  // yet -- the landing must still happen when it appears, which is why this
  // effect also watches `usage.status` by running after every render.
  useEffect(() => {
    if (!landing.focus) {
      landed.current = null;
      return;
    }

    if (landed.current === landing.request) return;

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
      <h2 className="hz-context__heading" id={`${headingId}-heading`}>
        {t("page.context.usage.heading")}
      </h2>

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

      {usage.status === "ready" ? (
        <dl className="hz-context__figures">
          <Figure label={t("page.context.usage.total")} value={tokensText(t, usage.total)} />
          {usage.includesPerRun === null ? null : (
            <Figure
              label={t("page.context.usage.scope")}
              value={
                usage.includesPerRun
                  ? t("page.context.usage.includesPerRun")
                  : t("page.context.usage.excludesPerRun")
              }
              numeric={false}
            />
          )}
        </dl>
      ) : null}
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
 * Four figure cells and three part rows, not one grey rectangle: a skeleton whose
 * shape differs from the content causes the layout jump it exists to prevent.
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
          {Array.from({ length: 4 }, (_, index) => (
            <div className="hz-context__figure" key={index}>
              <Skeleton width="60%" height={12} />
              <Skeleton width="80%" height={20} />
            </div>
          ))}
        </div>
      </section>

      <section className="hz-context__section">
        <Skeleton width="35%" height={20} />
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
 * @returns the body of the page
 */
function readingBody(
  reading: ContextReading,
  retry: (() => void) | undefined,
  landing: UsageLanding,
): ReactElement {
  switch (reading.status) {
    case "loading":
      return <LoadingBody />;
    case "empty":
      return <EmptyBody />;
    case "error":
      return (
        <ErrorBody detail={reading.detail} {...(retry === undefined ? {} : { onRetry: retry })} />
      );
    case "unavailable":
      return <UnavailableBody />;
    case "ready":
      return <ReadyBody view={reading.view} landing={landing} />;
  }
}

/**
 * Nothing to show, and why.
 *
 * An empty context is not a failure and not a zero: the sentence says what
 * produces figures, so the reader knows whether to wait or to send a message.
 *
 * @returns the empty state
 */
function EmptyBody(): ReactElement {
  const t = useT();

  return (
    <div className="hz-context">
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
 * The four sections for a view that has figures.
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
  const { usage, compaction, retry } = injection;

  return (
    <div className="hz-context">
      <ShareSection view={view} estimated={view.estimated} />
      <PartsSection view={view} />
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
  const landing: UsageLanding = {
    sectionId: contextUsageSectionId(instanceId),
    focus: params.section === "usage" && visible,
    request: landingRequest(params),
  };

  return (
    <PageSurface title={t("page.context.title")} scroll="surface">
      {readingBody(injection.reading, injection.retry, landing)}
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
