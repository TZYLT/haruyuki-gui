/**
 * The hidden-record entry: the page subject guard a maintenance command needs.
 *
 * The settings page shows the records of the conversation pane it follows, so
 * the entry refuses a pair that pane does not name rather than opening the page
 * and hoping. Every accepted entry carries a token of its own, because the page
 * treats the same token drawn twice as one landing and moves nobody.
 */

import { describe, expect, it } from "vitest";

import { createRecordsEntry } from "../maintenance-records-entry.js";

const AGENT = "agent-ada";
const CONVERSATION = "conv-1";

describe("createRecordsEntry", () => {
  /** One entry over a fixed page subject, recording what it opened. */
  function entryOf(options: {
    readonly active?: { agentId: string; conversationId: string } | null;
    readonly fail?: boolean;
  }) {
    const opened: { section: string; request: string }[] = [];
    const entry = createRecordsEntry({
      activeScope: () => options.active ?? null,
      openSettings: (params) => {
        if (options.fail === true) throw new Error("the page host is gone");

        opened.push(params);
      },
    });

    return { entry, opened };
  }

  it("opens the record route for the conversation the settings page follows", () => {
    const { entry, opened } = entryOf({ active: { agentId: AGENT, conversationId: CONVERSATION } });

    expect(entry.open(AGENT, CONVERSATION)).toBe(true);
    expect(opened).toHaveLength(1);
    expect(opened[0]?.section).toBe("records");
    expect(opened[0]?.request).toContain(AGENT);
  });

  it("mints a new request token for every accepted entry", () => {
    const { entry, opened } = entryOf({ active: { agentId: AGENT, conversationId: CONVERSATION } });

    entry.open(AGENT, CONVERSATION);
    entry.open(AGENT, CONVERSATION);

    expect(opened).toHaveLength(2);
    expect(opened[0]?.request).not.toBe(opened[1]?.request);
  });

  it("refuses to open another conversation's records", () => {
    const { entry, opened } = entryOf({ active: { agentId: AGENT, conversationId: "conv-2" } });

    expect(entry.open(AGENT, CONVERSATION)).toBe(false);
    expect(opened).toHaveLength(0);
  });

  it("refuses when no page subject is confirmed", () => {
    const { entry, opened } = entryOf({ active: null });

    expect(entry.open(AGENT, CONVERSATION)).toBe(false);
    expect(opened).toHaveLength(0);
  });

  it("reports a page host that threw rather than claiming the page opened", () => {
    const { entry } = entryOf({
      active: { agentId: AGENT, conversationId: CONVERSATION },
      fail: true,
    });

    expect(entry.open(AGENT, CONVERSATION)).toBe(false);
  });
});
