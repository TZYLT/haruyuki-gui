/**
 * The vector-index settings section: its shapes, its state machine and its hook.
 *
 * ## Why the section takes an injected verb group and not a transport
 *
 * The renderer may not value-import the engine client and may not name a wire id,
 * so the host decodes one answer and hands this module a value from
 * `EmbeddingActions`. That also keeps this module compilable and testable without
 * a socket, which is what lets the section exist before a shell has wired it.
 *
 * ## Why a `null` member is not a zero
 *
 * The device block and the profile's width/bytes/timestamp are nullable in the
 * contract. A page that turned "the engine did not report it" into `0` would show
 * a measurement nobody made, so every optional member stays `null` and the
 * section draws the copy's own `unreported` sentence.
 *
 * ## Why a write is not a result
 *
 * Every write verb hands back the state it read *after* the write, and this module
 * replaces its config/profile copy with that read-back rather than with the
 * receipt. When the read-back did not arrive the failure's reason is
 * `readback-unconfirmed`, and the section says the effect is unknown instead of
 * telling the reader the change applied.
 *
 * ## Why the answers are fenced here as well as in the host
 *
 * The host refuses a request stamped with a generation it no longer serves. This
 * module also drops an answer from an older scope or generation, because a read
 * issued before a scope change can answer after it and the page would otherwise
 * draw one agent's settings under another agent's heading.
 */

import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";

/* Shapes ------------------------------------------------------------------- */

/** The agent and conversation the section describes. */
export interface EmbeddingScope {
  readonly agentId: string;
  readonly conversationId: string;
}

/** One external endpoint, as the engine resolved it. */
export interface EmbeddingEndpointView {
  readonly kind: string;
  readonly baseUrl: string;
  readonly model: string;
  readonly dimensions: number;
  /** Per-request budget in ms, or `null` when the engine omitted it. */
  readonly timeoutMs: number | null;
}

/** The resolved settings the engine reports it is running with. */
export interface EmbeddingConfigView {
  readonly enabled: boolean;
  readonly backend: string;
  readonly model: string;
  readonly endpoint: EmbeddingEndpointView | null;
  readonly weight: number;
  readonly candidateDepth: number;
  readonly chunkTarget: number;
  readonly chunkMax: number;
  readonly chunkOverlap: number;
  readonly maxChunksPerMessage: number;
  readonly threads: number;
  readonly gpu: string;
  readonly quantization: string;
  readonly keepSpaces: number;
}

/** One knob row the config read answered. */
export interface EmbeddingConfigRowView {
  readonly key: string;
  readonly value: number | string;
}

/** The device the last build recorded. */
export interface EmbeddingDeviceView {
  readonly backend: string;
  readonly requested: readonly string[];
  readonly initialized: readonly string[];
  readonly gpu: boolean;
  readonly degraded: boolean;
  readonly degradedReason: string | null;
  readonly threads: number;
  readonly warmupMs: number;
  readonly measuredAt: string;
}

/** The last calibration pass, as the device test reported it. */
export interface EmbeddingCalibrationView {
  readonly fingerprint: string | null;
  readonly measuredAt: string | null;
  readonly latencyP50Ms: number | null;
  readonly latencyP90Ms: number | null;
  readonly throughputPerSec: number | null;
  readonly gpuRole: string | null;
  readonly threads: number | null;
  readonly quantization: string | null;
  readonly gpuReason: string | null;
}

/** One stored vector space. */
export interface EmbeddingProfileView {
  readonly index: number;
  readonly spaceId: string;
  readonly model: string;
  readonly dimensions: number | null;
  readonly quantization: string | null;
  readonly chunks: number;
  readonly bytes: number | null;
  readonly builtAt: string | null;
  readonly active: boolean;
  readonly pinned: boolean;
  readonly legacy: boolean;
}

/** One failed read or action, with the host's classification and sentence. */
export interface EmbeddingFailure {
  readonly code: string;
  readonly message: string;
}

/** A settled answer; the section branches on `ok` and never on the message. */
export type EmbeddingRead<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: EmbeddingFailure };

/** The config read: the resolved settings and their knob rows. */
export interface EmbeddingConfigReadingView {
  readonly config: EmbeddingConfigView;
  readonly keys: readonly EmbeddingConfigRowView[];
}

/** What a config write answers, after its read-back. */
export interface EmbeddingConfigWriteReadingView extends EmbeddingConfigReadingView {
  readonly requiresRebuild: boolean;
}

/** What the connect verb answers, after its read-back. */
export interface EmbeddingConnectReadingView extends EmbeddingConfigWriteReadingView {
  readonly spaceId: string | null;
}

/** What a selection answers, after its read-back. */
export interface EmbeddingSelectReadingView extends EmbeddingConfigWriteReadingView {
  readonly reason: string | null;
}

/** What the device test answers. */
export interface EmbeddingTestReadingView {
  readonly calibration: EmbeddingCalibrationView | null;
}

/** What a delete answers, after the list was read again. */
export interface EmbeddingDeleteReadingView {
  readonly profiles: readonly EmbeddingProfileView[];
  readonly removedSpaces: number;
  readonly requiresRebuild: boolean;
  readonly requiresConfirmation: boolean;
  readonly preview: string | null;
}

/** One settings patch, as the connect verb accepts it. */
export interface EmbeddingConnectPatchView {
  readonly enabled?: boolean;
  readonly backend?: string;
  readonly model?: string;
  readonly endpoint?: {
    readonly kind: string;
    readonly baseUrl: string;
    readonly model: string;
    readonly dimensions: number;
  } | null;
  readonly apiKey?: string;
  readonly weight?: number;
  readonly candidateDepth?: number;
  readonly threads?: number;
  readonly gpu?: string;
  readonly quantization?: string;
}

/** Which space a select, pin or delete names. */
export interface EmbeddingProfileTargetView {
  readonly index?: number;
  readonly spaceId?: string;
}

/** One delete request. */
export interface EmbeddingDeleteRequestView extends EmbeddingProfileTargetView {
  readonly scope?: "current" | "all" | "model";
  readonly confirm?: boolean;
}

/* The vector-space reset --------------------------------------------------- */

/** Which stored spaces a reset addresses. */
export type EmbeddingResetTargetView = "current" | "model" | "all";

/** One stored space the engine matched, with the model it recorded. */
export interface EmbeddingResetFactView {
  readonly spaceId: string;
  /** The model id the space's metadata recorded, or `null` when unreadable. */
  readonly model: string | null;
}

/** What one preview or confirm answered. */
export interface EmbeddingResetReadingView {
  /** Every space the target addressed before the call, in the engine's order. */
  readonly matched: readonly EmbeddingResetFactView[];
  readonly removedSpaces: number;
  readonly failedSpaces: number;
  readonly failedSpaceIds: readonly string[];
  /** True when there was nothing to remove, or nothing was removed. */
  readonly nothingDeleted: boolean;
  readonly remainingSpaces: number;
  readonly currentSpaceExists: boolean;
  /** True when the space the current settings address was removed. */
  readonly requiresRebuild: boolean;
  /** True when the engine still asks for a confirmation before deleting. */
  readonly requiresConfirmation: boolean;
  /** The engine's own words for what a confirmed call would delete. */
  readonly preview: string | null;
}

/** The reset request a page sends. */
export interface EmbeddingResetRequestView {
  readonly target: EmbeddingResetTargetView;
  /** Required for `model`; a host sends it only on that target. */
  readonly model?: string;
  /** `true` is the destructive call; absent asks for the preview. */
  readonly confirm?: boolean;
  /** The preview's matched ids, forwarded verbatim and never re-derived. */
  readonly expectedSpaces?: readonly string[];
}

/**
 * What a host is asked to put in front of the reader before the destructive
 * call.
 *
 * The matched spaces travel as they were drawn, so a shell's confirmation names
 * the same set the page showed; the answer is whether the reader accepted it.
 */
export interface EmbeddingResetConfirmRequestView {
  readonly target: EmbeddingResetTargetView;
  readonly model: string | null;
  readonly matched: readonly EmbeddingResetFactView[];
}

/**
 * What the reset answered.
 *
 * `target-changed` is its own arm: the engine deleted nothing and stated the
 * confirmed ids beside the ids the target addresses now. A page that folded this
 * into a generic failure would drop the only actionable part of the answer.
 */
export type EmbeddingResetRead =
  | { readonly ok: true; readonly value: EmbeddingResetReadingView }
  | {
      readonly ok: false;
      readonly kind: "target-changed";
      readonly expectedSpaces: readonly string[];
      readonly currentSpaces: readonly string[];
      readonly message: string;
    }
  | { readonly ok: false; readonly kind: "failed"; readonly error: EmbeddingFailure };

/**
 * The nine verbs a host injects.
 *
 * Every one takes the connection generation last, for the same reason the recall
 * group does: an answer from before a reconnect describes an engine the page is
 * no longer talking to, and the host refuses a request stamped with a generation
 * it did not issue.
 */
export interface EmbeddingActions {
  readonly readConfig: (
    scope: EmbeddingScope,
    generation: number,
  ) => Promise<EmbeddingRead<EmbeddingConfigReadingView>>;
  readonly writeConfig: (
    scope: EmbeddingScope,
    request: { readonly key: string; readonly value: number | string },
    generation: number,
  ) => Promise<EmbeddingRead<EmbeddingConfigWriteReadingView>>;
  readonly readDevice: (
    scope: EmbeddingScope,
    generation: number,
  ) => Promise<EmbeddingRead<EmbeddingDeviceView | null>>;
  readonly testDevice: (
    scope: EmbeddingScope,
    generation: number,
  ) => Promise<EmbeddingRead<EmbeddingTestReadingView>>;
  readonly connect: (
    scope: EmbeddingScope,
    patch: EmbeddingConnectPatchView,
    generation: number,
  ) => Promise<EmbeddingRead<EmbeddingConnectReadingView>>;
  readonly listProfiles: (
    scope: EmbeddingScope,
    generation: number,
  ) => Promise<EmbeddingRead<readonly EmbeddingProfileView[]>>;
  readonly selectProfile: (
    scope: EmbeddingScope,
    target: EmbeddingProfileTargetView,
    generation: number,
  ) => Promise<EmbeddingRead<EmbeddingSelectReadingView>>;
  readonly deleteProfile: (
    scope: EmbeddingScope,
    request: EmbeddingDeleteRequestView,
    generation: number,
  ) => Promise<EmbeddingRead<EmbeddingDeleteReadingView>>;
  readonly pinProfile: (
    scope: EmbeddingScope,
    request: EmbeddingProfileTargetView & { readonly pinned: boolean },
    generation: number,
  ) => Promise<EmbeddingRead<readonly EmbeddingProfileView[]>>;
  /**
   * Preview or confirm the reset of a set of stored spaces.
   *
   * The destructive call is made only after the host's own confirmation, and
   * only with the ids the preview returned; a page never computes those ids from
   * the target.
   */
  readonly resetSpace: (
    scope: EmbeddingScope,
    request: EmbeddingResetRequestView,
    generation: number,
  ) => Promise<EmbeddingResetRead>;
  /**
   * Ask the host to put the reset in front of the reader.
   *
   * The answer is the reader's decision: `true` is the only answer that leads to
   * the destructive call. A host with no confirmation surface answers `false`,
   * because no answer is not consent.
   */
  readonly confirmResetSpace: (
    scope: EmbeddingScope,
    request: EmbeddingResetConfirmRequestView,
    generation: number,
  ) => Promise<boolean>;
}

/* State -------------------------------------------------------------------- */

/** How one read stands. `idle` is before the first attempt. */
export type EmbeddingReadState = "idle" | "loading" | "ready" | "failed";

/** What the section is doing, or `null` when it is idle. */
export type EmbeddingBusy =
  null | "config" | "connect" | "device" | "test" | "profiles" | "select" | "pin" | "delete";

/** What a write reported about itself, for the section's one notice line. */
export interface EmbeddingNotice {
  readonly kind: "applied" | "refused" | "failed" | "unconfirmed" | "stale";
  readonly message: string;
  /** True when the read-back says the stored space no longer matches. */
  readonly rebuildRequired?: boolean;
}

/** Everything the section draws. */
export interface EmbeddingSectionState {
  readonly read: EmbeddingReadState;
  readonly error: EmbeddingFailure | null;
  readonly config: EmbeddingConfigReadingView | null;
  readonly requiresRebuild: boolean;
  readonly deviceRead: EmbeddingReadState;
  readonly device: EmbeddingDeviceView | null;
  readonly deviceError: EmbeddingFailure | null;
  /** `true` once a device read answered, even with `null`. */
  readonly deviceAnswered: boolean;
  readonly profilesRead: EmbeddingReadState;
  readonly profiles: readonly EmbeddingProfileView[] | null;
  readonly profilesError: EmbeddingFailure | null;
  readonly test: EmbeddingCalibrationView | null;
  readonly testRead: EmbeddingReadState;
  readonly testError: EmbeddingFailure | null;
  readonly busy: EmbeddingBusy;
  readonly notice: EmbeddingNotice | null;
}

/** One transition of the section's state. */
export type EmbeddingSectionAction =
  | { readonly type: "scopeChanged" }
  | { readonly type: "configLoading" }
  | { readonly type: "configLoaded"; readonly reading: EmbeddingConfigReadingView }
  | { readonly type: "configFailed"; readonly error: EmbeddingFailure }
  | { readonly type: "configApplied"; readonly reading: EmbeddingConfigWriteReadingView }
  | { readonly type: "deviceLoading" }
  | { readonly type: "deviceLoaded"; readonly device: EmbeddingDeviceView | null }
  | { readonly type: "deviceFailed"; readonly error: EmbeddingFailure }
  | { readonly type: "profilesLoading" }
  | { readonly type: "profilesLoaded"; readonly profiles: readonly EmbeddingProfileView[] }
  | { readonly type: "profilesApplied"; readonly profiles: readonly EmbeddingProfileView[] }
  | { readonly type: "profilesFailed"; readonly error: EmbeddingFailure }
  | { readonly type: "testStarted" }
  | { readonly type: "testResult"; readonly calibration: EmbeddingCalibrationView | null }
  | { readonly type: "testFailed"; readonly error: EmbeddingFailure }
  | { readonly type: "busy"; readonly busy: EmbeddingBusy }
  | { readonly type: "notice"; readonly notice: EmbeddingNotice | null };

/** The state before the first read. */
export const INITIAL_EMBEDDING_STATE: EmbeddingSectionState = Object.freeze({
  read: "idle",
  error: null,
  config: null,
  requiresRebuild: false,
  deviceRead: "idle",
  device: null,
  deviceError: null,
  deviceAnswered: false,
  profilesRead: "idle",
  profiles: null,
  profilesError: null,
  test: null,
  testRead: "idle",
  testError: null,
  busy: null,
  notice: null,
});

/**
 * Classify one failure into the notice the section shows.
 *
 * The read-back failure is its own kind: the write was sent, so a page that said
 * "failed" would be claiming nothing happened.
 *
 * @param failure the host's classified failure
 * @returns the notice to draw
 */
export function noticeOf(failure: EmbeddingFailure): EmbeddingNotice {
  switch (failure.code) {
    case "refused":
      return { kind: "refused", message: failure.message };
    case "readback-unconfirmed":
      return { kind: "unconfirmed", message: failure.message };
    case "invalid-input":
    case "invalid-scope":
    case "scope-mismatch":
      return { kind: "stale", message: failure.message };
    default:
      return { kind: "failed", message: failure.message };
  }
}

/**
 * Whether a read failure means "this engine has no route", not "nothing is set".
 *
 * The two look alike in a `null` field and are different sentences; the section
 * keeps them apart by the host's classification.
 *
 * @param failure the failure a read answered with
 * @returns whether it is the unavailable class
 */
export function isUnavailable(failure: EmbeddingFailure): boolean {
  return failure.code === "runtime-unavailable";
}

/**
 * One transition.
 *
 * Kept pure and exported so the rules can be tested without rendering: a
 * `scopeChanged` transition drops every confirmed reading, and a write's
 * read-back is the only thing that replaces the config copy.
 *
 * @param state the current state
 * @param action the transition
 * @returns the next state
 */
export function embeddingSectionReducer(
  state: EmbeddingSectionState,
  action: EmbeddingSectionAction,
): EmbeddingSectionState {
  switch (action.type) {
    case "scopeChanged":
      // A read is not a mutation: the section has no busy verb while it loads,
      // only the loading sentence. `busy` is set by the write verbs alone.
      return { ...INITIAL_EMBEDDING_STATE, read: "loading" };
    case "configLoading":
      return { ...state, read: "loading", error: null };
    case "configLoaded":
      return {
        ...state,
        read: "ready",
        error: null,
        config: action.reading,
        requiresRebuild: false,
      };
    case "configFailed":
      return { ...state, read: "failed", error: action.error, config: null };
    case "configApplied":
      return {
        ...state,
        read: "ready",
        error: null,
        config: { config: action.reading.config, keys: action.reading.keys },
        requiresRebuild: action.reading.requiresRebuild,
      };
    case "deviceLoading":
      return { ...state, deviceRead: "loading", deviceError: null };
    case "deviceLoaded":
      return {
        ...state,
        deviceRead: "ready",
        device: action.device,
        deviceError: null,
        deviceAnswered: true,
      };
    case "deviceFailed":
      return { ...state, deviceRead: "failed", deviceError: action.error };
    case "profilesLoading":
      return { ...state, profilesRead: "loading", profilesError: null };
    case "profilesLoaded":
      return {
        ...state,
        profilesRead: "ready",
        profiles: action.profiles,
        profilesError: null,
      };
    case "profilesApplied":
      return { ...state, profilesRead: "ready", profiles: action.profiles, profilesError: null };
    case "profilesFailed":
      return { ...state, profilesRead: "failed", profilesError: action.error, profiles: null };
    case "testStarted":
      return { ...state, testRead: "loading", testError: null };
    case "testResult":
      return { ...state, testRead: "ready", test: action.calibration, testError: null };
    case "testFailed":
      return { ...state, testRead: "failed", testError: action.error };
    case "busy":
      return { ...state, busy: action.busy };
    case "notice":
      return { ...state, notice: action.notice };
  }
}

/* The hook ----------------------------------------------------------------- */

/** What the section calls; every method resolves. */
export interface EmbeddingSectionController {
  readonly state: EmbeddingSectionState;
  /** Read the config, the device and the spaces again. */
  readonly refresh: () => void;
  readonly readConfigAgain: () => void;
  readonly readDeviceAgain: () => void;
  readonly readProfilesAgain: () => void;
  readonly writeConfig: (key: string, value: number | string) => void;
  readonly connect: (patch: EmbeddingConnectPatchView) => void;
  readonly testDevice: () => void;
  readonly selectProfile: (target: EmbeddingProfileTargetView) => void;
  readonly pinProfile: (target: EmbeddingProfileTargetView, pinned: boolean) => void;
  /**
   * Delete one stored space, or preview its removal.
   *
   * `confirm` is the engine's own flag: `false` asks for the preview and
   * removes nothing, `true` is the destructive call. The resolved value is the
   * reading the section shows, or `null` when the engine refused or the
   * read-back did not arrive; a refusal leaves the reader's draft in place.
   */
  readonly deleteProfile: (
    target: EmbeddingProfileTargetView,
    confirm: boolean,
  ) => Promise<EmbeddingDeleteReadingView | null>;
  readonly dismissNotice: () => void;
}

/** A stable key for one pair, used to notice a scope change. */
export function embeddingScopeKey(scope: EmbeddingScope): string {
  return JSON.stringify([scope.agentId, scope.conversationId]);
}

/** The generation as a non-negative integer, the way the page normalizes it. */
function generationOf(generation: number): number {
  return Number.isFinite(generation) && generation >= 0 ? Math.trunc(generation) : 0;
}

/**
 * Drive the section for one scope.
 *
 * @param scope the pair the settings belong to
 * @param actions the host's verbs
 * @param generation the host's connection generation
 * @returns the state and the verbs the section calls
 */
export function useEmbeddingSection(
  scope: EmbeddingScope,
  actions: EmbeddingActions,
  generation: number,
): EmbeddingSectionController {
  const [state, dispatch] = useReducer(embeddingSectionReducer, INITIAL_EMBEDDING_STATE);
  const scopeKey = embeddingScopeKey(scope);
  /**
   * One counter per verb family.
   *
   * A single counter would make two parallel reads invalidate each other: the
   * config read, the device read and the profile list are issued together, so
   * each one owns its own "latest request" marker.
   */
  const epochs = useRef({ config: 0, device: 0, profiles: 0, write: 0, test: 0 });
  const current = useRef({ scopeKey, generation: generationOf(generation) });

  current.current = { scopeKey, generation: generationOf(generation) };

  /** The epoch a request issued now belongs to. */
  const begin = useCallback((channel: keyof typeof epochs.current): number => {
    epochs.current[channel] += 1;

    return epochs.current[channel];
  }, []);

  /** Whether an answer still belongs to the scope and generation on screen. */
  const live = useCallback(
    (channel: keyof typeof epochs.current, issued: number): boolean =>
      issued === epochs.current[channel] &&
      current.current.scopeKey === scopeKey &&
      current.current.generation === generationOf(generation),
    [generation, scopeKey],
  );

  const readConfig = useCallback(() => {
    const issued = begin("config");

    dispatch({ type: "configLoading" });

    void actions.readConfig(scope, generationOf(generation)).then((answer) => {
      if (!live("config", issued)) return;

      dispatch(
        answer.ok
          ? { type: "configLoaded", reading: answer.value }
          : { type: "configFailed", error: answer.error },
      );
    });
  }, [actions, begin, generation, live, scope]);

  const readDevice = useCallback(() => {
    const issued = begin("device");

    dispatch({ type: "deviceLoading" });

    void actions.readDevice(scope, generationOf(generation)).then((answer) => {
      if (!live("device", issued)) return;

      dispatch(
        answer.ok
          ? { type: "deviceLoaded", device: answer.value }
          : { type: "deviceFailed", error: answer.error },
      );
    });
  }, [actions, begin, generation, live, scope]);

  const readProfiles = useCallback(() => {
    const issued = begin("profiles");

    dispatch({ type: "profilesLoading" });

    void actions.listProfiles(scope, generationOf(generation)).then((answer) => {
      if (!live("profiles", issued)) return;

      dispatch(
        answer.ok
          ? { type: "profilesLoaded", profiles: answer.value }
          : { type: "profilesFailed", error: answer.error },
      );
    });
  }, [actions, begin, generation, live, scope]);

  const refresh = useCallback(() => {
    readConfig();
    readDevice();
    readProfiles();
  }, [readConfig, readDevice, readProfiles]);

  // A new pair or connection re-reads everything; the transition drops every
  // reading the page had confirmed for the previous one.
  useEffect(() => {
    dispatch({ type: "scopeChanged" });
    refresh();
  }, [refresh, scopeKey, generation]);

  /**
   * Run one write and fold its answer into the section.
   *
   * @param busy the verb name the section draws while it runs
   * @param run the request
   * @param apply the transition a successful answer produces
   */
  const write = useCallback(
    (
      busy: Exclude<EmbeddingBusy, null>,
      run: () => Promise<EmbeddingRead<unknown>>,
      apply: (value: unknown) => void,
    ) => {
      const issued = begin("write");

      dispatch({ type: "busy", busy });
      dispatch({ type: "notice", notice: null });

      void run().then((answer) => {
        if (!live("write", issued)) return;

        dispatch({ type: "busy", busy: null });

        if (answer.ok) {
          apply(answer.value);
        } else {
          dispatch({ type: "notice", notice: noticeOf(answer.error) });
        }
      });
    },
    [begin, live],
  );

  const controller = useMemo<EmbeddingSectionController>(
    () => ({
      state,
      refresh,
      readConfigAgain: readConfig,
      readDeviceAgain: readDevice,
      readProfilesAgain: readProfiles,
      writeConfig(key, value) {
        write(
          "config",
          () => actions.writeConfig(scope, { key, value }, generationOf(generation)),
          (value_) => {
            const reading = value_ as EmbeddingConfigWriteReadingView;

            dispatch({ type: "configApplied", reading });
            dispatch({
              type: "notice",
              notice: {
                kind: "applied",
                message: "",
                rebuildRequired: reading.requiresRebuild,
              },
            });
          },
        );
      },
      connect(patch) {
        write(
          "connect",
          () => actions.connect(scope, patch, generationOf(generation)),
          (value) => {
            const reading = value as EmbeddingConnectReadingView;

            dispatch({ type: "configApplied", reading });
            dispatch({ type: "notice", notice: { kind: "applied", message: "" } });
            // The connection can change which space is current, so the list is
            // read again rather than assumed.
            readProfiles();
          },
        );
      },
      testDevice() {
        const issued = begin("test");

        dispatch({ type: "testStarted" });
        dispatch({ type: "busy", busy: "test" });

        void actions.testDevice(scope, generationOf(generation)).then((answer) => {
          if (!live("test", issued)) return;

          dispatch({ type: "busy", busy: null });

          if (answer.ok) {
            dispatch({ type: "testResult", calibration: answer.value.calibration });
          } else {
            dispatch({ type: "testFailed", error: answer.error });
            dispatch({ type: "notice", notice: noticeOf(answer.error) });
          }
        });
      },
      selectProfile(target) {
        write(
          "select",
          () => actions.selectProfile(scope, target, generationOf(generation)),
          (value) => {
            const reading = value as EmbeddingSelectReadingView;

            dispatch({ type: "configApplied", reading });
            dispatch({
              type: "notice",
              notice: {
                kind: reading.reason === null ? "applied" : "refused",
                message: reading.reason ?? "",
                rebuildRequired: reading.requiresRebuild,
              },
            });
            readProfiles();
          },
        );
      },
      pinProfile(target, pinned) {
        write(
          "pin",
          () => actions.pinProfile(scope, { ...target, pinned }, generationOf(generation)),
          (value) => {
            dispatch({
              type: "profilesApplied",
              profiles: value as readonly EmbeddingProfileView[],
            });
            dispatch({ type: "notice", notice: { kind: "applied", message: "" } });
          },
        );
      },
      deleteProfile(target, confirm) {
        const issued = begin("write");

        dispatch({ type: "busy", busy: "delete" });
        dispatch({ type: "notice", notice: null });

        // The engine's own contract: the default scope removes the space the
        // current settings address, so deleting the row the reader chose has to
        // name the one-row scope the contract spells `model` and carry that
        // row's selector. The selector is the space id rather than a row number
        // because a row number can point at another space after a list refresh;
        // a space the engine no longer holds is then refused instead of
        // deleting something else.
        return actions
          .deleteProfile(scope, { ...target, scope: "model", confirm }, generationOf(generation))
          .then((answer) => {
            if (!live("write", issued)) return null;

            dispatch({ type: "busy", busy: null });

            if (!answer.ok) {
              dispatch({ type: "notice", notice: noticeOf(answer.error) });
              return null;
            }

            dispatch({ type: "profilesApplied", profiles: answer.value.profiles });

            // A preview removed nothing: announcing it as applied would be a
            // write the engine never made, and its preview is what the section
            // shows before asking again.
            if (confirm) {
              dispatch({
                type: "notice",
                notice: {
                  kind: "applied",
                  message: "",
                  rebuildRequired: answer.value.requiresRebuild,
                },
              });

              if (answer.value.requiresRebuild) readConfig();
            }

            return answer.value;
          });
      },
      dismissNotice() {
        dispatch({ type: "notice", notice: null });
      },
    }),
    [
      actions,
      begin,
      generation,
      live,
      readConfig,
      readDevice,
      readProfiles,
      refresh,
      scope,
      state,
      write,
    ],
  );

  return controller;
}
