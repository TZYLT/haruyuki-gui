/**
 * The fault page: which situation, and which answers.
 *
 * The four situations exist because the answers differ, so every case here
 * asserts the *set* of actions rather than that a page rendered -- a page that
 * offered the same three buttons in all four cases would pass a "it rendered"
 * test and fail a user. The count is asserted separately from the names, because
 * the requirement is that the sets differ, not that they are non-empty.
 *
 * Nothing here is about copy: the model resolves no sentences (it cannot, the
 * i18n gate counts only `t()` literals), so the wording is asserted in
 * `ShellFault.test.tsx` where it is actually rendered.
 */

import { describe, expect, it } from "vitest";

import { narrowStatusFailure } from "../errors/fault.js";
import { toShellFault, type FaultInput, type ShellFaultAction } from "../errors/model.js";

/** One failure per situation, with the facts each one carries. */
const MISSING: FaultInput = {
  kind: "missing-engine",
  detail: "no engine to start",
  searchedPaths: ["/opt/haruyuki", "/usr/local/bin"],
};

const INVALID: FaultInput = {
  // A refused directory travels as its own kind. It used to share `start-failed`
  // with "the engine we chose did not come up", which are different questions
  // with different answers, and the page could not tell them apart.
  kind: "invalid-dir",
  detail: "the picked directory is not an engine",
  candidateDir: "/tmp/not-an-engine",
  missingEntries: ["haruyuki.js", "node_modules"],
};

const UNTESTED: FaultInput = {
  kind: "untested-engine",
  detail: "the engine reports version 2.0.0",
  candidateDir: "/opt/haruyuki",
  expectedVersion: "1.4.0",
  actualVersion: "2.0.0",
};

const NO_WORKSPACE: FaultInput = {
  kind: "no-workspace",
  detail: "no workspace folder is open",
  homeDir: "/home/somebody",
};

/** @returns the answers, as the requirement talks about them */
function actionsOf(failure: FaultInput): readonly ShellFaultAction[] {
  return toShellFault(failure).actions;
}

describe("the fault model", () => {
  it("gives each situation its own action set", () => {
    const missing = actionsOf(MISSING);
    const invalid = actionsOf(INVALID);
    const untested = actionsOf(UNTESTED);
    const noWorkspace = actionsOf(NO_WORKSPACE);

    // The four sets are pairwise different. Asserted as a set of serialized
    // lists rather than one comparison each, so the reason this case exists --
    // the sets must not converge -- is stated once.
    const distinct = new Set(
      [missing, invalid, untested, noWorkspace].map((actions) => actions.join(",")),
    );

    expect(distinct.size).toBe(4);
  });

  it("names the situation rather than the wire kind", () => {
    expect(toShellFault(MISSING).situation).toBe("engineMissing");
    expect(toShellFault(INVALID).situation).toBe("invalidEngineDir");
    expect(toShellFault(UNTESTED).situation).toBe("untestedEngine");
    expect(toShellFault(NO_WORKSPACE).situation).toBe("noWorkspace");
  });

  it("offers the three ways to look for an engine it could not find", () => {
    // Choosing a directory is the repair; the setting and the log are how the
    // user finds out why the first three rungs failed.
    expect(actionsOf(MISSING)).toEqual(["chooseEngineDir", "openSettings", "openLogs"]);
  });

  it("offers a second pick when the folder was refused", () => {
    // No `openSettings`: the user has just come from a picker, so what they need
    // is another pick, not the page that decides where the picker started.
    expect(actionsOf(INVALID)).toEqual(["chooseEngineDir", "openLogs"]);
  });

  it("lets the untested build be connected to anyway", () => {
    // The override leads, and the careful answer is offered beside it rather than
    // replaced by it. No `openLogs`: nothing has failed here.
    expect(actionsOf(UNTESTED)).toEqual(["connectAnyway", "chooseEngineDir"]);
  });

  it("offers a folder or the home directory, and nothing else", () => {
    // Deliberately no `retry`: re-running the same resolution without a folder
    // produces this same page, so the two answers are the only real ones.
    expect(actionsOf(NO_WORKSPACE)).toEqual(["openFolder", "useHomeDir"]);
  });

  it("requires a confirmation only for the home directory", () => {
    expect(toShellFault(NO_WORKSPACE).confirmsHomeDir).toBe(true);
    expect(toShellFault(MISSING).confirmsHomeDir).toBe(false);
    expect(toShellFault(INVALID).confirmsHomeDir).toBe(false);
    expect(toShellFault(UNTESTED).confirmsHomeDir).toBe(false);
  });

  it("carries the failure the page renders, unchanged", () => {
    // The page shows the host's facts, not the model's summary of them: a second
    // copy here would be a second place the expected version could come from.
    expect(toShellFault(UNTESTED).failure).toBe(UNTESTED);
    expect(toShellFault(UNTESTED).failure.expectedVersion).toBe("1.4.0");
    expect(toShellFault(UNTESTED).failure.actualVersion).toBe("2.0.0");
  });

  it("offers retry when the engine was found and is not running", () => {
    // The engine was the right one a moment ago, so "choose another directory"
    // is the wrong answer to lead with: what the user wants is the same engine
    // back. Retry leads, and the other two are for when it is not coming back.
    // A core that died is not an engine that died: the requirement keeps the two
    // rows apart, because the sentence names a different process.
    const crashed = toShellFault({ kind: "crash", detail: "the child died" });

    expect(crashed.situation).toBe("coreStopped");
    expect(crashed.actions[0]).toBe("retry");

    // An engine that stopped after it was ready, and one that never came up, are
    // both "it is not running now" and both offer the retry first.
    const lost = toShellFault({ kind: "engine-lost", detail: "it stopped" });

    expect(lost.situation).toBe("engineLost");
    expect(lost.actions[0]).toBe("retry");
    expect(toShellFault({ kind: "internal", detail: "a bug" }).actions).toContain("retry");
    expect(toShellFault({ kind: "start-failed", detail: "no spawn" }).actions).toContain("retry");
  });

  it("names a held home even though the child can only report a start failure", () => {
    // The engine's taxonomy has no code for "another process owns this home", so
    // the child reports the generic kind. Without the marker the page would offer
    // a retry and say the engine did not start; with it the page names the cause.
    const held = toShellFault({
      kind: "start-failed",
      detail: "the engine home is already in use",
      homeInUse: { homeDir: "/home/somebody/.haruyuki" },
    });

    expect(held.situation).toBe("homeInUse");
    // Three answers, and the takeover is one of them: the user reading this page
    // is the second instance, and being told to try again forever is not a
    // repair. Another directory is the answer that needs nothing from the holder.
    expect(held.actions).toEqual(["retry", "takeOverHome", "chooseHomeDir"]);
    expect(held.confirmsHomeDir).toBe(false);

    // The same kind without the marker keeps the generic situation: the marker is
    // what tells the two apart, so a missing one must not be guessed.
    expect(toShellFault({ kind: "start-failed", detail: "no spawn" }).situation).toBe(
      "engineStopped",
    );
  });

  it("offers the takeover only for a claim that names a stoppable engine", () => {
    const claim = { kind: "start-failed", detail: "the engine home is already in use" };

    // The claim names an engine that is not its own host: the takeover can stop
    // it, and the page therefore asks for the second answer before sending it.
    const takeover = toShellFault({
      ...claim,
      homeInUse: { homeDir: "/home/a", hostPid: 100, enginePid: 200 },
    });

    expect(takeover.takeOverBlock).toBeNull();
    expect(takeover.confirmsTakeOver).toBe(true);

    // No engine pid: a claim that names only its host offers no process a
    // takeover may stop, so the answer is shown disabled with that reason.
    const noEngine = toShellFault({
      ...claim,
      homeInUse: { homeDir: "/home/a", hostPid: 100 },
    });

    expect(noEngine.takeOverBlock).toBe("noEnginePid");
    expect(noEngine.confirmsTakeOver).toBe(false);
    // The answer is still in the row: a hidden button would leave the user unable
    // to tell a missing answer from a claim that cannot be taken over.
    expect(noEngine.actions).toContain("takeOverHome");

    // The engine pid is the host's own: stopping it would end another
    // application's process, which is the same refusal one step further along.
    const hostEngine = toShellFault({
      ...claim,
      homeInUse: { homeDir: "/home/a", hostPid: 100, enginePid: 100 },
    });

    expect(hostEngine.takeOverBlock).toBe("enginePidIsHost");
    expect(hostEngine.confirmsTakeOver).toBe(false);

    // A record written before the claim carried an engine pid is the same
    // refusal, and the page can say which one it is.
    const legacy = toShellFault({
      ...claim,
      homeInUse: { homeDir: "/home/a", hostPid: 100, legacy: true },
    });

    expect(legacy.takeOverBlock).toBe("noEnginePid");
  });

  it("keeps the held-home marker when the message is narrowed", () => {
    const narrowed = narrowStatusFailure({
      kind: "start-failed",
      detail: "the engine home is already in use",
      homeInUse: { homeDir: "/home/somebody/.haruyuki" },
    });

    expect(narrowed?.homeInUse).toEqual({ homeDir: "/home/somebody/.haruyuki" });

    // A marker without a directory is dropped rather than half-carried: the page
    // would otherwise name no directory for a conflict it just claimed exists.
    expect(
      narrowStatusFailure({ kind: "start-failed", detail: "x", homeInUse: {} })?.homeInUse,
    ).toBeUndefined();
  });

  it("carries the holder's structured facts through the message", () => {
    // What the host reads out of the claim, as the page needs it: who holds the
    // home, whether that holder is alive, and whether its claim can be reclaimed.
    const narrowed = narrowStatusFailure({
      kind: "start-failed",
      detail: "the engine home is already in use",
      homeInUse: {
        homeDir: "/home/somebody/.haruyuki",
        shell: "vscode",
        hostPid: 100,
        enginePid: 200,
        startedAt: 1_700_000_000_000,
        heartbeatAt: 1_700_000_050_000,
        alive: true,
        stale: false,
        legacy: false,
      },
    });

    expect(narrowed?.homeInUse).toEqual({
      homeDir: "/home/somebody/.haruyuki",
      shell: "vscode",
      hostPid: 100,
      enginePid: 200,
      startedAt: 1_700_000_000_000,
      heartbeatAt: 1_700_000_050_000,
      alive: true,
      stale: false,
      legacy: false,
    });

    // The page draws its three state sentences from exactly these three fields,
    // so a message that lost them would make every holder look live.
    const held = toShellFault(narrowed!);

    expect(held.takeOverBlock).toBeNull();
  });

  it("drops holder fields that are not what the page draws", () => {
    // The message is untrusted input. A pid that names no process, an instant
    // that is not one and a shell neither product ships are dropped rather than
    // carried: a guessed value would let the page offer a takeover of a process
    // the claim never named.
    const narrowed = narrowStatusFailure({
      kind: "start-failed",
      detail: "x",
      homeInUse: {
        homeDir: "/home/a",
        shell: "electron",
        hostPid: 0,
        enginePid: "200",
        startedAt: "yesterday",
        alive: "yes",
      },
    });

    expect(narrowed?.homeInUse).toEqual({ homeDir: "/home/a" });

    // A heartbeat of `null` is a fact -- no beat was read -- and is kept so the
    // page can say "not recorded" instead of drawing a blank row.
    expect(
      narrowStatusFailure({
        kind: "start-failed",
        detail: "x",
        homeInUse: { homeDir: "/home/a", heartbeatAt: null, shell: null },
      })?.homeInUse,
    ).toEqual({ homeDir: "/home/a", heartbeatAt: null, shell: null });
  });

  it("falls back to the missing-engine page for a kind it cannot place", () => {
    // A kind added on the wire and not here must still render something usable
    // rather than throw during a failure, which is the worst possible moment for
    // an unhandled case.
    expect(toShellFault({ kind: "something-new", detail: "?" }).situation).toBe("engineMissing");
  });
});
