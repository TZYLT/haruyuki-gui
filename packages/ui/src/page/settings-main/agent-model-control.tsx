/**
 * One agent row's model switch.
 *
 * ## What it draws
 *
 * A select over the catalogue the body already read, the handle in force, and an
 * explicit apply. The select is seeded from the engine's reading, not from the
 * first catalogue entry: an agent that names no model, or names one this
 * catalogue does not offer, shows the placeholder until the reader picks, which is
 * what makes the write an explicit choice.
 *
 * ## What it will not do
 *
 * It does not invent a handle, does not write the handle already in force, and
 * does not draw an optimistic value: the row shows what the previous reading said
 * until the host answers with its own re-read. A refusal leaves that value on
 * screen and quotes the host's reason under it. When the engine answers but keeps
 * the previous handle, the row says so instead of looking like a click that was
 * ignored.
 */

import { useState, type ReactElement } from "react";

import { Button } from "../../components/Button.js";

import {
  applyableAgentModel,
  beginAgentModelWrite,
  chooseAgentModel,
  initialAgentModelState,
  settleAgentModelWrite,
} from "./agent-model-state.js";
import type {
  AgentModelReading,
  ModelEntry,
  SettingsMainActions,
  SettingsMainCopy,
} from "./contract.js";
import { FailureDetail } from "./failure-detail.js";
import { failureSentence } from "./failure-copy.js";

/** Props of {@link AgentModelControl}. */
export interface AgentModelControlProps {
  /** The agent whose model changes. */
  readonly agentId: string;
  /** The handle the engine's reading names, or `null` when it named none. */
  readonly currentModel: string | null;
  /** The catalogue the body read, never empty: an absent catalogue draws no control. */
  readonly entries: readonly ModelEntry[];
  /** The write verb, present only on a host that wired it. */
  readonly write: NonNullable<SettingsMainActions["writeAgentModel"]>;
  /** The wording of this surface. */
  readonly copy: SettingsMainCopy;
  /** Hand one applied reading to the body so the row draws the engine's value. */
  readonly onApplied: (reading: AgentModelReading) => void;
}

/**
 * The model switch for one agent row.
 *
 * @param props the agent, its reading, the catalogue and the write verb
 * @returns the control
 */
export function AgentModelControl({
  agentId,
  currentModel,
  entries,
  write,
  copy,
  onApplied,
}: AgentModelControlProps): ReactElement {
  const [state, setState] = useState(initialAgentModelState);

  // A handle the engine names but this catalogue does not list cannot be the
  // select's value: the browser would either show a stale row or nothing, and the
  // stale one is the worse lie. The row's handle line still shows the engine's
  // spelling, and the select asks for a choice instead of pretending.
  const listed =
    currentModel !== null && entries.some((entry) => entry.handle === currentModel)
      ? currentModel
      : null;

  const applyable = applyableAgentModel(state, listed);
  const failure =
    state.failure === null ? null : (
      <>
        <p className="hz-settings-main__status" data-tone="danger" role="alert">
          {failureSentence(state.failure, copy)}
        </p>
        <FailureDetail failure={state.failure} />
      </>
    );

  return (
    <div className="hz-settings-main__agent-model">
      <label className="hz-settings-layout__select">
        {copy.agentModelLabel}
        <select
          data-testid={`settings-main-agent-model-select-${agentId}`}
          value={state.pick ?? listed ?? ""}
          disabled={state.pending}
          onChange={(event) => {
            const handle = event.currentTarget.value;
            setState((current) => chooseAgentModel(current, handle, entries));
          }}
        >
          {/* The placeholder is disabled and never preselected: the catalogue's
              own order is not a choice, and the engine's default is not this
              row's. A reader who has not picked sends nothing. */}
          <option value="" disabled>
            {copy.agentModelLabel}
          </option>
          {entries.map((entry) => (
            <option key={entry.handle} value={entry.handle}>
              {entry.label}
            </option>
          ))}
        </select>
      </label>

      <Button
        variant="secondary"
        data-testid={`settings-main-agent-model-apply-${agentId}`}
        disabled={applyable === null}
        loading={state.pending}
        onClick={() => {
          if (applyable === null) return;

          const handle = applyable;
          setState(beginAgentModelWrite(handle));
          const previous = currentModel;

          void (async () => {
            const settled = await write({ agentId, modelHandle: handle });
            setState(settleAgentModelWrite(previous, settled));
            if (settled.ok) onApplied(settled.value);
          })();
        }}
      >
        {state.pending ? copy.agentModelApplying : copy.agentModelApply}
      </Button>

      {state.kept ? (
        <p
          className="hz-settings-main__status"
          data-tone="warning"
          data-testid={`settings-main-agent-model-kept-${agentId}`}
        >
          {copy.applyKept}
        </p>
      ) : null}

      {failure}
    </div>
  );
}
