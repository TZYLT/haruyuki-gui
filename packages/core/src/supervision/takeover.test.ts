/**
 * Tests for the evidence-gated takeover of a home left behind by a previous run.
 *
 * The interesting cases are the refusals: a claim that names no engine, one that
 * names the host, and one whose evidence is not strong enough are all "do not
 * kill", and each has to be distinguishable so a caller can explain it. The kill
 * path is exercised with an injected collector and killer, because the OS
 * commands underneath it are measured by `evidence.test.ts` and `reclaim.test.ts`;
 * what this file checks is the wiring - which pid may be killed, on which facts,
 * and what the caller gets back.
 */

import { describe, expect, it } from "vitest";

import type { KillResult } from "./reclaim";
import { decideHomeTakeover, takeOverStaleHome, takeoverMarker } from "./takeover";
import type { TakeoverSubject } from "./takeover";
import type { EngineMarker, ProcessEvidence } from "./types";

const HOST_PID = 4_242;
const ENGINE_PID = 5_151;
const STARTED_AT = Date.parse("2026-01-02T03:04:05.000Z");
/** The engine appeared shortly after the host claimed the home. */
const ENGINE_STARTED_AT = STARTED_AT + 1_500;
const ENGINE_IMAGE = "engine-node";

/** A claim as the engine-home lock would hand it over. */
function subject(overrides: Partial<TakeoverSubject> = {}): TakeoverSubject {
  return {
    hostPid: HOST_PID,
    enginePid: ENGINE_PID,
    startedAt: STARTED_AT,
    shell: "desktop",
    ...overrides,
  };
}

/** Evidence as `collectEvidence` would describe a live, identified engine. */
function evidence(overrides: Partial<ProcessEvidence> = {}): ProcessEvidence {
  return {
    pid: ENGINE_PID,
    alive: true,
    imagePath: null,
    createdAt: null,
    runToken: null,
    tokenFileExists: false,
    portListening: false,
    matched: false,
    reason: "",
    ...overrides,
  };
}

/** Evidence where both independent facts point at the recorded engine. */
function provenEvidence(overrides: Partial<ProcessEvidence> = {}): ProcessEvidence {
  return evidence({
    imagePath: ENGINE_IMAGE,
    createdAt: new Date(STARTED_AT).toISOString(),
    // A real collector derives these from the same comparison this module runs;
    // the injected one has to carry them to stay a faithful stand-in.
    matched: true,
    reason: "createdAt and imagePath both match",
    ...overrides,
  });
}

/** A kill recorder that reports success; the marker is what the tests inspect. */
function killRecorder(result: KillResult = { ok: true }): {
  markers: EngineMarker[];
  kill: (marker: EngineMarker) => Promise<KillResult>;
} {
  const markers: EngineMarker[] = [];

  return {
    markers,
    kill: (marker: EngineMarker): Promise<KillResult> => {
      markers.push(marker);
      return Promise.resolve(result);
    },
  };
}

describe("decideHomeTakeover", () => {
  it("refuses a claim that records no engine pid, without touching a process", async () => {
    let collected = 0;

    const decision = await decideHomeTakeover(subject({ enginePid: null }), {
      collect: () => {
        collected += 1;
        return Promise.resolve(evidence());
      },
    });

    expect(decision.action).toBe("refuse");

    if (decision.action !== "refuse") {
      throw new Error("expected a refusal");
    }

    expect(decision.code).toBe("no-engine-pid");
    expect(decision.evidence).toBeNull();
    expect(decision.detail).toContain(String(HOST_PID));
    expect(collected).toBe(0);
  });

  it("refuses a claim whose engine pid is the host pid", async () => {
    const decision = await decideHomeTakeover(subject({ enginePid: HOST_PID }));

    expect(decision.action).toBe("refuse");

    if (decision.action !== "refuse") {
      throw new Error("expected a refusal");
    }

    expect(decision.code).toBe("engine-pid-is-host");
    expect(decision.evidence).toBeNull();
  });

  it("refuses when the evidence does not prove the recorded engine", async () => {
    const decision = await decideHomeTakeover(subject({ engineExePath: ENGINE_IMAGE }), {
      collect: () =>
        Promise.resolve(
          evidence({
            imagePath: "some-other-image",
            createdAt: new Date(STARTED_AT + 3_600_000).toISOString(),
          }),
        ),
    });

    expect(decision.action).toBe("refuse");

    if (decision.action !== "refuse") {
      throw new Error("expected a refusal");
    }

    expect(decision.code).toBe("identity-not-proven");
    expect(decision.evidence?.matched).toBe(false);
    expect(decision.detail).toContain(String(ENGINE_PID));
  });

  it("allows the kill when creation time and image path both match", async () => {
    const decision = await decideHomeTakeover(subject({ engineExePath: ENGINE_IMAGE }), {
      collect: (marker) => Promise.resolve(provenEvidence({ pid: marker.pid })),
    });

    expect(decision.action).toBe("kill");

    if (decision.action !== "kill") {
      throw new Error("expected a kill decision");
    }

    // The host is never the kill target, even though it is the claim's owner.
    expect(decision.marker.pid).toBe(ENGINE_PID);
    expect(decision.marker.startedAt).toBe(new Date(STARTED_AT).toISOString());
    expect(decision.marker.exePath).toBe(ENGINE_IMAGE);
    expect(decision.evidence.matched).toBe(true);
  });

  it("allows the kill for a claim that records the engine image and spawn instant", async () => {
    // The shape a current claim hands over: the image the host actually spawned
    // and the instant it appeared, with no additional caller-supplied fact.
    const spawnedAt = new Date(ENGINE_STARTED_AT).toISOString();
    const decision = await decideHomeTakeover(
      subject({ engineExePath: ENGINE_IMAGE, engineStartedAt: ENGINE_STARTED_AT }),
      {
        collect: (marker) =>
          Promise.resolve(provenEvidence({ pid: marker.pid, createdAt: spawnedAt })),
      },
    );

    expect(decision.action).toBe("kill");

    if (decision.action !== "kill") {
      throw new Error("expected a kill decision");
    }

    // The marker compares the engine's own spawn instant, not the host's claim
    // time, and carries the image the claim recorded.
    expect(decision.marker.startedAt).toBe(spawnedAt);
    expect(decision.marker.exePath).toBe(ENGINE_IMAGE);
    expect(decision.evidence.matched).toBe(true);
  });

  it("refuses a claim that names an engine but records no identity", async () => {
    // A claim written before the identity fields existed: the pid is there, the
    // image and spawn instant are not, and a matching creation time alone is not
    // enough to prove it is that pid.
    const decision = await decideHomeTakeover(subject({ engineExePath: null }), {
      collect: () => Promise.resolve(provenEvidence({ imagePath: ENGINE_IMAGE })),
    });

    expect(decision.action).toBe("refuse");

    if (decision.action !== "refuse") {
      throw new Error("expected a refusal");
    }

    expect(decision.code).toBe("identity-not-proven");
    expect(decision.detail).toContain("imagePath does not match");
  });

  it("refuses a recorded engine whose measured image is a different program", async () => {
    const decision = await decideHomeTakeover(
      subject({ engineExePath: ENGINE_IMAGE, engineStartedAt: ENGINE_STARTED_AT }),
      {
        collect: () =>
          Promise.resolve(
            provenEvidence({
              createdAt: new Date(ENGINE_STARTED_AT).toISOString(),
              imagePath: "some-other-image",
            }),
          ),
      },
    );

    expect(decision.action).toBe("refuse");

    if (decision.action !== "refuse") {
      throw new Error("expected a refusal");
    }

    expect(decision.code).toBe("identity-not-proven");
  });

  it("skips the kill when the recorded engine is already gone", async () => {
    const decision = await decideHomeTakeover(subject(), {
      collect: () => Promise.resolve(evidence({ alive: false })),
    });

    expect(decision.action).toBe("skip");

    if (decision.action !== "skip") {
      throw new Error("expected a skip decision");
    }

    expect(decision.outcome).toBe("already-gone");
    expect(decision.evidence.alive).toBe(false);
  });

  it("compares the timestamps with the caller's tolerance", async () => {
    const late = new Date(STARTED_AT + 60_000).toISOString();

    const within = await decideHomeTakeover(subject({ engineExePath: ENGINE_IMAGE }), {
      collect: () => Promise.resolve(provenEvidence({ createdAt: late })),
    });
    const beyond = await decideHomeTakeover(subject({ engineExePath: ENGINE_IMAGE }), {
      toleranceMs: 1_000,
      collect: () => Promise.resolve(provenEvidence({ createdAt: late })),
    });

    expect(within.action).toBe("kill");
    expect(beyond.action).toBe("refuse");
  });
});

describe("takeOverStaleHome", () => {
  it("kills only the recorded engine and returns the marker it used", async () => {
    const kill = killRecorder();

    const result = await takeOverStaleHome(subject({ engineExePath: ENGINE_IMAGE }), {
      collect: (marker) => Promise.resolve(provenEvidence({ pid: marker.pid })),
      kill: kill.kill,
    });

    expect(result.outcome).toBe("killed");
    expect(result.code).toBeNull();
    expect(result.enginePid).toBe(ENGINE_PID);
    expect(result.decision).toBe("confident");
    expect(result.evidence?.matched).toBe(true);
    expect(kill.markers).toHaveLength(1);
    expect(kill.markers[0]?.pid).toBe(ENGINE_PID);
    expect(kill.markers[0]?.pid).not.toBe(HOST_PID);
  });

  it("reports a failed kill instead of retrying it", async () => {
    const kill = killRecorder({ ok: false, reason: "taskkill exited 128" });

    const result = await takeOverStaleHome(subject({ engineExePath: ENGINE_IMAGE }), {
      collect: (marker) => Promise.resolve(provenEvidence({ pid: marker.pid })),
      kill: kill.kill,
    });

    expect(result.outcome).toBe("kill-failed");
    expect(result.code).toBe("kill-failed");
    expect(result.detail).toContain("taskkill exited 128");
    expect(kill.markers).toHaveLength(1);
  });

  it("reports an already-gone engine as a success without killing anything", async () => {
    const kill = killRecorder();

    const result = await takeOverStaleHome(subject(), {
      collect: () => Promise.resolve(evidence({ alive: false })),
      kill: kill.kill,
    });

    expect(result.outcome).toBe("already-gone");
    expect(result.code).toBeNull();
    expect(result.enginePid).toBe(ENGINE_PID);
    expect(kill.markers).toEqual([]);
  });
});

describe("takeoverMarker", () => {
  it("carries only the facts a takeover actually has", () => {
    const marker = takeoverMarker(
      subject({ engineExePath: null, tokenFile: "/tmp/token" }),
      ENGINE_PID,
    );

    expect(marker).toMatchObject({
      pid: ENGINE_PID,
      startedAt: new Date(STARTED_AT).toISOString(),
      exePath: "",
      bundlePath: "",
      runToken: "",
      watchdog: "unknown",
      tokenFile: "/tmp/token",
      port: null,
    });
  });

  it("uses the engine's own spawn instant when the claim records one", () => {
    const marker = takeoverMarker(subject({ engineStartedAt: ENGINE_STARTED_AT }), ENGINE_PID);

    expect(marker.startedAt).toBe(new Date(ENGINE_STARTED_AT).toISOString());
  });

  it("falls back to the claim time when the spawn instant is not usable", () => {
    // A damaged identity field must not throw while building the marker: the
    // comparison then fails closed on the less precise fact.
    for (const engineStartedAt of [null, Number.NaN, Number.POSITIVE_INFINITY]) {
      const marker = takeoverMarker(subject({ engineStartedAt }), ENGINE_PID);

      expect(marker.startedAt).toBe(new Date(STARTED_AT).toISOString());
    }
  });
});
