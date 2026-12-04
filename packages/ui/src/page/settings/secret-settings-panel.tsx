/**
 * The agent-secrets settings section: key names, their stored state, and one
 * write at a time whose result is proven by a fresh read.
 *
 * ## What this surface may draw
 *
 * A key name and the word that one is stored. Never a value. The engine's list
 * answer can carry plaintext values, so the host decodes that answer into key
 * names at the seam and this panel is handed {@link SecretKeyRow}, which has no
 * value field. The single value a reader types lives in this component's draft
 * state only until the batch is sent; the batch takes it straight to the host and
 * the draft is cleared in the same act. There is no notice, no error sentence and
 * no list row that could echo it, which is what makes the promise structural
 * rather than a redaction step someone has to remember.
 *
 * ## Why the list is not painted optimistically
 *
 * Pressing save does not add the key to the list, and pressing remove does not
 * take it away. The state machine records the plan, sends it, and then asks for a
 * fresh read; the list changes only when that read arrives and agrees. A removed
 * key therefore stays visible with a "working" sentence until the read proves it
 * gone, and an accepted-but-unconfirmed write says so instead of showing a state
 * nobody observed.
 *
 * ## Why the agent id is a required prop
 *
 * Secrets belong to one agent. A panel mounted without an agent has no scope to
 * read and no scope to write; it says so and keeps its controls out of reach
 * rather than guessing the bound agent from context it does not have.
 */

import { useCallback, useEffect, useId, useRef, useState, type ReactElement } from "react";

import { Button, EmptyState, ErrorState, Input, Skeleton } from "../../components/index.js";
import { resolveSecretCopy, type SecretCopyOverrides } from "./settings-gap-copy.js";
import { ensureSettingsGapStyles } from "./settings-gap-styles.js";
import {
  beginSecretApply,
  beginSecretRequest,
  initialSecretSettingsState,
  retrySecretRead,
  secretBusyPlan,
  secretPendingRequest,
  secretRowsOf,
  secretWriteNotice,
  selectSecretAgent,
  settleSecretApply,
  settleSecretRequest,
  type SecretApplyBatch,
  type SecretKeyRow,
  type SecretSettingsActions,
  type SecretSettingsState,
} from "./secret-settings-state.js";

/** Props of {@link SecretSettingsPanel}. */
export interface SecretSettingsPanelProps {
  /** The agent whose secrets are shown. `""` means no agent is selected. */
  readonly agentId: string;
  /** The two host verbs. */
  readonly actions: SecretSettingsActions;
  /** Copy-package overrides. Unsupplied keys keep the module's English defaults. */
  readonly copy?: SecretCopyOverrides;
}

/**
 * Draw the agent-secrets section.
 *
 * @param props the agent, the host verbs and the wording
 * @returns the section
 */
export function SecretSettingsPanel({
  agentId,
  actions,
  copy: overrides,
}: SecretSettingsPanelProps): ReactElement {
  ensureSettingsGapStyles();

  const copy = resolveSecretCopy(overrides);
  const headingId = useId();
  const nameId = useId();
  const valueId = useId();
  const [state, setState] = useState<SecretSettingsState>(() =>
    initialSecretSettingsState(agentId),
  );
  const stateRef = useRef(state);
  stateRef.current = state;
  const [draftKey, setDraftKey] = useState("");
  const [draftValue, setDraftValue] = useState("");
  // The ticket already handed to the host, so a re-render between "ask" and
  // "answer" cannot start the same read twice.
  const inFlight = useRef<string | null>(null);

  // A new agent is a new scope. Adjusting during render (rather than in an
  // effect) means the first paint after a switch already belongs to the new
  // agent, so one agent's key names are never drawn under another's heading.
  const [seenAgent, setSeenAgent] = useState(agentId);
  if (seenAgent !== agentId) {
    setSeenAgent(agentId);
    setDraftKey("");
    setDraftValue("");
    inFlight.current = null;
    setState((current) => selectSecretAgent(current, agentId));
  }

  const pending = agentId === "" ? null : secretPendingRequest(state);
  const pendingKey = pending === null ? null : `${pending.purpose}:${pending.epoch}`;

  useEffect(() => {
    if (pending === null || pendingKey === null) return;
    if (inFlight.current === pendingKey) return;
    inFlight.current = pendingKey;
    setState((current) => beginSecretRequest(current, pending));
    void actions.readSecrets(pending.agentId).then((result) => {
      if (inFlight.current === pendingKey) inFlight.current = null;
      setState((current) => settleSecretRequest(current, pending, result));
    });
  }, [pending, pendingKey, actions]);

  const retry = useCallback(() => {
    setState((current) => retrySecretRead(current));
  }, []);

  const submit = useCallback(
    (batch: SecretApplyBatch) => {
      const plan = { setKeys: Object.keys(batch.set), unsetKeys: batch.unset };
      const started = beginSecretApply(stateRef.current, plan);

      if (started === stateRef.current) return;

      setState(started);
      // The typed value leaves the panel in the same act that sends it. A failed
      // save therefore asks for the value again rather than holding it on screen.
      setDraftValue("");

      void actions.applySecrets(batch).then((result) => {
        setState((current) => settleSecretApply(current, result));
      });
    },
    [actions],
  );

  const rows = secretRowsOf(state);
  const busyPlan = secretBusyPlan(state);
  const busy = busyPlan !== null || state.read.phase === "loading";
  const notice = secretWriteNotice(state);
  const canSubmit =
    state.read.phase === "ready" && !busy && draftKey.trim() !== "" && draftValue !== "";

  return (
    <section className="hz-gap-panel" aria-labelledby={headingId} data-testid="secret-settings">
      <header className="hz-gap-panel__header">
        <div>
          <h4 className="hz-gap-panel__heading" id={headingId}>
            {copy["page.secrets.title"]}
          </h4>
          <p className="hz-gap-panel__description">{copy["page.secrets.description"]}</p>
        </div>
      </header>

      {agentId === "" ? (
        <EmptyState title={copy["page.secrets.noAgent"]} data-testid="secret-no-agent" />
      ) : (
        <>
          <dl className="hz-gap-panel__scope">
            <div className="hz-gap-panel__scope-item">
              <dt className="hz-gap-panel__scope-term">{copy["page.secrets.agentLabel"]}</dt>
              <dd className="hz-gap-panel__scope-value" data-testid="secret-agent">
                {agentId}
              </dd>
            </div>
          </dl>

          <p className="hz-gap-panel__hint" data-testid="secret-value-notice">
            {copy["page.secrets.valueNotice"]}
          </p>

          {notice.kind === "confirmed" ? (
            <p className="hz-gap-panel__notice" data-testid="secret-notice" data-notice="confirmed">
              {copy["page.secrets.applied"]}
            </p>
          ) : null}

          {notice.kind === "unconfirmed" ? (
            <div
              className="hz-gap-panel__notice"
              data-testid="secret-notice"
              data-notice="unconfirmed"
              role="status"
            >
              <span>{copy["page.secrets.unconfirmed"]}</span>
              {notice.mismatched.length === 0 ? null : (
                <>
                  <span>{copy["page.secrets.mismatchLabel"]}</span>
                  <ul className="hz-gap-panel__mismatch" data-testid="secret-mismatch">
                    {notice.mismatched.map((key) => (
                      <li className="hz-gap-panel__mismatch-key" key={key}>
                        {key}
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
              data-testid="secret-notice"
              data-notice="failed"
              role="alert"
            >
              <span>{copy["page.secrets.saveFailed"]}</span>
              {notice.failure.detail === null ? null : (
                <p className="hz-gap-panel__notice-detail" data-testid="secret-failure-detail">
                  {notice.failure.detail}
                </p>
              )}
            </div>
          ) : null}

          {state.read.phase === "loading" && rows.length === 0 ? (
            <div className="hz-gap-panel__state">
              <p className="hz-gap-panel__working">{copy["page.secrets.loading"]}</p>
              <Skeleton count={2} />
            </div>
          ) : null}

          {state.read.phase === "failed" ? (
            <div className="hz-gap-panel__state" data-testid="secret-read-failed">
              <ErrorState
                title={copy["page.secrets.readFailed"]}
                {...(state.read.failure?.detail != null
                  ? { detail: state.read.failure.detail }
                  : {})}
              />
              <div className="hz-gap-panel__row-actions">
                <Button variant="secondary" size="sm" onClick={retry} data-testid="secret-retry">
                  {copy["page.secrets.retry"]}
                </Button>
              </div>
            </div>
          ) : null}

          {state.read.phase === "ready" && rows.length === 0 ? (
            <EmptyState title={copy["page.secrets.empty"]} data-testid="secret-empty" />
          ) : null}

          {rows.length === 0 ? null : (
            <ul
              className="hz-gap-panel__list"
              aria-label={copy["page.secrets.listLabel"]}
              data-testid="secret-list"
            >
              {rows.map((row) => (
                <li
                  className="hz-gap-panel__row"
                  key={row.key}
                  data-testid="secret-row"
                  data-secret-key={row.key}
                >
                  <div className="hz-gap-panel__row-main">
                    <p className="hz-gap-panel__row-title">{row.key}</p>
                    <p className="hz-gap-panel__row-meta">
                      <span>{copy["page.secrets.stored"]}</span>
                    </p>
                  </div>
                  <div className="hz-gap-panel__row-actions">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={busy}
                      aria-label={`${copy["page.secrets.remove"]}: ${row.key}`}
                      onClick={() => {
                        submit({ agentId, set: {}, unset: [row.key] });
                      }}
                      data-testid="secret-remove"
                      data-secret-key={row.key}
                    >
                      {busy && busyPlan?.unsetKeys.includes(row.key) === true
                        ? copy["page.secrets.removing"]
                        : copy["page.secrets.remove"]}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}

          <form
            className="hz-gap-panel__form"
            onSubmit={(event) => {
              event.preventDefault();
              const key = draftKey.trim();
              if (!canSubmit || key === "") return;
              submit({ agentId, set: { [key]: draftValue }, unset: [] });
            }}
          >
            <h5 className="hz-gap-panel__form-title">{copy["page.secrets.addTitle"]}</h5>
            <div className="hz-gap-panel__fields">
              <div className="hz-gap-panel__field">
                <label className="hz-gap-panel__field-label" htmlFor={nameId}>
                  {copy["page.secrets.nameLabel"]}
                </label>
                <Input
                  id={nameId}
                  value={draftKey}
                  disabled={state.read.phase !== "ready" || busy}
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(next) => {
                    setDraftKey(next);
                  }}
                />
              </div>
              <div className="hz-gap-panel__field">
                <label className="hz-gap-panel__field-label" htmlFor={valueId}>
                  {copy["page.secrets.valueLabel"]}
                </label>
                <Input
                  id={valueId}
                  // A password box for its whole life. The value is not a stored row
                  // and is never filled back in; the field starts empty every mount.
                  type="password"
                  autoComplete="new-password"
                  spellCheck={false}
                  value={draftValue}
                  disabled={state.read.phase !== "ready" || busy}
                  onChange={(next) => {
                    setDraftValue(next);
                  }}
                />
              </div>
            </div>
            <p className="hz-gap-panel__hint">{copy["page.secrets.valueHint"]}</p>
            <div className="hz-gap-panel__row-actions">
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={!canSubmit}
                data-testid="secret-submit"
              >
                {busy && busyPlan !== null && busyPlan.setKeys.length > 0
                  ? copy["page.secrets.saving"]
                  : copy["page.secrets.add"]}
              </Button>
            </div>
          </form>
        </>
      )}
    </section>
  );
}
