/**
 * The order a document hears two facts in, and the copy it gets of the second.
 *
 * What this file pins
 *   A document that announces itself is told which conversation it shows before
 *   it is told that conversation's skills, and it is told the skills again on
 *   every announcement because a fresh document has no copy of them. The host
 *   states its list on the announcement rather than on a change, so the order
 *   and the repeat are the only things keeping the first frame from being
 *   posted behind the binding it is filed under, or not posted at all.
 *
 * What a case may go red on
 *   - a skills state posted before the identity that scopes it;
 *   - a second announcement that opens another subscription instead of
 *     repeating the state the link already holds.
 *
 * The chain is the shipped one: the real page link, its real conversation
 * channel and the real skills connector, with a core that records the webview
 * messages each document received.
 */

import type { CommandReply } from "@haruyuki/core";
import type { SendOutcome } from "@haruyuki/ui";
import { describe, expect, it, vi } from "vitest";

import type { ConversationFeed } from "../conversation-feed.js";
import type { CoreHost } from "../core-host.js";
import { createPagePosters } from "../page-posters.js";
import { createPageLink } from "../page-link.js";
import type { DisplayPrefsPublished, StatusMessage } from "../panel-messages.js";
import type { PanelLink } from "../panel.js";
import { createPanelReloadSync } from "../reload-sync.js";

/** The pair this host confirmed for the conversation page. */
const PAIR = { agentId: "agent-a", conversationId: "conv-1" } as const;

/** The activation the document was opened against. */
const ACTIVATION = { home: "home-a", generation: 1 } as const;

/** The reply every command gets in this file. */
const OK: CommandReply = { ok: true, completion: "answered", data: { output: "reloaded" } };

/** One message a document announced itself with. */
const READY = { kind: "ready", appVersion: "1.0.0", bridgeVersion: "1" };

/**
 * Open one document over a core whose conversation is already settled.
 *
 * @returns the document, the messages it received, and the link behind it
 */
function openDocument(): {
  readonly posted: Array<Record<string, unknown>>;
  readonly link: PanelLink;
} {
  const links = new Map<"conversation", Map<string, PanelLink>>();
  const posted: Array<Record<string, unknown>> = [];

  const core = {
    onFrame: () => () => undefined,
    onStatus: () => () => undefined,
    invoke: vi.fn(async () => OK),
    sessionRequest: () => true,
    announce: () => undefined,
  } as unknown as CoreHost;

  const feed = {
    identity: PAIR,
    settled: true,
    resolve: async () => undefined,
    adopt: () => undefined,
    subscribe: () => () => undefined,
    publish: () => undefined,
  } as unknown as ConversationFeed;

  createPageLink(
    {
      core,
      conversation: feed,
      prefs: { set: () => undefined },
      log: { write: () => undefined, event: () => undefined } as never,
      statusPosters: createPagePosters<StatusMessage>(),
      prefsPosters: createPagePosters<DisplayPrefsPublished>(),
      links,
      publishDisplayPrefs: () => undefined,
      lastStatus: () => null,
      rememberStatus: () => undefined,
      handleAction: () => undefined,
      reloadSync: createPanelReloadSync(vi.fn()),
      draftActivation: () => ({ home: ACTIVATION.home, generation: ACTIVATION.generation }),
      chat: {
        send: async (): Promise<SendOutcome> => ({ kind: "accepted" }),
        stop: () => undefined,
        readDraft: async () => null,
        writeDraft: async () => undefined,
      },
    },
    {
      announcementOf: () => ({ appVersion: "1.0.0", bridgeVersion: "1" }),
      applyDisplayPrefsChange: () => undefined,
      actionOf: () => null,
    },
    {
      webview: {
        postMessage(message: unknown): void {
          posted.push(message as Record<string, unknown>);
        },
      },
    } as never,
    "conversation",
    "panel-1",
  );

  const link = links.get("conversation")?.get("panel-1");

  if (link === undefined) throw new Error("the link did not register itself");

  posted.length = 0;

  return { posted, link };
}

/** @param posted the messages one document received @returns their kinds, in order */
function kinds(posted: readonly Record<string, unknown>[]): string[] {
  return posted.map((message) => String(message["kind"]));
}

describe("a document that announces itself", () => {
  it("hears the conversation it shows before that conversation's skills", () => {
    // Red when: the order is flipped, which lands the first skills state in a
    // document that does not yet know what pair it is drawing.
    const document = openDocument();

    document.link.receive(READY);

    const order = kinds(document.posted);

    expect(order).toContain("conversation.identity");
    expect(order).toContain("skills.state");
    expect(order.indexOf("conversation.identity")).toBeLessThan(order.indexOf("skills.state"));
  });

  it("hears the state again on a later announcement, without a second subscription", () => {
    // Red when: a rebuilt or reloaded document is told nothing because its
    // link believes the state was already posted.
    const document = openDocument();

    document.link.receive(READY);

    const first = document.posted.filter((message) => message["kind"] === "skills.state").length;

    expect(first).toBe(1);

    document.link.receive(READY);

    const states = document.posted.filter((message) => message["kind"] === "skills.state");

    expect(states).toHaveLength(2);

    // The same facts, stated again: a later sequence, but the binding and the
    // reading are the ones the first copy carried.
    expect(states[1]?.["agentId"]).toBe(states[0]?.["agentId"]);
    expect(states[1]?.["conversationId"]).toBe(states[0]?.["conversationId"]);
    expect(Number(states[1]?.["seq"])).toBeGreaterThan(Number(states[0]?.["seq"]));
  });
});
