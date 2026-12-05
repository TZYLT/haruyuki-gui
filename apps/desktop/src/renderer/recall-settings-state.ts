/**
 * The one recall-settings entry the settings panel and the command layer share.
 *
 * ## Why one entry
 *
 * A recall setting can be reached two ways: the settings page draws the recall
 * index panel over the host's injected verbs, and the reader can type
 * `/recall embedding status|on|off|build`. Written twice, the two paths disagree
 * about the things that matter: one re-reads the status after a receipt and the
 * other trusts the receipt; one refuses a build while a build is running and the
 * other lets the engine answer; one shows the engine's refusal sentence and the
 * other replaces it with a generic one. This module is the single implementation
 * both paths call, so a change to any of those rules changes both.
 *
 * ## Why the port is the page's own verb set
 *
 * The injected verbs are the shell adapter's already-classified answers (the
 * main process owns the engine protocol, the scope check and the decode). This
 * module therefore sequences and gates those verbs; it does not decode a wire
 * payload, and it names no capability. The same four functions are handed to the
 * panel unchanged through {@link RecallSettingsStore.actions}, so the panel and
 * the command runner cannot drift into two implementations.
 *
 * The read is the settings read as well as the status read: one answer carries
 * the index switch, the configured backend and model, and the space, which is
 * what the settings panel draws beside the switch.
 *
 * ## What the state is allowed to mean
 *
 * - **A receipt is not the state.** Every accepted write is followed by a fresh
 *   read, and that read is what the store publishes. A switch sentence says what
 *   the request reported; the status is what the panel draws.
 * - **A refusal is not a read either.** The engine's own sentence is kept exactly
 *   as the injected verb returned it; this module never rewrites it into a
 *   generic failure. Only the locally gated refusals carry this module's words,
 *   and they are marked with their own code.
 * - **A live build gates both build and cancel.** The engine would answer a
 *   second build with `started: false`, but a command line and a panel button are
 *   pressed by a reader who should not have to spend a round trip to learn what
 *   the last read already said. Both gates therefore send nothing.
 *
 * ## What this module deliberately does not do
 *
 *   It does not know the agent, the conversation or the connection generation:
 *   the pane reads those in `scope`/`generation` callbacks, and a request for a
 *   scope the store no longer shows is dropped rather than filed under the new
 *   scope. It draws no DOM, holds no React state and registers no channel.
 */

import {
  createDomainActionCatalog,
  type DomainAction,
  type DomainActionGroup,
  type RecallAck,
  type RecallActions,
  type RecallFailure,
  type RecallReadResult,
  type RecallScope,
  type RecallStatusView,
  type ReloadCommandResult,
} from "@haruyuki/ui";

/* ------------------------------------------------------------------------- */
/* Vocabulary                                                                */
/* ------------------------------------------------------------------------- */

/** The domain id the recall command actions are declared under. */
export const RECALL_SETTINGS_DOMAIN = "recall" as const;

/** The sentence a build request meets while a build is already live. */
export const RECALL_BUILDING_GATE = "a recall build is already running; wait for it or cancel it";

/** The sentence a cancel request meets when no build is live. */
export const RECALL_NO_BUILD_GATE = "no recall build is running; there is nothing to cancel";

/** The sentence a request meets while another one is still travelling. */
export const RECALL_REQUEST_IN_FLIGHT = "another recall request is still running";

/** The sentence a command meets when the pane names no scope yet. */
export const RECALL_NO_SCOPE = "no conversation is bound, so the recall settings cannot be read";

/** The sentence an unsupported build argument is refused with. */
export const RECALL_BUILD_USAGE = "the recall build accepts --full or --cancel";

/** The sentence a detached build is refused with. */
export const RECALL_BUILD_DETACHED =
  "this surface cannot start a build that outlives the window; --keep-after-exit is not available here";

/** The sentence a status line with arguments is refused with. */
export const RECALL_STATUS_USAGE = "the recall status command takes no arguments";

/** The sentence a switch line with arguments is refused with. */
export const RECALL_SWITCH_USAGE = "the recall switch command takes no arguments";

/** The sentence a command from another domain is refused with. */
export const RECALL_NOT_OURS = "this command is not a recall settings action";

/** The sentence a recall read that could not be sent reports. */
export const RECALL_TRANSPORT = "the recall request could not be sent";

/** The sentence an accepted enable publishes when the read agrees. */
export const RECALL_SWITCH_ON = "the vector index is on";

/** The sentence an accepted disable publishes when the read agrees. */
export const RECALL_SWITCH_OFF = "the vector index is off";

/** The sentence a build receipt publishes after its re-read. */
export const RECALL_BUILD_STARTED = "the recall build started";

/** The sentence a `started: false` build answer is published with. */
export const RECALL_BUILD_DECLINED = "the engine declined to start the recall build";

/** The sentence a refused switch answer falls back to when it names nothing. */
export const RECALL_SWITCH_DECLINED = "the engine declined the recall switch";

/** The sentence a refused cancel answer falls back to when it names nothing. */
export const RECALL_CANCEL_DECLINED = "the engine declined the recall cancel";

/** The sentence an accepted cancel publishes when the re-read shows it stopped. */
export const RECALL_CANCEL_STOPPED = "the recall build stopped";

/** The sentence an accepted cancel publishes when the build is still live. */
export const RECALL_CANCEL_STILL_RUNNING =
  "the cancel was accepted, but the build is still running";

/** The sentence an accepted cancel publishes when the re-read failed. */
export const RECALL_CANCEL_UNKNOWN = "the cancel was accepted, but the status could not be re-read";

/* ------------------------------------------------------------------------- */
/* The command actions                                                       */
/* ------------------------------------------------------------------------- */

/**
 * The recall settings actions as the shared command catalogue declares them.
 *
 * The paths are the canonical `/recall embedding` family; the members of
 * `/memory recall embedding` resolve to the same canonical paths in the command
 * tree, so the catalogue states the family once. Cancel is not a separate path:
 * the build word owns it, exactly as the command tree documents it (`--cancel`),
 * and {@link RecallSettingsStore.run} reads the flag from the reader's words.
 */
export const RECALL_SETTINGS_DOMAIN_ACTIONS: DomainActionGroup = {
  domain: RECALL_SETTINGS_DOMAIN,
  actions: [
    { action: "status", kind: "read", path: "recall embedding status" },
    { action: "enable", kind: "write", path: "recall embedding on" },
    { action: "disable", kind: "write", path: "recall embedding off" },
    { action: "build", kind: "write", path: "recall embedding build" },
  ],
};

/**
 * The catalogue those declarations build.
 *
 * Built at module load on purpose: a malformed path or a duplicate is refused
 * when the shell loads instead of surfacing as a command that does nothing.
 */
export const RECALL_SETTINGS_CATALOG = createDomainActionCatalog(RECALL_SETTINGS_DOMAIN_ACTIONS);

/* ------------------------------------------------------------------------- */
/* State                                                                     */
/* ------------------------------------------------------------------------- */

/** What the last read produced. */
export type RecallSettingsReadState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly status: RecallStatusView }
  | { readonly kind: "failure"; readonly failure: RecallFailure };

/** One request the store can have in flight. */
export type RecallSettingsActivity = "read" | "enable" | "disable" | "build" | "cancel";

/**
 * The sentence beside the state after a request.
 *
 * `refused` keeps the injected failure object whole, so the engine's sentence and
 * the classification stay distinguishable. `unknown` is its own arm because an
 * accepted cancel whose re-read failed is neither a result nor a refusal.
 */
export type RecallSettingsNotice =
  | {
      readonly kind: "receipt";
      readonly action: RecallSettingsActivity;
      readonly message: string;
    }
  | {
      readonly kind: "refused";
      readonly action: RecallSettingsActivity;
      readonly failure: RecallFailure;
    }
  | {
      readonly kind: "unknown";
      readonly action: RecallSettingsActivity;
      readonly message: string;
    };

/** The whole state one pane draws. Frozen values only; replaced, never mutated. */
export interface RecallSettingsState {
  /** The scope the state describes; empty before the first read. */
  readonly scopeKey: string;
  readonly read: RecallSettingsReadState;
  readonly busy: RecallSettingsActivity | null;
  readonly notice: RecallSettingsNotice | null;
}

/** The injected verbs this module sequences; the page contract's own set. */
export type RecallSettingsPort = Pick<RecallActions, "read" | "setEnabled" | "build" | "cancel">;

/** What the store needs from its owner. */
export interface RecallSettingsStoreOptions {
  /** The host's four injected verbs. */
  readonly port: RecallSettingsPort;
  /**
   * The scope the pane is showing, or `null` before one is bound.
   *
   * Read when a command runs, never cached: a pane can move between the line
   * being typed and the Enter, and the request must name the pane it runs in.
   */
  readonly scope: () => RecallScope | null;
  /** The connection generation the command must present. */
  readonly generation: () => number;
}

/** The shared store: the panel reads `actions`, the command layer calls `run`. */
export interface RecallSettingsStore {
  /**
   * The current state. Stable between changes, so a subscriber can compare by
   * identity.
   */
  readonly getState: () => RecallSettingsState;
  /** Observe changes; the returned unsubscribe is idempotent. */
  readonly subscribe: (listener: () => void) => () => void;
  /**
   * The page contract's four verbs, unchanged.
   *
   * This is the same object the command runner calls, so a panel and a typed
   * line cannot reach two different implementations.
   */
  readonly actions: RecallActions;
  /**
   * Run one declared command action with the reader's words.
   *
   * @param action the typed action the command path resolved to
   * @param args everything the reader typed after the path, untouched
   * @returns the command result the pane draws
   */
  readonly run: (action: DomainAction, args: string) => Promise<ReloadCommandResult>;
}

/* ------------------------------------------------------------------------- */
/* Decoding one answer                                                       */
/* ------------------------------------------------------------------------- */

/**
 * The key one scope is filed under.
 *
 * @param scope the agent and conversation a request names
 * @returns a key that cannot be produced by two different pairs
 */
export function recallScopeKeyOf(scope: RecallScope): string {
  return `${scope.agentId}\u0000${scope.conversationId}`;
}

/**
 * Whether the status says a build is live.
 *
 * The panel's view collapses `idle`, `running` and `cancelling` into `running`
 * (a build that has not reached a terminal phase is still live for a reader), so
 * the phase is the only fact this layer can read.
 *
 * @param status an already decoded status
 * @returns whether a build is live
 */
export function recallIsBuilding(status: RecallStatusView): boolean {
  return status.build !== null && status.build.phase === "running";
}

/**
 * Turn one read answer into the two arms a pane draws.
 *
 * @param result the injected read's answer
 * @returns the ready or failure arm
 */
export function recallReadStateOf(result: RecallReadResult): RecallSettingsReadState {
  return result.ok
    ? { kind: "ready", status: result.status }
    : { kind: "failure", failure: result.error };
}

/**
 * One status as a single line, for the command path's answer.
 *
 * Every value is the read's own; a field the engine did not report is written as
 * "unknown" rather than a zero.
 *
 * @param status an already decoded status
 * @returns the line the `/recall embedding status` command prints
 */
export function recallStatusLineOf(status: RecallStatusView): string {
  const parts = [
    `vector recall: ${status.enabled ? "on" : "off"}`,
    status.ready ? "ready" : "not ready",
    `${status.backend}/${status.model}`,
  ];

  if (status.space === null) {
    parts.push("no space built");
  } else {
    parts.push(`${String(status.space.chunks ?? "unknown")} chunks`);
    parts.push(`${String(status.space.conversations ?? "unknown")} conversations`);
  }

  if (recallIsBuilding(status)) {
    parts.push("building");
  }

  return parts.join(" · ");
}

/** Whether one action's gate permits the request, and why not. */
export interface RecallGateDecision {
  readonly allowed: boolean;
  /** The sentence to refuse with; `null` exactly when allowed. */
  readonly message: string | null;
}

/**
 * Whether a build may be requested for this status.
 *
 * @param status an already decoded status
 * @returns the decision and its sentence
 */
export function recallBuildGateOf(status: RecallStatusView): RecallGateDecision {
  return recallIsBuilding(status)
    ? { allowed: false, message: RECALL_BUILDING_GATE }
    : { allowed: true, message: null };
}

/**
 * Whether a cancel may be requested for this status.
 *
 * @param status an already decoded status
 * @returns the decision and its sentence
 */
export function recallCancelGateOf(status: RecallStatusView): RecallGateDecision {
  return recallIsBuilding(status)
    ? { allowed: true, message: null }
    : { allowed: false, message: RECALL_NO_BUILD_GATE };
}

/* ------------------------------------------------------------------------- */
/* Reading the reader's words                                                */
/* ------------------------------------------------------------------------- */

/** One parse of the arguments `/recall embedding build` accepts. */
type ParsedBuildArgs =
  | { readonly ok: true; readonly full: boolean; readonly cancel: boolean }
  | { readonly ok: false; readonly reason: string };

/**
 * Read the build line's flags.
 *
 * `--keep-after-exit` is refused rather than accepted and ignored: this surface
 * has no detached runner, and silently dropping a flag a reader typed would let
 * them believe a build outlives the window.
 *
 * @param args everything after the canonical path
 * @returns the requested kind of build, or the refusal sentence
 */
function parseBuildArgs(args: string): ParsedBuildArgs {
  const trimmed = args.trim();
  if (trimmed === "") {
    return { ok: true, full: false, cancel: false };
  }

  let full = false;
  let cancel = false;

  for (const token of trimmed.split(/\s+/)) {
    switch (token) {
      case "--full":
        if (full) return { ok: false, reason: RECALL_BUILD_USAGE };
        full = true;
        break;
      case "--cancel":
        if (cancel) return { ok: false, reason: RECALL_BUILD_USAGE };
        cancel = true;
        break;
      case "--keep-after-exit":
        return { ok: false, reason: RECALL_BUILD_DETACHED };
      default:
        return { ok: false, reason: RECALL_BUILD_USAGE };
    }
  }

  if (full && cancel) {
    return { ok: false, reason: RECALL_BUILD_USAGE };
  }

  return { ok: true, full, cancel };
}

/* ------------------------------------------------------------------------- */
/* The store                                                                 */
/* ------------------------------------------------------------------------- */

/** The empty state a store starts in. */
const INITIAL_STATE: RecallSettingsState = Object.freeze({
  scopeKey: "",
  read: { kind: "idle" as const },
  busy: null,
  notice: null,
});

/** A failure for a request that could not be sent at all. */
function transportFailure(): RecallFailure {
  return { code: "transport", message: RECALL_TRANSPORT };
}

/** The failure arm of a non-ok acknowledgement. */
function ackFailure(ack: RecallAck, fallback: string): RecallFailure {
  return ack.error ?? { code: "refused", message: fallback };
}

/**
 * The sentence an accepted switch publishes, after its re-read.
 *
 * @param on whether the request was an enable
 * @param reread the read that followed the receipt
 * @returns the sentence; the re-read outranks the receipt
 */
function switchSentence(on: boolean, reread: RecallReadResult): string {
  const base = on ? RECALL_SWITCH_ON : RECALL_SWITCH_OFF;

  if (!reread.ok) {
    return `${base}; the status could not be re-read`;
  }

  if (reread.status.enabled === on) {
    return base;
  }

  return `the engine accepted the change, but the status still reports the index ${
    reread.status.enabled ? "on" : "off"
  }`;
}

/**
 * Build the shared recall-settings store.
 *
 * @param options the injected verbs and the pane facts a command needs
 * @returns the store the panel and the command layer share
 */
export function createRecallSettingsStore(
  options: RecallSettingsStoreOptions,
): RecallSettingsStore {
  const listeners = new Set<() => void>();
  let state: RecallSettingsState = INITIAL_STATE;
  let readRequest = 0;

  /** Publish one state and wake every subscriber. */
  const publish = (next: RecallSettingsState): void => {
    state = Object.freeze(next);

    for (const listener of [...listeners]) {
      listener();
    }
  };

  /** The refusal for a second request while one is still in flight. */
  const inFlight = (): RecallFailure => ({
    code: "state-not-ready",
    message: RECALL_REQUEST_IN_FLIGHT,
  });

  /**
   * Read the status once and publish the answer.
   *
   * The request number makes a late answer unlandable: two reads can be in the
   * air when a pane switches, and the older answer must not describe the scope
   * the store now shows.
   *
   * @param scope the scope to read
   * @param generation the connection generation to present
   * @returns the injected verb's answer, whether or not it was published
   */
  const readStatus = async (scope: RecallScope, generation: number): Promise<RecallReadResult> => {
    const scopeKey = recallScopeKeyOf(scope);
    const request = ++readRequest;

    publish(
      state.scopeKey === scopeKey
        ? { ...state, busy: "read" }
        : { scopeKey, read: { kind: "loading" }, busy: "read", notice: null },
    );

    let result: RecallReadResult;

    try {
      result = await options.port.read(scope, generation);
    } catch {
      result = { ok: false, error: transportFailure() };
    }

    if (request !== readRequest) {
      return result;
    }

    if (state.scopeKey === scopeKey) {
      publish({ ...state, read: recallReadStateOf(result), busy: null });
    }

    return result;
  };

  /** The status a gated write may act on, reading first when none is held. */
  const statusForGate = async (
    scope: RecallScope,
    generation: number,
  ): Promise<
    | { readonly ok: true; readonly status: RecallStatusView }
    | { readonly ok: false; readonly failure: RecallFailure }
  > => {
    if (state.scopeKey === recallScopeKeyOf(scope) && state.read.kind === "ready") {
      return { ok: true, status: state.read.status };
    }

    const result = await readStatus(scope, generation);

    return result.ok ? { ok: true, status: result.status } : { ok: false, failure: result.error };
  };

  /** Publish a refusal without sending, and answer with the same failure. */
  const refuse = (action: RecallSettingsActivity, failure: RecallFailure): RecallAck => {
    publish({ ...state, notice: { kind: "refused", action, failure } });

    return { ok: false, error: failure };
  };

  /** Read the status once, with no follow-up of its own. */
  const read = async (scope: RecallScope, generation: number): Promise<RecallReadResult> =>
    readStatus(scope, generation);

  /** Ask for the switch, then read the value the receipt cannot promise. */
  const setEnabled = async (
    scope: RecallScope,
    enabled: boolean,
    generation: number,
  ): Promise<RecallAck> => {
    const action: RecallSettingsActivity = enabled ? "enable" : "disable";

    if (state.busy !== null) {
      return { ok: false, error: inFlight() };
    }

    publish({ ...state, busy: action, notice: null });

    let ack: RecallAck;

    try {
      ack = await options.port.setEnabled(scope, enabled, generation);
    } catch {
      ack = { ok: false, error: transportFailure() };
    }

    if (!ack.ok) {
      const failure = ackFailure(ack, RECALL_SWITCH_DECLINED);

      publish({ ...state, busy: null, notice: { kind: "refused", action, failure } });

      return ack;
    }

    const reread = await readStatus(scope, generation);

    publish({
      ...state,
      busy: null,
      notice: { kind: "receipt", action, message: switchSentence(enabled, reread) },
    });

    return ack;
  };

  /** Gate a build, send it, and read the status its receipt is not. */
  const build = async (
    scope: RecallScope,
    request: { readonly full: boolean },
    generation: number,
  ): Promise<RecallAck> => {
    if (state.busy !== null) {
      return { ok: false, error: inFlight() };
    }

    const current = await statusForGate(scope, generation);
    if (!current.ok) {
      return refuse("build", current.failure);
    }

    const gate = recallBuildGateOf(current.status);
    if (!gate.allowed) {
      return refuse("build", {
        code: "state-not-ready",
        message: gate.message ?? RECALL_BUILDING_GATE,
      });
    }

    publish({ ...state, busy: "build", notice: null });

    let ack: RecallAck;

    try {
      ack = await options.port.build(scope, { full: request.full }, generation);
    } catch {
      ack = { ok: false, error: transportFailure() };
    }

    if (!ack.ok) {
      const failure = ackFailure(ack, RECALL_BUILD_DECLINED);

      publish({ ...state, busy: null, notice: { kind: "refused", action: "build", failure } });

      return ack;
    }

    if (ack.started === false) {
      const message = ack.reason ?? RECALL_BUILD_DECLINED;

      publish({
        ...state,
        busy: null,
        notice: { kind: "refused", action: "build", failure: { code: "refused", message } },
      });

      return ack;
    }

    await readStatus(scope, generation);

    publish({
      ...state,
      busy: null,
      notice: { kind: "receipt", action: "build", message: RECALL_BUILD_STARTED },
    });

    return ack;
  };

  /** Gate a cancel, send it, and read the state the receipt explicitly is not. */
  const cancel = async (scope: RecallScope, generation: number): Promise<RecallAck> => {
    if (state.busy !== null) {
      return { ok: false, error: inFlight() };
    }

    const current = await statusForGate(scope, generation);
    if (!current.ok) {
      return refuse("cancel", current.failure);
    }

    const gate = recallCancelGateOf(current.status);
    if (!gate.allowed) {
      return refuse("cancel", {
        code: "state-not-ready",
        message: gate.message ?? RECALL_NO_BUILD_GATE,
      });
    }

    publish({ ...state, busy: "cancel", notice: null });

    let ack: RecallAck;

    try {
      ack = await options.port.cancel(scope, generation);
    } catch {
      ack = { ok: false, error: transportFailure() };
    }

    if (!ack.ok) {
      const failure = ackFailure(ack, RECALL_CANCEL_DECLINED);

      publish({ ...state, busy: null, notice: { kind: "refused", action: "cancel", failure } });

      return ack;
    }

    const reread = await readStatus(scope, generation);

    if (!reread.ok) {
      publish({
        ...state,
        busy: null,
        notice: { kind: "unknown", action: "cancel", message: RECALL_CANCEL_UNKNOWN },
      });

      return ack;
    }

    publish({
      ...state,
      busy: null,
      notice: {
        kind: "receipt",
        action: "cancel",
        message: recallIsBuilding(reread.status)
          ? RECALL_CANCEL_STILL_RUNNING
          : RECALL_CANCEL_STOPPED,
      },
    });

    return ack;
  };

  const actions: RecallActions = {
    read,
    setEnabled,
    build,
    cancel,
  };

  /** The command result the last request left behind. */
  const resultOfNotice = (): ReloadCommandResult => {
    const notice = state.notice;

    if (notice === null) {
      return { kind: "completed", output: null };
    }

    switch (notice.kind) {
      case "receipt":
        return { kind: "completed", output: notice.message };
      case "refused":
        return { kind: "refused", reason: notice.failure.message };
      case "unknown":
        return { kind: "unknown" };
    }
  };

  /**
   * The command result of one write.
   *
   * A verb that refused without publishing (a second request while one is in
   * flight) still answers here, so the command line never reports the previous
   * request's notice as this request's result.
   *
   * @param ack the verb's answer
   * @param fallback the sentence a refusal that names nothing is reported with
   * @returns the command result
   */
  const resultOfAck = (ack: RecallAck, fallback: string): ReloadCommandResult =>
    ack.ok ? resultOfNotice() : { kind: "refused", reason: ackFailure(ack, fallback).message };

  const run = async (action: DomainAction, args: string): Promise<ReloadCommandResult> => {
    if (action.domain !== RECALL_SETTINGS_DOMAIN) {
      return { kind: "refused", reason: RECALL_NOT_OURS };
    }

    const scope = options.scope();

    if (scope === null) {
      return { kind: "refused", reason: RECALL_NO_SCOPE };
    }

    const generation = options.generation();

    switch (action.action) {
      case "status": {
        if (args.trim() !== "") {
          return { kind: "refused", reason: RECALL_STATUS_USAGE };
        }

        const result = await actions.read(scope, generation);

        return result.ok
          ? { kind: "completed", output: recallStatusLineOf(result.status) }
          : { kind: "refused", reason: result.error.message };
      }

      case "enable":
      case "disable": {
        if (args.trim() !== "") {
          return { kind: "refused", reason: RECALL_SWITCH_USAGE };
        }

        const ack = await actions.setEnabled(scope, action.action === "enable", generation);

        return resultOfAck(ack, RECALL_SWITCH_DECLINED);
      }

      case "build": {
        const parsed = parseBuildArgs(args);

        if (!parsed.ok) {
          return { kind: "refused", reason: parsed.reason };
        }

        if (parsed.cancel) {
          const ack = await actions.cancel(scope, generation);

          return resultOfAck(ack, RECALL_CANCEL_DECLINED);
        }

        const ack = await actions.build(scope, { full: parsed.full }, generation);

        return resultOfAck(ack, RECALL_BUILD_DECLINED);
      }

      default:
        return { kind: "refused", reason: RECALL_NOT_OURS };
    }
  };

  return {
    getState: (): RecallSettingsState => state,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);

      let subscribed = true;

      return () => {
        if (!subscribed) {
          return;
        }

        subscribed = false;
        listeners.delete(listener);
      };
    },
    actions,
    run,
  };
}
