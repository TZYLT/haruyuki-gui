// @vitest-environment jsdom
/**
 * The desktop mounts for the three wired domain pages.
 *
 * Four kinds of fact are pinned here. The **wiring**: each mount drives the real
 * container over the real transport and puts the pane's claim into the payload it
 * sends. The **honesty**: a pane with no claim never sends a request and never
 * draws an empty list -- search states the failure, memory states the dropped
 * link, topics states the route's `not-claimed` refusal. The **widening**: the
 * search widening travels only when the host says the reader asked for it. And
 * the **table**: three definitions point at these mounts while schedule and dream
 * keep the shared not-wired bodies, every page is single-instance, and an unknown
 * page id resolves to nothing.
 *
 * The bridge is a fake throughout, so no preload, engine or main process is
 * involved, and the shared page bodies are the real ones.
 */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { MessageSearchSnippet } from "@haruyuki/core";
import {
  createDockPageRegistry,
  dreamPage,
  memoryPage,
  PAGE_IDS,
  schedulePage,
  searchPage,
  topicsPage,
  type PageProps,
} from "@haruyuki/ui";

vi.mock("../boot.js", () => ({
  boot: {
    theme: { mode: "light", contrast: "normal" },
    fontScale: "md",
    locale: "en",
    panel: null,
    crash: null,
    bridge: { appVersion: "0.0.0", bridgeVersion: "1", frameProtocolVersion: 1 },
    identity: null,
  },
  shellBridge: { invoke: () => Promise.resolve(undefined), on: () => () => undefined },
}));

import { MESSAGE_SEARCH_CHANNEL } from "../../shared/channels/message-search.js";
import {
  MemoryDomainPageMount,
  SearchDomainPageMount,
  TopicsDomainPageMount,
  type DomainPageBridgeSurface,
  type DomainPageClaim,
  type DomainPagePane,
} from "../domain-page-mounts.js";
import { MEMORY_TRANSPORT_CHANNEL } from "../memory-transport.js";
import {
  DESKTOP_DOMAIN_PAGES,
  desktopSchedulePage,
  desktopSearchPage,
  desktopDreamPage,
  desktopMemoryPage,
  desktopTopicsPage,
} from "../pending-page-host.js";
import { TOPIC_TRANSPORT_CHANNELS } from "../topic-transport.js";

/* ------------------------------------------------------------------------- */
/* Fakes and fixtures                                                        */
/* ------------------------------------------------------------------------- */

/** The pane these pages draw for. */
const PANE: DomainPagePane = {
  homeId: "home-a",
  agentId: "agent-a",
  conversationId: "conversation-1",
  generation: 1,
  link: { status: "connected" },
};

/** The claim presenting that pane. */
const CLAIM: DomainPageClaim = {
  token: "claim-1",
  agentId: "agent-a",
  conversationId: "conversation-1",
};

/** One bridge call, as a case checks it after the fact. */
interface BridgeCall {
  readonly channel: string;
  readonly payload: unknown;
}

/**
 * Build a bridge that answers every call from `answer`.
 *
 * @param answer the reply for a channel and payload
 * @returns the bridge and the calls it recorded
 */
function fakeBridge(answer: (channel: string, payload: unknown) => unknown): {
  readonly bridge: DomainPageBridgeSurface;
  readonly calls: readonly BridgeCall[];
} {
  const calls: BridgeCall[] = [];

  return {
    bridge: {
      invoke: (channel, payload) => {
        calls.push({ channel, payload });

        return Promise.resolve(answer(channel, payload));
      },
    },
    calls,
  };
}

/** The snippet projection a host with the data plane would inject. */
function snippetOf(): MessageSearchSnippet {
  return { text: "a matching passage", truncated: false, reason: null };
}

/** One page's frame props, with the fields these cases do not vary. */
function pageProps(): PageProps {
  return {
    instanceId: "instance-1",
    params: {},
    active: true,
    visible: true,
    setTitle: () => undefined,
    setBadge: () => undefined,
    openPage: () => "opened",
    close: () => undefined,
  };
}

/** One search answer with one addressable hit. */
const SEARCH_REPLY = {
  ok: true,
  reading: {
    hits: [
      {
        triple: {
          agentId: "agent-a",
          conversationId: "conversation-1",
          messageId: "message-1",
        },
        createdAt: "2026-01-01T00:00:00Z",
        raw: { message_type: "user_message" },
      },
    ],
    empty: false,
    hidden: 0,
    unattributed: 0,
  },
} as const;

/** One memory list answer with one text file. */
const MEMORY_LIST_REPLY = {
  ok: true,
  operation: "list",
  reading: {
    entries: [{ path: "notes.md", isSystem: false, description: null, size: 12, kind: "markdown" }],
    total: 1,
    truncated: false,
    memfsEnabled: null,
  },
} as const;

/** One topic blocks answer for the pane's conversation. */
const TOPIC_BLOCKS_REPLY = {
  ok: true,
  reading: {
    mode: "blocks",
    conversationId: "conversation-1",
    contextMessageCount: 2,
    blocks: [],
  },
} as const;

/* ------------------------------------------------------------------------- */
/* The mounts                                                                */
/* ------------------------------------------------------------------------- */

describe("the search mount", () => {
  it("sends the query with the pane's claim and draws the answer", async () => {
    const { bridge, calls } = fakeBridge(() => SEARCH_REPLY);

    render(
      <SearchDomainPageMount
        bridge={bridge}
        pane={PANE}
        claimOf={() => CLAIM}
        snippetOf={snippetOf}
      />,
    );

    const user = userEvent.setup();

    await user.type(screen.getByLabelText("Search query"), "haru");
    await user.keyboard("{Enter}");

    expect(await screen.findByText("a matching passage")).toBeTruthy();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.channel).toBe(MESSAGE_SEARCH_CHANNEL);
    expect(calls[0]?.payload).toMatchObject({ query: "haru", claim: CLAIM });
    // The widening is the host's statement, and the host made none here.
    expect(calls[0]?.payload).not.toHaveProperty("all_agents");
  });

  it("states the missing claim instead of sending a request", async () => {
    const { bridge, calls } = fakeBridge(() => SEARCH_REPLY);

    render(<SearchDomainPageMount bridge={bridge} pane={PANE} claimOf={() => null} />);

    const user = userEvent.setup();

    await user.type(screen.getByLabelText("Search query"), "haru");
    await user.keyboard("{Enter}");

    expect(
      await screen.findByText("Haruyuki could not connect to restore this conversation."),
    ).toBeTruthy();
    expect(calls).toHaveLength(0);
  });

  it("widens only when the host states the reader asked to", async () => {
    const { bridge, calls } = fakeBridge(() => SEARCH_REPLY);

    render(
      <SearchDomainPageMount
        bridge={bridge}
        pane={PANE}
        claimOf={() => CLAIM}
        snippetOf={snippetOf}
        allAgents
      />,
    );

    const user = userEvent.setup();

    await user.type(screen.getByLabelText("Search query"), "haru");
    await user.keyboard("{Enter}");

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]?.payload).toMatchObject({ all_agents: true });
  });
});

describe("the memory mount", () => {
  it("reads the folder with the pane's claim and draws the entry", async () => {
    const { bridge, calls } = fakeBridge(() => MEMORY_LIST_REPLY);

    render(<MemoryDomainPageMount bridge={bridge} pane={PANE} claimOf={() => CLAIM} />);

    expect(await screen.findByText("notes.md")).toBeTruthy();
    expect(calls[0]?.channel).toBe(MEMORY_TRANSPORT_CHANNEL);
    expect(calls[0]?.payload).toMatchObject({ operation: "list", claim: CLAIM });
  });

  it("reports a missing claim as a dropped link and reads nothing", async () => {
    const { bridge, calls } = fakeBridge(() => MEMORY_LIST_REPLY);

    render(<MemoryDomainPageMount bridge={bridge} pane={PANE} claimOf={() => null} />);

    expect(await screen.findByTestId("memory-disconnected")).toBeTruthy();
    expect(calls).toHaveLength(0);
  });
});

describe("the topics mount", () => {
  it("reads the chosen shape with the pane's claim", async () => {
    const { bridge, calls } = fakeBridge(() => TOPIC_BLOCKS_REPLY);

    render(<TopicsDomainPageMount bridge={bridge} pane={PANE} claimOf={() => CLAIM} />);

    expect(await screen.findByRole("button", { name: "Blocks" })).toBeTruthy();
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    expect(calls[0]?.channel).toBe(TOPIC_TRANSPORT_CHANNELS.list);
    expect(calls[0]?.payload).toMatchObject({ mode: "blocks", claim: CLAIM });
  });

  it("states the missing claim through the route's refusal", async () => {
    const { bridge, calls } = fakeBridge(() => TOPIC_BLOCKS_REPLY);

    render(<TopicsDomainPageMount bridge={bridge} pane={PANE} claimOf={() => null} />);

    expect(await screen.findByText("the pane holds no verified claim yet")).toBeTruthy();
    // The claim-less transport answers locally, so the real bridge saw nothing.
    expect(calls).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------------- */
/* The placement table                                                       */
/* ------------------------------------------------------------------------- */

describe("the desktop domain page table", () => {
  it("places the wired pages on the real mounts and keeps the unwired ones", () => {
    expect(DESKTOP_DOMAIN_PAGES.map((page) => page.id)).toEqual([
      "search",
      "schedule",
      "memory",
      "topics",
      "dream",
    ]);

    for (const page of DESKTOP_DOMAIN_PAGES) {
      expect(PAGE_IDS).toContain(page.id);
      expect(page.zone).toBe("main");
    }

    // The three pages with a route and a container point at the desktop mounts.
    expect(desktopSearchPage.component).not.toBe(searchPage.component);
    expect(desktopMemoryPage.component).not.toBe(memoryPage.component);
    expect(desktopTopicsPage.component).not.toBe(topicsPage.component);

    // The two without a data layer keep the shared explicit not-wired bodies.
    expect(desktopSchedulePage.component).toBe(schedulePage.component);
    expect(desktopDreamPage.component).toBe(dreamPage.component);
  });

  it("keeps each page single-instance", () => {
    for (const page of [desktopSearchPage, desktopMemoryPage, desktopTopicsPage]) {
      expect(page.allowMultiple).toBe(false);
      expect(page.instanceKey).toBeUndefined();
    }
  });

  it("does not answer an unknown page id", () => {
    const registry = createDockPageRegistry();

    for (const page of DESKTOP_DOMAIN_PAGES) registry.register(page);

    expect(registry.get("search")?.component).toBe(desktopSearchPage.component);
    expect(registry.get("no-such-page")).toBeUndefined();
  });

  it("mounts the search page itself, not its not-wired body", async () => {
    const SearchPage = desktopSearchPage.component;

    render(<SearchPage {...pageProps()} />);

    // The real mount draws the shared search form; the not-wired body would
    // draw the catalogue's unavailable sentence instead.
    expect(await screen.findByLabelText("Search query")).toBeTruthy();
    expect(screen.queryByText("Conversation search is not available in this version.")).toBeNull();
  });
});
