/**
 * The child's own reports, turned into what the panels and the status bar show.
 *
 * A core child emits one status snapshot when it starts, fails, stops or becomes
 * ready, and one log line per message it writes. The composition root owns the
 * result of that: the last snapshot it must replay to a reopened panel, the
 * status bar word, the clear-support proof and the failure the error surface
 * renders. This module owns the mapping from the child's snapshot to those
 * facts, so the assembly only has to supply the sinks.
 *
 * It forwards; it does not decide. The status bar's phase-to-word mapping, the
 * clear verdict and the home-refusal evidence are all existing pure functions,
 * and every mutation it makes is one the assembly asked for through a port.
 */

import { inspectHomeLock } from "@haruyuki/core";

import type { CoreStatusSnapshot } from "../core/ipc.js";
import type { LogListener, StatusListener } from "./core-host.js";
import { homeRefusalOf, type HomeHolderFacts } from "./engine-failure.js";
import { isHomeClaimed } from "./home-claim.js";
import { clearSupportOf, decideLocalClear } from "./local-backend-clear.js";
import type { ShellLog } from "./log.js";
import type { ReportedFailure, StatusMessage } from "./panel-messages.js";
import type { StatusBar } from "./status.js";
import type { TakenOverPrompt } from "./takeover-home.js";

/** What the mapping needs from the assembly. */
export interface CoreReportDeps {
  /** The diagnostic sink every phase change is reported to. */
  readonly log: ShellLog;
  /** The status bar, which owns the phase-to-word mapping. */
  readonly status: Pick<StatusBar, "apply" | "state">;
  /** The home the held-home evidence is read from. */
  readonly servedHome: () => string;
  /** Remember the raw snapshot; the `/clear` proof and the panel replay read it. */
  readonly rememberSnapshot: (snapshot: CoreStatusSnapshot) => void;
  /** The last raw snapshot, as the clear-support decision reads it. */
  readonly lastSnapshot: () => CoreStatusSnapshot | undefined;
  /** The child that reported is no longer running. */
  readonly markStopped: () => void;
  /** The chat handles were bound to the child that just ended. */
  readonly resetChats: () => void;
  /** Every command waiting on that child is now unanswerable. */
  readonly abandonPendingCommands: () => void;
  /** An open settings document must re-read the connection. */
  readonly notifySettings: () => void;
  /** Tell every open page's document. */
  readonly postStatus: (message: StatusMessage) => void;
  /** Whether a child of this window had reached `ready` before this report. */
  readonly serving: () => boolean;
  /**
   * Ask the takeover flow whether another shell now holds this window's home.
   *
   * The claim is a file read, so the answer cannot be part of a synchronous
   * listener; the status is posted once it arrives. Absent when this build has
   * no takeover flow, and then the child's own failure is the whole truth.
   *
   * @param wasServing whether this window's child had reached `ready` first
   */
  readonly takenOver?: (wasServing: boolean) => Promise<TakenOverPrompt | null>;
  /** Tell the reader the home was taken over; absent means the log alone. */
  readonly notifyTakenOver?: (prompt: TakenOverPrompt) => void;
  /**
   * Read the claim of a home, for the holder facts a refusal page draws.
   *
   * Defaults to the core's own passive reader. Injected so a test can describe a
   * claim without writing one, and so this module never re-derives liveness or
   * staleness: those are the lock's verdicts, and a copy here could disagree
   * with the process a takeover would stop.
   */
  readonly inspectClaim?: (home: string) => Promise<{ readonly holder: HomeHolderFacts | null }>;
}

/** The two listeners the assembly installs on the child. */
export interface CoreReportListeners {
  readonly onStatus: StatusListener;
  readonly onLog: LogListener;
}

/**
 * Build the two listeners over the assembly's ports.
 *
 * @param deps what the mapping may read and what it may do to the assembly
 * @returns one listener per report kind, each ready to install
 */
export function createCoreReportListeners(deps: CoreReportDeps): CoreReportListeners {
  /**
   * Read who holds a home, or `null` when the claim says nothing about it.
   *
   * A claim that cannot be read is not a reason to post a different failure: the
   * child did refuse, the directory is taken, and the holder's details are the
   * extra facts rather than the verdict. The read is logged and the page falls
   * back to the one fact the heading needs.
   *
   * @param home the home the child refused
   * @returns the holder, or `null`
   */
  const holderOf = async (home: string): Promise<HomeHolderFacts | null> => {
    const read = deps.inspectClaim ?? inspectHomeLock;

    try {
      const inspection = await read(home);

      return inspection.holder;
    } catch (error) {
      deps.log.failure("CORE_STATUS_HOME_LOCK_READ_FAILED", error);

      return null;
    }
  };

  /** One status snapshot from the child, to both sinks. */
  const onStatus: StatusListener = (snapshot) => {
    // Read before `markStopped` below: what a lost home means depends on whether
    // this window's child had reached `ready`, and that fact is cleared by the
    // report being handled.
    const ending = snapshot.phase === "failed" || snapshot.phase === "stopped";
    const wasServing = ending ? deps.serving() : false;

    deps.rememberSnapshot(snapshot);

    if (snapshot.phase === "failed") {
      deps.markStopped();
      deps.resetChats();
    }

    // A stopped child is gone too. It is not a failure the user must see, but
    // the next start still owes a clean state and no stop call.
    if (snapshot.phase === "stopped") deps.markStopped();

    // Every command waiting on the child that just ended is now unanswerable, and
    // the panels must stop showing it as running. A settled result is left alone:
    // it is a fact about a process that already answered, not a request.
    if (snapshot.phase === "failed" || snapshot.phase === "stopped") {
      deps.abandonPendingCommands();
    }

    // A ready edge changes the generation; a failure or stop changes what the
    // next start will answer. Either way an open settings document must not keep
    // drawing the previous connection until its reader clicks something.
    deps.notifySettings();

    // The status bar owns the phase-to-word mapping, so nothing here repeats it.
    deps.status.apply(snapshot);

    // A phase change is the only warning this host gets that the child is gone.
    deps.log.event("CORE_STATUS", {
      phase: snapshot.phase,
      ...(snapshot.failure === undefined ? {} : { kind: snapshot.failure.kind }),
    });

    // The child's own failure is forwarded whole. It is the crash and
    // start-failed case, and the panel has to be able to render it: the phase
    // alone would leave the error surface with a heading and no facts.
    //
    // The one thing added here is the held-home name. A refused home arrives as
    // a plain start failure because the frozen engine taxonomy has no code for
    // it; the panel can only name the cause if this process says which failure
    // it was, and the evidence is on disk rather than in the sentence.
    const refusalHome = deps.servedHome();
    const claimed = isHomeClaimed(refusalHome);

    /** Post the phase with the failure the reader is meant to see. */
    const postFailure = (reported: ReportedFailure | undefined): void => {
      deps.postStatus({
        kind: "status",
        phase: deps.status.state,
        clear: clearSupportOf(decideLocalClear(deps.lastSnapshot())),
        ...(reported === undefined ? {} : { failure: reported }),
      });
    };

    /** Post the ending, or the child's own failure, once the facts are known. */
    const finish = (failure: ReportedFailure | undefined): void => {
      // A window whose engine died because another shell took its home is not
      // crashing: it is disconnected. Proving that needs one read of the claim,
      // and the child's own failure is already remembered above, so the post
      // waits for that read rather than drawing a crash sentence and correcting
      // it.
      if (!ending || deps.takenOver === undefined) {
        postFailure(failure);

        return;
      }

      void deps
        .takenOver(wasServing)
        .then((prompt) => {
          if (prompt === null) {
            postFailure(failure);

            return;
          }

          deps.log.event("CORE_STATUS_TAKEN_OVER", {
            home: refusalHome,
            stale: prompt.stale,
          });
          deps.notifyTakenOver?.(prompt);

          // `engine-lost` is the disconnected situation the panel already
          // renders, and its answers are the two this state needs: reconnect,
          // or choose another directory. The takeover sentence replaces the
          // child's diagnostic because the cause is known now.
          postFailure({ kind: "engine-lost", detail: prompt.detail });
        })
        .catch((error: unknown) => {
          // The probe failed, not the report: the child's failure stands.
          deps.log.failure("CORE_STATUS_TAKEN_OVER_FAILED", error);
          postFailure(failure);
        });
    };

    const failure = snapshot.failure;
    const held = failure !== undefined && failure.kind === "start-failed" && claimed;

    // A held home is the one failure whose explanation is another process, and
    // who that process is lives in a file: the page shows the holder's shell, its
    // pids and its last beat, and a takeover acts on the engine pid it records.
    // Those are the lock's own facts, read through its passive reader rather than
    // inferred here -- parsing the child's sentence or re-implementing staleness
    // would let the page describe a claim the takeover flow would refuse. Every
    // other report is posted without that read.
    if (failure === undefined || !held) {
      finish(
        failure === undefined
          ? undefined
          : { ...failure, ...homeRefusalOf(failure, refusalHome, claimed) },
      );

      return;
    }

    void holderOf(refusalHome).then((holder) =>
      finish({ ...failure, ...homeRefusalOf(failure, refusalHome, claimed, holder) }),
    );
  };

  /** One log line from the child, tagged so a pasted log names its source. */
  const onLog: LogListener = (entry) => {
    deps.log.write(`[core] ${entry.line}`);
  };

  return { onStatus, onLog };
}
