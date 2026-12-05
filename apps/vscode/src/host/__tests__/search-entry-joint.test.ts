// @vitest-environment jsdom
/**
 * The joint entry chain for the search page in the editor shell.
 *
 * `./search-page-link.test.ts` drives the host half over its own recorder, and
 * `../../webview/__tests__/search-page-container.test.tsx` drives the document
 * half over a recording port. Both are deliberately half of a conversation.
 * This file joins them: the command the palette calls opens the page, the page's
 * link is built for that page, the document posts one search, the host answers
 * it from the engine, and the answer is drawn by the document's own state.
 *
 * Two frames are pinned end to end:
 *
 * 1. **A confirmed window.** `haruyuki.openSearch` -> the entry's scope and its
 *    three params -> the page link for `search` -> one `search.page.request` ->
 *    `core.invoke` with the message-search capability and the panel's confirmed
 *    scope -> one `search.page.result` -> a result row on screen.
 * 2. **A panel with no confirmed binding.** The same path answers the document
 *    with `search.page.failed` and never calls the engine.
 *
 * The editor is not started. The command table is a map this file fills the way
 * `extension.ts` fills `vscode.commands`, the page link is the real one, and the
 * core, feed and posting surfaces are fakes. Where this file stops is the
 * controller's `open` -> panel-host seam: the fake opener builds the same page
 * link the panel host builds, rather than booting a webview panel.
 */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { MESSAGE_SEARCH_CAPABILITY, type CommandCall, type CommandReply } from "@haruyuki/core";
import { createTranslator, type PageId } from "@haruyuki/ui";

import { COMMAND_OPEN_SEARCH } from "../../shared/channels.js";
import {
  readSearchPageAnswer,
  SearchPageContainer,
  type SearchPageOutboundMessage,
  type SearchPagePort,
} from "../../webview/search-page-container.js";
import type { ConversationFeed, ConversationIdentity } from "../conversation-feed.js";
import type { CoreHost } from "../core-host.js";
import { createPageLink } from "../page-link.js";
import type { DisplayPrefsPublished, StatusMessage } from "../panel-messages.js";
import type { PanelLink } from "../panel.js";
import { createPagePosters } from "../page-posters.js";
import { createSearchCommand } from "../search-command.js";
import type { SearchEntryController, SearchEntryScope } from "../search-entry.js";
import { canonicalHomeKey } from "../settings-first-tier.js";

/* ------------------------------------------------------------------------- */
/* Fakes and fixtures                                                        */
/* ------------------------------------------------------------------------- */

/** The engine home the fake workspace serves. */
const HOME = "J:\\\\engine-home";

/** The pair the host confirmed for the panel. */
const PAIR: ConversationIdentity = { agentId: "agent-a", conversationId: "default" };

/** The confirmed place the command opens the page at. */
const SCOPE: SearchEntryScope = {
  home: HOME,
  agentId: PAIR.agentId,
  conversationId: PAIR.conversationId,
};

/** The sentence the host writes when a panel has no confirmed conversation. */
const NO_BINDING_TEXT = "The search has no confirmed conversation to run on.";

/** The documents a command can open, as the panel host names one. */
const SEARCH_INSTANCE = "search-1";

/** One command call, as the recorder keeps it. */
interface Opened {
  readonly pageId: PageId;
  readonly params: Readonly<Record<string, unknown>>;
}

/** One successful command reply. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** One engine answer with a single readable user message. */
function engineAnswer(text: string): unknown {
  return {
    success: true,
    results: [
      {
        message_id: "message-1",
        created_at: "2026-01-01T00:00:00.000Z",
        agent_id: PAIR.agentId,
        conversation_id: PAIR.conversationId,
        message_type: "user_message",
        content: text,
      },
    ],
  };
}

/**
 * Build the narrow controller slice the search entry reads.
 *
 * @returns the four facts of a window that is confirmed and settled
 */
function confirmedController(): SearchEntryController {
  return {
    focused: () => SCOPE,
    connection: () => ({ home: canonicalHomeKey(HOME), phase: "connected" }),
    selectedAgent: () => PAIR.agentId,
    activeConversation: () => SCOPE,
  };
}

/** Everything one case drives, as one object. */
interface Harness {
  /** The editor's command table, as activation fills it. */
  readonly commands: Map<string, () => void>;
  /** Every open the command asked for. */
  readonly opened: Opened[];
  /** The command route to the engine child. */
  readonly invoke: ReturnType<typeof vi.fn>;
  /** Every message the page link posted into the panel. */
  readonly posted: Record<string, unknown>[];
  /** The page link the fake opener built, once the command ran. */
  readonly link: () => PanelLink | null;
  /** The document's channel, wired to the real page link. */
  readonly port: SearchPagePort;
}

/**
 * Build one window's worth of the chain.
 *
 * @param options the pair the host confirmed for the panel, or `null` before one
 * @returns the command table, the recorder and the document's channel
 */
function harness(options: { readonly identity: ConversationIdentity | null }): Harness {
  const posted: Record<string, unknown>[] = [];
  const listeners = new Set<(message: unknown) => void>();
  const opened: Opened[] = [];
  const links = new Map<PageId, Map<string, PanelLink>>();

  let link: PanelLink | null = null;

  const invoke = vi.fn(async (_call: CommandCall): Promise<CommandReply> =>
    answered(engineAnswer("the needle in the haystack")),
  );

  const core = {
    onFrame: () => () => undefined,
    onStatus: () => () => undefined,
    invoke,
    sessionRequest: () => undefined,
    announce: () => undefined,
  } as unknown as CoreHost;

  const feed = {
    identity: options.identity,
    settled: true,
    resolve: async () => undefined,
    adopt: () => undefined,
    subscribe: () => () => undefined,
    publish: () => undefined,
  } as unknown as ConversationFeed;

  const concrete = {
    webview: {
      postMessage(message: unknown): void {
        posted.push(message as Record<string, unknown>);

        for (const listener of [...listeners]) listener(message);
      },
    },
  } as unknown as Parameters<typeof createPageLink>[2];

  const deps = {
    core,
    conversation: feed,
    prefs: { set: () => undefined },
    log: { write: () => undefined, event: vi.fn() } as never,
    statusPosters: createPagePosters<StatusMessage>(),
    prefsPosters: createPagePosters<DisplayPrefsPublished>(),
    links,
    publishDisplayPrefs: () => undefined,
    lastStatus: () => null,
    rememberStatus: () => undefined,
    handleAction: () => undefined,
  };

  /**
   * Stand in for the controller's own `open` and the panel host's build: this
   * is the one seam the file does not exercise for real, so it does exactly
   * what that seam does -- register the page's link for the page that opened.
   *
   * @param pageId the page the command opened
   * @param params the scope the command handed it
   */
  const openPage = (pageId: PageId, params: Readonly<Record<string, unknown>>): void => {
    opened.push({ pageId, params });
    link = createPageLink(
      deps,
      {
        announcementOf: () => null,
        applyDisplayPrefsChange: () => undefined,
        actionOf: () => null,
      },
      concrete,
      pageId,
      SEARCH_INSTANCE,
    );
  };

  const commands = new Map<string, () => void>();
  commands.set(
    COMMAND_OPEN_SEARCH,
    createSearchCommand(confirmedController(), openPage, () => undefined),
  );

  const port: SearchPagePort = {
    post(message: SearchPageOutboundMessage): void {
      link?.receive(message);
    },
    subscribe(listener: (message: unknown) => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };

  return { commands, opened, invoke, posted, link: () => link, port };
}

/**
 * Submit one query through the page's own field and button.
 *
 * @param user the user session driving the document
 * @param t the document's translator
 * @param query the text to type
 */
async function submit(
  user: ReturnType<typeof userEvent.setup>,
  t: ReturnType<typeof createTranslator>,
  query: string,
): Promise<void> {
  await user.type(screen.getByRole("searchbox", { name: t("page.search.label") }), query);
  await user.click(screen.getByRole("button", { name: t("page.search.submit") }));
}

/**
 * Every posted message of one kind.
 *
 * @param posted everything the page link posted
 * @param kind the frame kind to keep
 * @returns the frames of that kind
 */
function framesOf(
  posted: readonly Record<string, unknown>[],
  kind: string,
): Record<string, unknown>[] {
  return posted.filter((message) => message["kind"] === kind);
}

/* ------------------------------------------------------------------------- */
/* 4. The command to the answer                                              */
/* ------------------------------------------------------------------------- */

describe("the search command to a drawn result", () => {
  it("opens the page at the confirmed scope, searches, and draws the answer", async () => {
    const test = harness({ identity: PAIR });
    const t = createTranslator("en");

    expect(test.commands.get(COMMAND_OPEN_SEARCH)).toBeTypeOf("function");

    test.commands.get(COMMAND_OPEN_SEARCH)?.();

    // The entry handed the existing opener the page and exactly the three ids
    // that made the scope.
    expect(test.opened).toEqual([
      {
        pageId: "search",
        params: { home: HOME, agentId: PAIR.agentId, conversationId: PAIR.conversationId },
      },
    ]);
    expect(test.link()).not.toBeNull();

    const user = userEvent.setup();

    render(createElement(SearchPageContainer, { t, port: test.port }));

    // Opening the page reads nothing: the document asks only when a reader does.
    expect(test.invoke).not.toHaveBeenCalled();

    await submit(user, t, "needle");

    expect(await screen.findByText("the needle in the haystack")).toBeTruthy();

    expect(test.invoke).toHaveBeenCalledTimes(1);
    expect(test.invoke).toHaveBeenCalledWith({
      capability: MESSAGE_SEARCH_CAPABILITY,
      body: { query: "needle", search_mode: "fts", limit: 10 },
      runtime: { agent_id: PAIR.agentId, conversation_id: PAIR.conversationId },
    });

    // The answer the document was given is the frame its own reader accepts, so
    // the document's state is the result arm, not a dropped unreadable frame.
    const results = framesOf(test.posted, "search.page.result");

    expect(results).toHaveLength(1);

    const answer = readSearchPageAnswer(results[0]);

    expect(answer).toMatchObject({
      kind: "search.page.result",
      reading: {
        hits: [
          {
            agentId: PAIR.agentId,
            conversationId: PAIR.conversationId,
            messageId: "message-1",
            createdAt: "2026-01-01T00:00:00.000Z",
            snippet: "the needle in the haystack",
          },
        ],
      },
    });

    test.link()?.dispose();
  });
});

/* ------------------------------------------------------------------------- */
/* 5. A panel with no confirmed binding                                      */
/* ------------------------------------------------------------------------- */

describe("a search page whose panel has no confirmed binding", () => {
  it("answers the document with a failure and never calls the engine", async () => {
    const test = harness({ identity: null });
    const t = createTranslator("en");

    test.commands.get(COMMAND_OPEN_SEARCH)?.();

    expect(test.opened).toHaveLength(1);
    expect(test.link()).not.toBeNull();

    const user = userEvent.setup();

    render(createElement(SearchPageContainer, { t, port: test.port }));

    await submit(user, t, "needle");

    expect(await screen.findByText(NO_BINDING_TEXT)).toBeTruthy();

    // Nothing was sent to the engine: a search without a scope would cost a
    // round trip to learn a fact the host already knew.
    expect(test.invoke).not.toHaveBeenCalled();

    const failures = framesOf(test.posted, "search.page.failed");

    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({
      kind: "search.page.failed",
      message: NO_BINDING_TEXT,
    });

    // The host files a missing binding under its general failure reason, not
    // under the closed-channel one; the page draws the host's sentence either
    // way and only an engine refusal takes the refusal heading.
    expect(failures[0]?.["reason"]).toBe("error");

    test.link()?.dispose();
  });
});
