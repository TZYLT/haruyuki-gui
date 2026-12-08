/**
 * The model and agent sections of the settings body.
 *
 * ## Why one component holds both
 *
 * A model on this page has exactly one use: it is the model a newly created agent
 * gets. Drawing the catalogue in one section and asking for the choice again in the
 * next would be two lists of the same handles and two chances for them to disagree.
 * So the model picker and the create form are the same flow, and the section that
 * lists models is the one that chooses.
 *
 * ## Why this reuses the first-run state machine
 *
 * "Choose a model, choose a preset, create explicitly, hand the created id to the
 * composer" is one sequence, and it already exists and is tested. This component
 * therefore holds a first-run draft and drives it with the same helpers: a second
 * implementation of the same rules would be a second set of bugs, and the rules that
 * matter here -- never invent a handle, never claim a create without an id, never
 * send a turn -- are the ones already covered.
 *
 * It seeds the draft from what the body read and never issues a request itself: the
 * body owns the reads, this owns the reader's input.
 *
 * ## What it deliberately does not do
 *
 * It does not create a second place to answer permissions, does not send a message,
 * and does not offer a name field: the registered preset create takes a personality
 * and an optional model, so a name would be collected and then dropped.
 */

import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";

import { Button } from "../../components/Button.js";
import { EmptyState } from "../../components/EmptyState.js";
import { ErrorState } from "../../components/ErrorState.js";
import { useT } from "../../i18n/index.js";
import { Icon } from "../../icons/index.js";

import { AGENT_PERSONALITIES } from "./contract.js";
import type { AgentRow, ModelEntry, SettingsMainActions, SettingsMainCopy } from "./contract.js";
import { shownAgentModel } from "./agent-model-state.js";
import { FailureDetail, failureDetailProps } from "./failure-detail.js";
import { failureSentence } from "./failure-copy.js";
import {
  beginAgentCreate,
  beginAgentsRead,
  beginModelsRead,
  chooseAgent,
  chooseModel,
  choosePersonality,
  continueAgentId,
  initialFirstRunState,
  planAgentCreate,
  settleAgentCreate,
  settleAgents,
  settleModels,
  type FirstRunState,
  type Section,
} from "./first-run.js";

/** Props of {@link AgentSection}. */
export interface AgentSectionProps {
  /** The model catalogue from the body's read. */
  readonly models: Section<readonly ModelEntry[]>;
  /** The agents that already exist, from the body's read. */
  readonly agents: Section<readonly AgentRow[]>;
  /** The host's narrow actions. */
  readonly actions: SettingsMainActions;
  /** The injected wording. */
  readonly copy: SettingsMainCopy;
  /** Called to read the models again. */
  readonly onRetryModels: () => void;
  /** Called to read the agents again. */
  readonly onRetryAgents: () => void;
}

/**
 * Fold one read into the draft, keeping the draft's own choices in step.
 *
 * Kept as a pure updater: the body owns the requests, so nothing here may start one
 * from inside a state update React might run twice.
 *
 * @param draft the current draft
 * @param section which read to fold in
 * @returns the next draft
 */
function foldReads(
  draft: FirstRunState,
  models: Section<readonly ModelEntry[]>,
  agents: Section<readonly AgentRow[]>,
): FirstRunState {
  let next = draft;

  if (models.state === "ready") {
    next = settleModels(next, { ok: true, value: models.value });
  } else if (models.state === "failed") {
    next = settleModels(next, { ok: false, failure: models.failure });
  } else if (models.state === "loading") {
    next = beginModelsRead(next);
  }

  if (agents.state === "ready") {
    next = settleAgents(next, { ok: true, value: agents.value });
  } else if (agents.state === "failed") {
    next = settleAgents(next, { ok: false, failure: agents.failure });
  } else if (agents.state === "loading") {
    next = beginAgentsRead(next);
  }

  return next;
}

/**
 * The model and agent sections.
 *
 * @param props the reads, actions, wording and retry callbacks
 * @returns the two sections
 */
export function AgentSection({
  models,
  agents,
  actions,
  copy,
  onRetryModels,
  onRetryAgents,
}: AgentSectionProps): ReactElement {
  const t = useT();
  const [draft, setDraft] = useState<FirstRunState>(initialFirstRunState);

  const draftRef = useRef(draft);
  draftRef.current = draft;

  const actionsRef = useRef(actions);
  actionsRef.current = actions;

  useEffect(() => {
    setDraft((current) => foldReads(current, models, agents));
  }, [agents, models]);

  const plan = planAgentCreate(draft);
  const entries = draft.models.state === "ready" ? draft.models.value : null;
  const existing = draft.agents.state === "ready" ? draft.agents.value : null;

  const create = useCallback(() => {
    const planned = planAgentCreate(draftRef.current);

    if (!planned.ok) return;

    setDraft((current) => beginAgentCreate(current));

    void (async () => {
      const settled = await actionsRef.current.createAgent(planned.request);
      setDraft((current) => settleAgentCreate(current, settled));
      if (settled.ok) onRetryAgents();
    })();
  }, [onRetryAgents]);

  const modelChoice = (
    <section className="hz-settings-main__section" data-testid="settings-main-models">
      {models.state === "failed" ? (
        <ErrorState
          title={failureSentence(models.failure, copy)}
          {...failureDetailProps(models.failure, t)}
          onRetry={onRetryModels}
        />
      ) : null}

      {models.state === "loading" ? (
        <p className="hz-settings-main__status">{t("common.state.loading")}</p>
      ) : null}

      {entries === null ? null : entries.length === 0 ? (
        <EmptyState title={copy.modelsEmpty} />
      ) : (
        <label className="hz-settings-layout__select">
          {t("page.settings.desktop.agentDefaultModel")}
          <select
            value={draft.chosenModel ?? ""}
            onChange={(event) => {
              const handle = event.currentTarget.value;
              setDraft((current) => chooseModel(current, handle));
            }}
          >
            <option value="" disabled>
              {t("page.settings.desktop.agentDefaultModel")}
            </option>
            {entries.map((entry) => (
              <option key={entry.handle} value={entry.handle}>
                {entry.label}
              </option>
            ))}
          </select>
        </label>
      )}
    </section>
  );
  const personalityFields = (
    <fieldset className="hz-settings-main__fieldset" disabled={draft.creating}>
      {/* The preset, not a name: the registered create action takes a personality
            and an optional model, and has no parameter for a name. The list is the
            contract's own closed set. */}
      <legend className="hz-settings-main__field-label">{copy.personalityLabel}</legend>
      <ul className="hz-settings-main__list">
        {AGENT_PERSONALITIES.map((personality) => (
          <li className="hz-settings-main__choice" key={personality}>
            <label>
              <input
                type="radio"
                name="settings-main-personality"
                value={personality}
                checked={draft.chosenPersonality === personality}
                onChange={() => {
                  setDraft((current) => choosePersonality(current, personality));
                }}
              />{" "}
              {copy.personalityLabels[personality]}
            </label>
            <span className="hz-settings-main__choice-handle">{personality}</span>
          </li>
        ))}
      </ul>
    </fieldset>
  );
  const createButton = (
    <Button variant="primary" disabled={!plan.ok} loading={draft.creating} onClick={create}>
      {draft.creating ? copy.creatingAgent : copy.createAgent}
    </Button>
  );
  const failure =
    draft.createFailure === null ? null : (
      <>
        <p className="hz-settings-main__status" data-tone="danger" role="alert">
          {failureSentence(draft.createFailure, copy)}
        </p>
        <FailureDetail failure={draft.createFailure} />
      </>
    );
  const openButton = (chosen: string | null) =>
    chosen === null ? null : (
      <Button
        variant="secondary"
        onClick={() => actionsRef.current.openComposer({ agentId: chosen })}
      >
        {copy.openConversation}
      </Button>
    );

  return (
    <section className="hz-settings-main__section" data-testid="settings-main-agents">
      <h3 className="hz-settings-main__section-title">{copy.agentTitle}</h3>

      {agents.state === "failed" ? (
        <ErrorState
          title={failureSentence(agents.failure, copy)}
          {...failureDetailProps(agents.failure, t)}
          onRetry={onRetryAgents}
        />
      ) : null}

      {agents.state === "loading" ? (
        <p className="hz-settings-main__status">{t("common.state.loading")}</p>
      ) : null}

      {existing === null ? null : existing.length === 0 ? (
        <EmptyState title={copy.agentsEmpty} />
      ) : (
        <ul className="hz-settings-main__list">
          {existing.map((row) => {
            // The engine's own reading of the model this agent runs. It is a
            // fact the row prints, not a draft and not a switch: changing an
            // agent's model happens in the composer, so this route draws what is
            // configured and offers no second place that writes it.
            const model = shownAgentModel(row.model);

            return (
              <li className="hz-settings-main__choice" key={row.id}>
                <label>
                  <input
                    type="radio"
                    name="settings-main-agent"
                    value={row.id}
                    checked={draft.chosenAgentId === row.id}
                    onChange={() => {
                      setDraft((current) => chooseAgent(current, row.id));
                    }}
                  />{" "}
                  {row.name ?? row.id}
                </label>
                {/* The handle, not a label: it is the engine's own name for the
                    model, so a reader can compare it with the one connected
                    provider. An agent that names no model draws nothing rather
                    than a sentence claiming one. The fact is labelled because
                    this route does not change it: model editing lives in the
                    composer. */}
                {model === null ? null : (
                  <span data-testid={`settings-main-agent-model-${row.id}`}>
                    {t("page.settings.agent.modelReadOnly")}:{" "}
                    <span className="hz-settings-main__choice-handle">{model}</span>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <div className="hz-settings-main__controls">
        {openButton(continueAgentId({ ...draft, createdAgent: null }))}
      </div>
      <details className="hz-settings-layout__create-agent">
        <summary>
          <Icon name="chevronDown" className="hz-settings-disclosure-chevron" />
          {copy.createAgent}
        </summary>
        {modelChoice}
        {personalityFields}
        <div className="hz-settings-main__controls">
          {createButton}
          {openButton(draft.createdAgent?.agentId ?? null)}
        </div>
        {failure}
      </details>
    </section>
  );
}
