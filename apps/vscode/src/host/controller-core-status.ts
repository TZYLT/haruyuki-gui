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

import type { CoreStatusSnapshot } from "../core/ipc.js";
import type { LogListener, StatusListener } from "./core-host.js";
import { homeRefusalOf } from "./engine-failure.js";
import { isHomeClaimed } from "./home-claim.js";
import { clearSupportOf, decideLocalClear } from "./local-backend-clear.js";
import type { ShellLog } from "./log.js";
import type { ReportedFailure, StatusMessage } from "./panel-messages.js";
import type { StatusBar } from "./status.js";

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
  /** One status snapshot from the child, to both sinks. */
  const onStatus: StatusListener = (snapshot) => {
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

    const failure: ReportedFailure | undefined =
      snapshot.failure === undefined
        ? undefined
        : {
            ...snapshot.failure,
            ...homeRefusalOf(snapshot.failure, refusalHome, isHomeClaimed(refusalHome)),
          };

    deps.postStatus({
      kind: "status",
      phase: deps.status.state,
      clear: clearSupportOf(decideLocalClear(deps.lastSnapshot())),
      ...(failure === undefined ? {} : { failure }),
    });
  };

  /** One log line from the child, tagged so a pasted log names its source. */
  const onLog: LogListener = (entry) => {
    deps.log.write(`[core] ${entry.line}`);
  };

  return { onStatus, onLog };
}
