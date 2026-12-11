/**
 * The dialog for a home another process holds, and the takeover it may perform.
 *
 * A home is claimed by the shell that started the engine in it. When a second
 * shell starts against the same home the engine refuses, and the refusal is not
 * an answer the user can retry: the claim belongs to somebody else until that
 * other process is gone. This module owns the conversation about it: what the
 * holder facts are, what a takeover would do to the other window, the second
 * confirmation that a stop requires, and the single process a confirmed
 * takeover is allowed to stop.
 *
 * Five boundaries are deliberate:
 *
 *   The message box is injected. Electron's dialog is a main-process API; this
 *   module only reads `response`, so it stays table-testable and its tests never
 *   need an Electron runtime.
 *
 *   The read is injected too. The conflict surface shows the holder, and the
 *   holder is the structured view of the claim (`HomeLockInspection`), so a test
 *   builds the facts it needs without a lock directory.
 *
 *   The kill is the core takeover primitive, injected the same way. A claim that
 *   records no engine process, or whose engine process is the host itself, is
 *   refused before any process is examined, and this module never kills the host
 *   pid to free a home.
 *
 *   A takeover is asked for twice. The first dialog states the facts and the
 *   consequence of each answer; choosing "take over" opens a second dialog that
 *   names the process about to be stopped. Only the second affirmative answer
 *   reaches the kill, so a stray Enter cannot end another window's work.
 *
 *   Every failure is a value. A dialog that fails to show, a refusal from the
 *   evidence gate and a kill the operating system rejects all reach the caller as
 *   a readable reason, because the caller is the only place that can still tell
 *   the user.
 *
 * A stale claim that a start reclaimed is reported here as well: the start path
 * cannot know whether the claim it replaced was stale, so the surface that read
 * the claim before the start is the one that can tell a normal start from a
 * recovery. The notice is shown once per session.
 */

import { inspectHomeLock, type HomeLockHolder, type HomeLockInspection } from "@haruyuki/core";
import {
  takeOverStaleHome,
  type TakeoverRefusalCode,
  type TakeoverResult,
  type TakeoverSubject,
} from "@haruyuki/core/supervision";

import type { Logger } from "../log.js";

/** Message keys this dialog reads; the English defaults live in this module. */
export type TakeoverDialogKey =
  | "home.takeover.title"
  | "home.takeover.summary"
  | "home.takeover.home"
  | "home.takeover.holder.shell"
  | "home.takeover.holder.hostPid"
  | "home.takeover.holder.enginePid"
  | "home.takeover.holder.startedAt"
  | "home.takeover.holder.heartbeatAt"
  | "home.takeover.holder.stale"
  | "home.takeover.shell.desktop"
  | "home.takeover.shell.vscode"
  | "home.takeover.shell.unknown"
  | "home.takeover.notRecorded"
  | "home.takeover.impact.disconnect"
  | "home.takeover.impact.unsaved"
  | "home.takeover.impact.interrupted"
  | "home.takeover.blocked.noEnginePid"
  | "home.takeover.blocked.enginePidIsHost"
  | "home.takeover.button.takeOver"
  | "home.takeover.button.choose"
  | "home.takeover.button.cancel"
  | "home.takeover.confirm.title"
  | "home.takeover.confirm.message"
  | "home.takeover.confirm.detail"
  | "home.takeover.confirm.accept"
  | "home.takeover.confirm.cancel"
  | "home.takeover.stale.title"
  | "home.takeover.stale.detail"
  | "home.takeover.alreadyGone";

/** English defaults for {@link TakeoverDialogKey}; a translator may override any. */
export const TAKEOVER_DIALOG_EN: Readonly<Record<TakeoverDialogKey, string>> = {
  "home.takeover.title": "This engine directory is in use",
  "home.takeover.summary": "Another Haruyuki window is using this directory.",
  "home.takeover.home": "Directory",
  "home.takeover.holder.shell": "Shell",
  "home.takeover.holder.hostPid": "Host process",
  "home.takeover.holder.enginePid": "Engine process",
  "home.takeover.holder.startedAt": "Started",
  "home.takeover.holder.heartbeatAt": "Last heartbeat",
  "home.takeover.holder.stale": "The holder stopped responding; its claim can be reclaimed.",
  "home.takeover.shell.desktop": "Haruyuki for desktop",
  "home.takeover.shell.vscode": "Haruyuki for VS Code",
  "home.takeover.shell.unknown": "Unknown shell",
  "home.takeover.notRecorded": "Not recorded",
  "home.takeover.impact.disconnect": "The other Haruyuki loses its connection to the engine.",
  "home.takeover.impact.unsaved": "Unsaved input in that window can be lost.",
  "home.takeover.impact.interrupted": "Any answer or tool run in progress will be interrupted.",
  "home.takeover.blocked.noEnginePid":
    "The claim records no engine process, so this shell has no safe process to stop. Close the other Haruyuki, or choose another directory.",
  "home.takeover.blocked.enginePidIsHost":
    "The claim names its host process as the engine, so a takeover could stop another application. Choose another directory.",
  "home.takeover.button.takeOver": "Take over",
  "home.takeover.button.choose": "Choose another directory",
  "home.takeover.button.cancel": "Cancel",
  "home.takeover.confirm.title": "Stop the other engine and take over?",
  "home.takeover.confirm.message": "This stops engine process {enginePid}.",
  "home.takeover.confirm.detail":
    "Taking over disconnects the other Haruyuki, can lose unsaved input there, and interrupts any answer in progress. The directory can then be used by this window.",
  "home.takeover.confirm.accept": "Stop the engine and take over",
  "home.takeover.confirm.cancel": "Cancel",
  "home.takeover.stale.title": "Recovered a stale lock",
  "home.takeover.stale.detail":
    "The previous Haruyuki stopped responding, and its leftover claim was reclaimed.",
  "home.takeover.alreadyGone":
    "The recorded engine is already gone; the directory can be used now.",
};

/** Resolve one key, preferring the injected translator and falling back to English. */
export type TakeoverDialogTranslate = (key: TakeoverDialogKey) => string | undefined;

/** Why a claim cannot be taken over at all. */
export type TakeoverBlockCode = "no-engine-pid" | "engine-pid-is-host";

/** The resolved copy for one dialog run; built from the keys above. */
export interface TakeoverDialogLabels {
  readonly title: string;
  readonly summary: string;
  readonly home: string;
  readonly shell: string;
  readonly hostPid: string;
  readonly enginePid: string;
  readonly startedAt: string;
  readonly heartbeatAt: string;
  readonly stale: string;
  readonly shellNames: {
    readonly desktop: string;
    readonly vscode: string;
    readonly unknown: string;
  };
  readonly notRecorded: string;
  readonly impact: readonly string[];
  readonly blocked: (code: TakeoverBlockCode) => string;
  readonly buttons: { readonly takeOver: string; readonly choose: string; readonly cancel: string };
  readonly confirm: {
    readonly title: string;
    readonly message: (enginePid: number) => string;
    readonly detail: string;
    readonly accept: string;
    readonly cancel: string;
  };
  readonly staleNotice: { readonly title: string; readonly detail: string };
  readonly alreadyGone: string;
}

/**
 * Build the copy for one dialog.
 *
 * @param translate the injected translator; absent means every English default
 * @returns the resolved labels
 */
export function resolveTakeoverDialogLabels(
  translate?: TakeoverDialogTranslate,
): TakeoverDialogLabels {
  const say = (key: TakeoverDialogKey): string => translate?.(key) ?? TAKEOVER_DIALOG_EN[key];

  return {
    title: say("home.takeover.title"),
    summary: say("home.takeover.summary"),
    home: say("home.takeover.home"),
    shell: say("home.takeover.holder.shell"),
    hostPid: say("home.takeover.holder.hostPid"),
    enginePid: say("home.takeover.holder.enginePid"),
    startedAt: say("home.takeover.holder.startedAt"),
    heartbeatAt: say("home.takeover.holder.heartbeatAt"),
    stale: say("home.takeover.holder.stale"),
    shellNames: {
      desktop: say("home.takeover.shell.desktop"),
      vscode: say("home.takeover.shell.vscode"),
      unknown: say("home.takeover.shell.unknown"),
    },
    notRecorded: say("home.takeover.notRecorded"),
    impact: [
      say("home.takeover.impact.disconnect"),
      say("home.takeover.impact.unsaved"),
      say("home.takeover.impact.interrupted"),
    ],
    blocked: (code) =>
      say(
        code === "no-engine-pid"
          ? "home.takeover.blocked.noEnginePid"
          : "home.takeover.blocked.enginePidIsHost",
      ),
    buttons: {
      takeOver: say("home.takeover.button.takeOver"),
      choose: say("home.takeover.button.choose"),
      cancel: say("home.takeover.button.cancel"),
    },
    confirm: {
      title: say("home.takeover.confirm.title"),
      message: (enginePid) =>
        say("home.takeover.confirm.message").replace("{enginePid}", String(enginePid)),
      detail: say("home.takeover.confirm.detail"),
      accept: say("home.takeover.confirm.accept"),
      cancel: say("home.takeover.confirm.cancel"),
    },
    staleNotice: {
      title: say("home.takeover.stale.title"),
      detail: say("home.takeover.stale.detail"),
    },
    alreadyGone: say("home.takeover.alreadyGone"),
  };
}

/** The holder's shell in words, or the unknown label when the record names none. */
function shellName(holder: HomeLockHolder, labels: TakeoverDialogLabels): string {
  if (holder.shell === "desktop") return labels.shellNames.desktop;
  if (holder.shell === "vscode") return labels.shellNames.vscode;

  return labels.shellNames.unknown;
}

/** One instant as text; a clock that jumped far back is not a fact to invent. */
function instantText(at: number | null, labels: TakeoverDialogLabels): string {
  if (at === null || !Number.isFinite(at)) return labels.notRecorded;

  try {
    return new Date(at).toISOString();
  } catch {
    return labels.notRecorded;
  }
}

/**
 * The holder facts as display lines, in the order a reader scans them.
 *
 * @param holder the structured claim
 * @param labels resolved copy
 * @returns label/value lines
 */
export function holderLinesOf(
  holder: HomeLockHolder,
  labels: TakeoverDialogLabels,
): readonly string[] {
  const lines = [
    `${labels.shell}: ${shellName(holder, labels)}`,
    `${labels.hostPid}: ${holder.hostPid}`,
    `${labels.enginePid}: ${
      holder.enginePid === undefined ? labels.notRecorded : String(holder.enginePid)
    }`,
    `${labels.startedAt}: ${instantText(holder.startedAt, labels)}`,
    `${labels.heartbeatAt}: ${instantText(holder.heartbeatAt, labels)}`,
  ];

  return holder.stale ? [...lines, labels.stale] : lines;
}

/**
 * Whether a takeover may stop anything, and why it may not.
 *
 * The rule mirrors the core primitive on purpose: a claim that names no engine
 * process only offers the host pid, and killing a host to free a home is exactly
 * the blind stop a takeover exists to prevent.
 *
 * @param holder the structured claim
 * @returns the refusal code, or `null` when a takeover is possible
 */
export function takeoverBlockOf(holder: HomeLockHolder): TakeoverBlockCode | null {
  const enginePid = holder.enginePid;

  if (enginePid === undefined || !Number.isInteger(enginePid) || enginePid <= 0) {
    return "no-engine-pid";
  }

  if (enginePid === holder.hostPid) return "engine-pid-is-host";

  return null;
}

/**
 * The subject a takeover is asked about, or `null` when the claim names no engine.
 *
 * The engine image path and the token file are not in the claim, so they stay
 * absent: a claim is enough to name the pid, and a fabricated path would make the
 * evidence comparison answer a question nobody asked.
 *
 * @param holder the structured claim
 * @returns the subject, or `null` when there is no engine pid
 */
export function takeoverSubjectOf(holder: HomeLockHolder): TakeoverSubject | null {
  if (takeoverBlockOf(holder) !== null) return null;

  return {
    hostPid: holder.hostPid,
    enginePid: holder.enginePid ?? null,
    startedAt: holder.startedAt,
    shell: holder.shell,
  };
}

/** How a start related to the claim it found. */
export type StartRecovery = "normal-start" | "stale-lock-reclaimed";

/**
 * Classify a start from the claim read before it.
 *
 * A present, stale claim is one the start replaced; a claim that was absent or
 * live says nothing about recovery. The distinction is what lets the shell
 * report a recovery instead of drawing every start as ordinary.
 *
 * @param inspection the claim as it was read before the start
 * @returns which kind of start this was
 */
export function startRecoveryOf(inspection: HomeLockInspection): StartRecovery {
  return inspection.present && inspection.stale ? "stale-lock-reclaimed" : "normal-start";
}

/** The subset of `MessageBoxOptions` this module uses. */
export interface TakeoverMessageBoxOptions {
  readonly type: "warning";
  readonly title: string;
  readonly message: string;
  readonly detail: string;
  /** Mutable array: Electron's `MessageBoxOptions` takes `string[]`. */
  readonly buttons: string[];
  readonly defaultId: number;
  readonly cancelId: number;
  readonly noLink: boolean;
}

/** `dialog.showMessageBox`, narrowed to the answer this module reads. */
export type TakeoverMessageBox = (
  options: TakeoverMessageBoxOptions,
) => Promise<{ readonly response: number }>;

/** What the first dialog resolved to. */
export type TakeoverChoice = "cancel" | "choose-directory" | "take-over";

/** The one-time notice the takeover surface may show. */
export interface TakeoverNotice {
  readonly kind: "stale-lock-reclaimed";
  readonly title: string;
  readonly detail: string;
}

/** What one interaction with the conflict dialog did. */
export type TakeoverDialogOutcome =
  | { readonly outcome: "no-holder"; readonly home: string }
  | { readonly outcome: "cancelled"; readonly home: string }
  | { readonly outcome: "choose-directory"; readonly home: string }
  | {
      readonly outcome: "unavailable";
      readonly code: TakeoverBlockCode;
      readonly detail: string;
      readonly home: string;
    }
  | {
      readonly outcome: "taken-over";
      readonly enginePid: number | null;
      readonly staleRecovery: boolean;
      readonly detail: string;
      readonly home: string;
    }
  | {
      readonly outcome: "already-gone";
      readonly enginePid: number | null;
      readonly staleRecovery: boolean;
      readonly detail: string;
      readonly home: string;
    }
  | {
      readonly outcome: "refused";
      readonly code: TakeoverRefusalCode;
      readonly detail: string;
      readonly home: string;
    }
  | { readonly outcome: "kill-failed"; readonly detail: string; readonly home: string };

/** Everything the dialog needs beyond the claim itself. */
export interface TakeoverDialogDeps {
  /** Shows the modal dialogs; injected so the module needs no Electron. */
  readonly showMessageBox: TakeoverMessageBox;
  /** Reads the claim; defaults to the core inspection. */
  readonly inspect?: (home: string) => Promise<HomeLockInspection>;
  /** Stops the recorded engine; defaults to the evidence-gated core takeover. */
  readonly takeOver?: (subject: TakeoverSubject) => Promise<TakeoverResult>;
  /** Resolved copy; absent means every English default. */
  readonly translate?: TakeoverDialogTranslate;
  /** Structured, never user-facing. */
  readonly logger?: Logger;
  /** Called after the engine was stopped (or found gone), so the caller restarts. */
  readonly onTakenOver?: (event: TakeoverEvent) => void | Promise<void>;
  /** Shows one-time notices; absent means no notice is shown. */
  readonly notify?: (notice: TakeoverNotice) => void;
}

/** What the caller is told after a takeover reached the engine. */
export interface TakeoverEvent {
  readonly home: string;
  readonly enginePid: number | null;
  /** `${outcome}` from the core takeover: `killed` or `already-gone`. */
  readonly result: "killed" | "already-gone";
  readonly staleRecovery: boolean;
  readonly detail: string;
}

/** The handle the composition root keeps. */
export interface HomeTakeoverDialog {
  /** Show the conflict dialog for `home` and act on the answer. */
  show(home: string): Promise<TakeoverDialogOutcome>;
  /**
   * Classify a start from the claim read before it, and show the one-time notice
   * when a stale claim was reclaimed.
   */
  noteStart(inspection: HomeLockInspection): StartRecovery;
}

/** Log one failure under the takeover event; never let logging throw. */
function logFailure(deps: TakeoverDialogDeps, event: string, error: unknown): void {
  try {
    deps.logger?.warn(event, { detail: error instanceof Error ? error.message : String(error) });
  } catch {
    // A logger that throws must not turn a reported failure into a crash.
  }
}

/**
 * Build the dialog over the injected dialog and takeover ports.
 *
 * @param deps dialog, inspection, takeover, copy and notice sinks
 * @returns the handle the main process keeps for the whole session
 */
export function createTakeoverDialog(deps: TakeoverDialogDeps): HomeTakeoverDialog {
  const labels = resolveTakeoverDialogLabels(deps.translate);
  const inspect = deps.inspect ?? inspectHomeLock;
  const takeOver = deps.takeOver ?? takeOverStaleHome;

  /** Whether the stale-recovery notice was already shown this session. */
  let staleNoticeShown = false;

  /** Show the stale recovery notice once; a second recovery stays quiet. */
  function noteStaleRecovery(): void {
    if (staleNoticeShown) return;

    staleNoticeShown = true;
    deps.notify?.({ kind: "stale-lock-reclaimed", ...labels.staleNotice });
  }

  /** The first dialog: facts and the three answers. */
  async function askFirst(
    home: string,
    holder: HomeLockHolder,
    block: TakeoverBlockCode | null,
  ): Promise<TakeoverChoice> {
    const lines = [labels.summary, `${labels.home}: ${home}`, ...holderLinesOf(holder, labels)];
    const detail = [
      labels.impact.join("\n"),
      ...(block === null ? [] : [labels.blocked(block)]),
    ].join("\n\n");

    const buttons =
      block === null
        ? [labels.buttons.takeOver, labels.buttons.choose, labels.buttons.cancel]
        : [labels.buttons.choose, labels.buttons.cancel];

    const cancelId = buttons.length - 1;
    const answer = await deps.showMessageBox({
      type: "warning",
      title: labels.title,
      message: lines.join("\n"),
      detail,
      buttons,
      defaultId: cancelId,
      cancelId,
      noLink: true,
    });

    const indexOf = (label: string): number => {
      const index = buttons.indexOf(label);
      return index === -1 ? -1 : index;
    };

    if (responseIs(answer.response, indexOf(labels.buttons.takeOver))) return "take-over";
    if (responseIs(answer.response, indexOf(labels.buttons.choose))) return "choose-directory";

    return "cancel";
  }

  /** @returns whether the dialog shows exactly that button and the user chose it */
  function responseIs(response: number, index: number): boolean {
    return index !== -1 && response === index;
  }

  /** The second dialog: name the process, and require a second affirmative answer. */
  async function askSecond(enginePid: number): Promise<boolean> {
    const buttons = [labels.confirm.accept, labels.confirm.cancel];
    const answer = await deps.showMessageBox({
      type: "warning",
      title: labels.confirm.title,
      message: labels.confirm.message(enginePid),
      detail: labels.confirm.detail,
      buttons,
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });

    return answer.response === 0;
  }

  return {
    async show(home: string): Promise<TakeoverDialogOutcome> {
      let inspection: HomeLockInspection;

      try {
        inspection = await inspect(home);
      } catch (error) {
        logFailure(deps, "HOME_TAKEOVER_INSPECT_FAILED", error);

        return { outcome: "no-holder", home };
      }

      if (!inspection.present || inspection.holder === null) {
        return { outcome: "no-holder", home };
      }

      const { holder } = inspection;
      const block = takeoverBlockOf(holder);
      let choice: TakeoverChoice;

      try {
        choice = await askFirst(home, holder, block);
      } catch (error) {
        logFailure(deps, "HOME_TAKEOVER_DIALOG_FAILED", error);

        return { outcome: "cancelled", home };
      }

      if (choice === "cancel") return { outcome: "cancelled", home };
      if (choice === "choose-directory") return { outcome: "choose-directory", home };

      // A blocked claim cannot offer the takeover button, so this arm is only
      // reachable when a dialog returned the index of a button it was not shown.
      if (block !== null) {
        return {
          outcome: "unavailable",
          code: block,
          detail: labels.blocked(block),
          home,
        };
      }

      const subject = takeoverSubjectOf(holder);

      if (subject === null || subject.enginePid == null) {
        const code: TakeoverBlockCode = "no-engine-pid";

        return { outcome: "unavailable", code, detail: labels.blocked(code), home };
      }

      let confirmed: boolean;

      try {
        confirmed = await askSecond(subject.enginePid);
      } catch (error) {
        logFailure(deps, "HOME_TAKEOVER_CONFIRM_FAILED", error);

        return { outcome: "cancelled", home };
      }

      if (!confirmed) return { outcome: "cancelled", home };

      const enginePid = subject.enginePid;
      const staleRecovery = inspection.stale;
      let result: TakeoverResult;

      try {
        result = await takeOver(subject);
      } catch (error) {
        logFailure(deps, "HOME_TAKEOVER_FAILED", error);

        return {
          outcome: "kill-failed",
          detail: error instanceof Error ? error.message : String(error),
          home,
        };
      }

      if (result.outcome === "refused" || result.outcome === "kill-failed") {
        const code = result.code ?? "kill-failed";

        logFailure(deps, "HOME_TAKEOVER_REFUSED", `${code}: ${result.detail}`);

        return code === "kill-failed"
          ? { outcome: "kill-failed", detail: result.detail, home }
          : { outcome: "refused", code, detail: result.detail, home };
      }

      if (staleRecovery) noteStaleRecovery();

      const event: TakeoverEvent = {
        home,
        enginePid,
        result: result.outcome === "killed" ? "killed" : "already-gone",
        staleRecovery,
        detail: result.detail,
      };

      try {
        await deps.onTakenOver?.(event);
      } catch (error) {
        // The engine is already gone; a listener that throws has not undone that.
        logFailure(deps, "HOME_TAKEOVER_CALLBACK_FAILED", error);
      }

      return result.outcome === "killed"
        ? {
            outcome: "taken-over",
            enginePid,
            staleRecovery,
            detail: result.detail,
            home,
          }
        : {
            outcome: "already-gone",
            enginePid,
            staleRecovery,
            detail: labels.alreadyGone,
            home,
          };
    },

    noteStart(inspection: HomeLockInspection): StartRecovery {
      const recovery = startRecoveryOf(inspection);

      if (recovery === "stale-lock-reclaimed") noteStaleRecovery();

      return recovery;
    },
  };
}
