/**
 * Taking over an engine home another window holds, and the other end of it.
 *
 * A home is claimed by the shell that started the engine in it. When this shell
 * starts against the same home the engine refuses, and the refusal cannot be
 * retried: the claim belongs to somebody else until that other process is gone.
 * This module owns the two surfaces that conversation needs and nothing else:
 *
 *   The conflict question. It turns the structured claim (`HomeLockInspection`)
 *   into the facts a reader needs -- which shell holds the directory, both
 *   process ids, when it started, when it last beat -- plus what a takeover would
 *   do to the other window. A takeover is asked for twice: the first dialog
 *   states the facts and the three answers (cancel, another directory, take
 *   over), the second names the process about to be stopped. Only the second
 *   affirmative answer reaches the stop.
 *
 *   The refused stop. A claim that records no engine process, or whose engine
 *   pid is the host pid, offers nothing this shell may stop; the takeover is
 *   withheld and the reason is printed instead of being attempted. Killing the
 *   other shell's host to free a directory is the accident this module exists to
 *   prevent, and the decision is made here before any process is examined.
 *
 *   The other side. A window whose engine dies because another shell took the
 *   home is not crashing: it is disconnected. `takenOverPromptOf` reports that
 *   state -- with the new holder's facts and the two answers, reconnect or
 *   another directory -- so the shell can draw a lost connection instead of a
 *   crash, and so a window that still owns its claim reports nothing.
 *
 *   The recovery notice. A start that replaced a stale claim is a different event
 *   from a normal start, but the start path cannot see the claim it replaced. The
 *   caller reads the claim before the start and reports it through
 *   `noteStart`, which shows the recovery notice once per session and answers
 *   which kind of start it was.
 *
 * The dialogs and the stop are ports: the editor's modal API and the core
 * takeover primitive are injected, so the module is a table of decisions in a
 * test and needs neither an editor nor a real process. The copy is a set of
 * domain keys with English defaults (`HOME_TAKEOVER_EN`), resolved through an
 * injected translator when the shell has one.
 */

import { inspectHomeLock, type HomeLockHolder, type HomeLockInspection } from "@haruyuki/core";
import {
  takeOverStaleHome,
  type TakeoverRefusalCode,
  type TakeoverResult,
  type TakeoverSubject,
} from "@haruyuki/core/supervision";

/** Message keys this module reads; the English defaults live in this module. */
export type HomeTakeoverKey =
  | "host.takeover.title"
  | "host.takeover.summary"
  | "host.takeover.field.shell"
  | "host.takeover.field.hostPid"
  | "host.takeover.field.enginePid"
  | "host.takeover.field.startedAt"
  | "host.takeover.field.heartbeatAt"
  | "host.takeover.shell.desktop"
  | "host.takeover.shell.vscode"
  | "host.takeover.shell.unknown"
  | "host.takeover.notRecorded"
  | "host.takeover.stale"
  | "host.takeover.impact"
  | "host.takeover.blocked.noEnginePid"
  | "host.takeover.blocked.enginePidIsHost"
  | "host.takeover.button.takeOver"
  | "host.takeover.button.choose"
  | "host.takeover.button.cancel"
  | "host.takeover.confirm.title"
  | "host.takeover.confirm.message"
  | "host.takeover.confirm.detail"
  | "host.takeover.confirm.accept"
  | "host.takeover.confirm.cancel"
  | "host.takeover.stale.title"
  | "host.takeover.stale.detail"
  | "host.takeover.alreadyGone"
  | "host.takeover.takenOver.title"
  | "host.takeover.takenOver.detail"
  | "host.takeover.takenOver.reconnect";

/** English defaults for {@link HomeTakeoverKey}; a translator may override any. */
export const HOME_TAKEOVER_EN: Readonly<Record<HomeTakeoverKey, string>> = {
  "host.takeover.title": "This engine directory is in use",
  "host.takeover.summary": "Another Haruyuki window is using this directory.",
  "host.takeover.field.shell": "Shell",
  "host.takeover.field.hostPid": "Host process",
  "host.takeover.field.enginePid": "Engine process",
  "host.takeover.field.startedAt": "Started",
  "host.takeover.field.heartbeatAt": "Last heartbeat",
  "host.takeover.shell.desktop": "Haruyuki for desktop",
  "host.takeover.shell.vscode": "Haruyuki for VS Code",
  "host.takeover.shell.unknown": "Unknown shell",
  "host.takeover.notRecorded": "Not recorded",
  "host.takeover.stale": "The holder stopped responding; its claim can be reclaimed.",
  "host.takeover.impact":
    "Taking over disconnects the other Haruyuki, can lose unsaved input in that window, and interrupts any answer or tool run in progress.",
  "host.takeover.blocked.noEnginePid":
    "The claim records no engine process, so there is nothing this shell can safely stop. Close the other Haruyuki, or choose another directory.",
  "host.takeover.blocked.enginePidIsHost":
    "The claim names its host process as the engine, so a takeover could stop another application. Choose another directory.",
  "host.takeover.button.takeOver": "Take over",
  "host.takeover.button.choose": "Choose another directory",
  "host.takeover.button.cancel": "Cancel",
  "host.takeover.confirm.title": "Stop the other engine and take over?",
  "host.takeover.confirm.message": "This stops engine process {enginePid}.",
  "host.takeover.confirm.detail":
    "The other Haruyuki loses its engine connection, unsaved input there can be lost, and any answer in progress will be interrupted.",
  "host.takeover.confirm.accept": "Stop the engine and take over",
  "host.takeover.confirm.cancel": "Cancel",
  "host.takeover.stale.title": "Recovered a stale lock",
  "host.takeover.stale.detail":
    "The previous Haruyuki stopped responding, and its leftover claim was reclaimed.",
  "host.takeover.alreadyGone":
    "The recorded engine is already gone; the directory can be used now.",
  "host.takeover.takenOver.title": "Another Haruyuki took over this directory",
  "host.takeover.takenOver.detail":
    "This window is no longer connected to the engine because another window took the directory over. Reconnect, or choose another directory.",
  "host.takeover.takenOver.reconnect": "Reconnect",
};

/** Resolve one key, preferring the injected translator and falling back to English. */
export type HomeTakeoverTranslate = (key: HomeTakeoverKey) => string | undefined;

/** Why a claim cannot be taken over at all. */
export type TakeoverBlock = "no-engine-pid" | "engine-pid-is-host";

/** One holder fact as the question shows it. */
export interface TakeoverField {
  readonly label: string;
  readonly value: string;
}

/** The first question: the facts, the consequence and the three answers. */
export interface HomeTakeoverPrompt {
  /** The modal message: one sentence naming the situation. */
  readonly title: string;
  /** Secondary text: the holder facts, the impact, and the refusal when blocked. */
  readonly detail: string;
  readonly fields: readonly TakeoverField[];
  readonly summary: string;
  readonly impact: string;
  /** `null` when the claim names a process a takeover may stop. */
  readonly blocked: TakeoverBlock | null;
  /** The sentence explaining {@link blocked}; absent when nothing blocks. */
  readonly blockedReason: string | null;
  readonly takeOverEnabled: boolean;
  readonly enginePid: number | null;
  readonly buttons: { readonly takeOver: string; readonly choose: string; readonly cancel: string };
}

/** The second question: the process about to be stopped. */
export interface HomeTakeoverConfirmation {
  readonly title: string;
  readonly detail: string;
  readonly enginePid: number;
  readonly accept: string;
  readonly cancel: string;
}

/** What the first question resolved to. */
export type HomeTakeoverChoice = "cancel" | "choose-directory" | "take-over";

/** The notice shown when a start replaced a stale claim. */
export interface StaleRecoveryNotice {
  readonly kind: "stale-lock-reclaimed";
  readonly title: string;
  readonly detail: string;
}

/** How a start related to the claim it found. */
export type StartRecovery = "normal-start" | "stale-lock-reclaimed";

/** What the caller is told after a takeover reached the engine. */
export interface HomeTakeoverEvent {
  readonly home: string;
  readonly enginePid: number | null;
  readonly result: "killed" | "already-gone";
  readonly staleRecovery: boolean;
  readonly detail: string;
}

/** What one interaction with the conflict question did. */
export type HomeTakeoverOutcome =
  | { readonly outcome: "no-holder"; readonly home: string }
  | { readonly outcome: "cancelled"; readonly home: string }
  | { readonly outcome: "choose-directory"; readonly home: string }
  | {
      readonly outcome: "unavailable";
      readonly code: TakeoverBlock;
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

/** The other end: this window lost the home to another shell. */
export interface TakenOverPrompt {
  readonly title: string;
  readonly detail: string;
  readonly fields: readonly TakeoverField[];
  readonly actions: { readonly reconnect: string; readonly choose: string };
  readonly stale: boolean;
}

/** Everything the flow needs beyond the claim itself. */
export interface HomeTakeoverFlowDeps {
  /** Reads the claim; defaults to the core inspection. */
  readonly inspect?: (home: string) => Promise<HomeLockInspection>;
  /** Asks the first question. */
  readonly ask: (prompt: HomeTakeoverPrompt) => Promise<HomeTakeoverChoice>;
  /** Asks the second question; only `true` reaches the stop. */
  readonly confirm: (confirmation: HomeTakeoverConfirmation) => Promise<boolean>;
  /** Stops the recorded engine; defaults to the evidence-gated core takeover. */
  readonly takeOver?: (subject: TakeoverSubject) => Promise<TakeoverResult>;
  /** Called after the engine was stopped (or found gone), so the caller starts. */
  readonly afterTakeOver?: (event: HomeTakeoverEvent) => void | Promise<void>;
  /** Resolved copy; absent means every English default. */
  readonly translate?: HomeTakeoverTranslate;
  /** Structured, never user-facing. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
  /** Shows one-time notices; absent means no notice is shown. */
  readonly notify?: (notice: StaleRecoveryNotice) => void;
}

/** The handle the composition root keeps. */
export interface HomeTakeoverFlow {
  /** Ask, confirm, and only then stop. */
  request(home: string): Promise<HomeTakeoverOutcome>;
  /**
   * Classify a start from the claim read before it, showing the recovery notice
   * once per session when a stale claim was replaced.
   */
  noteStart(inspection: HomeLockInspection): StartRecovery;
}

/** The resolved copy for one flow. */
function say(key: HomeTakeoverKey, translate?: HomeTakeoverTranslate): string {
  return translate?.(key) ?? HOME_TAKEOVER_EN[key];
}

/** The holder's shell in words. */
function shellNameOf(holder: HomeLockHolder, translate?: HomeTakeoverTranslate): string {
  if (holder.shell === "desktop") return say("host.takeover.shell.desktop", translate);
  if (holder.shell === "vscode") return say("host.takeover.shell.vscode", translate);

  return say("host.takeover.shell.unknown", translate);
}

/** One instant as text; an unreadable instant is reported as absent. */
function instantTextOf(at: number | null, translate?: HomeTakeoverTranslate): string {
  if (at === null || !Number.isFinite(at)) return say("host.takeover.notRecorded", translate);

  try {
    return new Date(at).toISOString();
  } catch {
    return say("host.takeover.notRecorded", translate);
  }
}

/**
 * The holder facts as display fields, in the order a reader scans them.
 *
 * @param holder the structured claim
 * @param translate the injected translator, when the shell has one
 * @returns the label/value pairs the question renders
 */
export function takeoverFieldsOf(
  holder: HomeLockHolder,
  translate?: HomeTakeoverTranslate,
): readonly TakeoverField[] {
  return [
    { label: say("host.takeover.field.shell", translate), value: shellNameOf(holder, translate) },
    { label: say("host.takeover.field.hostPid", translate), value: String(holder.hostPid) },
    {
      label: say("host.takeover.field.enginePid", translate),
      value:
        holder.enginePid === undefined
          ? say("host.takeover.notRecorded", translate)
          : String(holder.enginePid),
    },
    {
      label: say("host.takeover.field.startedAt", translate),
      value: instantTextOf(holder.startedAt, translate),
    },
    {
      label: say("host.takeover.field.heartbeatAt", translate),
      value: instantTextOf(holder.heartbeatAt, translate),
    },
  ];
}

/**
 * Whether a takeover may stop anything, and why it may not.
 *
 * The rule mirrors the core primitive: a claim that names no engine process only
 * offers its host pid, and that pid is never a stop target.
 *
 * @param holder the structured claim
 * @returns the refusal code, or `null` when a takeover is possible
 */
export function takeoverBlockOf(holder: HomeLockHolder): TakeoverBlock | null {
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
 * The engine image path and token file are not in the claim, so they stay absent:
 * the evidence gate needs facts, and a guessed one would answer a question nobody
 * asked.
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

/**
 * Build the first question from a claim, or answer `null` when nobody holds it.
 *
 * @param inspection the claim read before the start
 * @param translate the injected translator, when the shell has one
 * @returns the question, or `null` when there is no holder
 */
export function takeoverPromptOf(
  inspection: HomeLockInspection,
  translate?: HomeTakeoverTranslate,
): HomeTakeoverPrompt | null {
  if (!inspection.present || inspection.holder === null) return null;

  const holder = inspection.holder;
  const blocked = takeoverBlockOf(holder);
  const fields = takeoverFieldsOf(holder, translate);
  const impact = say("host.takeover.impact", translate);
  const blockedReason =
    blocked === null
      ? null
      : say(
          blocked === "no-engine-pid"
            ? "host.takeover.blocked.noEnginePid"
            : "host.takeover.blocked.enginePidIsHost",
          translate,
        );
  const fieldLines = fields.map((field) => `${field.label}: ${field.value}`).join("\n");
  const staleLine = holder.stale ? `\n${say("host.takeover.stale", translate)}` : "";
  const detail = [
    say("host.takeover.summary", translate),
    `${fieldLines}${staleLine}`,
    impact,
    ...(blockedReason === null ? [] : [blockedReason]),
  ].join("\n\n");

  return {
    title: say("host.takeover.title", translate),
    detail,
    fields,
    summary: say("host.takeover.summary", translate),
    impact,
    blocked,
    blockedReason,
    takeOverEnabled: blocked === null,
    enginePid: holder.enginePid ?? null,
    buttons: {
      takeOver: say("host.takeover.button.takeOver", translate),
      choose: say("host.takeover.button.choose", translate),
      cancel: say("host.takeover.button.cancel", translate),
    },
  };
}

/**
 * Build the second question, the one that names the process about to be stopped.
 *
 * @param enginePid the process the confirmed takeover would stop
 * @param translate the injected translator, when the shell has one
 * @returns the confirmation the shell shows
 */
export function takeoverConfirmationOf(
  enginePid: number,
  translate?: HomeTakeoverTranslate,
): HomeTakeoverConfirmation {
  return {
    title: say("host.takeover.confirm.title", translate),
    detail: `${say("host.takeover.confirm.message", translate).replace(
      "{enginePid}",
      String(enginePid),
    )}\n\n${say("host.takeover.confirm.detail", translate)}`,
    enginePid,
    accept: say("host.takeover.confirm.accept", translate),
    cancel: say("host.takeover.confirm.cancel", translate),
  };
}

/**
 * The disconnected state after another shell took this window's home.
 *
 * A window is taken over when its engine is gone and the claim is now held by a
 * different host. A window that was not serving a home, or that still owns the
 * claim, has no such state: its engine stopping is an ordinary stop and the
 * crash page is the wrong place to announce a takeover that did not happen.
 *
 * @param input what the window was doing and what the lock now says
 * @param translate the injected translator, when the shell has one
 * @returns the disconnected prompt, or `null` when this is not a takeover
 */
export function takenOverPromptOf(
  input: {
    readonly wasServing: boolean;
    readonly ownHostPid: number;
    readonly inspection: HomeLockInspection;
  },
  translate?: HomeTakeoverTranslate,
): TakenOverPrompt | null {
  if (!input.wasServing) return null;
  if (!input.inspection.present || input.inspection.holder === null) return null;

  const holder = input.inspection.holder;

  // The claim is ours: the engine was restarted, not taken. Drawing a takeover
  // here would name a second window that does not exist.
  if (holder.hostPid === input.ownHostPid) return null;

  return {
    title: say("host.takeover.takenOver.title", translate),
    detail: say("host.takeover.takenOver.detail", translate),
    fields: takeoverFieldsOf(holder, translate),
    actions: {
      reconnect: say("host.takeover.takenOver.reconnect", translate),
      choose: say("host.takeover.button.choose", translate),
    },
    stale: holder.stale,
  };
}

/**
 * Classify a start from the claim read before it.
 *
 * @param inspection the claim as it was read before the start
 * @returns which kind of start this was
 */
export function startRecoveryOf(inspection: HomeLockInspection): StartRecovery {
  return inspection.present && inspection.stale ? "stale-lock-reclaimed" : "normal-start";
}

/** Log one failure under the takeover event; never let logging throw. */
function logFailure(deps: HomeTakeoverFlowDeps, code: string, error: unknown): void {
  try {
    deps.log?.(code, { detail: error instanceof Error ? error.message : String(error) });
  } catch {
    // A log sink that throws must not turn a reported failure into a crash.
  }
}

/**
 * Build the flow over the injected question, confirmation and stop ports.
 *
 * @param deps dialogs, inspection, stop, copy and notice sinks
 * @returns the handle the composition root keeps for the session
 */
export function createHomeTakeoverFlow(deps: HomeTakeoverFlowDeps): HomeTakeoverFlow {
  const translate = deps.translate;
  const inspect = deps.inspect ?? inspectHomeLock;
  const takeOver = deps.takeOver ?? takeOverStaleHome;

  /** Whether the stale-recovery notice was already shown this session. */
  let staleNoticeShown = false;

  /** Show the stale recovery notice once; a second recovery stays quiet. */
  function noteStaleRecovery(): void {
    if (staleNoticeShown) return;

    staleNoticeShown = true;
    deps.notify?.({
      kind: "stale-lock-reclaimed",
      title: say("host.takeover.stale.title", translate),
      detail: say("host.takeover.stale.detail", translate),
    });
  }

  return {
    async request(home: string): Promise<HomeTakeoverOutcome> {
      let inspection: HomeLockInspection;

      try {
        inspection = await inspect(home);
      } catch (error) {
        logFailure(deps, "HOME_TAKEOVER_INSPECT_FAILED", error);

        return { outcome: "no-holder", home };
      }

      const prompt = takeoverPromptOf(inspection, translate);

      if (prompt === null) return { outcome: "no-holder", home };

      let choice: HomeTakeoverChoice;

      try {
        choice = await deps.ask(prompt);
      } catch (error) {
        logFailure(deps, "HOME_TAKEOVER_ASK_FAILED", error);

        return { outcome: "cancelled", home };
      }

      if (choice === "cancel") return { outcome: "cancelled", home };
      if (choice === "choose-directory") return { outcome: "choose-directory", home };

      // A blocked claim never offers the takeover answer; a dialog that returns it
      // anyway is answered with the reason instead of a stop.
      if (prompt.blocked !== null) {
        return {
          outcome: "unavailable",
          code: prompt.blocked,
          detail: prompt.blockedReason ?? "",
          home,
        };
      }

      const holder = inspection.holder;

      if (holder === null) return { outcome: "no-holder", home };

      const subject = takeoverSubjectOf(holder);

      if (subject === null || subject.enginePid == null) {
        return {
          outcome: "unavailable",
          code: "no-engine-pid",
          detail: say("host.takeover.blocked.noEnginePid", translate),
          home,
        };
      }

      const confirmation = takeoverConfirmationOf(subject.enginePid, translate);
      let confirmed: boolean;

      try {
        confirmed = await deps.confirm(confirmation);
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

      const event: HomeTakeoverEvent = {
        home,
        enginePid,
        result: result.outcome === "killed" ? "killed" : "already-gone",
        staleRecovery,
        detail: result.detail,
      };

      try {
        await deps.afterTakeOver?.(event);
      } catch (error) {
        // The engine is already gone; a listener that throws has not undone that.
        logFailure(deps, "HOME_TAKEOVER_CALLBACK_FAILED", error);
      }

      return result.outcome === "killed"
        ? { outcome: "taken-over", enginePid, staleRecovery, detail: result.detail, home }
        : {
            outcome: "already-gone",
            enginePid,
            staleRecovery,
            detail: say("host.takeover.alreadyGone", translate),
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
