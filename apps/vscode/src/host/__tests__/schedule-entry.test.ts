/**
 * The schedule page's host entry: from the window's confirmed conversation to
 * the one shared page, and the refusals for a window with no engine, no home, no
 * Agent or no conversation.
 *
 * The controller and the page channel are doubles. The four scope facts are
 * values a case sets, and the channel is a one-instance host: it records what it
 * was asked for, and answers "revealed" when the same params arrive twice. What
 * the cases pin is that the entry opens exactly the scope the workspace scope
 * confirmed, opens nothing when the scope confirmed none, and never asks for a
 * second tab.
 */

import { describe, expect, it } from "vitest";

import type { PageId } from "@haruyuki/ui";

import type { ShellLog } from "../log.js";
import {
  createScheduleEntry,
  type ScheduleEntryConnection,
  type ScheduleEntryController,
  type ScheduleEntryScope,
} from "../schedule-entry.js";
import { canonicalHomeKey } from "../settings-first-tier.js";

const HOME = "J:\\\\engine-home";
const OTHER_HOME = "J:\\\\other-home";
const AGENT = "agent-ada";
const OTHER_AGENT = "agent-grace";
const CONVERSATION = "conv-1";

/** The confirmed scope every "normal" case opens. */
const SCOPE: ScheduleEntryScope = { home: HOME, agentId: AGENT, conversationId: CONVERSATION };

/** A connected engine serving the canonical spelling of {@link HOME}. */
const CONNECTED: ScheduleEntryConnection = { home: canonicalHomeKey(HOME), phase: "connected" };

/** A log that keeps the lines a case asserts on. */
function recordingLog(): ShellLog & { readonly events: [string, unknown][] } {
  const events: [string, unknown][] = [];

  return {
    events,
    write: () => undefined,
    event: (code, fields) => {
      events.push([code, fields]);
    },
    failure: (code) => {
      events.push([code, undefined]);
    },
    show: () => undefined,
    droppedLines: 0,
  };
}

/** What the fake controller answers; an absent member takes the normal value. */
interface FakeFacts {
  readonly focused?: ScheduleEntryScope | null;
  readonly focusedThrows?: boolean;
  readonly connection?: ScheduleEntryConnection;
  readonly agent?: string | null;
  readonly active?: ScheduleEntryScope | null;
  readonly factsThrow?: boolean;
}

/**
 * Build the narrow controller slice over fixed facts.
 *
 * The normal values are the ones a healthy window reports, so a case overrides
 * only the fact it is about. `active` defaults to the confirmed scope the way a
 * conversation tab opened on an explicit pair reports it.
 *
 * @param facts the values this case answers
 * @returns the controller double, and the order it was asked in
 */
function createFakeController(
  facts: FakeFacts = {},
): ScheduleEntryController & { readonly reads: readonly string[] } {
  const reads: string[] = [];
  const connection = facts.connection ?? CONNECTED;
  const agent = facts.agent === undefined ? AGENT : facts.agent;
  const active = facts.active === undefined ? SCOPE : facts.active;

  return {
    reads,
    focused() {
      reads.push("focused");

      if (facts.focusedThrows === true) throw new Error("the workspace scope is gone");

      return facts.focused === undefined ? SCOPE : facts.focused;
    },
    connection() {
      reads.push("connection");

      if (facts.factsThrow === true) throw new Error("the connection is gone");

      return connection;
    },
    selectedAgent() {
      reads.push("selectedAgent");

      if (facts.factsThrow === true) throw new Error("the selection is gone");

      return agent;
    },
    activeConversation() {
      reads.push("activeConversation");

      if (facts.factsThrow === true) throw new Error("the panel host is gone");

      return active;
    },
  };
}

/** One request the page channel carried. */
interface Asked {
  readonly pageId: PageId;
  readonly params: Readonly<Record<string, unknown>>;
}

/**
 * A page channel that behaves like the panel host for a page opened once.
 *
 * A first open creates the tab; an open at the same params reveals it; an open
 * at different params re-fills the one tab. Two tabs can never exist, which is
 * what "opened once" means for a page with no instance rule.
 *
 * @param options `throws` makes every open fail the way a disposed host does
 * @returns the requests, the tab count and the reveal count
 */
function createFakePageChannel(options: { readonly throws?: boolean } = {}) {
  const asked: Asked[] = [];
  const tabs: Readonly<Record<string, unknown>>[] = [];
  let reveals = 0;

  return {
    asked,
    get tabCount(): number {
      return tabs.length;
    },
    get reveals(): number {
      return reveals;
    },
    openPage(pageId: PageId, params: Readonly<Record<string, unknown>>): void {
      asked.push({ pageId, params });

      if (options.throws === true) throw new Error("the panel host rejected the page");

      const first = tabs[0];

      if (first === undefined) {
        tabs.push(params);

        return;
      }

      if (sameParams(first, params)) {
        reveals += 1;

        return;
      }

      tabs[0] = params;
    },
  };
}

/** Whether two param records carry the same keys and values. */
function sameParams(
  left: Readonly<Record<string, unknown>>,
  right: Readonly<Record<string, unknown>>,
): boolean {
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();

  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key, index) => key === rightKeys[index] && left[key] === right[key])
  );
}

/** Open once through a fresh entry over the given facts and channel. */
function openOnce(
  facts: FakeFacts,
  channel: ReturnType<typeof createFakePageChannel>,
  log = recordingLog(),
) {
  return createScheduleEntry({
    controller: createFakeController(facts),
    openPage: channel.openPage,
    log,
  }).open();
}

describe("createScheduleEntry", () => {
  it("opens the shared schedule page at the conversation the window confirmed", () => {
    const channel = createFakePageChannel();
    const log = recordingLog();
    const entry = createScheduleEntry({
      controller: createFakeController({ focused: SCOPE }),
      openPage: channel.openPage,
      log,
    });

    expect(entry.open()).toEqual({ kind: "opened", page: "schedule", scope: SCOPE });

    expect(channel.asked).toHaveLength(1);
    expect(channel.asked[0]?.pageId).toBe("schedule");
    expect(channel.asked[0]?.params).toEqual({
      home: HOME,
      agentId: AGENT,
      conversationId: CONVERSATION,
    });
    // Exactly the three confirmed facts: this entry adds no widening flag, and a
    // task belonging to another Agent can only be requested somewhere that names
    // one.
    expect(Object.keys(channel.asked[0]?.params ?? {}).sort()).toEqual([
      "agentId",
      "conversationId",
      "home",
    ]);
    expect(channel.tabCount).toBe(1);
    expect(log.events.map(([code]) => code)).toEqual(["SCHEDULE_ENTRY_OPENED"]);
  });

  it("opens the scope the workspace decided, not the one the other facts would name", () => {
    const channel = createFakePageChannel();
    // Every narrower fact names the other Agent: only `focused` is the decision.
    const controller = createFakeController({
      focused: SCOPE,
      agent: OTHER_AGENT,
      active: { ...SCOPE, agentId: OTHER_AGENT },
    });

    const outcome = createScheduleEntry({ controller, openPage: channel.openPage }).open();

    expect(outcome).toEqual({ kind: "opened", page: "schedule", scope: SCOPE });
    expect(controller.reads).toEqual(["focused"]);
  });

  it("re-opens the same conversation as a reveal, never as a second tab", () => {
    const channel = createFakePageChannel();
    const entry = createScheduleEntry({
      controller: createFakeController({ focused: SCOPE }),
      openPage: channel.openPage,
    });

    const first = entry.open();
    const second = entry.open();

    expect(first).toEqual({ kind: "opened", page: "schedule", scope: SCOPE });
    expect(second).toEqual({ kind: "opened", page: "schedule", scope: SCOPE });
    expect(channel.asked).toHaveLength(2);
    // The same instance, so the host reveals it: no column, no split marker and
    // no minted id differ between the two requests.
    expect(channel.asked[1]?.params).toEqual(channel.asked[0]?.params);
    expect(channel.tabCount).toBe(1);
    expect(channel.reveals).toBe(1);
  });

  it("reports no engine and opens nothing", () => {
    const channel = createFakePageChannel();
    const log = recordingLog();

    const outcome = openOnce(
      { focused: null, connection: { home: canonicalHomeKey(HOME), phase: "disconnected" } },
      channel,
      log,
    );

    expect(outcome).toMatchObject({ kind: "unavailable", code: "NO_ENGINE" });
    expect(channel.asked).toHaveLength(0);
    expect(log.events).toEqual([
      ["SCHEDULE_ENTRY_UNAVAILABLE", { page: "schedule", reason: "NO_ENGINE" }],
    ]);
  });

  it("reports no conversation in front and opens nothing", () => {
    const channel = createFakePageChannel();

    const outcome = openOnce({ focused: null, active: null }, channel);

    expect(outcome).toMatchObject({ kind: "unavailable", code: "NO_CONVERSATION" });
    expect(channel.asked).toHaveLength(0);
  });

  it("reports no home and opens nothing", () => {
    const empty = createFakePageChannel();
    const unserved = createFakePageChannel();

    const withoutHome = openOnce(
      { focused: null, connection: { home: "", phase: "connected" } },
      empty,
    );
    const anotherEngine = openOnce(
      {
        focused: null,
        connection: { home: canonicalHomeKey(OTHER_HOME), phase: "connected" },
        active: SCOPE,
      },
      unserved,
    );

    expect(withoutHome).toMatchObject({ kind: "unavailable", code: "NO_HOME" });
    expect(anotherEngine).toMatchObject({ kind: "unavailable", code: "NO_HOME" });
    expect(empty.asked).toHaveLength(0);
    expect(unserved.asked).toHaveLength(0);
  });

  it("reports no Agent and opens nothing", () => {
    const channel = createFakePageChannel();

    const outcome = openOnce({ focused: null, agent: null, active: null }, channel);

    expect(outcome).toMatchObject({ kind: "unavailable", code: "NO_AGENT" });
    expect(channel.asked).toHaveLength(0);
  });

  it("refuses a window whose Agent and front conversation disagree", () => {
    const channel = createFakePageChannel();

    const outcome = openOnce(
      { focused: null, agent: AGENT, active: { ...SCOPE, agentId: OTHER_AGENT } },
      channel,
    );

    expect(outcome).toMatchObject({ kind: "unavailable", code: "SCOPE_UNSETTLED" });
    expect(channel.asked).toHaveLength(0);
  });

  it("refuses a scope that every fact agrees on but the scope itself could not confirm", () => {
    const channel = createFakePageChannel();

    const outcome = openOnce({ focused: null }, channel);

    expect(outcome).toMatchObject({ kind: "unavailable", code: "SCOPE_UNSETTLED" });
    expect(channel.asked).toHaveLength(0);
  });

  it("explains every refusal with a non-empty English detail and opens nothing", () => {
    const cases: readonly {
      readonly facts: FakeFacts;
      readonly code: string;
    }[] = [
      {
        facts: {
          focused: null,
          connection: { home: canonicalHomeKey(HOME), phase: "disconnected" },
        },
        code: "NO_ENGINE",
      },
      {
        facts: { focused: null, connection: { home: "", phase: "connected" } },
        code: "NO_HOME",
      },
      {
        facts: {
          focused: null,
          connection: { home: canonicalHomeKey(OTHER_HOME), phase: "connected" },
          active: SCOPE,
        },
        code: "NO_HOME",
      },
      { facts: { focused: null, agent: null, active: null }, code: "NO_AGENT" },
      { facts: { focused: null, active: null }, code: "NO_CONVERSATION" },
      {
        facts: { focused: null, agent: AGENT, active: { ...SCOPE, agentId: OTHER_AGENT } },
        code: "SCOPE_UNSETTLED",
      },
      { facts: { focused: null }, code: "SCOPE_UNSETTLED" },
    ];

    for (const { facts, code } of cases) {
      const channel = createFakePageChannel();
      const outcome = openOnce(facts, channel);

      expect(outcome).toMatchObject({ kind: "unavailable", code });
      expect(channel.asked).toHaveLength(0);

      if (outcome.kind !== "unavailable") throw new Error("expected an unavailable outcome");

      // One lowercase English sentence the caller may log, never a page opened
      // over a scope nobody confirmed.
      expect(outcome.detail.length).toBeGreaterThan(0);
      expect(outcome.detail).toMatch(/^[a-z][a-z0-9 ,.'-]*$/);
    }
  });

  it("reports a scope reader that threw instead of crashing the command", () => {
    const channel = createFakePageChannel();
    const log = recordingLog();

    const outcome = openOnce({ focusedThrows: true }, channel, log);

    expect(outcome).toEqual({ kind: "failed", code: "SCOPE_UNREADABLE" });
    expect(channel.asked).toHaveLength(0);
    expect(log.events.map(([code]) => code)).toEqual(["SCHEDULE_ENTRY_SCOPE_FAILED"]);
  });

  it("reports a fact reader that threw instead of opening a page at a half-read scope", () => {
    const channel = createFakePageChannel();
    const log = recordingLog();

    const outcome = openOnce({ focused: null, factsThrow: true }, channel, log);

    expect(outcome).toEqual({ kind: "failed", code: "SCOPE_UNREADABLE" });
    expect(channel.asked).toHaveLength(0);
    // Each of the three facts is read and each throws, so each is logged.
    expect(log.events.map(([code]) => code)).toEqual([
      "SCHEDULE_ENTRY_FACTS_FAILED",
      "SCHEDULE_ENTRY_FACTS_FAILED",
      "SCHEDULE_ENTRY_FACTS_FAILED",
    ]);
  });

  it("reports an opener that threw instead of crashing the command", () => {
    const channel = createFakePageChannel({ throws: true });
    const log = recordingLog();

    const outcome = openOnce({ focused: SCOPE }, channel, log);

    expect(outcome).toEqual({ kind: "failed", code: "OPEN_FAILED" });
    expect(log.events.map(([code]) => code)).toEqual(["SCHEDULE_ENTRY_OPEN_FAILED"]);
  });
});
