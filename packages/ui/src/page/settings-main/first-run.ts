/**
 * The first-run body's state: what is already configured, which gap is still
 * open, and what the reader has chosen.
 *
 * ## Why the step is derived, never stored
 *
 * First run is not a wizard with a cursor a reader can drag back into a step that
 * no longer applies. It is a set of gaps -- no provider, no model, no agent --
 * and the step to show is a function of what the reads returned. It therefore
 * moves on its own when a gap closes, and there is no second copy of the answer
 * to correct after every read.
 *
 * ## Why an existing setup is left alone
 *
 * A reader arriving with a working connection must meet "continue", not a form
 * that asks them to connect again. Each step is entered only when its own read
 * says the thing is missing, so this body cannot overwrite a stored choice. That
 * is the "only fill gaps" rule expressed as the shape of the machine rather than
 * as a check somebody has to remember.
 *
 * ## Why a model is never guessed
 *
 * A measured engine answered an empty convenience handle list while its explicit
 * entries carried the one usable handle, so the entries are the authority. A
 * model is preselected only when the engine itself marks exactly one entry as its
 * default; any other choice would be a handle this build invented, and the
 * engine would either refuse it or accept a different one than the reader saw.
 *
 * ## Why "configured" is not "connected"
 *
 * A stored provider row is a fact about a file, not about working credentials.
 * Whether the key still works is a live question only the host can ask, so the
 * provider step completes on `configured` and draws `verification` beside it
 * without ever deriving one from the other.
 */

import { isAgentPersonality } from "./contract.js";
import type {
  AgentCreateReply,
  AgentCreateRequest,
  AgentPersonality,
  AgentRow,
  CredentialField,
  ModelEntry,
  ProviderRow,
  SettingsFailure,
  SettingsMainActions,
  Settled,
} from "./contract.js";

/** Identifies this module in diagnostics. */
export const FIRST_RUN_STATE_LAYER = "page/settings-main/first-run" as const;

/** Which section of the first-run body the reader is looking at. */
export type FirstRunStep = "provider" | "model" | "agent" | "ready";

/** One read result the body draws. */
export type Section<T> =
  | { readonly state: "idle" }
  | { readonly state: "loading" }
  | { readonly state: "ready"; readonly value: T }
  | { readonly state: "failed"; readonly failure: SettingsFailure };

/** The empty section, before any read. */
export function idleSection<T>(): Section<T> {
  return { state: "idle" };
}

/** The first-run body's state. */
export interface FirstRunState {
  /** The provider catalogue and its configured rows. */
  readonly providers: Section<readonly ProviderRow[]>;
  /** The model catalogue entries. */
  readonly models: Section<readonly ModelEntry[]>;
  /** The agents that already exist. */
  readonly agents: Section<readonly AgentRow[]>;
  /** The model handle the reader picked, or `null` while nothing is chosen. */
  readonly chosenModel: string | null;
  /** The existing agent the reader picked, or `null`. */
  readonly chosenAgentId: string | null;
  /** The preset the reader picked for a new agent, or `null`. */
  readonly chosenPersonality: AgentPersonality | null;
  /** The agent an explicit create just produced, or `null`. */
  readonly createdAgent: AgentCreateReply | null;
  /** The create command is travelling. */
  readonly creating: boolean;
  /** The last create failure, kept beside the form. */
  readonly createFailure: SettingsFailure | null;
}

/** The empty first-run state: nothing read, nothing typed, nothing created. */
export function initialFirstRunState(): FirstRunState {
  return {
    providers: idleSection(),
    models: idleSection(),
    agents: idleSection(),
    chosenModel: null,
    chosenAgentId: null,
    chosenPersonality: null,
    createdAgent: null,
    creating: false,
    createFailure: null,
  };
}

/**
 * The handle the engine itself marks as its default, when it marks exactly one.
 *
 * @param entries the engine's explicit entries
 * @returns that handle, or `null` when the engine named none or several
 */
export function engineDefaultModel(entries: readonly ModelEntry[]): string | null {
  const marked = entries.filter((entry) => entry.isDefault === true);

  return marked.length === 1 ? (marked[0]?.handle ?? null) : null;
}

/** The stored connection's row, or `null`. Stored, not proven live. */
export function configuredProvider(rows: readonly ProviderRow[]): ProviderRow | null {
  return rows.find((row) => row.configured) ?? null;
}

/**
 * The agent this body would hand to the composer, or `null` while undecided.
 *
 * An explicit create wins over the stored list: the reader just made that
 * choice, and an existing agent they did not pick is not a substitute for it.
 * Without a create, a pick from the list is used; with exactly one row that row
 * is the pick. Several rows with no pick answer nothing, so the reader is asked
 * rather than guessed for.
 *
 * @param state the first-run state
 * @returns the agent id to continue with, or `null`
 */
export function continueAgentId(state: FirstRunState): string | null {
  if (state.createdAgent !== null) return state.createdAgent.agentId;

  if (state.agents.state !== "ready") return null;

  if (state.chosenAgentId !== null) {
    const picked = state.agents.value.find((row) => row.id === state.chosenAgentId);

    return picked?.id ?? null;
  }

  return state.agents.value.length === 1 ? (state.agents.value[0]?.id ?? null) : null;
}

/**
 * Which step the reader should be looking at.
 *
 * An unread section never advances the step: "we have not looked yet" must not be
 * drawn as "there is nothing". A reader who has a connection and an agent is at
 * `ready`, which is the continue screen.
 *
 * @param state the first-run state
 * @returns the step to show
 */
export function stepOf(state: FirstRunState): FirstRunStep {
  if (state.providers.state !== "ready") return "provider";
  if (configuredProvider(state.providers.value) === null) return "provider";
  if (state.chosenModel === null) return "model";
  if (continueAgentId(state) === null) return "agent";

  return "ready";
}

/**
 * Whether the reader has something to continue with right now.
 *
 * @param state the first-run state
 * @returns whether the continue control may be offered
 */
export function canContinue(state: FirstRunState): boolean {
  return continueAgentId(state) !== null;
}

/** What an explicit create needs, or why it cannot be built. */
export type AgentCreatePlan =
  | { readonly ok: true; readonly request: AgentCreateRequest }
  | { readonly ok: false; readonly reason: "no-personality" | "no-model" };

/**
 * Turn the chosen preset and the chosen model into a create request.
 *
 * Both halves are carried, and neither is defaulted. The contract registers this
 * action as a preset plus an optional model, so a request built here maps onto
 * exactly those two fields -- there is no name to lose, because the action has no
 * parameter for one.
 *
 * @param state the first-run state
 * @returns the request to send, or the reason there is none
 */
export function planAgentCreate(state: FirstRunState): AgentCreatePlan {
  if (state.chosenPersonality === null) return { ok: false, reason: "no-personality" };
  if (state.chosenModel === null) return { ok: false, reason: "no-model" };

  return {
    ok: true,
    request: { personality: state.chosenPersonality, modelHandle: state.chosenModel },
  };
}

/**
 * Start one of the body's reads.
 *
 * Single-flight per section: a second read while one is out would only race it,
 * and whichever answer came first would be painted as the answer to the last
 * question. A read that is already travelling is a no-op.
 *
 * @param state the first-run state
 * @param section which read to start
 * @returns the next state
 */
export function beginProvidersRead(state: FirstRunState): FirstRunState {
  return state.providers.state === "loading"
    ? state
    : { ...state, providers: { state: "loading" } };
}

/** @param state the first-run state @returns the next state */
export function beginModelsRead(state: FirstRunState): FirstRunState {
  return state.models.state === "loading" ? state : { ...state, models: { state: "loading" } };
}

/** @param state the first-run state @returns the next state */
export function beginAgentsRead(state: FirstRunState): FirstRunState {
  return state.agents.state === "loading" ? state : { ...state, agents: { state: "loading" } };
}

/**
 * Apply the provider read.
 *
 * A failure replaces the section rather than keeping the previous value: in this
 * body the failed read is what the reader needs, because it is the reason the
 * step did not move. Rows are never merged with the old list, so no stale row
 * survives a re-read.
 *
 * @param state the first-run state
 * @param result what the host answered
 * @returns the next state
 */
export function settleProviders(
  state: FirstRunState,
  result: Settled<readonly ProviderRow[]>,
): FirstRunState {
  if (!result.ok) return { ...state, providers: { state: "failed", failure: result.failure } };

  return { ...state, providers: { state: "ready", value: result.value } };
}

/**
 * Apply the model read.
 *
 * A model the reader picked survives only while the catalogue still offers it:
 * the catalogue is re-read after a connection, and a handle that disappeared is
 * not a choice any more. When the engine marks exactly one entry as its default
 * and nothing is chosen yet, that handle is preselected -- the engine's own
 * statement, not a guess.
 *
 * @param state the first-run state
 * @param result what the host answered
 * @returns the next state
 */
export function settleModels(
  state: FirstRunState,
  result: Settled<readonly ModelEntry[]>,
): FirstRunState {
  if (!result.ok) return { ...state, models: { state: "failed", failure: result.failure } };

  const entries = result.value;
  const stillOffered =
    state.chosenModel !== null && entries.some((entry) => entry.handle === state.chosenModel);

  return {
    ...state,
    models: { state: "ready", value: entries },
    chosenModel: stillOffered ? state.chosenModel : engineDefaultModel(entries),
  };
}

/**
 * Apply the agent read.
 *
 * A pick that names an agent the list no longer contains is dropped for the same
 * reason a vanished model is: the id would address nothing.
 *
 * @param state the first-run state
 * @param result what the host answered
 * @returns the next state
 */
export function settleAgents(
  state: FirstRunState,
  result: Settled<readonly AgentRow[]>,
): FirstRunState {
  if (!result.ok) return { ...state, agents: { state: "failed", failure: result.failure } };

  const rows = result.value;
  const pickStillThere =
    state.chosenAgentId !== null && rows.some((row) => row.id === state.chosenAgentId);

  return {
    ...state,
    agents: { state: "ready", value: rows },
    chosenAgentId: pickStillThere ? state.chosenAgentId : null,
  };
}

/**
 * Record the reader's model choice.
 *
 * Only a handle the current catalogue offers is accepted: a closed list is what
 * makes "the engine will recognise this" true, and a value from outside it would
 * be dropped on the wire without any answer at all.
 *
 * @param state the first-run state
 * @param handle the handle the engine listed, or `null` to clear
 * @returns the next state
 */
export function chooseModel(state: FirstRunState, handle: string | null): FirstRunState {
  if (handle === null) return { ...state, chosenModel: null };

  if (state.models.state !== "ready") return state;
  if (!state.models.value.some((entry) => entry.handle === handle)) return state;

  return { ...state, chosenModel: handle };
}

/**
 * Record the reader's pick of an existing agent.
 *
 * @param state the first-run state
 * @param agentId an id from the current list, or `null` to clear
 * @returns the next state
 */
export function chooseAgent(state: FirstRunState, agentId: string | null): FirstRunState {
  if (agentId === null) return { ...state, chosenAgentId: null };

  if (state.agents.state !== "ready") return state;
  if (!state.agents.value.some((row) => row.id === agentId)) return state;

  return { ...state, chosenAgentId: agentId };
}

/**
 * Record the reader's preset choice.
 *
 * Only a value from the contract's closed set is accepted, so the control cannot
 * put an identifier on the wire that the engine would refuse.
 *
 * @param state the first-run state
 * @param personality the preset, or `null` to clear
 * @returns the next state
 */
export function choosePersonality(
  state: FirstRunState,
  personality: AgentPersonality | null,
): FirstRunState {
  if (personality !== null && !isAgentPersonality(personality)) return state;

  return { ...state, chosenPersonality: personality, createFailure: null };
}

/**
 * Mark an explicit create as travelling.
 *
 * Refused when there is no plan: a create that cannot be built must not put the
 * form into a spinner it can never leave.
 *
 * @param state the first-run state
 * @returns the next state
 */
export function beginAgentCreate(state: FirstRunState): FirstRunState {
  if (state.creating || !planAgentCreate(state).ok) return state;

  return { ...state, creating: true, createFailure: null };
}

/**
 * Apply the create's answer.
 *
 * A reply with an id is remembered so the composer hand-off has an agent this
 * body chose; the agent list is dropped rather than patched, because the engine
 * is the authority on what exists. A reply *without* an id is reported as an
 * unconfirmed effect rather than as success: the create may well have happened,
 * but nothing here can bind a conversation to an agent it cannot name, and
 * pretending otherwise would open a conversation against whatever the host's
 * default happens to be.
 *
 * @param state the first-run state
 * @param result what the host answered
 * @returns the next state
 */
export function settleAgentCreate(
  state: FirstRunState,
  result: Settled<AgentCreateReply>,
): FirstRunState {
  if (!result.ok) return { ...state, creating: false, createFailure: result.failure };

  if (result.value.agentId === null) {
    return {
      ...state,
      creating: false,
      createFailure: { phase: "effect", detail: null },
      agents: idleSection(),
    };
  }

  return {
    ...state,
    creating: false,
    createdAgent: result.value,
    createFailure: null,
    agents: idleSection(),
  };
}

/**
 * The fields a provider needs, in the engine's order.
 *
 * A secret field is drawn as a password box and never pre-filled, whatever the
 * engine says about the stored state: the page cannot obtain the stored value,
 * and a field that looked filled would be a lie about what would be sent.
 *
 * @param row the provider row
 * @returns its credential fields
 */
export function credentialFields(row: ProviderRow): readonly CredentialField[] {
  return row.fields;
}

/**
 * Whether every required field has a non-empty value.
 *
 * Only the typed values are consulted. A missing required field is never sent as
 * an empty string: the engine would refuse the connection or store a blank
 * secret, and the second is worse.
 *
 * @param row the provider row
 * @param values what was typed, keyed by the engine's field name
 * @returns whether the form may be sent
 */
export function credentialsComplete(
  row: ProviderRow,
  values: Readonly<Record<string, string>>,
): boolean {
  return row.fields.every((field) => !field.required || (values[field.key] ?? "").trim() !== "");
}

/**
 * Hand one agent to the ordinary conversation composer.
 *
 * The page never sends a turn itself: binding an agent and opening the ordinary
 * conversation page is the whole hand-off, and the first message is typed where
 * every other message is typed.
 *
 * @param actions the host's injected actions
 * @param agentId the agent to bind
 */
export function continueToComposer(actions: SettingsMainActions, agentId: string): void {
  actions.openComposer({ agentId });
}
