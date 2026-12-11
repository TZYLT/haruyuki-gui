/**
 * The page directions the link now builds, as a document reaches them.
 *
 * `./page-directions.ts` replaced six near-identical blocks inside the page link, so
 * the registration is only correct if a real `createPageLink` still hands each page's
 * frames to that page's direction and releases it with the document. These cases drive
 * the real link for the two families this change added:
 *
 * - the schedule page's request reaches the schedule link with the pair the host
 *   confirmed, and its binding is stated on an announcement and on arrival;
 * - the conversation page's mounted document receives the one pointer the window's
 *   channel was holding for its pair, and a second ready statement does not replay it.
 *
 * A page that is neither hands the frame nowhere: the directions for the other pages
 * are `null`, which is what keeps one document from answering another's family.
 */

import { DREAM_CAPABILITIES, type CommandCall, type CommandReply } from "@haruyuki/core";
import type { PageId, SendOutcome } from "@haruyuki/ui";
import { describe, expect, it, vi } from "vitest";

import { conversationRevealReadyMessage } from "../../shared/conversation-reveal-messages.js";
import type { ConversationFeed } from "../conversation-feed.js";
import type { CoreHost } from "../core-host.js";
import { createPageLink } from "../page-link.js";
import type { PageLinkDeps } from "../page-link.js";
import { createPagePosters } from "../page-posters.js";
import type { DisplayPrefsPublished, StatusMessage } from "../panel-messages.js";
import type { PanelLink } from "../panel.js";
import type { SearchHitWiring } from "../search-hit-wiring.js";
import { createSearchHitWiring } from "../search-hit-wiring.js";
import { createSearchScopeWiring, type SearchScopeWiring } from "../search-scope-wiring.js";

/** The pair every document in these cases is opened for. */
const PAIR = { agentId: "agent-a", conversationId: "conv-1" } as const;

/** The home the fake runtime serves. */
const HOME = "J:/engine-home";

/** One refused command: enough for a page to answer with its binding stamp. */
const REFUSED: CommandReply = { ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE" };

/** One document a case opened through the real link. */
interface Document {
  readonly posted: Array<Record<string, unknown>>;
  readonly link: PanelLink;
}

/**
 * The host one document is opened in.
 *
 * @param options the search wiring to hand the link, when a case needs one
 * @returns a way to open one document of one page, and the invoke spy
 */
function createHost(
  options: {
    readonly searchHits?: SearchHitWiring;
    readonly searchScope?: SearchScopeWiring;
    readonly reply?: (call: CommandCall) => CommandReply;
    readonly observeSchedule?: PageLinkDeps["observeSchedule"];
    readonly observeDream?: PageLinkDeps["observeDream"];
    readonly documentVisible?: PageLinkDeps["documentVisible"];
  } = {},
) {
  const invoke = vi.fn(async (call: CommandCall): Promise<CommandReply> =>
    options.reply === undefined ? REFUSED : options.reply(call),
  );
  const links = new Map<PageId, Map<string, PanelLink>>();

  const core = {
    onFrame: () => () => undefined,
    onStatus: () => () => undefined,
    invoke,
    sessionRequest: () => undefined,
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

  /**
   * Open one document of one page through the real link.
   *
   * @param pageId the page the document draws
   * @param key this document's instance key
   * @returns the document and its link
   */
  function open(pageId: "schedule" | "conversation" | "search" | "dream", key: string): Document {
    const posted: Array<Record<string, unknown>> = [];
    const concrete = {
      active: true,
      webview: {
        postMessage(message: unknown): void {
          posted.push(message as Record<string, unknown>);
        },
      },
    } as unknown as Parameters<typeof createPageLink>[2];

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
        chat: {
          send: async (): Promise<SendOutcome> => ({ kind: "accepted" }),
          stop: () => undefined,
          readDraft: async () => null,
          writeDraft: async () => undefined,
        },
        ...(options.searchHits === undefined ? {} : { searchHits: options.searchHits }),
        ...(options.searchScope === undefined ? {} : { searchScope: options.searchScope }),
        ...(options.documentVisible === undefined
          ? {}
          : { documentVisible: options.documentVisible }),
        ...(options.observeSchedule === undefined
          ? {}
          : { observeSchedule: options.observeSchedule }),
        ...(options.observeDream === undefined ? {} : { observeDream: options.observeDream }),
      },
      {
        announcementOf: (raw: unknown) =>
          typeof raw === "object" && raw !== null && (raw as { kind?: unknown }).kind === "boot"
            ? { appVersion: "1.0.0", bridgeVersion: "1" }
            : null,
        applyDisplayPrefsChange: () => undefined,
        actionOf: () => null,
      },
      concrete,
      pageId,
      key,
    );

    const link = links.get(pageId)?.get(key);

    if (link === undefined) throw new Error("the link did not register itself");

    return { posted, link };
  }

  return { open, invoke };
}

/** @param document one opened document @returns the schedule binding frames it heard */
function bindingsOf(document: Document): Array<Record<string, unknown>> {
  return document.posted.filter((frame) => frame["kind"] === "schedule.page.binding");
}

/** @param document one opened document @returns the reveal pointers it heard */
function pointersOf(document: Document): Array<Record<string, unknown>> {
  return document.posted.filter((frame) => frame["kind"] === "conversation.reveal.message");
}

/** Let the command path's promises settle. */
async function flush(): Promise<void> {
  for (let round = 0; round < 6; round += 1) await Promise.resolve();
}

describe("the schedule page's direction, through the link", () => {
  it("answers a request under the pair the host confirmed", async () => {
    const host = createHost();
    const document = host.open("schedule", "schedule-1");

    document.link.receive({ kind: "schedule.page.request", requestId: "r1", action: "list" });
    await flush();

    expect(host.invoke).toHaveBeenCalledTimes(1);

    const answer = document.posted.find((frame) => frame["kind"] === "schedule.page.answer");

    expect(answer).toMatchObject({
      requestId: "r1",
      binding: { agentId: PAIR.agentId, conversationId: PAIR.conversationId },
    });
  });

  it("states the binding on an announcement and on arrival", async () => {
    const host = createHost();
    const document = host.open("schedule", "schedule-1");

    // On arrival: the panel link states what it already knows to the new document.
    expect(bindingsOf(document)).toHaveLength(1);

    document.posted.length = 0;
    document.link.receive({ kind: "boot", appVersion: "1.0.0", bridgeVersion: "1" });
    await flush();

    expect(bindingsOf(document)).toHaveLength(1);
  });

  it("hands no schedule frame to a conversation document", async () => {
    const host = createHost();
    const document = host.open("conversation", "conversation-1");

    document.link.receive({ kind: "schedule.page.request", requestId: "r1", action: "list" });
    await flush();

    expect(host.invoke).not.toHaveBeenCalled();
    expect(document.posted.filter((frame) => frame["kind"] === "schedule.page.answer")).toEqual([]);
  });
});

describe("the conversation page's pointer, through the link", () => {
  /** One window wiring over a runtime that is never read in these cases. */
  function wiring(): SearchHitWiring {
    return createSearchHitWiring({
      workspace: {
        connection: () => ({ home: HOME, generation: 1, phase: "connected" }),
        invoke: async () => REFUSED,
      },
      home: () => HOME,
      invoke: async () => REFUSED,
      generation: () => 1,
      confirm: async () => true,
      openConversation: () => undefined,
    });
  }

  it("delivers the pointer the channel held for its pair, once", async () => {
    const searchHits = wiring();
    const host = createHost({ searchHits });
    const document = host.open("conversation", "conversation-1");

    // The opener proves a message before the document exists, so the pointer waits.
    searchHits.reveal.hold({
      agentId: PAIR.agentId,
      conversationId: PAIR.conversationId,
      messageId: "message-3",
      generation: 1,
    });

    expect(pointersOf(document)).toHaveLength(0);

    // The document says it is mounted; the link hands the pointer over.
    document.link.receive(conversationRevealReadyMessage());

    expect(pointersOf(document)).toHaveLength(1);

    expect(pointersOf(document)[0]).toMatchObject({
      agentId: PAIR.agentId,
      conversationId: PAIR.conversationId,
      messageId: "message-3",
    });

    document.posted.length = 0;
    document.link.receive(conversationRevealReadyMessage());

    expect(pointersOf(document)).toHaveLength(0);
    expect(searchHits.reveal.pendingCount()).toBe(0);
  });

  it("attaches nothing when the window has no search wiring", async () => {
    const host = createHost();
    const document = host.open("conversation", "conversation-1");

    document.link.receive(conversationRevealReadyMessage());
    await flush();

    expect(pointersOf(document)).toHaveLength(0);
  });
});

describe("the search page's scope, through the link", () => {
  /** One window policy over a settled home, with no whole-home permission. */
  function scope(): SearchScopeWiring {
    return createSearchScopeWiring({
      source: {
        connection: () => ({ home: HOME, generation: 1, phase: "connected" }),
        invoke: async () =>
          ({ ok: true, completion: "answered", data: { success: true, results: [] } }) as never,
      },
      binding: () => PAIR,
      permissions: null,
      confirm: async () => true,
      open: async () => ({ status: "opened" }),
    });
  }

  it("refuses a stated widening with the policy's own sentence", async () => {
    const host = createHost({ searchScope: scope() });
    const document = host.open("search", "search-1");

    document.link.receive({
      kind: "search.page.request",
      requestId: "search-1",
      query: "needle",
      allAgents: true,
    });

    const failed = document.posted.find((frame) => frame["kind"] === "search.page.failed");

    // The link received the policy through the page's own deps, and the policy had
    // no host permission to grant: nothing is sent and the reader is told so.
    expect(failed).toMatchObject({ requestId: "search-1", reason: "refused" });
    expect(host.invoke).not.toHaveBeenCalled();
  });
});

describe("the dream page's direction, through the link", () => {
  /** One successful dream-status answer. */
  const STATUS: CommandReply = {
    ok: true,
    completion: "answered",
    data: {
      success: true,
      status: { enabled: true, running: null, nextEligibleAt: null, lastRun: null },
    },
  };

  it("hands a status reading to the notification half with the document's visibility", async () => {
    const seen: {
      readonly status: unknown;
      readonly scope: unknown;
      readonly visible: boolean;
    }[] = [];
    const host = createHost({
      reply: () => STATUS,
      documentVisible: () => true,
      observeDream: (status, scope, visible) => {
        seen.push({ status, scope, visible });
      },
    });
    const document = host.open("dream", "dream-1");

    document.link.receive({ kind: "dream.page.read", requestId: "r1", reading: "status" });

    await vi.waitFor(() => {
      expect(seen).toHaveLength(1);
    });

    expect(seen[0]).toEqual({
      status: { enabled: true, running: null, nextEligibleAt: null, lastRun: null },
      scope: { agentId: PAIR.agentId, conversationId: PAIR.conversationId },
      visible: true,
    });
  });

  it("reports an unknown visibility as not visible", async () => {
    const seen: boolean[] = [];
    const host = createHost({
      reply: () => STATUS,
      observeDream: (_status, _scope, visible) => {
        seen.push(visible);
      },
    });
    const document = host.open("dream", "dream-1");

    document.link.receive({ kind: "dream.page.read", requestId: "r1", reading: "status" });

    await vi.waitFor(() => {
      expect(seen).toHaveLength(1);
    });

    expect(seen).toEqual([false]);
  });

  it("hands no dream frame to another page's document", async () => {
    const seen: unknown[] = [];
    const host = createHost({
      reply: () => STATUS,
      observeDream: (status) => {
        seen.push(status);
      },
    });
    const document = host.open("schedule", "schedule-1");

    document.link.receive({ kind: "dream.page.read", requestId: "r1", reading: "status" });

    // The schedule document's link has no dream direction, and a dream frame is
    // handed nowhere: give the voided flow a turn, then assert it stayed silent.
    await flush();

    expect(seen).toEqual([]);
  });
});
