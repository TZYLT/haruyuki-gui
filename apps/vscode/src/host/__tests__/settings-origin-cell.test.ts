/**
 * The settings page's scope cell: the pane it was opened from, fenced live.
 *
 * The cases here are the revocation rules, because a scope that is merely
 * present when set proves nothing. What has to hold is that a capture stops
 * being the page's subject the moment the engine it was confirmed against is
 * gone, and that "no pane was followed" is not confused with "the pane went
 * stale": one falls back to the window's conversation, the other must not.
 */

import { describe, expect, it } from "vitest";

import {
  createSettingsOrigin,
  createSettingsSession,
  type SettingsOriginPane,
} from "../settings-origin.js";

/** The home every case starts in. */
const HOME = "c:/engine/home";
/** The generation every case starts in. */
const GENERATION = 4;

/** The pane a settings page is opened from. */
function pane(overrides: Partial<SettingsOriginPane> = {}): SettingsOriginPane {
  return {
    home: "C:/Engine/Home",
    agentId: "agent-ada",
    conversationId: "conversation-1",
    ...overrides,
  };
}

/** One origin over a connection the case can move. */
function harness(): {
  readonly origin: ReturnType<typeof createSettingsOrigin>;
  readonly logCodes: string[];
  move(next: { home?: string; generation?: number; phase?: string }): void;
} {
  let live = { home: HOME, generation: GENERATION, phase: "connected" };
  const logCodes: string[] = [];

  return {
    origin: createSettingsOrigin({
      connection: () => live,
      canonicalHome: (home) => home.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase(),
      log: (code) => logCodes.push(code),
    }),
    logCodes,
    move(next) {
      live = { ...live, ...next };
    },
  };
}

describe("the settings origin cell", () => {
  it("answers with the followed pane while the live connection names it", () => {
    const test = harness();

    expect(test.origin.follow(pane())).toBe(true);
    expect(test.origin.reading()).toEqual({ state: "current", scope: pane() });
    expect(test.origin.compactionScope()).toEqual({ home: HOME, generation: GENERATION });
  });

  it("treats the home as one home however it is spelled", () => {
    const test = harness();

    test.origin.follow(pane({ home: "C:\\Engine\\Home\\" }));

    // The live token is canonical; the capture is compared through the same
    // normalization, so a differently spelled path is the same home.
    expect(test.origin.reading().state).toBe("current");
  });

  it("keeps the pane across a restart but stamps the live generation", () => {
    const test = harness();

    test.origin.follow(pane());
    test.move({ generation: 5 });

    // A child restart moves the generation while the pane stays exactly what it
    // was; the pair survives, and a request stamps the connection serving now.
    expect(test.origin.reading()).toEqual({ state: "current", scope: pane() });
    expect(test.origin.compactionScope()).toEqual({ home: HOME, generation: 5 });
    expect(test.logCodes).toEqual([]);
  });

  it("reports one stale line however often the page asks", () => {
    const test = harness();

    test.origin.follow(pane());
    test.move({ home: "c:/engine/other" });

    test.origin.reading();
    test.origin.reading();
    test.origin.compactionScope();

    expect(test.logCodes).toEqual(["SETTINGS_ORIGIN_STALE"]);
  });

  it("answers a pane opened before the served home was known", () => {
    const test = harness();
    const { home: _unknown, ...pair } = pane();

    test.origin.follow(pair);

    // A restored window asks for its pages before it has read the persisted
    // home; the pair is still the pane's, and the live home is whatever loads.
    expect(test.origin.reading()).toEqual({ state: "current", scope: pair });
    expect(test.origin.compactionScope()).toEqual({ home: HOME, generation: GENERATION });
  });

  it("revokes a capture from another home even at the same generation", () => {
    const test = harness();

    test.origin.follow(pane({ home: "C:/engine/other" }));

    expect(test.origin.reading()).toEqual({ state: "stale" });
    expect(test.origin.compactionScope()).toBeNull();
  });

  it("keeps the pane while the engine is away, and withdraws the compaction scope", () => {
    const test = harness();

    test.origin.follow(pane());
    test.move({ phase: "disconnected" });

    // The page still names the conversation it was opened for; the engine home
    // a compaction request would be stamped with is gone, so that is withdrawn.
    expect(test.origin.reading()).toEqual({ state: "current", scope: pane() });
    expect(test.origin.compactionScope()).toBeNull();
  });

  it("answers the live connection, with no pair, when no pane was followed", () => {
    const test = harness();

    expect(test.origin.reading()).toEqual({ state: "none" });
    expect(test.origin.compactionScope()).toEqual({ home: HOME, generation: GENERATION });

    test.move({ phase: "starting" });

    expect(test.origin.compactionScope()).toBeNull();
  });

  it("follows a new generation of the same pane, and clears it on request", () => {
    const test = harness();

    expect(test.origin.follow(pane())).toBe(true);
    expect(test.origin.follow(pane())).toBe(false);

    test.move({ generation: 6 });

    expect(test.origin.follow(pane())).toBe(true);
    expect(test.origin.reading().state).toBe("current");
    expect(test.origin.clear()).toBe(true);
    expect(test.origin.reading()).toEqual({ state: "none" });
    expect(test.origin.clear()).toBe(false);
  });
});

describe("the settings session cell", () => {
  /** A session over a connection the case can move. */
  function session(): {
    readonly identity: ReturnType<typeof createSettingsSession>["identity"];
    readonly session: ReturnType<typeof createSettingsSession>;
    readonly notifications: number[];
    move(next: { home?: string; generation?: number; phase?: string }): void;
    setUnavailable(unavailable: boolean): void;
    setWindow(scope: { agentId: string; conversationId: string } | null): void;
  } {
    let live = { home: HOME, generation: GENERATION, phase: "connected" };
    let unavailable = false;
    let windowScope: { agentId: string; conversationId: string } | null = {
      agentId: "agent-window",
      conversationId: "default",
    };
    const notifications: number[] = [];
    const created = createSettingsSession({
      connection: () => live,
      canonicalHome: (home) => home.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase(),
      windowIdentity: () => windowScope,
      unavailable: () => unavailable,
      notify: () => notifications.push(notifications.length),
    });

    return {
      identity: created.identity,
      session: created,
      notifications,
      move(next) {
        live = { ...live, ...next };
      },
      setUnavailable(next) {
        unavailable = next;
      },
      setWindow(next) {
        windowScope = next;
      },
    };
  }

  it("draws the window's verified pair when no pane was followed", () => {
    const test = session();

    expect(test.session.identity()).toEqual({
      agentId: "agent-window",
      conversationId: "default",
    });
  });

  it("draws the followed pane's pair while it is the live connection", () => {
    const test = session();

    test.session.follow(pane({ home: HOME }));

    expect(test.session.identity()).toEqual({
      agentId: "agent-ada",
      conversationId: "conversation-1",
    });
    expect(test.session.compactionScope()).toEqual({ home: HOME, generation: GENERATION });
  });

  it("answers nothing for a pane from another home rather than the window's pair", () => {
    const test = session();

    test.session.follow(pane({ home: HOME }));
    test.move({ home: "c:/engine/other" });

    expect(test.session.identity()).toBeNull();
    expect(test.session.compactionScope()).toBeNull();
  });

  it("answers nothing while a home change owns the core", () => {
    const test = session();

    test.session.follow(pane({ home: HOME }));
    test.setUnavailable(true);

    expect(test.session.identity()).toBeNull();

    test.setUnavailable(false);

    expect(test.session.identity()?.agentId).toBe("agent-ada");
  });

  it("pushes once per subject change, not once per call", () => {
    const test = session();

    test.session.follow(pane({ home: HOME }));
    test.session.follow(pane({ home: HOME }));

    expect(test.notifications).toHaveLength(1);

    test.session.follow(pane({ home: HOME, agentId: "agent-bo" }));

    expect(test.notifications).toHaveLength(2);

    test.session.clear();

    expect(test.notifications).toHaveLength(3);
    expect(test.session.identity()?.agentId).toBe("agent-window");
  });
});
