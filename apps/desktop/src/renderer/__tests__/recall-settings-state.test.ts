/**
 * The shared recall-settings entry.
 *
 * These cases pin the rules the settings panel and the `/recall embedding`
 * command line share, with the injected verbs replaced by fakes so no Electron
 * and no engine are involved:
 *
 * - **the decode** - a status read becomes the store's ready arm, and a live
 *   build is read from the build phase the panel's view exposes;
 * - **the refusal is the engine's sentence** - a build the engine declined is
 *   published verbatim, not replaced with this module's words;
 * - **the building gate** - a build while one is live and a cancel with none
 *   live both send nothing;
 * - **a receipt is not the state** - build, cancel, enable and disable each end
 *   in a re-read, and cancel's outcome is derived from that read only;
 * - **one implementation** - the panel's `actions` and the command runner's
 *   `run` call the same functions, proven by spying on the object the panel
 *   would be handed;
 * - **the words are read here** - an unknown flag, a detached build and a scope
 *   that is not bound are refused before anything is sent.
 */

import { expectTypeOf, describe, expect, it, vi } from "vitest";

import type { recallData, recallDataActions, recallDataState } from "@haruyuki/core";
import type {
  RecallAck,
  RecallFailure,
  RecallReadResult,
  RecallScope,
  RecallStatusView,
} from "@haruyuki/ui";

import {
  RECALL_BUILD_DETACHED,
  RECALL_BUILD_STARTED,
  RECALL_BUILD_USAGE,
  RECALL_BUILDING_GATE,
  RECALL_CANCEL_STILL_RUNNING,
  RECALL_CANCEL_STOPPED,
  RECALL_CANCEL_UNKNOWN,
  RECALL_NO_BUILD_GATE,
  RECALL_NO_SCOPE,
  RECALL_NOT_OURS,
  RECALL_SETTINGS_CATALOG,
  RECALL_STATUS_USAGE,
  RECALL_SWITCH_OFF,
  RECALL_SWITCH_ON,
  RECALL_SWITCH_USAGE,
  createRecallSettingsStore,
  recallBuildGateOf,
  recallCancelGateOf,
  recallIsBuilding,
  recallReadStateOf,
  recallScopeKeyOf,
  recallStatusLineOf,
  type RecallSettingsPort,
  type RecallSettingsStore,
} from "../recall-settings-state.js";

/* ------------------------------------------------------------------------- */
/* Fixtures                                                                  */
/* ------------------------------------------------------------------------- */

/** The pane a request is run for. */
const SCOPE: RecallScope = { agentId: "agent-ada", conversationId: "conv-1" };

/** The connection generation the pane presents. */
const GENERATION = 7;

/** The status read of an index that is on, ready and idle. */
function statusOf(overrides: Partial<RecallStatusView> = {}): RecallStatusView {
  return {
    enabled: true,
    ready: true,
    backend: "builtin",
    model: "bge-small-zh-v1.5",
    egress: false,
    calibration: null,
    device: null,
    space: {
      model: "bge-small-zh-v1.5",
      dimensions: 384,
      chunks: 12,
      conversations: 3,
      memoryFiles: null,
      coverage: 1,
      builtAt: "2026-12-01T00:00:00.000Z",
    },
    build: null,
    failure: null,
    ...overrides,
  };
}

/** The status read of an index with a build in a non-terminal phase. */
function runningStatus(): RecallStatusView {
  return statusOf({
    build: {
      phase: "running",
      processedChunks: 3,
      totalChunks: 10,
      progress: 0.3,
      etaMs: 7000,
      failure: null,
    },
  });
}

/** The status read of a finished build. */
function finishedStatus(): RecallStatusView {
  return statusOf({
    build: {
      phase: "completed",
      processedChunks: 10,
      totalChunks: 10,
      progress: 1,
      etaMs: null,
      failure: null,
    },
  });
}

/** The status read of an index that is switched off. */
function offStatus(): RecallStatusView {
  return statusOf({ enabled: false, ready: false, space: null });
}

/** One answer of the injected read verb. */
type ReadAnswer = (scope: RecallScope, generation: number) => Promise<RecallReadResult>;

/** The implementations the injected verbs answer with, by verb. */
interface PortAnswers {
  readonly read?: ReadAnswer;
  readonly setEnabled?: (
    scope: RecallScope,
    enabled: boolean,
    generation: number,
  ) => Promise<RecallAck>;
  readonly build?: (
    scope: RecallScope,
    options: { readonly full: boolean },
    generation: number,
  ) => Promise<RecallAck>;
  readonly cancel?: (scope: RecallScope, generation: number) => Promise<RecallAck>;
}

/**
 * A fake verb set.
 *
 * The defaults answer the happy path, so each case overrides only the verb it is
 * about.
 *
 * @param answers per-verb implementations
 * @returns the fake port, with each member still a spy
 */
function portOf(answers: PortAnswers = {}): RecallSettingsPort {
  return {
    read: vi.fn(
      answers.read ?? (async (): Promise<RecallReadResult> => ({ ok: true, status: statusOf() })),
    ),
    setEnabled: vi.fn(answers.setEnabled ?? (async (): Promise<RecallAck> => ({ ok: true }))),
    build: vi.fn(answers.build ?? (async (): Promise<RecallAck> => ({ ok: true, started: true }))),
    cancel: vi.fn(answers.cancel ?? (async (): Promise<RecallAck> => ({ ok: true }))),
  };
}

/**
 * A read verb that answers the given statuses in order.
 *
 * The last status repeats, so a case states only the reads it cares about.
 *
 * @param statuses the answers, in call order
 * @returns the read implementation
 */
function readAnswers(...statuses: readonly RecallStatusView[]): ReadAnswer {
  let index = 0;

  return async (_scope: RecallScope, _generation: number): Promise<RecallReadResult> => {
    const status = statuses[Math.min(index, statuses.length - 1)];
    index += 1;

    return { ok: true, status: status ?? statusOf() };
  };
}

/**
 * The store under test.
 *
 * @param port the injected verbs
 * @param scope the scope the command path presents; defaults to {@link SCOPE}
 * @returns the store
 */
function storeOf(port: RecallSettingsPort, scope: RecallScope | null = SCOPE): RecallSettingsStore {
  return createRecallSettingsStore({
    port,
    scope: () => scope,
    generation: () => GENERATION,
  });
}

/**
 * One declared command action, by canonical path.
 *
 * @param path a path the catalogue declares
 * @returns the typed action
 */
function actionOf(path: string) {
  const action = RECALL_SETTINGS_CATALOG.get(path);

  if (action === undefined) {
    throw new Error(`the recall settings catalogue does not declare "${path}"`);
  }

  return action;
}

/* ------------------------------------------------------------------------- */
/* The decode                                                                */
/* ------------------------------------------------------------------------- */

describe("the recall settings decode", () => {
  it("publishes the decoded status and reads a live build from its phase", async () => {
    const port = portOf({ read: async () => ({ ok: true, status: runningStatus() }) });
    const store = storeOf(port);

    const result = await store.actions.read(SCOPE, GENERATION);

    expect(result).toEqual({ ok: true, status: runningStatus() });
    expect(store.getState().read).toEqual({ kind: "ready", status: runningStatus() });
    expect(store.getState().busy).toBeNull();
    expect(port.read).toHaveBeenCalledWith(SCOPE, GENERATION);
  });

  it("turns a read failure into the failure arm without rewriting its sentence", () => {
    const failure: RecallFailure = {
      code: "runtime-unavailable",
      message: "the engine returned no recall index status for this scope",
    };

    expect(recallReadStateOf({ ok: false, error: failure })).toEqual({
      kind: "failure",
      failure,
    });
  });

  it("reads building from the phase, and only from it", () => {
    expect(recallIsBuilding(runningStatus())).toBe(true);
    expect(recallIsBuilding(finishedStatus())).toBe(false);
    expect(recallIsBuilding(statusOf())).toBe(false);
  });

  it("writes one status line with the engine's own reported values", () => {
    expect(recallStatusLineOf(statusOf())).toBe(
      "vector recall: on · ready · builtin/bge-small-zh-v1.5 · 12 chunks · 3 conversations",
    );
    expect(recallStatusLineOf(runningStatus())).toContain("building");
    expect(recallStatusLineOf(offStatus())).toContain("no space built");
  });

  it("keys a scope by both of its ids", () => {
    expect(recallScopeKeyOf(SCOPE)).not.toBe(
      recallScopeKeyOf({ agentId: SCOPE.agentId, conversationId: "conv-2" }),
    );
    expect(recallScopeKeyOf(SCOPE)).not.toBe(
      recallScopeKeyOf({ agentId: "agent-grace", conversationId: SCOPE.conversationId }),
    );
  });
});

/* ------------------------------------------------------------------------- */
/* Gates                                                                     */
/* ------------------------------------------------------------------------- */

describe("the recall settings gates", () => {
  it("refuses a build while one is live, with zero sends", async () => {
    const port = portOf({ read: async () => ({ ok: true, status: runningStatus() }) });
    const store = storeOf(port);

    await store.actions.read(SCOPE, GENERATION);

    const ack = await store.actions.build(SCOPE, { full: false }, GENERATION);

    expect(ack).toEqual({
      ok: false,
      error: { code: "state-not-ready", message: RECALL_BUILDING_GATE },
    });
    expect(port.build).not.toHaveBeenCalled();
    expect(port.read).toHaveBeenCalledTimes(1);
    expect(recallBuildGateOf(runningStatus())).toEqual({
      allowed: false,
      message: RECALL_BUILDING_GATE,
    });
  });

  it("refuses a cancel with no live build, with zero sends", async () => {
    const port = portOf({ read: async () => ({ ok: true, status: finishedStatus() }) });
    const store = storeOf(port);

    await store.actions.read(SCOPE, GENERATION);

    const ack = await store.actions.cancel(SCOPE, GENERATION);

    expect(ack).toEqual({
      ok: false,
      error: { code: "state-not-ready", message: RECALL_NO_BUILD_GATE },
    });
    expect(port.cancel).not.toHaveBeenCalled();
    expect(recallCancelGateOf(finishedStatus())).toEqual({
      allowed: false,
      message: RECALL_NO_BUILD_GATE,
    });
  });

  it("reads the status before it gates a write, so a cold store still needs it", async () => {
    const port = portOf({ read: async () => ({ ok: true, status: finishedStatus() }) });
    const store = storeOf(port);

    const ack = await store.actions.build(SCOPE, { full: false }, GENERATION);

    expect(ack.ok).toBe(true);
    // One read for the gate, one for the re-read the receipt requires.
    expect(port.read).toHaveBeenCalledTimes(2);
    expect(port.build).toHaveBeenCalledTimes(1);
  });

  it("sends nothing when the status it needs for the gate cannot be read", async () => {
    const sentence = "the recall status could not be read: the link is down";
    const port = portOf({
      read: async () => ({ ok: false, error: { code: "transport", message: sentence } }),
    });
    const store = storeOf(port);

    const ack = await store.actions.build(SCOPE, { full: false }, GENERATION);

    expect(ack).toEqual({ ok: false, error: { code: "transport", message: sentence } });
    expect(store.getState().notice).toEqual({
      kind: "refused",
      action: "build",
      failure: { code: "transport", message: sentence },
    });
    expect(port.build).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------------- */
/* Refusals                                                                  */
/* ------------------------------------------------------------------------- */

describe("the recall settings refusals", () => {
  it("keeps a build refusal's engine sentence verbatim and sends no re-read", async () => {
    const sentence = "Another embedding build owns this index space (pid 42, on this host)";
    const port = portOf({
      read: async () => ({ ok: true, status: finishedStatus() }),
      build: async () => ({ ok: false, error: { code: "refused", message: sentence } }),
    });
    const store = storeOf(port);

    await store.actions.read(SCOPE, GENERATION);
    const ack = await store.actions.build(SCOPE, { full: false }, GENERATION);

    expect(ack).toEqual({ ok: false, error: { code: "refused", message: sentence } });
    expect(store.getState().notice).toEqual({
      kind: "refused",
      action: "build",
      failure: { code: "refused", message: sentence },
    });
    expect(port.read).toHaveBeenCalledTimes(1);
  });

  it("publishes a `started: false` answer as a refusal, not as a receipt", async () => {
    const sentence = "An embedding build is already running in this process.";
    const port = portOf({
      read: async () => ({ ok: true, status: finishedStatus() }),
      build: async () => ({ ok: true, started: false, reason: sentence }),
    });
    const store = storeOf(port);

    await store.actions.build(SCOPE, { full: false }, GENERATION);

    expect(store.getState().notice).toEqual({
      kind: "refused",
      action: "build",
      failure: { code: "refused", message: sentence },
    });
    expect(port.read).toHaveBeenCalledTimes(1);
  });
});

/* ------------------------------------------------------------------------- */
/* Receipts and their re-reads                                               */
/* ------------------------------------------------------------------------- */

describe("the recall settings receipts", () => {
  it("re-reads after a build receipt and publishes the read, not the receipt", async () => {
    const answers = readAnswers(finishedStatus(), runningStatus());
    const port = portOf({ read: answers });
    const store = storeOf(port);

    await store.actions.read(SCOPE, GENERATION);
    const ack = await store.actions.build(SCOPE, { full: true }, GENERATION);

    expect(ack).toEqual({ ok: true, started: true });
    expect(port.build).toHaveBeenCalledWith(SCOPE, { full: true }, GENERATION);
    expect(port.read).toHaveBeenCalledTimes(2);
    expect(store.getState().read).toEqual({ kind: "ready", status: runningStatus() });
    expect(store.getState().notice).toEqual({
      kind: "receipt",
      action: "build",
      message: RECALL_BUILD_STARTED,
    });
  });

  it("derives a cancel's outcome from the re-read only", async () => {
    const answers = readAnswers(runningStatus(), finishedStatus());
    const port = portOf({ read: answers });
    const store = storeOf(port);

    await store.actions.read(SCOPE, GENERATION);
    const ack = await store.actions.cancel(SCOPE, GENERATION);

    expect(ack).toEqual({ ok: true });
    expect(port.cancel).toHaveBeenCalledWith(SCOPE, GENERATION);
    expect(port.read).toHaveBeenCalledTimes(2);
    expect(store.getState().notice).toEqual({
      kind: "receipt",
      action: "cancel",
      message: RECALL_CANCEL_STOPPED,
    });
  });

  it("does not report a cancel as stopped while the re-read still shows a build", async () => {
    const answers = readAnswers(runningStatus(), runningStatus());
    const port = portOf({ read: answers });
    const store = storeOf(port);

    await store.actions.read(SCOPE, GENERATION);
    await store.actions.cancel(SCOPE, GENERATION);

    expect(store.getState().notice).toEqual({
      kind: "receipt",
      action: "cancel",
      message: RECALL_CANCEL_STILL_RUNNING,
    });
  });

  it("reports an accepted cancel whose re-read failed as unknown", async () => {
    const answers = readAnswers(runningStatus());
    const failed: ReadAnswer = async () => ({
      ok: false,
      error: { code: "transport", message: "the link dropped" },
    });
    let reads = 0;
    const port = portOf({
      read: async (scope, generation) => {
        reads += 1;

        return reads === 1 ? answers(scope, generation) : failed(scope, generation);
      },
    });
    const store = storeOf(port);

    await store.actions.read(SCOPE, GENERATION);
    const ack = await store.actions.cancel(SCOPE, GENERATION);

    expect(ack).toEqual({ ok: true });
    expect(store.getState().notice).toEqual({
      kind: "unknown",
      action: "cancel",
      message: RECALL_CANCEL_UNKNOWN,
    });
    expect(store.getState().read.kind).toBe("failure");
  });

  it("reads the switch back after an enable and a disable", async () => {
    const enabledAnswers = readAnswers(offStatus(), statusOf());
    const onPort = portOf({ read: enabledAnswers });
    const onStore = storeOf(onPort);

    await onStore.actions.read(SCOPE, GENERATION);
    await onStore.actions.setEnabled(SCOPE, true, GENERATION);

    expect(onPort.setEnabled).toHaveBeenCalledWith(SCOPE, true, GENERATION);
    expect(onPort.read).toHaveBeenCalledTimes(2);
    expect(onStore.getState().read).toEqual({ kind: "ready", status: statusOf() });
    expect(onStore.getState().notice).toEqual({
      kind: "receipt",
      action: "enable",
      message: RECALL_SWITCH_ON,
    });

    const disabledAnswers = readAnswers(statusOf(), offStatus());
    const offPort = portOf({ read: disabledAnswers });
    const offStore = storeOf(offPort);

    await offStore.actions.read(SCOPE, GENERATION);
    await offStore.actions.setEnabled(SCOPE, false, GENERATION);

    expect(offPort.setEnabled).toHaveBeenCalledWith(SCOPE, false, GENERATION);
    expect(offStore.getState().read).toEqual({ kind: "ready", status: offStatus() });
    expect(offStore.getState().notice).toEqual({
      kind: "receipt",
      action: "disable",
      message: RECALL_SWITCH_OFF,
    });
  });

  it("says the read disagrees when the switch receipt and the re-read do", async () => {
    const port = portOf({ read: async () => ({ ok: true, status: offStatus() }) });
    const store = storeOf(port);

    await store.actions.read(SCOPE, GENERATION);
    await store.actions.setEnabled(SCOPE, true, GENERATION);

    expect(store.getState().notice).toEqual({
      kind: "receipt",
      action: "enable",
      message: "the engine accepted the change, but the status still reports the index off",
    });
  });
});

/* ------------------------------------------------------------------------- */
/* The command path and the panel path                                       */
/* ------------------------------------------------------------------------- */

describe("the recall settings command path", () => {
  it("calls the same action functions the panel is handed", async () => {
    // Two idles for the command path's read and switch re-read, then a live
    // build once the command's build has been accepted, and an idle again after
    // the panel's cancel.
    const answers = readAnswers(
      finishedStatus(),
      finishedStatus(),
      runningStatus(),
      runningStatus(),
      runningStatus(),
      finishedStatus(),
    );
    const port = portOf({ read: answers });
    const store = storeOf(port);

    const readSpy = vi.spyOn(store.actions, "read");
    const switchSpy = vi.spyOn(store.actions, "setEnabled");
    const buildSpy = vi.spyOn(store.actions, "build");
    const cancelSpy = vi.spyOn(store.actions, "cancel");

    // The command path: every verb is reached through the catalogue action.
    await store.run(actionOf("recall embedding status"), "");
    await store.run(actionOf("recall embedding on"), "");
    await store.run(actionOf("recall embedding build"), "--full");

    expect(readSpy).toHaveBeenCalledTimes(1);
    expect(switchSpy).toHaveBeenCalledTimes(1);
    expect(buildSpy).toHaveBeenCalledTimes(1);
    expect(port.read).toHaveBeenCalledTimes(3);
    expect(port.setEnabled).toHaveBeenCalledTimes(1);
    expect(port.build).toHaveBeenCalledWith(SCOPE, { full: true }, GENERATION);

    // The panel path: the same member of the same object, one call further.
    await store.actions.read(SCOPE, GENERATION);
    await store.actions.setEnabled(SCOPE, true, GENERATION);
    await store.actions.cancel(SCOPE, GENERATION);

    expect(readSpy).toHaveBeenCalledTimes(2);
    expect(switchSpy).toHaveBeenCalledTimes(2);
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(port.setEnabled).toHaveBeenNthCalledWith(1, SCOPE, true, GENERATION);
    expect(port.setEnabled).toHaveBeenNthCalledWith(2, SCOPE, true, GENERATION);
    expect(port.cancel).toHaveBeenCalledWith(SCOPE, GENERATION);
  });

  it("answers the status command with the status line", async () => {
    const port = portOf({ read: async () => ({ ok: true, status: statusOf() }) });
    const store = storeOf(port);

    expect(await store.run(actionOf("recall embedding status"), "")).toEqual({
      kind: "completed",
      output: "vector recall: on · ready · builtin/bge-small-zh-v1.5 · 12 chunks · 3 conversations",
    });
  });

  it("runs the build word's --cancel through the cancel action", async () => {
    const answers = readAnswers(runningStatus(), finishedStatus());
    const port = portOf({ read: answers });
    const store = storeOf(port);

    await store.actions.read(SCOPE, GENERATION);

    expect(await store.run(actionOf("recall embedding build"), "--cancel")).toEqual({
      kind: "completed",
      output: RECALL_CANCEL_STOPPED,
    });
    expect(port.cancel).toHaveBeenCalledTimes(1);
    expect(port.build).not.toHaveBeenCalled();
  });

  it("reports a live build left by a cancel as completed, not as done", async () => {
    const answers = readAnswers(runningStatus(), runningStatus());
    const port = portOf({ read: answers });
    const store = storeOf(port);

    await store.actions.read(SCOPE, GENERATION);

    expect(await store.run(actionOf("recall embedding build"), "--cancel")).toEqual({
      kind: "completed",
      output: RECALL_CANCEL_STILL_RUNNING,
    });
  });

  it("refuses an unknown flag, a detached build and surplus words with zero sends", async () => {
    const port = portOf();
    const store = storeOf(port);

    expect(await store.run(actionOf("recall embedding build"), "--bogus")).toEqual({
      kind: "refused",
      reason: RECALL_BUILD_USAGE,
    });
    expect(await store.run(actionOf("recall embedding build"), "--keep-after-exit")).toEqual({
      kind: "refused",
      reason: RECALL_BUILD_DETACHED,
    });
    expect(await store.run(actionOf("recall embedding on"), "please")).toEqual({
      kind: "refused",
      reason: RECALL_SWITCH_USAGE,
    });
    expect(await store.run(actionOf("recall embedding status"), "now")).toEqual({
      kind: "refused",
      reason: RECALL_STATUS_USAGE,
    });

    expect(port.read).not.toHaveBeenCalled();
    expect(port.setEnabled).not.toHaveBeenCalled();
    expect(port.build).not.toHaveBeenCalled();
    expect(port.cancel).not.toHaveBeenCalled();
  });

  it("refuses a command on a pane that is not bound", async () => {
    const port = portOf();
    const store = storeOf(port, null);

    expect(await store.run(actionOf("recall embedding status"), "")).toEqual({
      kind: "refused",
      reason: RECALL_NO_SCOPE,
    });
    expect(port.read).not.toHaveBeenCalled();
  });

  it("refuses an action from another domain without reading anything", async () => {
    const port = portOf();
    const store = storeOf(port);

    expect(
      await store.run(
        { domain: "schedule", action: "list", kind: "read", path: "schedule list" },
        "",
      ),
    ).toEqual({ kind: "refused", reason: RECALL_NOT_OURS });
    expect(port.read).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------------- */
/* The shared data plane the barrel now names                                */
/* ------------------------------------------------------------------------- */

describe("the core barrel", () => {
  it("exposes the recall data plane under its own namespaces", () => {
    expectTypeOf<recallData.RecallStatus>().toMatchTypeOf<{ readonly enabled: boolean }>();
    expectTypeOf<recallDataActions.RecallActions>().toMatchTypeOf<{
      readonly readStatus: () => Promise<recallData.RecallResult<recallData.RecallStatus>>;
    }>();
    expectTypeOf<recallDataState.RecallState>().toEqualTypeOf<"off" | "idle" | "building">();
  });
});
