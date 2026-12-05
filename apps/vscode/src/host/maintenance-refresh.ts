/**
 * The maintenance commands' refresh: re-read the two lists a moved row shows in.
 *
 * ## Why this is its own module
 *
 * Doctor's answer is the injected turn the conversation feed already draws, and a
 * confirmed recompile can move the row that turn names. Re-reading the shell's
 * own selection and navigation is how a surface holding those lists sees a row
 * that moved; it never fabricates a message. The pair of re-reads lives here so
 * the activation only names the sink, and the failure code a support request
 * greps for is a constant beside the code that reports it.
 *
 * ## Why a failed re-read is logged rather than thrown
 *
 * The wiring calls this sink without awaiting it, from a command that has already
 * handed the reader its receipt. A rejection escaping here would replace that
 * receipt with an exception, so each re-read is caught on its own: one list that
 * cannot be read does not stop the other, and neither escapes the command.
 */

import type { ShellLog } from "./log.js";

/** The line the log carries when a re-read fails. */
export const MAINTENANCE_REFRESH_FAILED = "MAINTENANCE_COMMAND_REFRESH_FAILED";

/** One list this shell re-reads after a command may have moved a row. */
export interface MaintenanceRefreshScope {
  /**
   * Read the list again.
   *
   * @returns the surface's own answer, which this sink does not read
   */
  refresh(): Promise<unknown>;
}

/** The two lists a row the maintenance commands moved can appear in. */
export interface MaintenanceRefreshScopes {
  /** The agents the sidebar offers. */
  readonly selection: MaintenanceRefreshScope;
  /** The conversations under the selected agent. */
  readonly navigation: MaintenanceRefreshScope;
}

/** What the activation supplies for the maintenance refresh. */
export interface MaintenanceRefreshDeps {
  /** The live lists, read through the shell's own workspace. */
  readonly scopes: MaintenanceRefreshScopes;
  /** The log handle; a failure is reported as a code and a summary. */
  readonly log: Pick<ShellLog, "failure">;
}

/**
 * Build the refresh sink the maintenance wiring calls after a command.
 *
 * @param deps the two lists and the log handle
 * @returns the synchronous sink the wiring takes as its `refresh`
 */
export function createMaintenanceRefresh(deps: MaintenanceRefreshDeps): () => void {
  /**
   * Re-read one list, reporting a failure instead of returning it.
   *
   * @param scope the list to read again
   */
  const reRead = (scope: MaintenanceRefreshScope): void => {
    void scope.refresh().catch((error: unknown) => {
      deps.log.failure(MAINTENANCE_REFRESH_FAILED, error);
    });
  };

  return () => {
    reRead(deps.scopes.selection);
    reRead(deps.scopes.navigation);
  };
}
