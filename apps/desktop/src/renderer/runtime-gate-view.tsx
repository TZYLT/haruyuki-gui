/**
 * The runtime failure route: the status watch, the page a failure renders, and the
 * four channel-backed actions that page offers.
 *
 * Why the watch is here rather than in the entry point
 *   The watch is a component effect: it starts when the gate mounts and stops when
 *   it unmounts. Keeping it beside the page it drives means the race it exists for
 *   (a failure pushed before mount) is readable in one place, and the entry point
 *   has no timers of its own.
 */

import { useEffect, useSyncExternalStore, type ReactElement } from "react";

import type { RuntimeFailure } from "../shared/runtime.js";
import {
  RUNTIME_CHANGED_CHANNEL,
  RUNTIME_FAILED_CHANNEL,
  RUNTIME_LOG_CHANNEL,
  RUNTIME_PICK_CHANNEL,
  RUNTIME_RESET_CHANNEL,
  RUNTIME_STATUS_CHANNEL,
  type RuntimePickResult,
  type RuntimeResetResult,
} from "../shared/runtime-channels.js";
import { DIAGNOSTICS_CHANNELS } from "../shared/bridge.js";
import { HomeConflictPage } from "./home-conflict-page.js";
import { RuntimeErrorPage } from "./runtime-error.js";
import { asRuntimeFailure, isRuntimeLogResult } from "./runtime-values.js";
import { WATCH_INTERVAL_MS, pushNeedsPoll, readRuntimeStatus } from "./runtime-gate.js";
import { runtimeGate, showFailure } from "./runtime-wiring.js";

/**
 * Show the runtime error page when the engine could not start, and keep watching
 * readiness until the page knows both that the engine is up and which conversation
 * it shows.
 *
 * The failed push can arrive before this component mounts; the status request on
 * mount covers that race. The reverse (a failure arriving twice) is harmless:
 * setting the same failure again renders the same page.
 *
 * The watch is deliberately not one-shot. A failure leaves the runtime restartable
 * from the failure page itself -- another directory, another engine, the bundled
 * one -- so the watch stays alive while the runtime is not ready and asks again;
 * a ready answer that names no conversation is not the end either, because a fresh
 * home has no conversation until the reader sends one. Only an answer that names a
 * pair ends it. Ending it on a failure is what made a successful restart invisible:
 * the frame returned, but nothing re-read the status, so the terminal never
 * auto-started, the conversation pair was never published, and a reload was the
 * only way to notice the engine.
 *
 * @param props the routed children
 * @returns the error page, or the children
 */
export function RuntimeGate({ children }: { children: ReactElement }): ReactElement {
  const { failure, notice } = useSyncExternalStore(runtimeGate.subscribe, runtimeGate.get);

  useEffect(() => {
    const bridge = window.haruyuki;

    if (bridge === undefined) return;

    let stopped = false;
    let pending: ReturnType<typeof setTimeout> | undefined;
    let asking = false;

    /** Ask the status channel once, then let the gate decide about another ask. */
    const ask = (): void => {
      if (stopped || asking) return;

      asking = true;

      void bridge
        .invoke(RUNTIME_STATUS_CHANNEL)
        .then((value) => {
          asking = false;

          if (stopped) return;

          // The answer crosses the same boundary the push does, so it is read by
          // the same reader. A value this build cannot read is handed on as the
          // "nothing usable" answer: the gate then treats the runtime as not up and
          // the watch asks again, which is the safe direction for a window that
          // cannot tell what the engine is doing.
          const wait = runtimeGate.applyStatus(readRuntimeStatus(value) ?? undefined);

          if (wait !== false) schedule(wait);
        })
        .catch(() => {
          // The status handler is registered after the full tree check; the
          // first invocation can therefore race it. Retry until it exists.
          asking = false;

          if (!stopped) schedule(WATCH_INTERVAL_MS);
        });
    };

    /**
     * Ask again in a moment.
     *
     * A pending ask wins: one watch is enough, and a second timer per failure push
     * would double the poll rate for as long as the runtime stayed down. The delay
     * is the gate's answer, because only it knows whether the runtime is up and
     * still has no conversation to name.
     *
     * @param delayMs how long to wait before the next ask
     */
    const schedule = (delayMs: number): void => {
      if (stopped || pending !== undefined) return;

      pending = setTimeout(() => {
        pending = undefined;
        ask();
      }, delayMs);
    };

    const off = bridge.on(RUNTIME_FAILED_CHANNEL, (payload) => {
      const next = asRuntimeFailure(payload);

      if (next === null) return;

      runtimeGate.setFailure(next);
      // A failure can arrive after the watch had settled on ready, because a
      // restart from a running window is a fresh start: the failure page's answer
      // is another restart, and the watch has to be running to notice it succeed.
      schedule(WATCH_INTERVAL_MS);
    });

    // The status push, beside the failure one and subordinate to the watch. The
    // pushed answer is applied exactly as an asked one would be, and the watch is
    // re-armed whenever that answer says the runtime can still move -- a restart
    // starting, or a ready engine that has not named its pair yet. It is never
    // stopped here: a push is a notice, and stopping is the poll's verdict.
    const offChanged = bridge.on(RUNTIME_CHANGED_CHANNEL, (payload) => {
      const next = readRuntimeStatus(payload);

      if (next === null) return;

      runtimeGate.applyStatus(next);

      if (pushNeedsPoll(next)) schedule(WATCH_INTERVAL_MS);
    });

    ask();

    return () => {
      stopped = true;
      off();
      offChanged();

      if (pending !== undefined) clearTimeout(pending);
    };
  }, []);

  if (failure !== null) return <RuntimeFailureView failure={failure} setFailure={showFailure} />;

  return (
    <>
      {notice !== null ? (
        <p role="status" style={{ margin: "8px 16px" }}>
          {notice}
        </p>
      ) : null}
      {children}
    </>
  );
}

/** The error page with its four channel-backed actions. */
function RuntimeFailureView({
  failure,
  setFailure,
}: {
  failure: RuntimeFailure;
  setFailure: (failure: RuntimeFailure | null) => void;
}): ReactElement {
  // A home another process owns has a different answer set, so it gets its own
  // screen: "pick an engine folder" would relaunch into the same refusal, and the
  // user must not read this as a crash of the shell that is right in front of
  // them.
  if (failure.kind === "home-in-use") {
    return (
      <HomeConflictPage
        {...(failure.homeDir === undefined ? {} : { homeDir: failure.homeDir })}
        onChoose={() => {
          void chooseRuntimeHome(setFailure);
        }}
        onQuit={quitApplication}
      />
    );
  }

  return (
    <RuntimeErrorPage
      failure={failure}
      onPick={() => {
        void pickRuntimeEngine(setFailure);
      }}
      onUseBundled={() => {
        void resetRuntimeEngine(setFailure);
      }}
      onOpenLog={async () => {
        const bridge = window.haruyuki;

        if (bridge === undefined) return { ok: false, detail: "The bridge is unavailable." };

        const result = await bridge.invoke(RUNTIME_LOG_CHANNEL);

        return isRuntimeLogResult(result)
          ? result
          : { ok: false, detail: "The log channel returned an unexpected response." };
      }}
    />
  );
}

/**
 * Pick a directory for the engine's state and clear the page only when the
 * engine actually restarted.
 *
 * A dismissed dialog leaves the screen exactly as it was: the directory at stake
 * has not changed, so the sentence on screen is still true.
 *
 * @param setFailure clears or replaces the failure the gate renders
 */
async function chooseRuntimeHome(
  setFailure: (failure: RuntimeFailure | null) => void,
): Promise<void> {
  const bridge = window.haruyuki;

  if (bridge === undefined) return;

  const result = (await bridge.invoke(RUNTIME_PICK_CHANNEL, {
    target: "home",
  })) as RuntimePickResult | undefined;

  if (result === undefined) return;

  if (result.ok) {
    setFailure(null);
    return;
  }

  if (result.canceled === true) return;

  setFailure({
    kind: result.failureKind,
    detail: result.detail ?? "The engine could not be started in that directory.",
    ...(result.homeDir === undefined ? {} : { homeDir: result.homeDir }),
  });
}

/**
 * Quit through the diagnostics exit handler.
 *
 * The handler is main's own `app.quit()`, which runs the ordinary quit path
 * (settings flush, log drain, the quit supervisor). The page has nothing to
 * unwind first: the refused start left no engine behind.
 */
function quitApplication(): void {
  const bridge = window.haruyuki;

  if (bridge === undefined) return;

  void bridge.invoke(DIAGNOSTICS_CHANNELS.quit).catch(() => undefined);
}

/** Pick a directory and clear the page only when the engine actually restarted. */
async function pickRuntimeEngine(
  setFailure: (failure: RuntimeFailure | null) => void,
): Promise<void> {
  const bridge = window.haruyuki;

  if (bridge === undefined) return;

  const result = (await bridge.invoke(RUNTIME_PICK_CHANNEL)) as RuntimePickResult | undefined;

  if (result?.ok === true) {
    setFailure(null);
    return;
  }

  if (result !== undefined && result.ok === false) {
    setFailure({
      kind: result.failureKind,
      detail: result.detail ?? "The selected engine could not be used.",
    });
  }
}

/** Clear the external pick and return to the bundled engine. */
async function resetRuntimeEngine(
  setFailure: (failure: RuntimeFailure | null) => void,
): Promise<void> {
  const bridge = window.haruyuki;

  if (bridge === undefined) return;

  const result = (await bridge.invoke(RUNTIME_RESET_CHANNEL)) as RuntimeResetResult | undefined;

  if (result?.ok === true) {
    setFailure(null);
    return;
  }

  setFailure({
    kind: "start-failed",
    detail: result?.detail ?? "The bundled engine could not be started.",
  });
}
