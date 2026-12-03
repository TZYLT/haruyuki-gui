/**
 * The first-run body: connect a provider, choose a model, bind an agent, then
 * leave for the ordinary conversation page.
 *
 * ## What it refuses to do
 *
 * - **It never sends a turn.** Creating an agent and handing it to the composer
 *   is the end of this body. The first message is typed on the conversation
 *   page, with the same composer every later message uses.
 * - **It never starts a runtime to create an agent implicitly.** A measured
 *   engine answered a runtime start with no agent by creating one, so an
 *   implicit create is a real agent the reader never named. This body therefore
 *   creates explicitly and binds the id it got back.
 * - **It never reconnects a provider that is already configured.** A stored row
 *   is drawn as configured and the connect form is not offered for it; the
 *   reader can disconnect first if they mean to replace it.
 * - **It never guesses a model handle.** The engine's explicit entries are the
 *   only source, and the only preselection is the engine's own default mark.
 *
 * ## The secret field
 *
 * A secret field is a password box whose value lives in this component's state
 * and nowhere else. It is never filled from a stored row -- the page cannot
 * obtain the stored value, and a box that looked filled would misstate what
 * would be sent. It is cleared when the provider changes, when the connect
 * succeeds, and when the body unmounts. A failed attempt keeps the typed value:
 * the attempt did not consume it, and retyping a long key to correct one
 * character is how a reader ends up pasting the wrong thing twice.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";

import { Button } from "../../components/Button.js";
import { EmptyState } from "../../components/EmptyState.js";
import { ErrorState } from "../../components/ErrorState.js";
import { useT } from "../../i18n/index.js";

import { AGENT_PERSONALITIES } from "./contract.js";
import type {
  AgentRow,
  ProviderRow,
  SessionScope,
  SettingsFailure,
  SettingsMainActions,
  SettingsMainCopy,
} from "./contract.js";
import {
  beginAgentCreate,
  beginAgentsRead,
  beginModelsRead,
  beginProvidersRead,
  chooseAgent,
  chooseModel,
  continueAgentId,
  continueToComposer,
  credentialsComplete,
  credentialFields,
  initialFirstRunState,
  planAgentCreate,
  choosePersonality,
  settleAgentCreate,
  settleAgents,
  settleModels,
  settleProviders,
  stepOf,
  type FirstRunState,
} from "./first-run.js";
import { FailureDetail, failureDetailProps } from "./failure-detail.js";
import { failureSentence } from "./failure-copy.js";
import { ProviderConnectForm } from "./provider-connect-form.js";
import { CompactProviderList } from "./provider-section.js";
import { ensureSettingsMainStyles } from "./styles.js";

/**
 * How the first-run guide presents the providers that are not configured.
 *
 * `forms` draws one credential form per connectable provider, all open; it is
 * the surface a short setup page has always had. `compact` draws one disclosure
 * row per provider and opens a single form at a time, for a shell whose setup
 * runs in a long or narrow panel. The settings page has no such choice: every
 * route is one section of a grouped layout, so it always uses the compact rows.
 */
export type FirstRunProviderPresentation = "forms" | "compact";

/** Props of {@link FirstRunBody}. */
export interface FirstRunBodyProps {
  /** The host's narrow actions. */
  readonly actions: SettingsMainActions;
  /** The injected wording. */
  readonly copy: SettingsMainCopy;
  /**
   * The session this body is creating for.
   *
   * Passed through so the composer hand-off and the settings body address the
   * same pair. When the host has no pair yet the body still works: it is the
   * create path that produces one.
   */
  readonly scope?: SessionScope;
  /**
   * How the connectable providers are drawn.
   *
   * Omitted keeps the presentation this body has always drawn: one credential
   * form per connectable provider, all open. `compact` draws the same disclosure
   * list the settings section draws, so a shell whose settings panel is compact
   * does not present a second, different provider list during first run. The
   * steps, the hint and the stored connection row are the same either way.
   */
  readonly providerPresentation?: FirstRunProviderPresentation;
}

/**
 * The verification badge for one provider row.
 *
 * The three states are drawn as words, never as a colour alone, and `unchecked`
 * is presented as the ordinary state rather than a fault: a host that has not
 * been asked to verify has not failed to verify.
 *
 * @param props the row's verification and the wording
 * @returns the badge
 */
function VerificationBadge({
  verification,
  copy,
}: {
  readonly verification: ProviderRow["verification"];
  readonly copy: SettingsMainCopy;
}): ReactElement {
  switch (verification) {
    case "verified":
      return (
        <span className="hz-settings-main__verification" data-tone="success">
          {copy.verifiedLive}
        </span>
      );
    case "failed":
      return (
        <span className="hz-settings-main__verification" data-tone="danger">
          {copy.verificationFailed}
        </span>
      );
    case "checking":
      return (
        <span className="hz-settings-main__verification" data-tone="neutral">
          {copy.connecting}
        </span>
      );
    case "unchecked":
      return (
        <span className="hz-settings-main__verification" data-tone="neutral">
          {copy.verificationUnchecked}
        </span>
      );
  }
}

/**
 * One configured provider row, with the one destructive action it has.
 *
 * Disconnecting is a two-step act: the first press states what it would change,
 * the second sends it. The surface has no dialog of its own -- a floating
 * confirm would be an overlay inside a page that has to stay scrollable -- so
 * the warning is a statement in the flow with its own confirm control.
 */
function ConfiguredProvider({
  row,
  copy,
  actions,
  onChanged,
}: {
  readonly row: ProviderRow;
  readonly copy: SettingsMainCopy;
  readonly actions: SettingsMainActions;
  readonly onChanged: (rows: readonly ProviderRow[]) => void;
}): ReactElement {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<SettingsFailure | null>(null);

  const disconnect = useCallback(async () => {
    if (busy) return;

    setBusy(true);
    setFailure(null);

    const settled = await actions.disconnectProvider({ providerId: row.id });

    setBusy(false);
    setConfirming(false);

    if (settled.ok) {
      onChanged(settled.value);
      return;
    }

    setFailure(settled.failure);
  }, [actions, busy, onChanged, row.id]);

  return (
    <div className="hz-settings-main__row" data-testid={`settings-main-provider-${row.id}`}>
      <span className="hz-settings-main__label">{row.displayName}</span>
      <div className="hz-settings-main__value hz-settings-main__value--text">
        <div className="hz-settings-main__choice">
          <span>{copy.configuredStored}</span>
          <VerificationBadge verification={row.verification} copy={copy} />
        </div>

        {confirming ? (
          <>
            <p className="hz-settings-main__warning">{copy.disconnectWarning}</p>
            <div className="hz-settings-main__controls">
              <Button variant="danger" loading={busy} onClick={() => void disconnect()}>
                {busy ? copy.disconnecting : copy.disconnectConfirm}
              </Button>
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => {
                  setConfirming(false);
                }}
              >
                {copy.cancel}
              </Button>
            </div>
          </>
        ) : (
          <div className="hz-settings-main__controls">
            <Button variant="secondary" onClick={() => setConfirming(true)}>
              {copy.disconnect}
            </Button>
          </div>
        )}

        {failure === null ? null : (
          <>
            <p className="hz-settings-main__status" data-tone="danger" role="alert">
              {failureSentence(failure, copy)}
            </p>
            <FailureDetail failure={failure} />
          </>
        )}
      </div>
    </div>
  );
}

/**
 * The first-run body.
 *
 * @param props the injected actions, wording and optional scope
 * @returns the body
 */
export function FirstRunBody({
  actions,
  copy,
  providerPresentation = "forms",
}: FirstRunBodyProps): ReactElement {
  ensureSettingsMainStyles();

  const t = useT();
  const [state, setState] = useState<FirstRunState>(() => ({
    ...initialFirstRunState(),
  }));

  // The injected object is kept in a ref so the mount read happens exactly once.
  // Hosts commonly build the action object inline, and an effect keyed on its
  // identity would re-read on every render -- a read loop whose only symptom is a
  // panel that never settles.
  const actionsRef = useRef(actions);
  actionsRef.current = actions;

  // Which model catalogue is current. Every read takes a ticket and only the
  // newest ticket may paint: a connect or a disconnect starts a fresh read, and the
  // mount-time read it overtook is about a connection that no longer exists.
  const modelsTicket = useRef(0);

  /**
   * Read the model catalogue again, replacing any read still travelling.
   *
   * The catalogue is a property of the connection, not of the panel: connecting a
   * provider can make models appear that were not listed before, and disconnecting
   * one can make them disappear. A body that read it once on mount therefore showed
   * the list from before the key existed -- the measured editor flow where a
   * corrected key returned models over HTTP and the panel stayed empty until the
   * process restarted.
   *
   * The reader's own choice is preserved by `settleModels`, which keeps the chosen
   * handle while the new catalogue still offers it and drops it when it does not.
   */
  const refreshModels = useCallback(() => {
    const ticket = modelsTicket.current + 1;
    modelsTicket.current = ticket;

    setState((current) => beginModelsRead(current));

    void (async () => {
      const result = await actionsRef.current.readModels();
      if (modelsTicket.current !== ticket) return;
      setState((current) => settleModels(current, result));
    })();
  }, []);

  // The provider and agent reads are fired once: neither changes because a key was
  // entered. The model read is not, and is owned by `refreshModels`.
  useEffect(() => {
    let live = true;

    void (async () => {
      setState((current) => beginProvidersRead(current));
      const providers = await actionsRef.current.readProviders();
      if (!live) return;
      setState((current) => settleProviders(current, providers));

      setState((current) => beginAgentsRead(current));
      const agents = await actionsRef.current.readAgents();
      if (!live) return;
      setState((current) => settleAgents(current, agents));
    })();

    refreshModels();

    return () => {
      live = false;
      // Invalidate a model read still travelling: its ticket would otherwise still
      // be the newest one, and it would paint into a body that is gone.
      modelsTicket.current += 1;
    };
  }, [refreshModels]);

  const step = stepOf(state);
  const providerRows = state.providers.state === "ready" ? state.providers.value : null;
  const configured = providerRows?.find((row) => row.configured) ?? null;
  const unconfigured = useMemo(
    () => (providerRows ?? []).filter((row) => !row.configured),
    [providerRows],
  );
  const models = state.models.state === "ready" ? state.models.value : null;
  const agents = state.agents.state === "ready" ? state.agents.value : null;
  const agentId = continueAgentId(state);
  const plan = planAgentCreate(state);

  /**
   * Retry whichever read failed, without touching the others.
   *
   * @param section which section to read again
   */
  const retry = useCallback(
    (section: "providers" | "models" | "agents") => {
      void (async () => {
        if (section === "providers") {
          setState((current) => beginProvidersRead(current));
          const result = await actionsRef.current.readProviders();
          setState((current) => settleProviders(current, result));
          return;
        }

        if (section === "models") {
          refreshModels();
          return;
        }

        setState((current) => beginAgentsRead(current));
        const result = await actionsRef.current.readAgents();
        setState((current) => settleAgents(current, result));
      })();
    },
    [refreshModels],
  );

  /**
   * Create the agent the reader named and bind it.
   *
   * The id comes back from the create, so the composer hand-off cannot fall back
   * to an implicit agent created by a runtime start.
   */
  const create = useCallback(async () => {
    setState((current) => beginAgentCreate(current));

    const built = planAgentCreate(state);

    if (!built.ok) return;

    const settled = await actionsRef.current.createAgent(built.request);
    setState((current) => settleAgentCreate(current, settled));
  }, [state]);

  return (
    <div className="hz-settings-main" data-testid="settings-main-first-run">
      <h2 className="hz-settings-main__title">{copy.firstRunTitle}</h2>

      {step === "ready" && agentId !== null ? (
        <section className="hz-settings-main__section" data-testid="settings-main-step-ready">
          <h3 className="hz-settings-main__section-title">{copy.agentTitle}</h3>
          <p className="hz-settings-main__hint">{copy.useAgent}</p>
          <div className="hz-settings-main__controls">
            <Button variant="primary" onClick={() => continueToComposer(actions, agentId)}>
              {copy.openConversation}
            </Button>
          </div>
        </section>
      ) : null}

      <section
        className={
          providerPresentation === "compact"
            ? "hz-settings-main__section hz-settings-main__section--provider-compact"
            : "hz-settings-main__section"
        }
        data-testid="settings-main-step-provider"
      >
        <h3 className="hz-settings-main__section-title">{copy.providerTitle}</h3>
        <p className="hz-settings-main__hint">{copy.providerHint}</p>

        {state.providers.state === "failed" ? (
          <ErrorState
            title={failureSentence(state.providers.failure, copy)}
            {...failureDetailProps(state.providers.failure, t)}
            onRetry={() => {
              retry("providers");
            }}
          />
        ) : null}

        {state.providers.state === "loading" ? (
          <p className="hz-settings-main__status">{t("common.state.loading")}</p>
        ) : null}

        {providerRows === null ? null : providerRows.length === 0 ? (
          <EmptyState title={copy.providersEmpty} />
        ) : (
          <>
            {configured === null ? null : (
              <ConfiguredProvider
                row={configured}
                copy={copy}
                actions={actions}
                onChanged={(rows) => {
                  setState((current) => settleProviders(current, { ok: true, value: rows }));
                  // The models were listed through the connection that is now gone.
                  refreshModels();
                }}
              />
            )}

            {providerPresentation === "compact" ? (
              unconfigured.length === 0 ? null : (
                // The same list the settings section draws: one disclosure row per
                // provider, one form open at a time. A settled connect still takes
                // the path above -- the rows are replaced and the catalogue is read
                // again, so the compact path invents no second connection rule.
                <CompactProviderList
                  rows={unconfigured}
                  copy={copy}
                  actions={actions}
                  commitRows={(next) => {
                    setState((current) => settleProviders(current, { ok: true, value: next }));
                    // A different key can list a different catalogue.
                    refreshModels();
                    return true;
                  }}
                />
              )
            ) : (
              unconfigured.map((row) => (
                <ProviderConnectForm
                  key={row.id}
                  row={row}
                  copy={copy}
                  actions={actions}
                  onConnected={(rows) => {
                    setState((current) => settleProviders(current, { ok: true, value: rows }));
                    // A different key can list a different catalogue.
                    refreshModels();
                  }}
                />
              ))
            )}
          </>
        )}
      </section>

      {configured === null ? null : (
        <section className="hz-settings-main__section" data-testid="settings-main-step-model">
          <h3 className="hz-settings-main__section-title">{copy.modelTitle}</h3>

          {state.models.state === "failed" ? (
            <ErrorState
              title={failureSentence(state.models.failure, copy)}
              {...failureDetailProps(state.models.failure, t)}
              onRetry={() => {
                retry("models");
              }}
            />
          ) : null}

          {state.models.state === "loading" ? (
            <p className="hz-settings-main__status">{t("common.state.loading")}</p>
          ) : null}

          {models === null ? null : models.length === 0 ? (
            <EmptyState title={copy.modelsEmpty} />
          ) : (
            <ul className="hz-settings-main__list">
              {models.map((entry) => (
                <li className="hz-settings-main__choice" key={entry.handle}>
                  {/* A radio group, not a select: the list is short, the handles
                      are long, and a reader comparing two handles needs them both
                      on screen at once. */}
                  <label>
                    <input
                      type="radio"
                      name="settings-main-model"
                      value={entry.handle}
                      checked={state.chosenModel === entry.handle}
                      onChange={() => {
                        setState((current) => chooseModel(current, entry.handle));
                      }}
                    />{" "}
                    {entry.label}
                    {state.chosenModel === entry.handle ? ` (${copy.chosen})` : ""}
                  </label>
                  <span className="hz-settings-main__choice-handle">{entry.handle}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {models === null || configured === null ? null : (
        <section className="hz-settings-main__section" data-testid="settings-main-step-agent">
          <h3 className="hz-settings-main__section-title">{copy.agentTitle}</h3>

          {state.agents.state === "failed" ? (
            <ErrorState
              title={failureSentence(state.agents.failure, copy)}
              {...failureDetailProps(state.agents.failure, t)}
              onRetry={() => {
                retry("agents");
              }}
            />
          ) : null}

          {state.agents.state === "loading" ? (
            <p className="hz-settings-main__status">{t("common.state.loading")}</p>
          ) : null}

          {agents === null ? null : agents.length === 0 ? (
            <EmptyState title={copy.agentsEmpty} />
          ) : (
            <ul className="hz-settings-main__list">
              {agents.map((row) => (
                <li className="hz-settings-main__choice" key={row.id}>
                  <label>
                    <input
                      type="radio"
                      name="settings-main-agent"
                      value={row.id}
                      checked={state.chosenAgentId === row.id}
                      onChange={() => {
                        setState((current) => chooseAgent(current, row.id));
                      }}
                    />{" "}
                    {row.name ?? row.id}
                  </label>
                </li>
              ))}
            </ul>
          )}

          {/* The preset, not a name: the registered create action takes a
              personality and an optional model, and a name field would collect
              something the action has no parameter to carry. The list is the
              contract's own closed set, not a list composed here. */}
          <fieldset className="hz-settings-main__fieldset" disabled={state.creating}>
            <legend className="hz-settings-main__field-label">{copy.personalityLabel}</legend>
            <ul className="hz-settings-main__list">
              {AGENT_PERSONALITIES.map((personality) => (
                <li className="hz-settings-main__choice" key={personality}>
                  <label>
                    <input
                      type="radio"
                      name="settings-main-personality"
                      value={personality}
                      checked={state.chosenPersonality === personality}
                      onChange={() => {
                        setState((current) => choosePersonality(current, personality));
                      }}
                    />{" "}
                    {copy.personalityLabels[personality]}
                  </label>
                  <span className="hz-settings-main__choice-handle">{personality}</span>
                </li>
              ))}
            </ul>
          </fieldset>

          <div className="hz-settings-main__controls">
            <Button
              variant="primary"
              disabled={!plan.ok}
              loading={state.creating}
              onClick={() => void create()}
            >
              {state.creating ? copy.creatingAgent : copy.createAgent}
            </Button>
          </div>

          {state.createFailure === null ? null : (
            <>
              <p className="hz-settings-main__status" data-tone="danger" role="alert">
                {failureSentence(state.createFailure, copy)}
              </p>
              <FailureDetail failure={state.createFailure} />
            </>
          )}

          {agentId === null ? null : (
            <p className="hz-settings-main__hint" data-testid="settings-main-continue-hint">
              {copy.useAgent}
            </p>
          )}
        </section>
      )}
    </div>
  );
}
