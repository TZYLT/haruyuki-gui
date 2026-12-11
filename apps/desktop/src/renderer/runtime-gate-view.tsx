/**
 * The runtime gate's route: the status watch, the first-run posture it derives,
 * the page a failure renders, and the four channel-backed actions those pages offer.
 *
 * Why the watch is here rather than in the entry point
 *   The watch is a component effect: it starts when the gate mounts and stops when
 *   it unmounts. Keeping it beside the page it drives means the race it exists for
 *   (a failure pushed before mount) is readable in one place, and the entry point
 *   has no timers of its own.
 *
 * Why the posture is drawn here
 *   The engine's answer and the three first-run reads are already this route's
 *   business -- the watch is what learns that the engine came up, and the gate is
 *   what holds the read passes. Drawing the derived posture in the same component
 *   keeps one owner for "what the window knows about the workspace": the failure
 *   page, the notice and the posture are three projections of one state, and a
 *   second surface reading the gate for itself would be a second place that could
 *   disagree about which of them applies.
 *
 *   The retry has two origins and they are not interchangeable. A failed start is
 *   retried by asking the status channel again (`RuntimeErrorPage`'s own button,
 *   through the watch that is already running); a failed read is retried by asking
 *   the reader again, which the gate numbers so the retry cannot race the pass it
 *   replaced.
 */

import { useEffect, useMemo, useRef, useSyncExternalStore, type ReactElement } from "react";

import { EmptyState, ErrorState, useLocale, useT } from "@haruyuki/ui";

import type { RuntimeFailure } from "../shared/runtime.js";
import {
  RUNTIME_CHANGED_CHANNEL,
  RUNTIME_FAILED_CHANNEL,
  RUNTIME_HOME_ACTION_CHANNEL,
  RUNTIME_LOG_CHANNEL,
  RUNTIME_PICK_CHANNEL,
  RUNTIME_RESET_CHANNEL,
  RUNTIME_STATUS_CHANNEL,
  type RuntimeHomeActionRequest,
  type RuntimeHomeActionResult,
  type RuntimePickResult,
  type RuntimeResetResult,
} from "../shared/runtime-channels.js";
import { DIAGNOSTICS_CHANNELS } from "../shared/bridge.js";
import { clearSupportOfStatus, publishClearSupport } from "./clear-support-store.js";
import { catalogueCopyOf } from "./copy-from-catalogue.js";
import { HomeConflictPage, HOME_CONFLICT_COPY_KEYS } from "./home-conflict-page.js";
import { RuntimeErrorPage } from "./runtime-error.js";
import { asRuntimeFailure, isRuntimeLogResult } from "./runtime-values.js";
import { createDesktopSettingsActions } from "./settings-actions.js";
import {
  WATCH_INTERVAL_MS,
  pushNeedsPoll,
  readRuntimeStatus,
  type RuntimeGate,
} from "./runtime-gate.js";
import { runtimeGate } from "./runtime-wiring.js";
import {
  firstRunReaderOf,
  type WorkspaceFirstRunGap,
  type WorkspaceFirstRunStatus,
} from "./workspace-first-run-state.js";

/**
 * Show the runtime error page when the engine could not start, draw the workspace's
 * first-run posture, and keep watching readiness until the page knows both that the
 * engine is up and which conversation it shows.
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
 * @param props the routed children, and the gate to drive (a test builds its own)
 * @returns the error page, or the children under the posture it derived
 */
export function RuntimeGate({
  children,
  gate = runtimeGate,
  showWorkspaceStatus = true,
}: {
  children: ReactElement;
  gate?: RuntimeGate;
  showWorkspaceStatus?: boolean;
}): ReactElement {
  const { failure, notice, workspace } = useSyncExternalStore(gate.subscribe, gate.get);

  // The failure page's retry has to reach the watch that lives in the effect below.
  // A ref rather than state: the page is a sibling of the watch, and storing the
  // callback in state would re-render the tree to install a function pointer.
  const retryStatus = useRef<() => void>(() => undefined);

  useEffect(() => {
    const bridge = window.haruyuki;

    if (bridge === undefined) return;

    // The first-run facts are the settings page's own three reads; the gate owns
    // when they are asked and which answer counts, and this effect only hands it the
    // bridge it has. No failure here is silent: a read that rejects reaches the gate
    // as a failed pass with its own retry.
    gate.attachFirstRunReader(
      firstRunReaderOf(createDesktopSettingsActions(bridge, () => undefined).main),
    );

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
          const status = readRuntimeStatus(value) ?? undefined;

          // The status also carries the `/clear` proof; the command surface reads
          // it from the store rather than from this component.
          publishClearSupport(clearSupportOfStatus(status));

          const wait = gate.applyStatus(status);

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

    retryStatus.current = ask;

    const off = bridge.on(RUNTIME_FAILED_CHANNEL, (payload) => {
      const next = asRuntimeFailure(payload);

      if (next === null) return;

      gate.setFailure(next);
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

      gate.applyStatus(next);

      publishClearSupport(clearSupportOfStatus(next));

      if (pushNeedsPoll(next)) schedule(WATCH_INTERVAL_MS);
    });

    ask();

    return () => {
      stopped = true;
      retryStatus.current = () => undefined;
      // The pass in flight belongs to this window; a reply that arrives after the
      // gate mounted again must not be applied to the next one's posture.
      gate.attachFirstRunReader(null);
      off();
      offChanged();

      if (pending !== undefined) clearTimeout(pending);
    };
  }, [gate]);

  if (failure !== null) {
    return (
      <RuntimeFailureView
        failure={failure}
        setFailure={(next) => {
          // The page's own actions answered: a restart either replaced the engine
          // (dismiss the page) or failed again (show the new reason). Routed through
          // the gate the route was handed, so a window and a test agree on which
          // state they are watching.
          if (next === null) {
            gate.clearFailure();
            return;
          }

          gate.setFailure(next);
        }}
        onRetry={() => retryStatus.current()}
      />
    );
  }

  return (
    <>
      {notice !== null ? (
        <p role="status" style={{ margin: "8px 16px" }}>
          {notice}
        </p>
      ) : null}
      {showWorkspaceStatus && (
        <WorkspaceFirstRunView status={workspace} onRetry={() => gate.retryFirstRun()} />
      )}
      {children}
    </>
  );
}

/**
 * The workspace's posture, drawn above the frame.
 *
 * `ready` draws nothing: a configured workspace with a conversation is the app as
 * usual, and a sentence announcing that would be chrome. The other four states are
 * drawn as the smallest honest statement of what is true -- loading, a named gap
 * with the engine's own entries, "no conversation yet", or the failed read with its
 * retry -- because the setup guide itself is a later surface and this route is not
 * the place to grow a second one.
 *
 * @param props the posture and the retry for a failed read
 * @returns the strip, or `null` when there is nothing to say
 */
function WorkspaceFirstRunView({
  status,
  onRetry,
}: {
  status: WorkspaceFirstRunStatus;
  onRetry: () => void;
}): ReactElement | null {
  const t = useT();

  switch (status.phase) {
    case "reading":
      return (
        <p
          role="status"
          data-testid="workspace-first-run"
          data-phase="reading"
          data-waiting={status.waitingFor}
        >
          {t("common.state.loading")}
        </p>
      );
    case "failed":
      // Only a failed read reaches this component: a failed start is the failure
      // page above, which keeps the engine's sentence and its own recovery actions.
      // The host's sentence is shown verbatim, because "the settings could not be
      // read" is the summary and the reason is what a reader reports.
      return (
        <div data-testid="workspace-first-run" data-phase="failed" data-origin="read">
          <ErrorState
            title={t("page.settings.failure.read")}
            {...(status.detail === "" ? {} : { detail: status.detail })}
            onRetry={onRetry}
          />
        </div>
      );
    case "missing":
      return (
        <div
          data-testid="workspace-first-run"
          data-phase="missing"
          data-step={status.step}
          data-gap={status.gap.kind}
        >
          <FirstRunGapView step={status.step} gap={status.gap} />
        </div>
      );
    case "ready-no-conversation":
      return (
        <div data-testid="workspace-first-run" data-phase="ready-no-conversation">
          <EmptyState
            title={t("page.conversation.empty.title")}
            description={t("page.conversation.empty.description")}
          />
        </div>
      );
    case "ready":
      return null;
  }
}

/**
 * One named gap, using the first-run body's own section wording.
 *
 * The heading is the section the next step would configure. The line is the
 * catalogue's sentence when the engine listed nothing, and the engine's own names
 * when it listed entries and none of them answers the step -- there is no sentence
 * in the catalogue for that second shape, and borrowing the first one would state
 * something false.
 *
 * @param props the step and its gap
 * @returns the empty state
 */
function FirstRunGapView({
  step,
  gap,
}: {
  step: "provider" | "model" | "agent";
  gap: WorkspaceFirstRunGap;
}): ReactElement {
  const t = useT();
  const candidates = gap.candidates.join(", ");

  const description =
    gap.kind === "no-agent"
      ? t("page.settings.agent.empty")
      : gap.kind.endsWith("listed")
        ? emptySentence(t, step)
        : candidates;

  return <EmptyState title={titleOfStep(t, step)} description={description} />;
}

/** The section heading for one first-run step. */
function titleOfStep(t: ReturnType<typeof useT>, step: "provider" | "model" | "agent"): string {
  switch (step) {
    case "provider":
      return t("page.settings.provider.title");
    case "model":
      return t("page.settings.model.title");
    case "agent":
      return t("page.settings.agent.title");
  }
}

/** The catalogue's "the engine listed nothing" sentence for one section. */
function emptySentence(t: ReturnType<typeof useT>, step: "provider" | "model" | "agent"): string {
  switch (step) {
    case "provider":
      return t("page.settings.provider.empty");
    case "model":
      return t("page.settings.model.empty");
    case "agent":
      return t("page.settings.agent.empty");
  }
}

/** The error page with its four channel-backed actions. */
function RuntimeFailureView({
  failure,
  setFailure,
  onRetry,
}: {
  failure: RuntimeFailure;
  setFailure: (failure: RuntimeFailure | null) => void;
  onRetry: () => void;
}): ReactElement {
  // The conflict screen's sentences live in the catalogue (`error.runtimeHome*`),
  // the same keys the main process's native dialog resolves. The projection is
  // built here, at the route, because the page is handed copy rather than a
  // translator: a page module that reached for the catalogue itself could not be
  // rendered by a caller that has no locale, and a test would then assert words
  // the product never says.
  const locale = useLocale();
  const conflictCopy = useMemo(() => catalogueCopyOf(HOME_CONFLICT_COPY_KEYS, locale), [locale]);

  // A home another process owns has a different answer set, so it gets its own
  // screen: "pick an engine folder" would relaunch into the same refusal, and the
  // user must not read this as a crash of the shell that is right in front of
  // them.
  //
  // The taken-over end of the same event is that page in its other state: this
  // window's engine is gone because another instance took the directory, so the
  // answers are a reconnect or another directory. A takeover is not offered
  // there -- the claim is legitimately the other window's now.
  if (failure.kind === "home-in-use" || failure.kind === "home-taken-over") {
    const takenOver = failure.kind === "home-taken-over";

    return (
      <HomeConflictPage
        {...(failure.homeDir === undefined ? {} : { homeDir: failure.homeDir })}
        {...(failure.holder === undefined ? {} : { holder: failure.holder })}
        copy={conflictCopy}
        state={takenOver ? "taken-over" : "held"}
        onChoose={() => {
          void chooseRuntimeHome(setFailure);
        }}
        onQuit={quitApplication}
        {...(takenOver
          ? { onReconnect: () => void reconnectRuntime(setFailure, failure) }
          : { onTakeOver: () => void takeOverConflictHome(setFailure, failure) })}
      />
    );
  }

  return (
    <RuntimeErrorPage
      failure={failure}
      onRetry={onRetry}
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

/**
 * Ask the shell for one of the conflict page's two answers.
 *
 * The renderer may neither signal a process nor start one, so the answer the page
 * collected travels to the main process's conflict channel and comes back as a
 * value: a refusal is what keeps the page explaining itself, never a throw.
 *
 * @param request the action and the directory the page is looking at
 * @returns the shell's answer, or `null` when there is no bridge to ask
 */
async function invokeHomeAction(
  request: RuntimeHomeActionRequest,
): Promise<RuntimeHomeActionResult | null> {
  const bridge = window.haruyuki;

  if (bridge === undefined) return null;

  const answer = await bridge.invoke(RUNTIME_HOME_ACTION_CHANNEL, request).catch(() => undefined);

  return readHomeActionResult(answer);
}

/** Narrow the conflict channel's reply to an answer this build can act on. */
function readHomeActionResult(value: unknown): RuntimeHomeActionResult | null {
  if (typeof value !== "object" || value === null) return null;

  const answer = value as RuntimeHomeActionResult;

  return answer.ok === true || answer.ok === false ? answer : null;
}

/**
 * Take the held home over, after the page's own confirmation.
 *
 * The inline confirmation already happened, so this is the only request the
 * answer reaches: the shell stops the recorded engine, starts this window's
 * engine in that directory, and the status that follows dismisses the page. A
 * refusal is kept on screen as the same conflict, with the shell's reason.
 *
 * @param setFailure clears or replaces the conflict the gate renders
 * @param failure the conflict the page is showing
 */
async function takeOverConflictHome(
  setFailure: (failure: RuntimeFailure | null) => void,
  failure: RuntimeFailure,
): Promise<void> {
  const answer = await invokeHomeAction({
    action: "take-over",
    ...(failure.homeDir === undefined ? {} : { home: failure.homeDir }),
  });

  if (answer === null) return;

  if (answer.ok) {
    setFailure(null);
    return;
  }

  setFailure({ ...failure, kind: "home-in-use", detail: answer.detail });
}

/**
 * Start this window's engine again in the home it was serving.
 *
 * Reconnecting is the taken-over side's only recovery that keeps the directory: a
 * home the new holder still owns answers with the same refusal, which is the page
 * that can then offer to move elsewhere.
 *
 * @param setFailure clears or replaces the conflict the gate renders
 * @param failure the conflict the page is showing
 */
async function reconnectRuntime(
  setFailure: (failure: RuntimeFailure | null) => void,
  failure: RuntimeFailure,
): Promise<void> {
  const answer = await invokeHomeAction({
    action: "reconnect",
    ...(failure.homeDir === undefined ? {} : { home: failure.homeDir }),
  });

  if (answer === null) return;

  if (answer.ok) {
    setFailure(null);
    return;
  }

  setFailure({ ...failure, detail: answer.detail });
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
