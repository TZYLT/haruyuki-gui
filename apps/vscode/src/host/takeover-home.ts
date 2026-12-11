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
 * keys with English defaults (`HOME_TAKEOVER_EN`), resolved through an injected
 * translator when the shell has one. A sentence the shared UI catalogue names
 * is addressed by that catalogue's key, so a locale that carries it translates
 * the dialogs; the sentences the catalogue does not name keep a `host.takeover.*`
 * key of this module's own, and a key that is nowhere translated reads the
 * English default. Nothing here reads the catalogue itself: the translator is
 * the shell's, and this module only knows the names.
 */

import { inspectHomeLock, type HomeLockHolder, type HomeLockInspection } from "@haruyuki/core";
import {
  takeOverStaleHome,
  type TakeoverRefusalCode,
  type TakeoverResult,
  type TakeoverSubject,
} from "@haruyuki/core/supervision";

/**
 * Message keys the takeover flow and its command read.
 *
 * A sentence both shells say is named by the shared catalogue's
 * `error.runtimeHome*` key, so a locale that carries one translates this flow
 * without the editor knowing which language it is in: the two dialogs, the
 * refused stop, the lost connection and the recovery notice all resolve there.
 * What stays under `host.takeover.*` is the copy no shared key covers -- the
 * holder facts and their labels, the shell names, the "not recorded" stand-in,
 * the confirmation's own two sentences, the stale detail and the already-gone
 * line. Keeping both kinds in one union is what lets a caller hand over a single
 * translator instead of a table per surface; the few sentences the command
 * answers with that name no event of their own stay beside the branch that
 * answers them.
 */
export type HomeTakeoverKey =
  | "error.runtimeHomeTakenOver"
  | "error.runtimeHomeTakenOverDetail"
  | "error.runtimeHomeTakeOver"
  | "error.runtimeHomeTakeOverTitle"
  | "error.runtimeHomeTakeOverImpact"
  | "error.runtimeHomeTakeOverConfirm"
  | "error.runtimeHomeTakeOverCancel"
  | "error.runtimeHomeTakeOverRefused"
  | "error.runtimeHomeTakeOverIdentity"
  | "error.runtimeHomeTakeOverNoEngine"
  | "error.runtimeHomeTakeOverEngineIsHost"
  | "error.runtimeHomeTakeOverKillFailed"
  | "error.runtimeHomeTakeOverStartFailed"
  | "error.runtimeHomeStaleRecovered"
  | "error.runtimeHomeChooseOther"
  | "error.runtimeHomeReconnect"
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
  | "host.takeover.confirm.message"
  | "host.takeover.confirm.detail"
  | "host.takeover.stale.detail"
  | "host.takeover.alreadyGone";

/**
 * English defaults for {@link HomeTakeoverKey}; a translator may override any.
 *
 * The catalogue is the override source, not this table: a key the catalogue
 * carries wins, and a key it does not carry keeps the sentence here. For the
 * shared keys the default is the sentence this module has always shown, so a
 * window whose catalogue has not landed the key reads the same words it read
 * before. The four refusals that had no sentence of their own before take the
 * catalogue's English, because there was nothing earlier to preserve.
 */
export const HOME_TAKEOVER_EN: Readonly<Record<HomeTakeoverKey, string>> = {
  "error.runtimeHomeTakenOver": "Another Haruyuki took over this directory",
  "error.runtimeHomeTakenOverDetail":
    "This window is no longer connected to the engine because another window took the directory over. Reconnect, or choose another directory.",
  "error.runtimeHomeTakeOver": "Take over",
  "error.runtimeHomeTakeOverTitle": "Stop the other engine and take over?",
  "error.runtimeHomeTakeOverImpact":
    "Taking over disconnects the other Haruyuki, can lose unsaved input in that window, and interrupts any answer or tool run in progress.",
  "error.runtimeHomeTakeOverConfirm": "Stop the engine and take over",
  "error.runtimeHomeTakeOverCancel": "Cancel",
  "error.runtimeHomeTakeOverRefused": "The engine directory could not be taken over.",
  "error.runtimeHomeTakeOverIdentity":
    "The evidence does not identify that process, so its engine was not stopped.",
  "error.runtimeHomeTakeOverNoEngine":
    "The claim records no engine process, so there is nothing this shell can safely stop. Close the other Haruyuki, or choose another directory.",
  "error.runtimeHomeTakeOverEngineIsHost":
    "The claim names its host process as the engine, so a takeover could stop another application. Choose another directory.",
  "error.runtimeHomeTakeOverKillFailed": "The engine process could not be stopped.",
  "error.runtimeHomeTakeOverStartFailed":
    "The directory was taken over, but the engine did not start again.",
  "error.runtimeHomeStaleRecovered": "Recovered a stale lock",
  "error.runtimeHomeChooseOther": "Choose another directory",
  "error.runtimeHomeReconnect": "Reconnect",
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
  "host.takeover.confirm.message": "This stops engine process {enginePid}.",
  "host.takeover.confirm.detail":
    "The other Haruyuki loses its engine connection, unsaved input there can be lost, and any answer in progress will be interrupted.",
  "host.takeover.stale.detail":
    "The previous Haruyuki stopped responding, and its leftover claim was reclaimed.",
  "host.takeover.alreadyGone":
    "The recorded engine is already gone; the directory can be used now.",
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

/** What the lost-home probe needs beyond the claim it reads itself. */
export interface TakenOverProbeInput {
  /** Whether this window's child had reached `ready` before the engine went away. */
  readonly wasServing: boolean;
  /** This shell's own process id, as the claim records the host that holds it. */
  readonly ownHostPid: number;
  /** The home this window was serving. */
  readonly home: string;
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
  /**
   * Read the claim of a home this window was serving and report the lost one.
   *
   * The status listener that learns the engine is gone cannot await a read, so
   * the caller asks this after the phase change and replaces a crash sentence
   * with the disconnected one when the claim now names another host. A claim
   * that is still ours, or that has gone, answers `null`: the ordinary failure
   * the child reported is the true one in both cases.
   */
  describeTakenOver(input: TakenOverProbeInput): Promise<TakenOverPrompt | null>;
}

/**
 * Resolve one of the flow's sentences.
 *
 * The injected translator wins when it answers, and the module's English
 * default answers otherwise -- including when the shell has no translator at
 * all. That is the whole rule, kept in one place so a surface that only shows a
 * notice resolves copy the same way the dialogs do, instead of growing a second
 * fallback that can disagree with this one.
 *
 * @param key the sentence to resolve
 * @param translate the injected translator, when the shell has one
 * @returns the sentence to show
 */
export function takeoverSentence(key: HomeTakeoverKey, translate?: HomeTakeoverTranslate): string {
  return translate?.(key) ?? HOME_TAKEOVER_EN[key];
}

/** The holder's shell in words. */
function shellNameOf(holder: HomeLockHolder, translate?: HomeTakeoverTranslate): string {
  if (holder.shell === "desktop") return takeoverSentence("host.takeover.shell.desktop", translate);
  if (holder.shell === "vscode") return takeoverSentence("host.takeover.shell.vscode", translate);

  return takeoverSentence("host.takeover.shell.unknown", translate);
}

/** One instant as text; an unreadable instant is reported as absent. */
function instantTextOf(at: number | null, translate?: HomeTakeoverTranslate): string {
  if (at === null || !Number.isFinite(at))
    return takeoverSentence("host.takeover.notRecorded", translate);

  try {
    return new Date(at).toISOString();
  } catch {
    return takeoverSentence("host.takeover.notRecorded", translate);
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
    {
      label: takeoverSentence("host.takeover.field.shell", translate),
      value: shellNameOf(holder, translate),
    },
    {
      label: takeoverSentence("host.takeover.field.hostPid", translate),
      value: String(holder.hostPid),
    },
    {
      label: takeoverSentence("host.takeover.field.enginePid", translate),
      value:
        holder.enginePid === undefined
          ? takeoverSentence("host.takeover.notRecorded", translate)
          : String(holder.enginePid),
    },
    {
      label: takeoverSentence("host.takeover.field.startedAt", translate),
      value: instantTextOf(holder.startedAt, translate),
    },
    {
      label: takeoverSentence("host.takeover.field.heartbeatAt", translate),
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
 * A claim plus the two engine-identity facts the holder view is growing.
 *
 * The takeover evidence gate compares the engine process's image path and its
 * creation instant against what the caller says it spawned. A claim that carries
 * neither can only be compared on the claim time, which precedes the spawn by an
 * unknown delay; carrying them turns a tolerant comparison into an exact one.
 *
 * These two members are read defensively -- `undefined` when the installed core
 * does not write them yet -- so this shell works against both the current holder
 * view and the one that will publish them. Nothing here invents a value.
 */
export type TakeoverHolderView = HomeLockHolder & {
  /** Absolute image path of the engine process the holder started. */
  readonly engineExePath?: string | null;
  /** `Date.now()` when that engine process was created, in epoch milliseconds. */
  readonly engineStartedAt?: number | null;
};

/**
 * The subject a takeover is asked about, widened with the engine's start instant.
 *
 * {@link TakeoverSubject} names the host's claim time as its start; when the
 * claim also records when the engine itself was created, that instant is the
 * better evidence anchor and travels beside it. The field names are the ones the
 * holder view publishes, so a core that consumes them needs no translation here.
 */
export type TakeoverSubjectFacts = TakeoverSubject & {
  readonly engineStartedAt?: number | null;
};

/**
 * Read one optional engine-identity member off a claim that may not carry it.
 *
 * @param value whatever the holder object holds under that name
 * @returns the value when it is usable, else `undefined`
 */
function enginePathOf(value: unknown): string | null | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/** @returns the instant when it is a finite positive number, else `undefined` */
function engineInstantOf(value: unknown): number | null | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/**
 * The subject a takeover is asked about, or `null` when the claim names no engine.
 *
 * The token file is not in the claim, so it stays absent: the evidence gate needs
 * facts, and a guessed one would answer a question nobody asked. The image path
 * and the engine's own start instant are carried when the claim records them.
 *
 * @param holder the structured claim, possibly with the engine-identity fields
 * @returns the subject, or `null` when there is no engine pid
 */
export function takeoverSubjectOf(holder: TakeoverHolderView): TakeoverSubjectFacts | null {
  if (takeoverBlockOf(holder) !== null) return null;

  const engineExePath = enginePathOf(holder.engineExePath);
  const engineStartedAt = engineInstantOf(holder.engineStartedAt);

  return {
    hostPid: holder.hostPid,
    enginePid: holder.enginePid ?? null,
    startedAt: holder.startedAt,
    shell: holder.shell,
    ...(engineExePath === undefined ? {} : { engineExePath }),
    ...(engineStartedAt === undefined ? {} : { engineStartedAt }),
  };
}

/**
 * The sentence for a stop that was withheld or did not complete.
 *
 * The core reports a code and an English sentence written for the log; the
 * reader gets the catalogue's sentence for the reason, so a window in another
 * language does not switch back to English at the one moment it is explaining
 * why nothing was stopped. A code this flow does not expect answers with the
 * generic refusal rather than borrowing a neighbour's wording -- a new reason
 * has to be given its own sentence, not silently reuse one.
 *
 * @param code the reason the core reported, or `null` when it named none
 * @param translate the injected translator, when the shell has one
 * @returns the sentence to show for that reason
 */
function takeoverRefusalOf(
  code: TakeoverRefusalCode | null,
  translate?: HomeTakeoverTranslate,
): string {
  switch (code) {
    case "no-engine-pid":
      return takeoverSentence("error.runtimeHomeTakeOverNoEngine", translate);
    case "engine-pid-is-host":
      return takeoverSentence("error.runtimeHomeTakeOverEngineIsHost", translate);
    case "identity-not-proven":
      return takeoverSentence("error.runtimeHomeTakeOverIdentity", translate);
    case "kill-failed":
      return takeoverSentence("error.runtimeHomeTakeOverKillFailed", translate);
    default:
      return takeoverSentence("error.runtimeHomeTakeOverRefused", translate);
  }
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
  const impact = takeoverSentence("error.runtimeHomeTakeOverImpact", translate);
  const blockedReason =
    blocked === null
      ? null
      : takeoverSentence(
          blocked === "no-engine-pid"
            ? "error.runtimeHomeTakeOverNoEngine"
            : "error.runtimeHomeTakeOverEngineIsHost",
          translate,
        );
  const fieldLines = fields.map((field) => `${field.label}: ${field.value}`).join("\n");
  const staleLine = holder.stale ? `\n${takeoverSentence("host.takeover.stale", translate)}` : "";
  const detail = [
    takeoverSentence("host.takeover.summary", translate),
    `${fieldLines}${staleLine}`,
    impact,
    ...(blockedReason === null ? [] : [blockedReason]),
  ].join("\n\n");

  return {
    title: takeoverSentence("host.takeover.title", translate),
    detail,
    fields,
    summary: takeoverSentence("host.takeover.summary", translate),
    impact,
    blocked,
    blockedReason,
    takeOverEnabled: blocked === null,
    enginePid: holder.enginePid ?? null,
    buttons: {
      takeOver: takeoverSentence("error.runtimeHomeTakeOver", translate),
      choose: takeoverSentence("error.runtimeHomeChooseOther", translate),
      // One cancel sentence for both questions: the shared catalogue names the
      // answer to a takeover once, and a locale should not have to translate
      // two spellings of the same button.
      cancel: takeoverSentence("error.runtimeHomeTakeOverCancel", translate),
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
    title: takeoverSentence("error.runtimeHomeTakeOverTitle", translate),
    detail: `${takeoverSentence("host.takeover.confirm.message", translate).replace(
      "{enginePid}",
      String(enginePid),
    )}\n\n${takeoverSentence("host.takeover.confirm.detail", translate)}`,
    enginePid,
    accept: takeoverSentence("error.runtimeHomeTakeOverConfirm", translate),
    cancel: takeoverSentence("error.runtimeHomeTakeOverCancel", translate),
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
    title: takeoverSentence("error.runtimeHomeTakenOver", translate),
    detail: takeoverSentence("error.runtimeHomeTakenOverDetail", translate),
    fields: takeoverFieldsOf(holder, translate),
    actions: {
      reconnect: takeoverSentence("error.runtimeHomeReconnect", translate),
      choose: takeoverSentence("error.runtimeHomeChooseOther", translate),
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
      title: takeoverSentence("error.runtimeHomeStaleRecovered", translate),
      detail: takeoverSentence("host.takeover.stale.detail", translate),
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
          detail: takeoverRefusalOf("no-engine-pid", translate),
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

        // The throw's message names a syscall or an errno; that belongs in the
        // log line above, and the reader gets the sentence for what it means.
        return {
          outcome: "kill-failed",
          detail: takeoverRefusalOf("kill-failed", translate),
          home,
        };
      }

      if (result.outcome === "refused" || result.outcome === "kill-failed") {
        const code = result.code ?? "kill-failed";

        // The core's `detail` is English prose written for the log -- it names
        // the pid it examined and what it compared. It stays in this log line;
        // the reader is given the sentence for the reason instead.
        logFailure(deps, "HOME_TAKEOVER_REFUSED", `${code}: ${result.detail}`);

        return code === "kill-failed"
          ? { outcome: "kill-failed", detail: takeoverRefusalOf(code, translate), home }
          : { outcome: "refused", code, detail: takeoverRefusalOf(code, translate), home };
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
            detail: takeoverSentence("host.takeover.alreadyGone", translate),
            home,
          };
    },

    noteStart(inspection: HomeLockInspection): StartRecovery {
      const recovery = startRecoveryOf(inspection);

      if (recovery === "stale-lock-reclaimed") noteStaleRecovery();

      return recovery;
    },

    async describeTakenOver(input: TakenOverProbeInput): Promise<TakenOverPrompt | null> {
      let inspection: HomeLockInspection;

      try {
        inspection = await inspect(input.home);
      } catch (error) {
        // The claim could not be read, so this window cannot prove it was taken
        // over. The child's own failure is still the fact worth showing.
        logFailure(deps, "HOME_TAKEOVER_INSPECT_FAILED", error);

        return null;
      }

      return takenOverPromptOf(
        {
          wasServing: input.wasServing,
          ownHostPid: input.ownHostPid,
          inspection,
        },
        translate,
      );
    },
  };
}
