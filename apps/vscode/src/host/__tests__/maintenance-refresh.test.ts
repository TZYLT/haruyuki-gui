/**
 * The maintenance commands' refresh: both lists re-read, a failure logged.
 *
 * The two scopes and the log are doubles here; what this file pins is the
 * contract the wiring takes. The sink is synchronous -- the command that calls it
 * has already drawn its receipt, so it must not be handed a promise -- the
 * selection is read before the navigation, a failed read is reported with the
 * code a support request greps for instead of escaping the command, and one list
 * that cannot be read does not stop the other.
 */

import { describe, expect, it } from "vitest";

import { MAINTENANCE_REFRESH_FAILED, createMaintenanceRefresh } from "../maintenance-refresh.js";

/** A scope double that records the read and then answers, or fails, as told. */
function scopeOf(label: string, reads: string[], failure?: Error): { refresh(): Promise<unknown> } {
  return {
    refresh(): Promise<unknown> {
      reads.push(label);

      return failure === undefined ? Promise.resolve(undefined) : Promise.reject(failure);
    },
  };
}

/** One failure the log double was handed. */
interface LoggedFailure {
  readonly code: string;
  readonly error: unknown;
}

/** A log double recording every failure it was handed, in order. */
function logOf(failures: LoggedFailure[]): { failure(code: string, error: unknown): void } {
  return {
    failure(code: string, error: unknown): void {
      failures.push({ code, error });
    },
  };
}

/** Let every rejection handler the sink attached run. */
async function settle(): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

describe("createMaintenanceRefresh", () => {
  it("keeps the failure code the maintenance dispatch reports", () => {
    expect(MAINTENANCE_REFRESH_FAILED).toBe("MAINTENANCE_COMMAND_REFRESH_FAILED");
  });

  it("re-reads the selection and then the navigation, without awaiting either", async () => {
    const reads: string[] = [];
    const failures: LoggedFailure[] = [];
    const refresh = createMaintenanceRefresh({
      scopes: {
        selection: scopeOf("selection", reads),
        navigation: scopeOf("navigation", reads),
      },
      log: logOf(failures),
    });

    // The wiring's `refresh` option is `() => void`: a sink that returned the
    // reads' promise would be awaited nowhere, and one that awaited them would
    // hold the command's answer behind two unrelated listings.
    expect(refresh()).toBeUndefined();
    expect(reads).toEqual(["selection", "navigation"]);

    await settle();

    expect(failures).toEqual([]);
  });

  it("logs a failed selection read and still re-reads the navigation", async () => {
    const reads: string[] = [];
    const failures: LoggedFailure[] = [];
    const failure = new Error("the agent listing could not be read");
    const refresh = createMaintenanceRefresh({
      scopes: {
        selection: scopeOf("selection", reads, failure),
        navigation: scopeOf("navigation", reads),
      },
      log: logOf(failures),
    });

    refresh();

    await settle();

    expect(reads).toEqual(["selection", "navigation"]);
    expect(failures).toEqual([{ code: MAINTENANCE_REFRESH_FAILED, error: failure }]);
  });

  it("logs a failed navigation read", async () => {
    const reads: string[] = [];
    const failures: LoggedFailure[] = [];
    const failure = new Error("the conversation list could not be read");
    const refresh = createMaintenanceRefresh({
      scopes: {
        selection: scopeOf("selection", reads),
        navigation: scopeOf("navigation", reads, failure),
      },
      log: logOf(failures),
    });

    refresh();

    await settle();

    expect(reads).toEqual(["selection", "navigation"]);
    expect(failures).toEqual([{ code: MAINTENANCE_REFRESH_FAILED, error: failure }]);
  });

  it("reports both failures when neither list can be read", async () => {
    const reads: string[] = [];
    const failures: LoggedFailure[] = [];
    const selectionFailure = new Error("the agent listing could not be read");
    const navigationFailure = new Error("the conversation list could not be read");
    const refresh = createMaintenanceRefresh({
      scopes: {
        selection: scopeOf("selection", reads, selectionFailure),
        navigation: scopeOf("navigation", reads, navigationFailure),
      },
      log: logOf(failures),
    });

    // A rejection that escaped here would replace the receipt the command has
    // already drawn, so the sink itself must never throw.
    expect(() => {
      refresh();
    }).not.toThrow();

    await settle();

    expect(failures).toEqual([
      { code: MAINTENANCE_REFRESH_FAILED, error: selectionFailure },
      { code: MAINTENANCE_REFRESH_FAILED, error: navigationFailure },
    ]);
  });
});
