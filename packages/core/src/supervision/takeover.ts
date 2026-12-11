/**
 * Safe takeover of an engine home whose previous host is gone.
 *
 * A stale claim names two processes: the host that wrote `holder.json` and kept
 * it fresh, and the child engine that host spawned. The host may crash while the
 * child keeps running, which is the dangerous case - the engine still writes the
 * home, but nothing is holding it any more. Killing the wrong process here would
 * terminate an unrelated program, so a pid is never enough.
 *
 * The rule is the reclaim rule this package already uses for stale markers: act
 * only when the operating system's evidence identifies the recorded engine by at
 * least two independent facts, or by one fact plus the engine token file. That
 * evaluation is `evaluateReclaim`, and the kill is `killStaleEngine`; this module
 * owns the part they do not: which pid a takeover is even allowed to consider,
 * and what a refusal is called.
 *
 * Two refusals protect the caller from itself. A claim that records no
 * `enginePid` gets `no-engine-pid`: the only pid available is the host's, and
 * killing a host to take a home is exactly the blind kill this primitive exists
 * to prevent. A claim whose `enginePid` equals its `hostPid` gets
 * `engine-pid-is-host` for the same reason. Neither case touches a process.
 *
 * Nothing here deletes a claim or a marker: this module decides and kills, and
 * the caller (or the next start-up's staleness check) removes the files.
 */

import { collectEvidence, type CollectEvidenceOptions } from "./evidence";
import { evaluateReclaim, killStaleEngine, type KillResult } from "./reclaim";
import type { EngineMarker, ProcessEvidence, ReclaimDecision } from "./types";

/** Shell families a home claim can name; a structural subset of the lock's view. */
export type TakeoverShell = "desktop" | "vscode";

/**
 * What a takeover is asked to act on.
 *
 * A `HomeLockHolder` from the engine-home lock satisfies this shape, so a caller
 * can pass the holder straight through. For a claim written by a build that
 * records the engine identity, that holder already carries `engineExePath` and
 * `engineStartedAt`; a claim from an older build carries neither, and the marker
 * then falls back to the host's claim time and an empty image path - which the
 * reclaim rule can rescue only through its token-file branch. `tokenFile` is the
 * one fact the lock cannot carry, so a caller adds it when it knows where the
 * engine token lives; `startedAt` is the host's claim time and stays as the
 * fallback for the engine's own creation time.
 */
export type TakeoverSubject = {
  /** The host that claimed the home; never a kill target. */
  readonly hostPid: number;
  /** The child engine the host started; the only possible kill target. */
  readonly enginePid?: number | null;
  /** `Date.now()` when the host claimed the home. */
  readonly startedAt: number;
  /** Shell family, when the claim names one. */
  readonly shell?: TakeoverShell | null;
  /** Expected engine image path; omit only when another fact identifies it. */
  readonly engineExePath?: string | null;
  /**
   * `Date.now()` when the host spawned the engine, from the claim's recorded
   * engine identity.
   *
   * When present it is the instant the OS creation time is compared with, which
   * is tighter than the host's claim time; an older claim that records none
   * falls back to {@link startedAt}, and the default tolerance covers the spawn
   * delay between the two.
   */
  readonly engineStartedAt?: number | null;
  /** Engine token file; a third fact used when an identity fact is unavailable. */
  readonly tokenFile?: string | null;
};

/** Stable codes for every reason a takeover does not kill anything. */
export type TakeoverRefusalCode =
  "no-engine-pid" | "engine-pid-is-host" | "identity-not-proven" | "kill-failed";

/** What a takeover did, or why it declined to do it. */
export type TakeoverResult = {
  readonly outcome: "killed" | "already-gone" | "refused" | "kill-failed";
  /** `null` only when the outcome is `killed` or `already-gone`. */
  readonly code: TakeoverRefusalCode | null;
  /** English prose for a person; nothing branches on it. */
  readonly detail: string;
  readonly enginePid: number | null;
  /** The reclaim decision the outcome was derived from, or `null` for a refusal. */
  readonly decision: ReclaimDecision | null;
  /** The evidence the decision used, or `null` when no process was examined. */
  readonly evidence: ProcessEvidence | null;
};

/** The evidence-gated decision, before anything is killed. */
export type TakeoverDecision =
  | { readonly action: "kill"; readonly marker: EngineMarker; readonly evidence: ProcessEvidence }
  | {
      readonly action: "skip";
      readonly outcome: "already-gone";
      readonly detail: string;
      readonly evidence: ProcessEvidence;
    }
  | {
      readonly action: "refuse";
      readonly code: TakeoverRefusalCode;
      readonly detail: string;
      readonly evidence: ProcessEvidence | null;
    };

/**
 * Optional dependencies; production callers pass nothing.
 *
 * `collect` and `kill` exist so the decision table can be tested without a real
 * engine process, exactly like `CollectEvidenceOptions.runCommand` does for the
 * platform commands: the wiring under test is "which pid, which facts, which
 * outcome", not the measured OS behaviour underneath it.
 */
export type TakeoverOptions = {
  /** Absolute distance allowed between the claim time and the OS creation time. */
  readonly toleranceMs?: number;
  readonly evidence?: CollectEvidenceOptions;
  readonly collect?: (
    marker: EngineMarker,
    options: CollectEvidenceOptions,
  ) => Promise<ProcessEvidence>;
  readonly kill?: (marker: EngineMarker) => Promise<KillResult>;
};

/**
 * Build the marker the evidence comparison needs.
 *
 * The synthetic fields are constants on purpose: a takeover has no bundle, run
 * token or port to correlate, and claiming otherwise would be a fabricated fact.
 * `exePath` is empty and `tokenFile` is null when the caller does not provide
 * them, which can only make the comparison stricter: an empty exe path never
 * equals a measured image, so an identity comparison that needs the image stays
 * `ambiguous`. The creation time is the engine's own spawn instant when the claim
 * recorded one, and the host's claim time otherwise - the same fallback a claim
 * from an older build needs.
 */
export function takeoverMarker(subject: TakeoverSubject, enginePid: number): EngineMarker {
  return {
    pid: enginePid,
    startedAt: new Date(markerInstantOf(subject)).toISOString(),
    exePath: subject.engineExePath ?? "",
    bundlePath: "",
    runToken: "",
    watchdog: "unknown",
    tokenFile: subject.tokenFile ?? null,
    port: null,
  };
}

/**
 * The instant the marker claims the engine was created at.
 *
 * `engineStartedAt` wins when it is a usable epoch instant; a malformed one falls
 * back to the claim time rather than producing `Invalid Date`, which would throw
 * while building the marker instead of letting the comparison fail closed.
 */
function markerInstantOf(subject: TakeoverSubject): number {
  const engineStartedAt = subject.engineStartedAt;

  return typeof engineStartedAt === "number" && Number.isFinite(engineStartedAt)
    ? engineStartedAt
    : subject.startedAt;
}

/**
 * Decide whether the recorded engine may be killed, and collect the evidence.
 *
 * The order matters: the pid-shape refusals are answered before any command
 * runs, so a claim that names no engine costs no process-table read at all.
 */
export async function decideHomeTakeover(
  subject: TakeoverSubject,
  options: TakeoverOptions = {},
): Promise<TakeoverDecision> {
  const enginePid = subject.enginePid ?? null;

  if (enginePid === null || !Number.isInteger(enginePid) || enginePid <= 0) {
    return {
      action: "refuse",
      code: "no-engine-pid",
      detail:
        `the claim records no engine pid; refusing to kill the host process ` +
        `(pid ${subject.hostPid})`,
      evidence: null,
    };
  }

  if (enginePid === subject.hostPid) {
    return {
      action: "refuse",
      code: "engine-pid-is-host",
      detail: `the recorded engine pid ${enginePid} is the host pid; refusing to kill the host`,
      evidence: null,
    };
  }

  const marker = takeoverMarker(subject, enginePid);
  const toleranceMs = options.toleranceMs ?? options.evidence?.toleranceMs;
  const collect = options.collect ?? collectEvidence;
  const evidence = await collect(marker, withTolerance(options.evidence, toleranceMs));
  const evaluation = evaluateReclaim(marker, evidence, toleranceMs);

  if (evaluation.decision === "confident") {
    return { action: "kill", marker, evidence };
  }

  if (evaluation.decision === "gone") {
    return {
      action: "skip",
      outcome: "already-gone",
      detail: evaluation.reason,
      evidence,
    };
  }

  return {
    action: "refuse",
    code: "identity-not-proven",
    detail: `refusing to kill pid ${enginePid}: ${evaluation.reason}`,
    evidence,
  };
}

/**
 * Kill the recorded engine, but only when its identity is proven.
 *
 * Never throws and never kills the host: every refusal is returned as a value so
 * a caller can log it, show a conflict page or keep the record for a human.
 */
export async function takeOverStaleHome(
  subject: TakeoverSubject,
  options: TakeoverOptions = {},
): Promise<TakeoverResult> {
  const enginePid = subject.enginePid ?? null;
  const decision = await decideHomeTakeover(subject, options);

  if (decision.action === "refuse") {
    return {
      outcome: "refused",
      code: decision.code,
      detail: decision.detail,
      enginePid,
      decision: null,
      evidence: decision.evidence,
    };
  }

  if (decision.action === "skip") {
    return {
      outcome: "already-gone",
      code: null,
      detail: decision.detail,
      enginePid,
      decision: "gone",
      evidence: decision.evidence,
    };
  }

  const kill = options.kill ?? killStaleEngine;
  const killed = await kill(decision.marker);

  if (!killed.ok) {
    return {
      outcome: "kill-failed",
      code: "kill-failed",
      detail: killed.reason,
      enginePid,
      decision: "confident",
      evidence: decision.evidence,
    };
  }

  return {
    outcome: "killed",
    code: null,
    detail: `killed engine pid ${enginePid} after its identity was proven`,
    enginePid,
    decision: "confident",
    evidence: decision.evidence,
  };
}

/** Carry the caller's tolerance into the evidence object exactly once. */
function withTolerance(
  evidence: CollectEvidenceOptions | undefined,
  toleranceMs: number | undefined,
): CollectEvidenceOptions {
  if (toleranceMs === undefined) {
    return evidence ?? {};
  }

  return { ...evidence, toleranceMs };
}
