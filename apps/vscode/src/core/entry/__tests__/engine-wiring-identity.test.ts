/**
 * Which process the engine-home claim names.
 *
 * The holder contract says `hostPid` is the process that wrote the claim and
 * keeps its heartbeat fresh. In this shell the engine runs in the forked core
 * child, and that child is the process that claims the home and beats for it, so
 * the identity handed to `Engine.start` has to name this process. Recording the
 * parent instead names a process that never beats, which makes a dead child's
 * claim look alive and blocks the window from restarting its own engine.
 *
 * The assertion is on the returned value rather than on the call site so the
 * rule survives a refactor of `startEngineWiring`.
 */

import { describe, expect, it } from "vitest";

import { engineHomeClaimIdentity } from "../engine-wiring.js";

describe("the engine-home claim identity", () => {
  it("names this process, the one that claims the home and beats for it", () => {
    expect(engineHomeClaimIdentity()).toEqual({ shell: "vscode", hostPid: process.pid });
  });

  it("does not name the parent that forked this child", () => {
    // The regression this guards: `process.ppid` is the extension host, which
    // never writes the claim and never beats, so a crashed child's claim would
    // still read as alive.
    expect(engineHomeClaimIdentity().hostPid).not.toBe(process.ppid);
  });
});
