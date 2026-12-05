/**
 * The topics page's host entry: from the window's confirmed conversation to the
 * one shared page, and the refusals for a window with no engine, no home, no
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
  createTopicEntry,
  type TopicEntryConnection,
  type TopicEntryController,
  type TopicEntryScope,
} from "../topic-entry.js";
import { canonicalHomeKey } from "../settings-first-tier.js";

const HOME = "J:\\\\engine-home";
const OTHER_HOME = "J:\\\\other-home";
const AGENT = "agent-ada";
const OTHER_AGENT = "agent-grace";
const CONVERSATION = "conv-1";

/** The confirmed scope every "normal" case opens. */
const SCOPE: TopicEntryScope = { home: HOME, agentId: AGENT, conversationId: CONVERSATION };

/** A connected engine serving the canonical spelling of {@link HOME}. */
const CONNECTED: TopicEntryConnection = { home: canonicalHomeKey(HOME), phase: "connected" };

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
  readonly focused?: TopicEntryScope | null;
  readonly focusedThrows?: boolean;
  readonly connection?: TopicEntryConnection;
  readonly agent?: string | null;
  readonly active?: TopicEntryScope | null;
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
): TopicEntryController & { readonly reads: readonly string[] } {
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

/** The keys every open request must carry, and no others. */
const PARAM_KEYS = ["agentId", "conversationId", "home"];

/** Open once through a fresh entry over the given facts and channel. */
function openOnce(
  facts: FakeFacts,
  channel: ReturnType<typeof createFakePageChannel>,
  log = recordingLog(),
) {
  return createTopicEntry({
    controller: createFakeController(facts),
    openPage: channel.openPage,
    log,
  }).open();
}

describe("createTopicEntry", () => {
  it("opens the shared topics page at the conversation the window confirmed", () => {
    const channel = createFakePageChannel();
    const log = recordingLog();
    const entry = createTopicEntry({
      controller: createFakeController({ focused: SCOPE }),
      openPage: channel.openPage,
      log,
    });

    expect(entry.open()).toEqual({ kind: "opened", page: "topics", scope: SCOPE });

    expect(channel.asked).toHaveLength(1);
    expect(channel.asked[0]?.pageId).toBe("topics");
    expect(channel.asked[0]?.params).toEqual({
      home: HOME,
      agentId: AGENT,
      conversationId: CONVERSATION,
    });
    // Exactly the three confirmed facts: this entry adds no widening flag, and a
    // cross-Agent index can only be requested somewhere that names one.
    expect(Object.keys(channel.asked[0]?.params ?? {}).sort()).toEqual(PARAM_KEYS);
    expect(channel.tabCount).toBe(1);
    expect(log.events.map(([code]) => code)).toEqual(["TOPICS_ENTRY_OPENED"]);
  });

  it("opens the scope the workspace decided, not the one the other facts would name", () => {
    const channel = createFakePageChannel();
    // Every narrower fact names the other Agent: only `focused` is the decision.
    const controller = createFakeController({
      focused: SCOPE,
      agent: OTHER_AGENT,
      active: { ...SCOPE, agentId: OTHER_AGENT },
    });

    const outcome = createTopicEntry({ controller, openPage: channel.openPage }).open();

    expect(outcome).toEqual({ kind: "opened", page: "topics", scope: SCOPE });
    expect(controller.reads).toEqual(["focused"]);
  });

  it("re-opens the same conversation as a reveal, never as a second tab", () => {
    const channel = createFakePageChannel();
    const entry = createTopicEntry({
      controller: createFakeController({ focused: SCOPE }),
      openPage: channel.openPage,
    });

    const first = entry.open();
    const second = entry.open();

    expect(first).toEqual({ kind: "opened", page: "topics", scope: SCOPE });
    expect(second).toEqual({ kind: "opened", page: "topics", scope: SCOPE });
    expect(channel.asked).toHaveLength(2);
    // The same instance, so the host reveals it: no column, no split marker and
    // no minted id differ between the two requests.
    expect(channel.asked[1]?.params).toEqual(channel.asked[0]?.params);
    expect(channel.tabCount).toBe(1);
    expect(channel.reveals).toBe(1);
  });

  it("re-opens a different conversation in the same tab with the new scope", () => {
    const channel = createFakePageChannel();
    const entry = createTopicEntry({
      controller: createFakeController({ focused: SCOPE }),
      openPage: channel.openPage,
    });

    const other = { ...SCOPE, conversationId: "conv-2" };
    const second = createTopicEntry({
      controller: createFakeController({ focused: other }),
      openPage: channel.openPage,
    });

    expect(entry.open()).toMatchObject({ kind: "opened" });
    expect(second.open()).toEqual({ kind: "opened", page: "topics", scope: other });
    // One page, re-filled: the index read for the old conversation must not stay
    // on screen under the new one.
    expect(channel.tabCount).toBe(1);
    expect(channel.reveals).toBe(0);
  });

  it("reports no engine and opens nothing", () => {
    const channel = createFakePageChannel();
    const log = recordingLog();

    const outcome = openOnce(
      { focused: null, connection: { home: canonicalHomeKey(HOME), phase: "disconnected" } },
      channel,
      log,
    );

    expect(outcome).toMatchObject({
      kind: "unavailable",
      code: "NO_ENGINE",
      detail: "the engine is not connected, so no conversation's topics can be read yet",
    });
    expect(channel.asked).toHaveLength(0);
    expect(log.events).toEqual([
      ["TOPICS_ENTRY_UNAVAILABLE", { page: "topics", reason: "NO_ENGINE" }],
    ]);
  });

  it("reports no conversation in front and opens nothing", () => {
    const channel = createFakePageChannel();

    const outcome = openOnce({ focused: null, active: null }, channel);

    expect(outcome).toMatchObject({
      kind: "unavailable",
      code: "NO_CONVERSATION",
      detail: "no confirmed conversation tab is in front",
    });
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
    expect(anotherEngine).toMatchObject({
      kind: "unavailable",
      code: "NO_HOME",
      detail: "the conversation tab belongs to another engine home",
    });
    expect(empty.asked).toHaveLength(0);
    expect(unserved.asked).toHaveLength(0);
  });

  it("reports no Agent and opens nothing", () => {
    const channel = createFakePageChannel();

    const outcome = openOnce({ focused: null, agent: null, active: null }, channel);

    expect(outcome).toMatchObject({
      kind: "unavailable",
      code: "NO_AGENT",
      detail: "the window has not selected an agent yet",
    });
    expect(channel.asked).toHaveLength(0);
  });

  it("refuses a window whose Agent and front conversation disagree", () => {
    const channel = createFakePageChannel();

    const outcome = openOnce(
      { focused: null, agent: AGENT, active: { ...SCOPE, agentId: OTHER_AGENT } },
      channel,
    );

    expect(outcome).toMatchObject({
      kind: "unavailable",
      code: "SCOPE_UNSETTLED",
      detail: "the window's agent and the conversation in front do not agree",
    });
    expect(channel.asked).toHaveLength(0);
  });

  it("refuses a scope that every fact agrees on but the scope itself could not confirm", () => {
    const channel = createFakePageChannel();

    const outcome = openOnce({ focused: null }, channel);

    expect(outcome).toMatchObject({
      kind: "unavailable",
      code: "SCOPE_UNSETTLED",
      detail: "the workspace scope could not be confirmed right now",
    });
    expect(channel.asked).toHaveLength(0);
  });

  it("reports a scope reader that threw instead of crashing the command", () => {
    const channel = createFakePageChannel();
    const log = recordingLog();

    const outcome = openOnce({ focusedThrows: true }, channel, log);

    expect(outcome).toEqual({ kind: "failed", code: "SCOPE_UNREADABLE" });
    expect(channel.asked).toHaveLength(0);
    expect(log.events.map(([code]) => code)).toEqual(["TOPICS_ENTRY_SCOPE_FAILED"]);
  });

  it("reports a fact reader that threw instead of opening a page at a half-read scope", () => {
    const channel = createFakePageChannel();
    const log = recordingLog();

    const outcome = openOnce({ focused: null, factsThrow: true }, channel, log);

    expect(outcome).toEqual({ kind: "failed", code: "SCOPE_UNREADABLE" });
    expect(channel.asked).toHaveLength(0);
    // Each of the three facts is read and each throws, so each is logged.
    expect(log.events.map(([code]) => code)).toEqual([
      "TOPICS_ENTRY_FACTS_FAILED",
      "TOPICS_ENTRY_FACTS_FAILED",
      "TOPICS_ENTRY_FACTS_FAILED",
    ]);
  });

  it("reports an opener that threw instead of crashing the command", () => {
    const channel = createFakePageChannel({ throws: true });
    const log = recordingLog();

    const outcome = openOnce({ focused: SCOPE }, channel, log);

    expect(outcome).toEqual({ kind: "failed", code: "OPEN_FAILED" });
    expect(log.events.map(([code]) => code)).toEqual(["TOPICS_ENTRY_OPEN_FAILED"]);
  });
});
