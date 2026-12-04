/**
 * The experiments settings section: the device-wide switchboard, one switch at a
 * time, each write proven by a fresh read.
 *
 * ## Why nothing here is scoped to an agent
 *
 * The engine keeps the switches per device, so the section reads and writes
 * without a runtime scope and says in words that the values are device-wide. The
 * host still passes a `scopeKey` -- its identity for the device context it is
 * showing -- because a home switch has to throw the old snapshot away. The key
 * changes what is read; it does not change what the switches mean.
 *
 * ## Why a switch does not move until the read does
 *
 * Pressing a switch does not flip it. The state machine records the requested
 * state, sends it, and then demands a fresh read; the drawn switch stays where
 * the last confirmed read put it until that read arrives. A switch that moved on
 * the press would claim a change the engine may have refused, and with an
 * environment variable pinning a feature the reply can look successful while the
 * value never moves -- exactly the case this surface must show instead of hide.
 *
 * ## Why the source badge is drawn
 *
 * `source` says where the current value came from (a saved override, the
 * environment, or the engine's default). It is context for the reader, not a
 * lock: no branch here disables a switch because of its source, because only the
 * next read can say what the engine did with the request.
 */

import { useCallback, useEffect, useId, useRef, useState, type ReactElement } from "react";

import { Button, EmptyState, ErrorState, Skeleton, Switch } from "../../components/index.js";
import { resolveExperimentCopy, type ExperimentCopyOverrides } from "./settings-gap-copy.js";
import { ensureSettingsGapStyles } from "./settings-gap-styles.js";
import {
  beginExperimentRequest,
  beginExperimentToggle,
  experimentBusyToggle,
  experimentPendingRequest,
  experimentRowsOf,
  experimentWriteNotice,
  initialExperimentSettingsState,
  retryExperimentRead,
  selectExperimentScope,
  settleExperimentRequest,
  settleExperimentToggle,
  type ExperimentRow,
  type ExperimentSettingsActions,
  type ExperimentSettingsState,
  type ExperimentSource,
} from "./experiment-settings-state.js";

/** Props of {@link ExperimentSettingsPanel}. */
export interface ExperimentSettingsPanelProps {
  /**
   * The host's identity for the device context shown.
   *
   * A new value re-reads the board; the switches themselves are device-wide, so
   * this is a read trigger, not a scope on the values.
   */
  readonly scopeKey: string;
  /** The two host verbs. */
  readonly actions: ExperimentSettingsActions;
  /** Copy-package overrides. Unsupplied keys keep the module's English defaults. */
  readonly copy?: ExperimentCopyOverrides;
}

/**
 * The copy key that names one source.
 *
 * @param source the source the engine reported
 * @param copy the resolved copy map
 * @returns the sentence to draw beside the switch
 */
function sourceLabel(
  source: ExperimentSource,
  copy: ReturnType<typeof resolveExperimentCopy>,
): string {
  switch (source) {
    case "override":
      return copy["page.experiments.sourceOverride"];
    case "env":
      return copy["page.experiments.sourceEnv"];
    default:
      return copy["page.experiments.sourceDefault"];
  }
}

/**
 * Draw the experiments section.
 *
 * @param props the device context, the host verbs and the wording
 * @returns the section
 */
export function ExperimentSettingsPanel({
  scopeKey,
  actions,
  copy: overrides,
}: ExperimentSettingsPanelProps): ReactElement {
  ensureSettingsGapStyles();

  const copy = resolveExperimentCopy(overrides);
  const headingId = useId();
  const [state, setState] = useState<ExperimentSettingsState>(() =>
    initialExperimentSettingsState(scopeKey),
  );
  // The ticket already handed to the host, so a re-render between "ask" and
  // "answer" cannot start the same read twice.
  const inFlight = useRef<string | null>(null);

  // A new device context is a new snapshot. Adjusting during render (rather than
  // in an effect) means the first paint after a switch already belongs to it.
  const [seenScope, setSeenScope] = useState(scopeKey);
  if (seenScope !== scopeKey) {
    setSeenScope(scopeKey);
    inFlight.current = null;
    setState((current) => selectExperimentScope(current, scopeKey));
  }

  const pending = experimentPendingRequest(state);
  const pendingKey = pending === null ? null : `${pending.purpose}:${pending.epoch}`;

  useEffect(() => {
    if (pending === null || pendingKey === null) return;
    if (inFlight.current === pendingKey) return;
    inFlight.current = pendingKey;
    setState((current) => beginExperimentRequest(current, pending));
    void actions.readExperiments().then((result) => {
      if (inFlight.current === pendingKey) inFlight.current = null;
      setState((current) => settleExperimentRequest(current, pending, result));
    });
  }, [pending, pendingKey, actions]);

  const retry = useCallback(() => {
    setState((current) => retryExperimentRead(current));
  }, []);

  const toggle = useCallback(
    (row: ExperimentRow) => {
      const started = beginExperimentToggle(state, { id: row.id, enabled: !row.enabled });

      if (started === state) return;

      setState(started);
      void actions.setExperiment({ id: row.id, enabled: !row.enabled }).then((result) => {
        setState((current) => settleExperimentToggle(current, result));
      });
    },
    [actions, state],
  );

  const rows = experimentRowsOf(state);
  const busy = experimentBusyToggle(state) !== null || state.read.phase === "loading";
  const notice = experimentWriteNotice(state);

  return (
    <section className="hz-gap-panel" aria-labelledby={headingId} data-testid="experiment-settings">
      <header className="hz-gap-panel__header">
        <div>
          <h4 className="hz-gap-panel__heading" id={headingId}>
            {copy["page.experiments.title"]}
          </h4>
          <p className="hz-gap-panel__description">{copy["page.experiments.description"]}</p>
        </div>
        <span className="hz-gap-panel__tag" data-testid="experiment-device-wide">
          {copy["page.experiments.deviceWide"]}
        </span>
      </header>

      {notice.kind === "confirmed" ? (
        <p
          className="hz-gap-panel__notice"
          data-testid="experiment-notice"
          data-notice="confirmed"
          role="status"
        >
          {copy["page.experiments.applied"]}
        </p>
      ) : null}

      {notice.kind === "unconfirmed" ? (
        <div
          className="hz-gap-panel__notice"
          data-testid="experiment-notice"
          data-notice="unconfirmed"
          role="status"
        >
          <span>{copy["page.experiments.unconfirmed"]}</span>
          {notice.mismatched.length === 0 ? null : (
            <>
              <span>{copy["page.experiments.mismatchLabel"]}</span>
              <ul className="hz-gap-panel__mismatch" data-testid="experiment-mismatch">
                {notice.mismatched.map((id) => (
                  <li className="hz-gap-panel__mismatch-key" key={id}>
                    {id}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      ) : null}

      {notice.kind === "failed" ? (
        <div
          className="hz-gap-panel__notice hz-gap-panel__notice--danger"
          data-testid="experiment-notice"
          data-notice="failed"
          role="alert"
        >
          <span>{copy["page.experiments.saveFailed"]}</span>
          {notice.failure.detail === null ? null : (
            <p className="hz-gap-panel__notice-detail" data-testid="experiment-failure-detail">
              {notice.failure.detail}
            </p>
          )}
        </div>
      ) : null}

      {state.read.phase === "loading" && rows.length === 0 ? (
        <div className="hz-gap-panel__state">
          <p className="hz-gap-panel__working">{copy["page.experiments.loading"]}</p>
          <Skeleton count={3} />
        </div>
      ) : null}

      {state.read.phase === "failed" ? (
        <div className="hz-gap-panel__state" data-testid="experiment-read-failed">
          <ErrorState
            title={copy["page.experiments.readFailed"]}
            {...(state.read.failure?.detail != null ? { detail: state.read.failure.detail } : {})}
          />
          <div className="hz-gap-panel__row-actions">
            <Button variant="secondary" size="sm" onClick={retry} data-testid="experiment-retry">
              {copy["page.experiments.retry"]}
            </Button>
          </div>
        </div>
      ) : null}

      {state.read.phase === "ready" && rows.length === 0 ? (
        <EmptyState title={copy["page.experiments.empty"]} data-testid="experiment-empty" />
      ) : null}

      {rows.length === 0 ? null : (
        <ul className="hz-gap-panel__list" data-testid="experiment-list">
          {rows.map((row) => (
            <li
              className="hz-gap-panel__row"
              key={row.id}
              data-testid="experiment-row"
              data-experiment-id={row.id}
              data-experiment-enabled={row.enabled ? "true" : "false"}
            >
              <div className="hz-gap-panel__row-main">
                <Switch
                  checked={row.enabled}
                  onChange={() => {
                    toggle(row);
                  }}
                  label={row.label}
                  disabled={busy}
                  data-testid="experiment-toggle"
                />
                <p className="hz-gap-panel__row-description">{row.description}</p>
                <p className="hz-gap-panel__row-meta">
                  <span className="hz-gap-panel__tag" data-testid="experiment-source">
                    {sourceLabel(row.source, copy)}
                  </span>
                  {row.envVar === null ? null : (
                    <span data-testid="experiment-env">
                      {copy["page.experiments.envVarLabel"]}:{" "}
                      <code className="hz-gap-panel__mismatch-key">{row.envVar}</code>
                    </span>
                  )}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}

      {busy ? (
        <p className="hz-gap-panel__working" data-testid="experiment-working">
          {copy["page.experiments.working"]}
        </p>
      ) : null}
    </section>
  );
}
