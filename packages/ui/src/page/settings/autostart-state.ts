/**
 * The per-home autostart switch as a value machine: what the host read back,
 * what the user asked for, and what the write's own answer proves.
 *
 * ## Why the drawn state is never the requested one
 *
 * A login item is registered outside this process, so the only honest answer to
 * "is this home going to start at login" is a fresh read of the machine state.
 * The switch is therefore controlled by the host's reading: pressing it records
 * a request and sends it, and the drawn switch moves only when the host answers
 * with a reading that says the request was applied. A host that refuses (an
 * unreadable task, a task that belongs to another launcher, a denied Task
 * Scheduler call) answers with the state the machine actually holds, and that is
 * what the switch springs back to.
 *
 * ## Why a refused write is still a fulfilled promise
 *
 * `setAutostart` answers with a reading rather than throwing for a machine
 * state: "the delete was refused because the task is not provably ours" is an
 * answer, not a transport failure. The machine distinguishes the two by
 * comparing the answered state with the requested one. A reading that agrees is
 * `confirmed`; a reading that disagrees keeps the host's own `reason` as the
 * failure detail, without inventing one. A rejected promise (a bridge that could
 * not reach the main process at all) is the `failed` arm, and its message is
 * quoted unchanged.
 *
 * ## Why a scope change resets instead of patching
 *
 * The answer belongs to one engine home. When the host reports another home the
 * old reading is about another machine entry, so the state is replaced with a
 * fresh loading state rather than kept as context; the component then reads the
 * new home. A late answer for the old home is dropped by the section's own
 * generation guard, which is why this module never sees it.
 *
 * ## What this module is not
 *
 * It never sends, never reads a clock and never holds a promise: every
 * transition is a pure function of the state it receives. The two async helpers
 * at the end are the only place a host call is made, and they only turn a
 * rejection into the outcome arm the transitions understand.
 */

/** Identifies this module in diagnostics. */
export const AUTOSTART_STATE_LAYER = "page/settings/autostart-state" as const;

/**
 * The machine's own verdict about one home's scheduled task.
 *
 * `enabled` is the answer a switch draws, and `false` covers three different
 * answers: the query found no task (`absent`), the name is taken by another
 * launcher (`stale`), and the query itself failed (`unknown`). A surface that
 * has to say which one it is -- a command receipt, which cannot draw a reason
 * beside a checkbox -- reads this instead of inferring it from a bool.
 *
 * The words are the core plan's own and keep its meaning: `registered` is this
 * home's task, read back and proven to reference its launcher.
 */
export type AutostartMachineState = "registered" | "absent" | "stale" | "unknown";

/**
 * One home's autostart facts, as the host read them.
 *
 * The shape mirrors the desktop main-process answer field for field. It is
 * restated here rather than imported so a shared page never depends on a shell:
 * the host compiles against this interface structurally, and a field the shell
 * adds later is simply not drawn.
 */
export interface AutostartReading {
  /** True only when the machine was read back as this home's own registration. */
  readonly enabled: boolean;
  /** Real path of the home this answer is about; empty when there is none. */
  readonly home: string;
  /** False only on a platform the host does not implement. */
  readonly supported: boolean;
  /**
   * The machine's own verdict, when the host can state one.
   *
   * Optional because a host that cannot state it (an older port, a platform with
   * no implementation, a home the plan could not turn into an identity) is not
   * reporting `absent` for it. A surface that needs the three answers the switch
   * cannot draw reads this, and treats a missing one as unknown.
   */
  readonly state?: AutostartMachineState;
  /** The host's own explanation, when the state needs one. Quoted, never edited. */
  readonly reason?: string;
}

/** The two verbs a host injects for this surface. */
export interface AutostartActions {
  /** Read the current home's login-item state. */
  readonly readAutostartState: () => Promise<AutostartReading>;
  /** Ask for one state and answer with the state the machine holds afterwards. */
  readonly setAutostart: (enabled: boolean) => Promise<AutostartReading>;
}

/** What one host call answered. */
export type AutostartOutcome =
  | { readonly kind: "reading"; readonly view: AutostartReading }
  | { readonly kind: "failed"; readonly detail: string };

/** What the last write left behind, so the section can say it or explain it. */
export type AutostartNotice =
  { readonly kind: "confirmed" } | { readonly kind: "failed"; readonly detail: string };

/** Everything the section draws, as one value. */
export interface AutostartState {
  /** The host's identity for the home this reading is about. */
  readonly scope: string;
  /** Which part of the read cycle is on screen. */
  readonly phase: "loading" | "ready" | "failed";
  /** The last reading the host gave; `null` before the first successful read. */
  readonly view: AutostartReading | null;
  /** The read's rejection message, when `phase` is `failed`. */
  readonly failure: string | null;
  /** True while a write is outstanding, so the switch cannot be pressed again. */
  readonly busy: boolean;
  /** The state the outstanding write asked for; `null` when there is none. */
  readonly pending: boolean | null;
  /** The notice the last write left; `null` before the first write. */
  readonly notice: AutostartNotice | null;
}

/**
 * The state before the first read.
 *
 * @param scope the host's identity for the home that will be read
 * @returns a loading state bound to that identity
 */
export function initialAutostartState(scope: string): AutostartState {
  return {
    scope,
    phase: "loading",
    view: null,
    failure: null,
    busy: false,
    pending: null,
    notice: null,
  };
}

/**
 * Reset the machine for another home.
 *
 * @param state the current state
 * @param scope the host's identity for the home now shown
 * @returns the same state when the scope did not move, or a fresh loading state
 */
export function selectAutostartScope(state: AutostartState, scope: string): AutostartState {
  return state.scope === scope ? state : initialAutostartState(scope);
}

/**
 * Mark a read as begun, keeping the last reading out of the way.
 *
 * The last reading is dropped here rather than kept as a stale value: it is
 * about the same home, but the section presents a loading state and a switch
 * that moved without a read is exactly the optimism this surface refuses.
 *
 * @param state the current state
 * @returns a loading state that still remembers the scope
 */
export function beginAutostartRead(state: AutostartState): AutostartState {
  return {
    ...state,
    phase: "loading",
    failure: null,
    busy: false,
    pending: null,
    notice: null,
  };
}

/**
 * Fold a read's answer into the machine.
 *
 * A rejection leaves the previous reading in `view` so a retry can start from it,
 * but the drawn phase is `failed`: the section shows the read failure and the
 * retry, not a state it could not verify.
 *
 * @param state the current state
 * @param outcome the host's answer or the rejection's message
 * @returns the next state
 */
export function settleAutostartRead(
  state: AutostartState,
  outcome: AutostartOutcome,
): AutostartState {
  if (outcome.kind === "reading") {
    return {
      ...state,
      phase: "ready",
      view: outcome.view,
      failure: null,
      busy: false,
      pending: null,
      notice: null,
    };
  }

  return {
    ...state,
    phase: "failed",
    failure: outcome.detail,
    busy: false,
    pending: null,
    notice: null,
  };
}

/**
 * Whether the switch may be pressed in this state.
 *
 * @param state the state to inspect
 * @returns true only for a supported, confirmed reading with no write in flight
 */
export function autostartCanToggle(state: AutostartState): boolean {
  return state.phase === "ready" && state.view !== null && state.view.supported && !state.busy;
}

/**
 * The state the switch draws.
 *
 * @param state the state to inspect
 * @returns the last confirmed value, or `false` when nothing was read
 */
export function autostartChecked(state: AutostartState): boolean {
  return state.view?.enabled ?? false;
}

/**
 * What the section says the machine is in.
 *
 * `AutostartMachineState` is the plan's own four words. `unstated` is not a fifth
 * machine state: it is the arm where the host published no verdict, which the
 * plan's own receipt keeps apart from `unknown` as well. Both mean "cannot tell",
 * but only one of them is a failed query, and a page that named the wrong one
 * would blame a query that never ran.
 */
export type AutostartDrawnState = AutostartMachineState | "unstated";

/**
 * The state the section draws for the current reading.
 *
 * The switch answer is not enough: `enabled` is `false` for a missing task, a
 * task owned by another launcher and a query that failed alike, so a surface that
 * only reads it has to choose one of the three and is wrong about the other two.
 *
 * `enabled: true` is a proven registration, so a host that stated no state but
 * answered `true` is still drawn as registered -- that is the existing contract
 * kept intact. Only the `false` answer is ambiguous, and it is drawn as the host
 * left it: `absent` when the host said so, `unstated` when it said nothing.
 *
 * @param state the state to inspect
 * @returns the drawn state, or `unstated` before the first reading
 */
export function autostartDrawnState(state: AutostartState): AutostartDrawnState {
  const view = state.view;

  if (view === null) return "unstated";
  if (view.state !== undefined) return view.state;

  return view.enabled ? "registered" : "unstated";
}

/**
 * The host's explanation for the current reading, when it gave one.
 *
 * @param state the state to inspect
 * @returns the reason, or `null` when the reading needs no explanation
 */
export function autostartReason(state: AutostartState): string | null {
  const reason = state.view?.reason;

  return reason === undefined || reason.trim() === "" ? null : reason;
}

/**
 * Record a requested state and mark the machine busy.
 *
 * Guarded rather than assumed: an unsupported platform, a write already in
 * flight and a request identical to the confirmed reading all leave the state
 * untouched, so the caller can tell "sent" from "nothing to send" by identity
 * and does not call the host for a value it already read back.
 *
 * @param state the current state
 * @param enabled the state the user asked for
 * @returns the same state when there is nothing to send, or the busy state
 */
export function beginAutostartToggle(state: AutostartState, enabled: boolean): AutostartState {
  if (!autostartCanToggle(state) || state.view === null) return state;
  if (state.view.enabled === enabled) return state;

  return { ...state, busy: true, pending: enabled, notice: null };
}

/**
 * Fold a write's answer into the machine.
 *
 * The answered reading always becomes the drawn one, which is what makes the
 * switch show the machine's state and not the request. A reading that disagrees
 * with the request is reported as a failure: the host refused, and its own
 * sentence explains why. A rejection leaves the confirmed reading untouched,
 * which is the spring back the reader sees.
 *
 * @param state the current state
 * @param outcome the host's answer or the rejection's message
 * @returns the next state
 */
export function settleAutostartToggle(
  state: AutostartState,
  outcome: AutostartOutcome,
): AutostartState {
  if (outcome.kind === "failed") {
    return {
      ...state,
      busy: false,
      pending: null,
      notice: { kind: "failed", detail: outcome.detail },
    };
  }

  const requested = state.pending;
  const applied = requested === null || outcome.view.enabled === requested;
  const reason = outcome.view.reason ?? "";

  return {
    ...state,
    phase: "ready",
    view: outcome.view,
    failure: null,
    busy: false,
    pending: null,
    notice: applied ? { kind: "confirmed" } : { kind: "failed", detail: reason },
  };
}

/**
 * Read the host's state, folding a rejection into the outcome union.
 *
 * @param actions the host's two verbs
 * @returns the reading, or the rejection's message
 */
export async function readAutostart(actions: AutostartActions): Promise<AutostartOutcome> {
  try {
    return { kind: "reading", view: await actions.readAutostartState() };
  } catch (error) {
    return { kind: "failed", detail: messageOf(error) };
  }
}

/**
 * Ask the host for one state, folding a rejection into the outcome union.
 *
 * @param actions the host's two verbs
 * @param enabled the state to ask for
 * @returns the reading the host answered with, or the rejection's message
 */
export async function writeAutostart(
  actions: AutostartActions,
  enabled: boolean,
): Promise<AutostartOutcome> {
  try {
    return { kind: "reading", view: await actions.setAutostart(enabled) };
  } catch (error) {
    return { kind: "failed", detail: messageOf(error) };
  }
}

/**
 * The message of a caught value, without rewriting it.
 *
 * @param error the caught value
 * @returns its message, or its string form
 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
