/**
 * One session's settings, as a value machine: what is being read, what arrived,
 * and whether the answer is still about the question on screen.
 *
 * ## Why a scope switch throws the answer away
 *
 * The engine addresses the working directory, the permission mode and the
 * toolset per `(agent, conversation)`, and it answers a read with a status frame
 * that names its own scope. The settings surface changes scope whenever the
 * reader picks another conversation -- and a read sent for the previous pair can
 * arrive after that pick. Painting it would show one conversation's directory
 * and permission rules under another conversation's heading, which is the exact
 * cross-conversation echo this surface exists to avoid.
 *
 * Two independent checks close that, and they are deliberately not the same
 * number. The **host generation** is a value the shell owns and compares
 * exactly: the host refuses a request tagged with a generation it did not issue,
 * so this module stamps it verbatim and never invents a larger one. The **local
 * epoch** is this surface's own counter, bumped on every switch and carried by the
 * request object but never put on the wire; it is what tells two questions apart
 * when the pair returns to a conversation it already showed (A -> B -> A), where
 * the scope and the host generation are both identical to the first question's.
 * A result that fails either check is dropped and counted, and the previous
 * confirmed value stays on screen -- a stale answer is not a correction, and it is
 * not an empty state either.
 *
 * ## Why "unconfirmed" is not "failed"
 *
 * A device change has no request/reply pairing: the only acknowledgement is a
 * later status frame for the same runtime scope. So a write can be accepted and
 * never confirmed, and that is an ordinary outcome rather than an error. The
 * state keeps it as `unconfirmed` and keeps the last confirmed reading, because
 * "we do not know" and "nothing happened" lead a reader to different next steps.
 *
 * ## What this module is not
 *
 * It never sends, never reads a clock and never remembers a previous reading
 * beyond the one confirmed value. Every transition is a pure function of the
 * state it is handed, so a test can replay a scope switch without a transport.
 */

import type {
  RuleList,
  SessionCwdWriteRequest,
  SessionModeWriteRequest,
  SessionReading,
  SessionReadRequest,
  SessionScope,
  SessionToolsetWriteRequest,
  SettingsFailure,
  Settled,
  ToolsetList,
} from "./contract.js";

/** Identifies this module in diagnostics. */
export const SESSION_SETTINGS_STATE_LAYER = "page/settings-main/session-state" as const;

/** What a scoped write is changing. */
export type SessionWriteKind = "cwd" | "toolset" | "mode";

/**
 * A result that arrived after the screen moved on.
 *
 * Recorded rather than swallowed: a page that silently drops answers cannot
 * tell a slow host from a broken one, and the reader is owed the sentence that
 * the value they see is the confirmed one rather than the newest one.
 */
export interface DiscardedReading {
  /** The scope the late answer named, when it named a usable one. */
  readonly received: SessionScope | null;
  /** The scope the page is on now. */
  readonly expected: SessionScope;
  /** The generation the late answer was stamped with. */
  readonly generation: number;
  /** Increments on every discard, so a repeated drop is still observable. */
  readonly seq: number;
}

/** What the session section is doing right now. */
export type SessionLoad = "idle" | "loading" | "ready" | "failed";

/**
 * The session section's whole state.
 *
 * `reading` is the last *confirmed* answer for `scope`; it is never cleared by a
 * failed write, only by a scope change, because a failure to apply a change says
 * nothing about the value that is still in force.
 */
export interface SessionSettingsState {
  /** The pair the page is currently asking about, or `null` before any pick. */
  readonly scope: SessionScope | null;
  /**
   * The host's connection generation, exactly as the host reported it.
   *
   * This is not this module's counter and must never be bumped here: the shell
   * compares every request against the generation it is currently serving and
   * refuses one it did not issue, so an invented number would be refused forever.
   * It may be `0` - a host that has not crossed a boundary yet reports zero and
   * accepts zero - and nothing here treats zero as "no generation".
   */
  readonly generation: number;
  /**
   * This surface's own invalidation epoch, never sent to a host.
   *
   * It moves whenever the pair or the host generation moves, which is what keeps
   * a late answer out after A -> B -> A: that answer names the same pair and the
   * same host generation as the question on screen, so only this counter can tell
   * them apart. Zero is the state before any pick.
   */
  readonly epoch: number;
  /** Idle, reading, ready, or the read failed. */
  readonly load: SessionLoad;
  /** The last confirmed reading, or `null` when none is held for this scope. */
  readonly reading: SessionReading | null;
  /** The last read failure; cleared by the next read. */
  readonly failure: SettingsFailure | null;
  /** The write currently travelling, or `none`. */
  readonly pending: "none" | SessionWriteKind;
  /**
   * The last write that was accepted and never confirmed.
   *
   * Kept apart from {@link failure} because the advice differs: a refusal means
   * try again, an unconfirmed write means look before repeating.
   */
  readonly unconfirmed: SettingsFailure | null;
  /** The last answer dropped because the screen had moved on. */
  readonly discarded: DiscardedReading | null;
}

/** The empty state: no scope, nothing read, nothing pending. */
export function initialSessionState(): SessionSettingsState {
  return {
    scope: null,
    generation: 0,
    epoch: 0,
    load: "idle",
    reading: null,
    failure: null,
    pending: "none",
    unconfirmed: null,
    discarded: null,
  };
}

/** Exact scope equality, both ids compared as the wire spells them. */
function sameScope(left: SessionScope, right: SessionScope): boolean {
  return left.agentId === right.agentId && left.conversationId === right.conversationId;
}

/** A scope with both ids present and non-empty, or `null`. */
export function asScope(value: unknown): SessionScope | null {
  if (typeof value !== "object" || value === null) return null;

  const record = value as Record<string, unknown>;
  const agentId = record["agentId"];
  const conversationId = record["conversationId"];

  if (typeof agentId !== "string" || agentId === "") return null;
  if (typeof conversationId !== "string" || conversationId === "") return null;

  return { agentId, conversationId };
}

/**
 * Point the section at one session, bumping the local epoch when anything moves.
 *
 * A change drops the confirmed reading rather than keeping it behind a loading
 * state: the old values belong to another conversation, and a section that drew
 * them while the new read travelled would be showing a fact about somewhere
 * else. Re-selecting the same scope at the same host generation is not a change
 * and keeps the reading, so a retry does not blank a value that is still correct.
 *
 * The host's generation is copied, never computed. A different pair and a new host
 * generation are both reasons to forget what is on screen, and both are recorded
 * as a new epoch; the generation itself is only ever the host's number, including
 * zero, because the shell compares it exactly and refuses anything it did not
 * issue.
 *
 * @param state the current state
 * @param scope the pair to show, or `null` to clear
 * @param generation the host's connection generation
 * @returns the state pointing at the new scope
 */
export function selectScope(
  state: SessionSettingsState,
  scope: SessionScope | null,
  generation?: number,
): SessionSettingsState {
  const hostGeneration = generation === undefined ? 0 : generation;

  if (scope === null) {
    if (state.scope === null && state.generation === hostGeneration) return state;

    return {
      ...initialSessionState(),
      generation: hostGeneration,
      epoch: state.epoch + 1,
      discarded: state.discarded,
    };
  }

  const samePair = state.scope !== null && sameScope(state.scope, scope);

  if (samePair && state.generation === hostGeneration) return state;

  return {
    ...initialSessionState(),
    scope,
    generation: hostGeneration,
    epoch: state.epoch + 1,
    discarded: state.discarded,
  };
}

/**
 * One issued request: what the host is sent, and which local question it answers.
 *
 * The two halves are kept apart on purpose. `request` is the only thing a host
 * sees, and it carries the pair plus the host's own generation. `epoch` never
 * leaves this process: it is how a late answer is recognised after the reader
 * looked at another conversation and came back, a case the pair and the host
 * generation cannot distinguish.
 */
export interface SessionTicket<T extends SessionReadRequest = SessionReadRequest> {
  /** The value handed to the host's action, and nothing else. */
  readonly request: T;
  /** This surface's epoch at the moment the request was minted. */
  readonly epoch: number;
}

/**
 * The request that would read the current scope, or `null` before a pick.
 *
 * Built here rather than by the caller so the generation cannot drift from the
 * one the answer will be checked against - and so the ticket carries the epoch the
 * answer must still match.
 *
 * @param state the current state
 * @returns the ticket to send, or `null` when there is no scope
 */
export function readRequest(state: SessionSettingsState): SessionTicket | null {
  if (state.scope === null) return null;

  return { request: { scope: state.scope, generation: state.generation }, epoch: state.epoch };
}

/**
 * Mark a read as travelling.
 *
 * @param state the current state
 * @returns the state with a read in flight, or the same state with no scope
 */
export function beginRead(state: SessionSettingsState): SessionSettingsState {
  if (state.scope === null) return state;

  return { ...state, load: "loading", failure: null, unconfirmed: null };
}

/**
 * Whether the question a ticket asked is still the question on screen.
 *
 * Three fields have to agree, and the epoch is not redundant with the other two:
 * after A -> B -> A the pair and the host generation are exactly what they were,
 * so only the epoch can say that this answer belongs to the conversation the
 * reader has since left and returned to.
 *
 * @param state the current state
 * @param ticket the ticket the answer belongs to
 * @returns whether the answer may be applied
 */
function ticketIsCurrent(state: SessionSettingsState, ticket: SessionTicket): boolean {
  if (state.scope === null) return false;
  if (ticket.epoch !== state.epoch) return false;
  if (ticket.request.generation !== state.generation) return false;

  return sameScope(ticket.request.scope, state.scope);
}

/**
 * Whether an answer still belongs to the question on screen.
 *
 * The ticket is the local half; the reading is the host's half, and it must carry
 * the same pair and the same host generation. The second check is not redundant: a
 * host that resolved a request against the wrong pair, or a status frame that
 * arrived for another conversation, would pass the first and fail this one.
 *
 * @param state the current state
 * @param ticket the ticket the answer belongs to
 * @param reading the reading the answer carries
 * @returns whether the answer may be applied
 */
function answerIsCurrent(
  state: SessionSettingsState,
  ticket: SessionTicket,
  reading: SessionReading,
): boolean {
  if (!ticketIsCurrent(state, ticket)) return false;

  const scope = state.scope;

  if (scope === null || reading.generation !== state.generation) return false;

  return sameScope(reading.scope, scope);
}

/** Record a dropped answer without disturbing the confirmed value. */
function discard(
  state: SessionSettingsState,
  received: SessionScope | null,
  generation: number,
): SessionSettingsState {
  const seq = (state.discarded?.seq ?? 0) + 1;

  if (state.scope === null) return state;

  return {
    ...state,
    discarded: { received, expected: state.scope, generation, seq },
    // A write that answers late leaves nothing pending: the answer is about a
    // question that no longer applies, and a stuck spinner would be worse than
    // the fact that this one was dropped.
    pending: "none",
  };
}

/**
 * Apply a read's answer.
 *
 * Only a current answer replaces the confirmed reading. A late one is recorded
 * and dropped; the previous value stays, because the reader is still looking at
 * the session it belongs to.
 *
 * @param state the current state
 * @param ticket the ticket the answer belongs to
 * @param result what the host answered
 * @returns the next state
 */
export function settleRead(
  state: SessionSettingsState,
  ticket: SessionTicket,
  result: Settled<SessionReading>,
): SessionSettingsState {
  const asked = ticket.request;

  if (!result.ok) {
    if (!ticketIsCurrent(state, ticket)) {
      return discard(state, asked.scope, asked.generation);
    }

    return { ...state, load: "failed", failure: result.failure };
  }

  if (!answerIsCurrent(state, ticket, result.value)) {
    return discard(state, result.value.scope, asked.generation);
  }

  return {
    ...state,
    load: "ready",
    reading: result.value,
    failure: null,
    unconfirmed: null,
    pending: "none",
    // The reader has now seen a confirmed value for the pair on screen, so the
    // note about an answer having been dropped has done its job. Leaving it up
    // would turn a one-off event into a permanent warning.
    discarded: null,
  };
}

/**
 * Mark a scoped write as travelling.
 *
 * Refused locally with no scope: a write needs a pair to address, and sending
 * one without would let the host's own default decide which conversation it
 * changed. A write while another is in flight is refused for the same reason two
 * writes to one scope are never independent -- the second would be applied to a
 * state the first has not finished changing.
 *
 * @param state the current state
 * @param kind what is being written
 * @returns the next state, unchanged when there is nothing to write
 */
export function beginWrite(
  state: SessionSettingsState,
  kind: SessionWriteKind,
): SessionSettingsState {
  if (state.scope === null || state.pending !== "none") return state;

  return { ...state, pending: kind, unconfirmed: null };
}

/**
 * Apply a write's answer.
 *
 * A confirmed answer replaces the reading wholesale, because the host re-read it
 * for the same scope. A refusal keeps the last confirmed reading -- the previous
 * value is still the one in force -- and an unconfirmed write keeps it too while
 * saying so. Both settle `pending`, so no control is left spinning.
 *
 * @param state the current state
 * @param ticket the ticket the answer belongs to
 * @param kind what was written
 * @param result what the host answered
 * @returns the next state
 */
export function settleWrite(
  state: SessionSettingsState,
  ticket: SessionTicket,
  kind: SessionWriteKind,
  result: Settled<SessionReading>,
): SessionSettingsState {
  const settled: SessionSettingsState = { ...state, pending: "none" };
  const asked = ticket.request;

  if (!result.ok) {
    if (!ticketIsCurrent(state, ticket)) {
      return discard(state, asked.scope, asked.generation);
    }

    if (result.failure.phase === "effect") {
      return { ...settled, unconfirmed: result.failure };
    }

    return { ...settled, failure: result.failure };
  }

  if (!answerIsCurrent(state, ticket, result.value)) {
    return discard(state, result.value.scope, asked.generation);
  }

  // The write answered for this scope, so the value it re-read is authoritative
  // whether or not the engine confirmed the command that produced it. A write
  // answered with a different preference is reported by the reading itself; this
  // state never assumes the request landed.
  return {
    ...settled,
    load: "ready",
    reading: result.value,
    failure: null,
    unconfirmed: null,
  };
}

/**
 * The scope a write request would address, with the current generation.
 *
 * @param state the current state
 * @param value the value being written
 * @returns a cwd ticket, or `null` when there is no scope
 */
export function cwdWriteRequest(
  state: SessionSettingsState,
  value: string,
): SessionTicket<SessionCwdWriteRequest> | null {
  const base = readRequest(state);

  if (base === null || value === "") return null;

  return { request: { ...base.request, cwd: value }, epoch: base.epoch };
}

/**
 * The toolset request a preference would send.
 *
 * The value is not validated here beyond being non-empty: the list the engine
 * published is the only authority on which ids exist, and the surface offers
 * nothing outside it. An id that reached here anyway would be dropped by the
 * engine without any answer at all, which is why the control is a closed list.
 *
 * @param state the current state
 * @param preference the id to write
 * @returns a toolset request, or `null` when there is no scope
 */
export function toolsetWriteRequest(
  state: SessionSettingsState,
  preference: string,
): SessionTicket<SessionToolsetWriteRequest> | null {
  const base = readRequest(state);

  if (base === null || preference === "") return null;

  return { request: { ...base.request, preference }, epoch: base.epoch };
}

/**
 * The tier request a choice would send.
 *
 * The value is not validated against a list here: the tier list is the contract's
 * closed set and the control offers nothing outside it, while the engine is the
 * party that refuses a tier it does not accept - and a host that answers a refusal
 * is what the page draws.
 *
 * @param state the current state
 * @param mode the tier to switch to
 * @returns a mode ticket, or `null` when there is no scope
 */
export function modeWriteRequest(
  state: SessionSettingsState,
  mode: string,
): SessionTicket<SessionModeWriteRequest> | null {
  const base = readRequest(state);

  if (base === null || mode === "") return null;

  return { request: { ...base.request, mode }, epoch: base.epoch };
}

/**
 * The rules to draw for the confirmed reading.
 * A missing reading is not "no rules in effect": the state says nothing has been
 * read yet, and this answers `unreadable` so the surface can ask for a read
 * rather than assert a permission fact it does not hold.
 *
 * @param state the current state
 * @returns the rule list to draw
 */
export function rulesOf(state: SessionSettingsState): RuleList {
  return state.reading?.rules ?? { state: "unreadable", reason: "not-read" };
}

/**
 * The toolset catalogue to draw for the confirmed reading.
 *
 * @param state the current state
 * @returns the catalogue to draw
 */
export function toolsetsOf(state: SessionSettingsState): ToolsetList {
  return state.reading?.toolsets ?? { state: "absent" };
}
