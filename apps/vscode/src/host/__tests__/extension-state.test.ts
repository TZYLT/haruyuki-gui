/**
 * The activation registry: the cells the entry writes and every seam reads.
 *
 * The value under test is the contract, not the storage: a getter answers
 * `undefined` before activation and after teardown, taking a handle leaves the
 * cell empty, and forgetting the activation handles does not erase the log, the
 * status bar or the child that teardown still has to read.
 */

import { beforeEach, describe, expect, it } from "vitest";

import {
  currentMaintenancePanelCommands,
  currentPanelCommandDispatch,
  currentRecallCommandDispatch,
  currentSessionDispatcher,
  currentSessionPanelCommands,
  currentShellLog,
  currentStatusBar,
  forgetActivationHandles,
  setCoreHost,
  setShellLog,
  setStatusBar,
  takeCoreHost,
} from "../extension-state.js";
import type { LifecycleCoreHost } from "../lifecycle.js";
import type { ShellLog } from "../log.js";
import type { StatusBar } from "../status.js";

/** A log that records nothing; only the identity of the cell is asserted here. */
const log: ShellLog = {
  write: () => undefined,
  event: () => undefined,
  failure: () => undefined,
  show: () => undefined,
  droppedLines: 0,
};

/** A child that is only ever stopped. */
const child: LifecycleCoreHost = { stop: async () => undefined };

describe("the activation registry", () => {
  beforeEach(() => {
    setShellLog(undefined);
    setStatusBar(undefined);
    setCoreHost(undefined);
    forgetActivationHandles();
  });

  it("answers nothing before activation", () => {
    expect(currentShellLog()).toBeUndefined();
    expect(currentStatusBar()).toBeUndefined();
    expect(currentSessionDispatcher()).toBeUndefined();
    expect(currentSessionPanelCommands()).toBeUndefined();
    expect(currentMaintenancePanelCommands()).toBeUndefined();
    expect(currentPanelCommandDispatch()).toBeUndefined();
    expect(currentRecallCommandDispatch()).toBeUndefined();
  });

  it("hands back the log and the status bar the entry wrote", () => {
    const bar = { state: "inactive" } as StatusBar;

    setShellLog(log);
    setStatusBar(bar);

    expect(currentShellLog()).toBe(log);
    expect(currentStatusBar()).toBe(bar);
  });

  it("takes the child and its token directory, leaving both empty", () => {
    setCoreHost(child, "/storage/token-dir");

    expect(takeCoreHost()).toEqual({ host: child, dir: "/storage/token-dir" });
    expect(takeCoreHost()).toEqual({ host: undefined, dir: undefined });
  });

  it("forgets the activation handles without erasing teardown's facts", () => {
    setShellLog(log);
    setStatusBar({ state: "connected" } as StatusBar);
    setCoreHost(child, "/storage/token-dir");

    forgetActivationHandles();

    expect(currentShellLog()).toBe(log);
    expect(currentStatusBar()).not.toBeUndefined();
    expect(takeCoreHost()).toEqual({ host: child, dir: "/storage/token-dir" });
  });
});
