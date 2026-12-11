/**
 * The engine-crash callback, as a value rather than a `main.ts` function.
 *
 * The callback is a sequence (remember the record, log it, read whether another
 * process took the directory, then show the crash page or the conflict) and its
 * dependencies are the window and logger that `main.ts` already owns. Keeping the
 * sequence here leaves the entry point to wire the dependencies.
 *
 * ## Why the claim is read before the page is loaded
 *
 * An engine that reached `ready` and then ended may have been stopped by another
 * Haruyuki taking the home over. That is not a crash, and loading the crash route
 * would hide the conflict surface the user needs -- the one that offers a
 * reconnect or another directory. The check is a read of the claim this window
 * serves, made before any navigation, so the page a user sees is the right story
 * on the first paint rather than after a redirect.
 *
 * ## Why an unreadable claim is a crash
 *
 * A claim that could not be read, or a crash before any runtime published one, is
 * not evidence of a takeover. The crash page is always the safe answer: it claims
 * nothing about another process, and the restart path can still recover.
 */

import type { BrowserWindow } from "electron";

import type { RuntimeFailure } from "../../shared/runtime.js";
import { runtimeHolderOf } from "../runtime/home-conflict-wiring.js";
import { pushFailure } from "../runtime/status-push.js";
import { engineCrashQuery } from "./page.js";
import { showCrashPage } from "./wiring.js";
import { APP_SCHEME } from "../protocol.js";
import type { CrashRecord } from "./records.js";
import {
  servedHomeClaim,
  takenOverVerdictOf,
  type ServedHomeClaimSource,
  type TakenOverVerdict,
} from "./takeover-claim.js";

/** The sentence the taken-over conflict page reads under its heading. */
const TAKEN_OVER_DETAIL =
  "Another Haruyuki process took over this engine directory, so this window's engine is gone.";

export interface EngineCrashHandlerDeps {
  readonly setLastCrash: (record: CrashRecord) => void;
  readonly getWindow: () => BrowserWindow | null;
  readonly log: (event: string, detail?: Record<string, unknown>) => void;
  /**
   * The claim on the home this window's engine served.
   *
   * Defaults to the source the conflict half installed when a start became ready.
   * Absent means no claim is read, which keeps the crash page for every ending.
   */
  readonly claimOf?: ServedHomeClaimSource;
  /** This shell's host process id; a claim naming it is this window's own. */
  readonly ownHostPid?: number;
  /**
   * Publishes a takeover instead of the crash page.
   *
   * Defaults to pushing the conflict failure to the window, which is the same
   * channel a start refusal uses.
   */
  readonly onTakenOver?: (verdict: TakenOverVerdict) => void | Promise<void>;
}

/**
 * Publish a takeover to the window as the conflict page's failure.
 *
 * The holder travels with it: the page names the process that took the directory
 * and offers the two answers a taken-over window has -- reconnect, or choose
 * another directory.
 *
 * @param window the window to publish to
 * @param verdict the claim naming the other host
 */
export function publishTakenOver(window: BrowserWindow, verdict: TakenOverVerdict): void {
  const failure: RuntimeFailure = {
    kind: "home-taken-over",
    detail: TAKEN_OVER_DETAIL,
    homeDir: verdict.home,
    holder: runtimeHolderOf(verdict.holder),
  };

  pushFailure(window, failure);
}

/**
 * Read the claim and decide whether the ending was a takeover.
 *
 * @param deps the crash callback's dependencies
 * @returns the takeover, or `null` when this window still owns the directory
 */
async function takeoverOf(deps: EngineCrashHandlerDeps): Promise<TakenOverVerdict | null> {
  const source = deps.claimOf ?? servedHomeClaim();

  if (source === null) return null;

  try {
    return takenOverVerdictOf(await source(), deps.ownHostPid ?? process.pid);
  } catch {
    // A claim that cannot be read is not a takeover: the crash page claims
    // nothing about another process, which is the answer this window can defend.
    return null;
  }
}

/** Build the `onCrash` callback installed on the engine host. */
export function createEngineCrashHandler(
  deps: EngineCrashHandlerDeps,
): (record: CrashRecord) => void {
  return (record) => {
    deps.setLastCrash(record);

    const exitCode = record.engine?.exitCode ?? null;
    const signal = record.engine?.signal ?? null;

    deps.log("supervision.engine.crash", { code: record.code, exitCode, signal });

    const window = deps.getWindow();

    if (window === null) {
      deps.log("shell.crash.page", {
        state: "skipped",
        kind: "engine",
        detail: "no window is open",
      });

      return;
    }

    // The claim read and the page load are async; the crash callback is not, and
    // failing it would replace one reported failure with another.
    void routeEnding(window, deps, record, exitCode, signal);
  };
}

/**
 * Show the story one engine ending has: a takeover, or the crash page.
 *
 * @param window the window to show it in
 * @param deps the crash callback's dependencies
 * @param record the crash record already remembered
 * @param exitCode the child's exit code, for the crash route
 * @param signal the child's signal, for the crash route
 */
async function routeEnding(
  window: BrowserWindow,
  deps: EngineCrashHandlerDeps,
  record: CrashRecord,
  exitCode: number | null,
  signal: string | null,
): Promise<void> {
  const takeover = await takeoverOf(deps);

  if (takeover !== null) {
    deps.log("supervision.home.taken-over", {
      home: takeover.home,
      hostPid: takeover.holder.hostPid,
      enginePid: takeover.holder.enginePid ?? null,
    });

    if (deps.onTakenOver !== undefined) {
      await deps.onTakenOver(takeover);
      return;
    }

    publishTakenOver(window, takeover);

    return;
  }

  await showCrashPage(
    window,
    engineCrashQuery({
      code: exitCode,
      signal,
      watchdog: record.engine?.watchdog ?? "unknown",
    }),
    "engine",
    APP_SCHEME,
    deps.log,
  );
}
