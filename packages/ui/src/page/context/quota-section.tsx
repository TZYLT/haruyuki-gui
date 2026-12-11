/**
 * The quota section: how much of the account's ChatGPT plan is used, when that is
 * a question the engine can answer.
 *
 * ## What it draws, and what it refuses to
 *
 * The section draws the windows the engine reported - their names, used shares,
 * reset instants and lengths - plus the credits the account reported and its spend
 * limit when it has one. It draws no figure of its own composition: there is no
 * bar whose fill this page computed, no "average" across windows, and not even the
 * complement of a reported percentage, because `100 - used` would be arithmetic
 * this page added to what the engine said. A withheld figure is printed as absent
 * next to the figures that were reported, which is exactly how the context section
 * treats an unknown ceiling: what the engine measured stays visible, and what it
 * did not measure is named.
 *
 * ## Why an answer with no number draws no number
 *
 * Two states are not measurements of an account and must not look like one: "no
 * ChatGPT account is connected" is a statement about the provider store, and "this
 * target cannot report plan usage" is a statement about the request. Both draw the
 * state and the engine's own sentence, and neither draws a percentage, a zero or
 * an empty bar. A transport failure is a third arm again - it says the pipeline
 * broke, not that the account is idle - and it offers the host's retry when the
 * host has one.
 *
 * ## Why an empty window list is an answer
 *
 * An account whose plan is not metered reports no window at all. That is drawn as
 * one sentence rather than as a row of "not reported" cells or an empty bar: a bar
 * drawn from nothing would claim an emptiness nothing measured.
 *
 * ## Why the reset instant is a `<time>`
 *
 * The engine's figure is kept in the element's `dateTime` attribute and the visible
 * text is the reader's locale: a formatted string alone would lose the instant, and
 * the raw epoch number alone would be a wall of digits. The conversion is the one
 * place this section interprets a figure, and `resetInstantOf` owns it.
 *
 * ## Why the copy comes from the injection
 *
 * The words around these figures are not in the shared catalogue yet, so they are
 * declared beside the page and drawn through the injected translator; see `copy.ts`
 * for why that is not a second translation mechanism for the rest of the page.
 */

import { useId, type ReactElement } from "react";

import { ErrorState, Skeleton, Tag } from "../../components/index.js";
import { useLocale } from "../../i18n/index.js";
import type { Locale } from "../../i18n/index.js";

import { printedPercent } from "./contract.js";
import type { ContextTranslator } from "./copy.js";
import type { ContextQuotaState, QuotaCredits, QuotaWindow } from "./quota.js";
import { durationOf, measuredWindowsOf, quotaWindowsOf, resetInstantOf } from "./quota.js";
import { useContextCopy } from "./provider.js";

/** One instant in the reader's locale. */
function instantText(instant: Date, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" }).format(
    instant,
  );
}

/** One labelled cell, with an absence stated rather than zeroed. */
function Cell({
  label,
  value,
  unknown = false,
  numeric = true,
}: {
  readonly label: string;
  readonly value: ReactElement | string;
  readonly unknown?: boolean;
  /** Whether the value is a figure, which the stylesheet sets in the code face. */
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

/** One percentage, through the page's single rounding rule. */
function percentText(copy: ContextTranslator, value: number): string {
  return copy("page.context.quota.percent", { value: printedPercent(value) });
}

/**
 * One window length, in the words the copy supplies for its unit.
 *
 * @param copy the translator
 * @param minutes the length as the engine reported it
 * @returns the sentence, or `null` when there is no length to print
 */
function durationText(copy: ContextTranslator, minutes: number | null): string | null {
  const duration = durationOf(minutes);

  if (duration === null) return null;

  switch (duration.unit) {
    case "days":
      return copy("page.context.quota.durationDays", { count: duration.count });
    case "hours":
      return copy("page.context.quota.durationHours", { count: duration.count });
    case "minutes":
      return copy("page.context.quota.durationMinutes", { count: duration.count });
  }
}

/**
 * One usage window.
 *
 * The name is the block's title and the figures follow. A figure the engine
 * withheld is named; one it reported is printed as it arrived. The complement of
 * a reported percentage is deliberately *not* printed: `100 - used` is arithmetic
 * this page would be adding, and the engine's own remaining share is not part of
 * the window payload.
 *
 * @param props the window and the translator
 * @returns the window block
 */
function WindowBlock({
  window,
  copy,
}: {
  readonly window: QuotaWindow;
  readonly copy: ContextTranslator;
}): ReactElement {
  const locale = useLocale();
  const reset = resetInstantOf(window.resetsAt);
  const length = durationText(copy, window.windowDurationMins);

  return (
    <div className="hz-context__panel" data-testid="context-quota-window">
      <div className="hz-context__panel-head">
        <p className="hz-context__panel-title">{window.label}</p>
        {length === null ? null : (
          <p className="hz-context__note" data-testid="context-quota-window-length">
            {length}
          </p>
        )}
      </div>
      <dl className="hz-context__figures">
        <Cell
          label={copy("page.context.quota.windowUsed")}
          value={
            window.usedPercent === null
              ? copy("page.context.quota.notReported")
              : percentText(copy, window.usedPercent)
          }
          unknown={window.usedPercent === null}
        />
        <Cell
          label={copy("page.context.quota.windowReset")}
          value={
            reset === null ? (
              copy("page.context.quota.notReported")
            ) : (
              <time dateTime={reset.toISOString()} data-testid="context-quota-reset">
                {instantText(reset, locale)}
              </time>
            )
          }
          unknown={reset === null}
        />
      </dl>
    </div>
  );
}

/**
 * The credits the account reported.
 *
 * Unlimited first, because it is the one answer that makes a count irrelevant; a
 * count, a balance and "has credits" follow in that order. Nothing is drawn for a
 * balance object that carried no readable member: the boundary reader already
 * answered `null` for it.
 *
 * @param props the credits and the translator
 * @returns the credit cells, or nothing when there is no cell to draw
 */
function CreditCells({
  credits,
  copy,
}: {
  readonly credits: QuotaCredits;
  readonly copy: ContextTranslator;
}): ReactElement | null {
  const parts: string[] = [];

  if (credits.unlimited === true) parts.push(copy("page.context.quota.creditsUnlimited"));
  if (typeof credits.availableCount === "number") {
    parts.push(copy("page.context.quota.creditsAvailable", { count: credits.availableCount }));
  }
  if (typeof credits.balance === "string" && credits.balance !== "") {
    parts.push(copy("page.context.quota.creditsBalance", { balance: credits.balance }));
  } else if (credits.hasCredits === false) {
    parts.push(copy("page.context.quota.creditsNone"));
  }

  if (parts.length === 0) return null;

  return (
    <dl className="hz-context__figures" data-testid="context-quota-credits">
      <Cell label={copy("page.context.quota.credits")} value={parts.join(" · ")} numeric={false} />
    </dl>
  );
}

/**
 * A ready reading: the plan line, the windows, and what the account reported
 * beside them.
 *
 * @param props the ready state and the translator
 * @returns the body
 */
function ReadyQuota({
  quota,
  copy,
}: {
  readonly quota: Extract<ContextQuotaState, { readonly status: "ready" }>;
  readonly copy: ContextTranslator;
}): ReactElement {
  const { reading } = quota;
  const windows = quotaWindowsOf(reading);

  return (
    <div className="hz-context__notes" data-testid="context-quota-ready">
      <div className="hz-context__panel-head">
        <p className="hz-context__meta" data-testid="context-quota-plan">
          <span>{copy("page.context.quota.plan")}</span>
          <span aria-hidden="true">·</span>
          <span>{reading.planType ?? copy("page.context.quota.planUnknown")}</span>
        </p>
        {reading.limitReached === true ? (
          <Tag
            text={copy("page.context.quota.limitReached")}
            tone="danger"
            data-testid="context-quota-limit-reached"
          />
        ) : null}
      </div>

      {reading.rateLimitReachedType === null ? null : (
        <p className="hz-context__note" data-testid="context-quota-rate-limit">
          {copy("page.context.quota.rateLimitedBy", { type: reading.rateLimitReachedType })}
        </p>
      )}

      {windows.length === 0 ? (
        <p className="hz-context__note" data-testid="context-quota-unbilled">
          {copy("page.context.quota.unbilled")}
        </p>
      ) : (
        <>
          {/* The account reported windows, but none with the three members a figure
              needs. What arrived is drawn below; this line keeps a partial row from
              being read as a complete one. */}
          {measuredWindowsOf(reading).length === 0 ? (
            <p className="hz-context__note" data-testid="context-quota-incomplete">
              {copy("page.context.quota.incomplete")}
            </p>
          ) : null}
          {windows.map((window, index) => (
            <WindowBlock key={`${window.label}-${index}`} window={window} copy={copy} />
          ))}
        </>
      )}

      {reading.credits === null ? null : <CreditCells credits={reading.credits} copy={copy} />}

      {reading.individualLimit === null ? null : (
        <dl className="hz-context__figures" data-testid="context-quota-individual-limit">
          <Cell
            label={copy("page.context.quota.individualLimit")}
            value={copy("page.context.quota.individualLimitValue", {
              used: reading.individualLimit.used,
              limit: reading.individualLimit.limit,
            })}
            numeric={false}
          />
          <Cell
            label={copy("page.context.quota.individualRemainingLabel")}
            value={copy("page.context.quota.individualRemaining", {
              percent: printedPercent(reading.individualLimit.remainingPercent),
            })}
          />
        </dl>
      )}

      <p className="hz-context__meta" data-testid="context-quota-source">
        <span>{copy("page.context.quota.source")}</span>
        <span aria-hidden="true">·</span>
        <span>{reading.providerName}</span>
      </p>
    </div>
  );
}

/**
 * The body for one visible state.
 *
 * @param props the state, the translator and the host's retry when it has one
 * @returns the body
 */
function QuotaBody({
  quota,
  copy,
  onRetry,
}: {
  readonly quota: Exclude<ContextQuotaState, { readonly status: "hidden" }>;
  readonly copy: ContextTranslator;
  readonly onRetry?: () => void;
}): ReactElement {
  switch (quota.status) {
    case "loading":
      return (
        <div className="hz-context__notes" data-testid="context-quota-loading">
          <p className="hz-context__note">{copy("page.context.quota.loading")}</p>
          <Skeleton width="100%" height={16} radius="md" />
        </div>
      );
    case "unavailable": {
      // One reason, one pair of sentences: which one is being drawn is the only
      // thing this branch decides, and it decides it before the element so the
      // translation keys stay literal at the call sites the i18n gate can read.
      const notConnected = quota.reason === "not-connected";
      const unsupported = quota.reason === "unsupported-target";
      const title = notConnected
        ? copy("page.context.quota.notConnectedTitle")
        : unsupported
          ? copy("page.context.quota.unsupportedTitle")
          : copy("page.context.quota.refusedTitle");
      const description = notConnected
        ? copy("page.context.quota.notConnectedDescription")
        : unsupported
          ? copy("page.context.quota.unsupportedDescription")
          : null;

      return (
        <div
          className="hz-context__notes"
          data-testid="context-quota-unavailable"
          data-reason={quota.reason}
        >
          <p className="hz-context__note" data-testid="context-quota-unavailable-title">
            {title}
          </p>
          {description === null ? null : <p className="hz-context__note">{description}</p>}
          {quota.detail === "" ? null : (
            <p className="hz-context__note" data-testid="context-quota-unavailable-detail">
              {quota.detail}
            </p>
          )}
        </div>
      );
    }
    case "error":
      return (
        <ErrorState
          title={copy("page.context.quota.errorTitle")}
          detail={quota.detail}
          data-testid="context-quota-error"
          {...(onRetry === undefined ? {} : { onRetry })}
        />
      );
    case "ready":
      return <ReadyQuota quota={quota} copy={copy} />;
  }
}

/**
 * The quota section.
 *
 * @param props the injected state and the host's retry, when it has one
 * @returns the section, or `null` when the host hid it
 */
export function QuotaSection({
  quota,
  onRetry,
}: {
  readonly quota: ContextQuotaState;
  readonly onRetry?: () => void;
}): ReactElement | null {
  const copy = useContextCopy();
  const headingId = useId();

  // `hidden` draws nothing at all: a host whose route is not ready must not show a
  // disabled control or a promise of one.
  if (quota.status === "hidden") return null;

  return (
    <section
      className="hz-context__section"
      aria-labelledby={`${headingId}-heading`}
      data-testid="context-quota"
      data-status={quota.status}
    >
      <h2 className="hz-context__heading" id={`${headingId}-heading`}>
        {copy("page.context.quota.heading")}
      </h2>
      <QuotaBody quota={quota} copy={copy} {...(onRetry === undefined ? {} : { onRetry })} />
    </section>
  );
}
