// @vitest-environment jsdom
/**
 * The joint entry chain for the five desktop domain pages.
 *
 * `./domain-page-mounts.test.tsx` pins each mount over a hand-made claim and
 * bridge, and the page table's own suite pins that the definitions point at
 * those mounts. Neither answers the question this file asks: a page taken from
 * the registered definition -- the object the frame actually draws -- reads
 * through the *host* it composes for itself, under a claim the host issued from
 * the window's verified selection.
 *
 * Three links of that chain are pinned here, in the order a reader meets them:
 *
 * 1. **The first screen.** Mounting a registered definition asks the bridge for
 *    its claim, then issues the page's own opening read (the memory folder, the
 *    topic blocks, the schedule list, the dream status) carrying that claim. The
 *    search page is the deliberate exception: it opens idle and reads only when
 *    the reader submits, and the submission still carries the claim.
 * 2. **No claim.** A window whose bind is refused must not send a page request
 *    at all, and every page must draw the fact instead of an empty surface.
 * 3. **A late answer.** When the claim under which a read was sent is replaced
 *    before the answer lands, the old answer must not become the page's state:
 *    the pane keeps drawing the scope it moved to.
 *
 * The bridge is a fake throughout and the selection is a store this file
 * controls, so no preload, engine or main process is involved; the page bodies,
 * the host composition and the transports are the real ones.
 */

import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { bridgeInvoke, selection } = vi.hoisted(() => {
  interface SelectionState {
    home: string;
    agentId: string;
    conversationId: string;
  }

  const initial: SelectionState = {
    home: "home-a",
    agentId: "agent-a",
    conversationId: "conversation-1",
  };

  let current: SelectionState = initial;
  const listeners = new Set<() => void>();

  /** Tell every subscriber the snapshot it now reads has changed. */
  function publish(): void {
    for (const listener of [...listeners]) listener();
  }

  return {
    bridgeInvoke: vi.fn(),
    selection: {
      subscribe(listener: () => void): () => void {
        listeners.add(listener);

        return () => {
          listeners.delete(listener);
        };
      },
      get(): SelectionState {
        return current;
      },
      set(next: Partial<SelectionState>): void {
        current = { ...current, ...next };
        publish();
      },
      reset(): void {
        current = initial;
        publish();
      },
    },
  };
});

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
  shellBridge: { invoke: bridgeInvoke, on: () => () => undefined },
}));

vi.mock("../workspace-selection.js", async () => {
  const React = await import("react");

  return {
    useWorkspaceSelection: () =>
      React.useSyncExternalStore(selection.subscribe, selection.get, selection.get),
  };
});

vi.mock("../runtime-wiring.js", () => ({
  engineReady: {
    subscribe: () => () => undefined,
    get: () => true,
  },
}));

import {
  dreamPage,
  memoryPage,
  schedulePage,
  searchPage,
  topicsPage,
  type DockPageDefinition,
  type PageProps,
} from "@haruyuki/ui";

import { BRIDGE_CHANNEL_NAMES, CONVERSATION_HISTORY_CHANNEL } from "../../shared/bridge.js";
import { DREAM_RUN_CHANNEL } from "../../shared/channels/dream.js";
import { MESSAGE_SEARCH_CHANNEL } from "../../shared/channels/message-search.js";
import { SCHEDULE_RUN_CHANNEL } from "../../shared/channels/schedule.js";
import { DREAM_PAGE_NO_CLAIM_SENTENCE } from "../dream-page-container.js";
import { MEMORY_TRANSPORT_CHANNEL } from "../memory-transport.js";
import {
  DESKTOP_DOMAIN_PAGES,
  desktopDreamPage,
  desktopMemoryPage,
  desktopSchedulePage,
  desktopSearchPage,
  desktopTopicsPage,
} from "../pending-page-host.js";
import { dropMessageAnchor, messageAnchorSnapshot } from "../open-at-message.js";
import { SCHEDULE_CLAIM_UNAVAILABLE } from "../schedule-page-state.js";
import { TOPIC_TRANSPORT_CHANNELS } from "../topic-transport.js";

/* ------------------------------------------------------------------------- */
/* Fakes and fixtures                                                        */
/* ------------------------------------------------------------------------- */

/** The token the fake bind hands the first claim of a window. */
const CLAIM_TOKEN = "claim-token";

/** The claim the host composes from the mocked selection and that token. */
const CLAIM = {
  token: CLAIM_TOKEN,
  agentId: "agent-a",
  conversationId: "conversation-1",
} as const;

/** The sentence the catalogue owns for a page with no link to the engine. */
const NO_LINK_SENTENCE = "Haruyuki could not connect to restore this conversation.";

/** One bridge call, as a case filters it after the fact. */
interface BridgeCall {
  readonly channel: string;
  readonly payload: unknown;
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

/**
 * Read the operation a request names.
 *
 * @param payload the request the page sent
 * @returns the operation, or `null` when the payload names none
 */
function operationOf(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;

  const operation = (payload as Record<string, unknown>)["operation"];

  return typeof operation === "string" ? operation : null;
}

/**
 * Read the claim a request carried.
 *
 * @param payload the request the page sent
 * @returns the claim, or `null` when the payload carried none
 */
function claimOf(payload: unknown): { readonly token?: unknown } | null {
  if (typeof payload !== "object" || payload === null) return null;

  const claim = (payload as Record<string, unknown>)["claim"];

  return typeof claim === "object" && claim !== null
    ? (claim as { readonly token?: unknown })
    : null;
}

/** Every bridge call, in order, as `[channel, payload]` pairs. */
function bridgeCalls(): readonly (readonly [string, unknown])[] {
  return bridgeInvoke.mock.calls.map((call) => [call[0] as string, call[1]]);
}

/**
 * Every call on one channel, excluding the bind traffic this file's host issues.
 *
 * A claim is a pane fact, not a page request: the cases about "no request left
 * the window" must not count it.
 *
 * @param channel the channel a page's transport uses
 * @returns the calls that carried a page request on it
 */
function requestsOn(channel: string): readonly BridgeCall[] {
  return bridgeCalls()
    .filter(([sent]) => sent === channel)
    .map(([, payload]) => ({ channel, payload }));
}

/* One search answer with one addressable hit. */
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

/** One memory list answer naming one text file. */
function memoryAnswer(path: string): unknown {
  return {
    ok: true,
    operation: "list",
    reading: {
      entries: [{ path, isSystem: false, description: null, size: 12, kind: "markdown" }],
      total: 1,
      truncated: false,
      memfsEnabled: null,
    },
  };
}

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

/** One scheduled-task record in the shape the route forwards. */
const SCHEDULE_LIST_REPLY = {
  ok: true,
  operation: "list",
  reading: {
    tasks: [
      {
        id: "task-1",
        name: "Daily report",
        cron: "0 9 * * *",
        timezone: "Asia/Shanghai",
        type: "prompt",
        target: { kind: "new", hidden: false },
        permission: "standard",
        status: "active",
        pausedReason: null,
        nextRunAt: { state: "derived", at: "2026-12-06T01:00:00Z", readVia: "list" },
      },
    ],
  },
} as const;

/** The dream status reading a healthy route forwards. */
const DREAM_STATUS_READING = {
  enabled: true,
  running: null,
  nextEligibleAt: "2026-12-06T00:00:00.000Z",
  lastRun: null,
} as const;

/** The dream settings reading a healthy route forwards. */
const DREAM_SETTINGS_READING = {
  agentId: "agent-a",
  enabled: true,
  maxPerRun: 5_000,
  tiers: { shallow: true, deep: false },
} as const;

/** One queued dream note. */
const DREAM_NOTE_READING = {
  id: "note-1",
  text: "Remember the release",
  author: "user",
  createdAt: 1_700_000_100_000,
  lastOutcome: null,
} as const;

/**
 * Answer one dream request by the operation it names.
 *
 * @param payload the request the page sent
 * @returns the route's answer for that operation
 */
function answerDream(payload: unknown): unknown {
  switch (operationOf(payload)) {
    case "readStatus":
      return { ok: true, operation: "readStatus", reading: DREAM_STATUS_READING };
    case "readSettings":
      return { ok: true, operation: "readSettings", reading: DREAM_SETTINGS_READING };
    case "readNotes":
      return { ok: true, operation: "readNotes", reading: [DREAM_NOTE_READING] };
    default:
      return {
        ok: false,
        code: "invalid-request",
        detail: "unexpected operation",
        engineText: null,
      };
  }
}

/**
 * Answer one page request on a domain channel, excluding the bind traffic.
 *
 * @param channel the channel the call named
 * @param payload the request, when the call carried one
 * @returns the answer a healthy route would give
 */
function answerDomain(channel: string, payload: unknown): unknown {
  switch (channel) {
    case MESSAGE_SEARCH_CHANNEL:
      return SEARCH_REPLY;
    case MEMORY_TRANSPORT_CHANNEL:
      return memoryAnswer("notes.md");
    case TOPIC_TRANSPORT_CHANNELS.list:
      return TOPIC_BLOCKS_REPLY;
    case SCHEDULE_RUN_CHANNEL:
      return operationOf(payload) === "list" ? SCHEDULE_LIST_REPLY : undefined;
    case DREAM_RUN_CHANNEL:
      return answerDream(payload);
    default:
      return undefined;
  }
}

/**
 * The healthy bridge: a claim for the verified selection and a route answer.
 *
 * @param channel the channel the call named
 * @param payload the request, when the call carried one
 * @returns the reply the host would receive
 */
function healthyBridge(channel: string, payload: unknown): unknown {
  if (channel === BRIDGE_CHANNEL_NAMES.conversationBind) {
    const bind = payload as { readonly kind?: unknown } | undefined;

    if (bind?.kind === "release") return { ok: true };

    return { ok: true, token: CLAIM_TOKEN };
  }

  return answerDomain(channel, payload);
}

beforeEach(() => {
  bridgeInvoke.mockReset();
  selection.reset();
  bridgeInvoke.mockImplementation((channel: string, payload?: unknown) =>
    Promise.resolve(healthyBridge(channel, payload)),
  );
});

/* ------------------------------------------------------------------------- */
/* 1. The first screen of each registered page                               */
/* ------------------------------------------------------------------------- */

describe("the first screen of a page taken from the registry", () => {
  it("issues the memory folder read under the pane's claim", async () => {
    const MemoryPage = desktopMemoryPage.component;

    render(<MemoryPage {...pageProps()} />);

    expect(await screen.findByText("notes.md")).toBeTruthy();

    const lists = requestsOn(MEMORY_TRANSPORT_CHANNEL);

    expect(lists).toHaveLength(1);
    expect(lists[0]?.payload).toMatchObject({ operation: "list", claim: CLAIM });
  });

  it("issues the topic blocks read under the pane's claim", async () => {
    const TopicsPage = desktopTopicsPage.component;

    render(<TopicsPage {...pageProps()} />);

    expect(await screen.findByRole("button", { name: "Blocks" })).toBeTruthy();
    await waitFor(() => expect(requestsOn(TOPIC_TRANSPORT_CHANNELS.list).length).toBe(1));

    expect(requestsOn(TOPIC_TRANSPORT_CHANNELS.list)[0]?.payload).toMatchObject({
      mode: "blocks",
      claim: CLAIM,
    });
  });

  it("issues the schedule list read under the pane's claim", async () => {
    const SchedulePage = desktopSchedulePage.component;

    render(<SchedulePage {...pageProps()} />);

    expect(await screen.findByText("Daily report")).toBeTruthy();

    const lists = requestsOn(SCHEDULE_RUN_CHANNEL).filter(
      (call) => operationOf(call.payload) === "list",
    );

    expect(lists).toHaveLength(1);
    expect(lists[0]?.payload).toMatchObject({
      operation: "list",
      conversationId: "conversation-1",
      claim: CLAIM,
    });
  });

  it("issues the dream status read under the pane's claim", async () => {
    const DreamPage = desktopDreamPage.component;

    render(<DreamPage {...pageProps()} />);

    expect(await screen.findByText("Remember the release")).toBeTruthy();

    const statusReads = requestsOn(DREAM_RUN_CHANNEL).filter(
      (call) => operationOf(call.payload) === "readStatus",
    );

    expect(statusReads.length).toBeGreaterThan(0);

    for (const call of requestsOn(DREAM_RUN_CHANNEL)) {
      expect(call.payload).toMatchObject({ claim: CLAIM });
    }
  });

  it("opens the search page idle and reads only when the reader submits", async () => {
    const SearchPage = desktopSearchPage.component;
    const user = userEvent.setup();

    render(<SearchPage {...pageProps()} />);

    expect(await screen.findByLabelText("Search query")).toBeTruthy();
    await waitFor(() => expect(bridgeInvoke).toHaveBeenCalled());

    // Nothing was searched before the reader asked.
    expect(requestsOn(MESSAGE_SEARCH_CHANNEL)).toHaveLength(0);

    await user.type(screen.getByLabelText("Search query"), "haru");
    await user.keyboard("{Enter}");

    await waitFor(() => expect(requestsOn(MESSAGE_SEARCH_CHANNEL)).toHaveLength(1));

    // The submission travels with the host's claim, and the widening is not
    // stated because the host never stated it.
    expect(requestsOn(MESSAGE_SEARCH_CHANNEL)[0]?.payload).toMatchObject({
      query: "haru",
      claim: CLAIM,
    });
    expect(requestsOn(MESSAGE_SEARCH_CHANNEL)[0]?.payload).not.toHaveProperty("all_agents");
  });
});

/* ------------------------------------------------------------------------- */
/* 2. A pane whose bind was refused                                          */
/* ------------------------------------------------------------------------- */

/** What a claim-less pane must draw instead of an empty surface. */
const NO_CLAIM_SURFACES: Readonly<
  Record<string, { readonly page: DockPageDefinition; readonly expectFailure: () => Promise<void> }>
> = {
  memory: {
    page: desktopMemoryPage,
    expectFailure: async (): Promise<void> => {
      expect(await screen.findByTestId("memory-disconnected")).toBeTruthy();
    },
  },
  topics: {
    page: desktopTopicsPage,
    expectFailure: async (): Promise<void> => {
      expect(await screen.findByText("the pane holds no verified claim yet")).toBeTruthy();
    },
  },
  schedule: {
    page: desktopSchedulePage,
    expectFailure: async (): Promise<void> => {
      expect(await screen.findByText(SCHEDULE_CLAIM_UNAVAILABLE)).toBeTruthy();
    },
  },
  dream: {
    page: desktopDreamPage,
    expectFailure: async (): Promise<void> => {
      expect((await screen.findAllByText(DREAM_PAGE_NO_CLAIM_SENTENCE)).length).toBeGreaterThan(0);
    },
  },
};

describe("a registered page whose bind was refused", () => {
  beforeEach(() => {
    bridgeInvoke.mockReset();
    bridgeInvoke.mockImplementation((channel: string, payload?: unknown) =>
      channel === BRIDGE_CHANNEL_NAMES.conversationBind
        ? Promise.resolve({ ok: false, reason: "refused" })
        : Promise.resolve(answerDomain(channel, payload)),
    );
  });

  it("states the missing claim on every page and sends no page request", async () => {
    for (const [id, surface] of Object.entries(NO_CLAIM_SURFACES)) {
      const Page = surface.page.component;
      const view = render(<Page {...pageProps()} />);

      await surface.expectFailure();

      for (const channel of [
        MEMORY_TRANSPORT_CHANNEL,
        TOPIC_TRANSPORT_CHANNELS.list,
        SCHEDULE_RUN_CHANNEL,
        DREAM_RUN_CHANNEL,
        MESSAGE_SEARCH_CHANNEL,
      ]) {
        expect(requestsOn(channel), `${id} sent a page request on ${channel}`).toHaveLength(0);
      }

      view.unmount();
    }
  });

  it("states the missing claim on the search page when the reader submits", async () => {
    const SearchPage = desktopSearchPage.component;
    const user = userEvent.setup();

    render(<SearchPage {...pageProps()} />);

    await user.type(screen.getByLabelText("Search query"), "haru");
    await user.keyboard("{Enter}");

    expect(
      await screen.findByText("Choose an agent and open a conversation to continue."),
    ).toBeTruthy();
    expect(requestsOn(MESSAGE_SEARCH_CHANNEL)).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------------- */
/* 3. A late answer for a claim that has been replaced                       */
/* ------------------------------------------------------------------------- */

/** One deferred memory list answer, resolved by the case. */
interface DeferredList {
  /** Answer this request with one memory listing. */
  answer(path: string): void;
}

/**
 * Build a bridge whose memory list answers are held until the case releases
 * them, keyed by the claim token the request carried.
 *
 * @returns the bridge implementation and the deferred answers by token
 */
function deferredMemoryBridge(): {
  readonly invoke: (channel: string, payload?: unknown) => Promise<unknown>;
  readonly pending: Map<string, DeferredList>;
} {
  const pending = new Map<string, DeferredList>();

  return {
    pending,
    invoke: (channel, payload) => {
      if (channel === BRIDGE_CHANNEL_NAMES.conversationBind) {
        const bind = payload as { readonly kind?: unknown } | undefined;

        if (bind?.kind === "release") return Promise.resolve({ ok: true });

        return Promise.resolve({ ok: true, token: `claim-${selection.get().conversationId}` });
      }

      if (channel !== MEMORY_TRANSPORT_CHANNEL) {
        return Promise.resolve(answerDomain(channel, payload));
      }

      const token = claimOf(payload)?.token;

      if (typeof token !== "string") {
        return Promise.resolve(memoryAnswer("unclaimed.md"));
      }

      return new Promise((resolve) => {
        pending.set(token, {
          answer(path: string): void {
            resolve(memoryAnswer(path));
          },
        });
      });
    },
  };
}

describe("a late answer for a replaced claim", () => {
  it("does not paint the answer sent under the claim the pane left", async () => {
    const bridge = deferredMemoryBridge();

    bridgeInvoke.mockImplementation(bridge.invoke);

    const MemoryPage = desktopMemoryPage.component;
    const view = render(<MemoryPage {...pageProps()} />);

    // The first claim is issued and its folder read is in flight.
    await waitFor(() => expect(bridge.pending.has("claim-conversation-1")).toBe(true));

    // The pane moves to another conversation, so the host replaces the claim
    // before the first answer arrives.
    selection.set({ conversationId: "conversation-2" });

    await waitFor(() => expect(bridge.pending.has("claim-conversation-2")).toBe(true));

    // The answer for the claim now on screen is what the page draws.
    bridge.pending.get("claim-conversation-2")?.answer("new-session.md");

    expect(await screen.findByText("new-session.md")).toBeTruthy();

    // The first answer lands only now, after the pane moved and after the new
    // reading was drawn. A late answer is not news about the scope on screen.
    await act(async () => {
      bridge.pending.get("claim-conversation-1")?.answer("old-session.md");
      await Promise.resolve();
    });

    expect(screen.queryByText("old-session.md")).toBeNull();
    expect(screen.getByText("new-session.md")).toBeTruthy();

    // The read that became the page's state carried the newer claim.
    const lists = requestsOn(MEMORY_TRANSPORT_CHANNEL);

    expect(lists.map((call) => claimOf(call.payload)?.token)).toEqual([
      "claim-conversation-1",
      "claim-conversation-2",
    ]);

    view.unmount();
  });
});

/* ------------------------------------------------------------------------- */
/* Opening one result                                                        */
/* ------------------------------------------------------------------------- */

/** The sentence the mounted search page states for a message that left the context. */
const EVICTED_SENTENCE = "The anchor message is no longer in the context.";

/** One history page, in the shape the main process parses into blocks. */
function historyPage(
  messageIds: readonly string[],
  hasMore = false,
  cursor: string | null = null,
): unknown {
  return {
    blocks: messageIds.map((messageId) => ({
      id: `${messageId}:text`,
      messageId,
      runId: null,
      role: "user",
      type: "text",
      text: `body of ${messageId}`,
      flavor: "markdown",
      status: "complete",
    })),
    hasMore,
    cursor,
    error: null,
  };
}

/**
 * Render the registered search page with a recorded open verb.
 *
 * @param openPage the frame's open verb
 * @returns the spy the page's panel request reached
 */
function renderSearchPage(openPage: (pageId: string, params?: Record<string, unknown>) => string) {
  const SearchPage = desktopSearchPage.component;

  render(<SearchPage {...pageProps()} openPage={openPage} />);

  return openPage;
}

/**
 * Submit one query and activate the single result row with the keyboard.
 *
 * @param query the query to search for
 */
async function searchAndActivate(query: string): Promise<void> {
  const user = userEvent.setup();

  await user.type(screen.getByLabelText("Search query"), query);
  await user.keyboard("{Enter}");
  await waitFor(() =>
    expect(document.querySelector('[data-message-id="message-1"]')).not.toBeNull(),
  );

  const row = document.querySelector<HTMLElement>('[data-message-id="message-1"]');

  if (row === null) throw new Error("the search row was not drawn");

  row.focus();
  await user.keyboard("{Enter}");
}

describe("activating a search result from the registered page", () => {
  afterEach(() => {
    const pending = messageAnchorSnapshot();

    if (pending !== null) dropMessageAnchor(pending.requestId);
  });

  it("opens the hit's own agent and conversation and hands the pane its anchor", async () => {
    bridgeInvoke.mockImplementation((channel: string, payload?: unknown) =>
      Promise.resolve(
        channel === CONVERSATION_HISTORY_CHANNEL
          ? historyPage(["message-1"])
          : healthyBridge(channel, payload),
      ),
    );
    const openPage = vi.fn(() => "conversation-page-7");

    renderSearchPage(openPage);
    await searchAndActivate("haru");

    await waitFor(() => expect(openPage).toHaveBeenCalledTimes(1));

    // The triple the engine reported is what opens: its own agent, its own
    // conversation, pinned so the window's follow rule is not applied to it.
    expect(openPage).toHaveBeenCalledWith("conversation", {
      agentId: "agent-a",
      conversationId: "conversation-1",
      followsWindow: false,
      title: "conversation-1 (agent-a)",
    });

    // The pane the frame resolved is the one the reveal addresses.
    await waitFor(() =>
      expect(messageAnchorSnapshot()).toMatchObject({
        agentId: "agent-a",
        conversationId: "conversation-1",
        messageId: "message-1",
        instanceId: "conversation-page-7",
      }),
    );
  });

  it("opens a result from a pointer press with the same triple", async () => {
    bridgeInvoke.mockImplementation((channel: string, payload?: unknown) =>
      Promise.resolve(
        channel === CONVERSATION_HISTORY_CHANNEL
          ? historyPage(["message-1"])
          : healthyBridge(channel, payload),
      ),
    );
    const openPage = vi.fn(() => "conversation-page-7");

    renderSearchPage(openPage);

    const user = userEvent.setup();

    await user.type(screen.getByLabelText("Search query"), "haru");
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(document.querySelector('[data-message-id="message-1"]')).not.toBeNull(),
    );

    const row = document.querySelector<HTMLElement>('[data-message-id="message-1"]');

    if (row === null) throw new Error("the search row was not drawn");

    // A pointer press is the same activation as Enter, and it opens once.
    await user.click(row);

    await waitFor(() => expect(openPage).toHaveBeenCalledTimes(1));
    expect(openPage).toHaveBeenCalledWith("conversation", {
      agentId: "agent-a",
      conversationId: "conversation-1",
      followsWindow: false,
      title: "conversation-1 (agent-a)",
    });
    expect(messageAnchorSnapshot()).toMatchObject({
      agentId: "agent-a",
      conversationId: "conversation-1",
      messageId: "message-1",
      instanceId: "conversation-page-7",
    });
  });

  it("joins a repeated activation instead of reading and scrolling twice", async () => {
    let release: ((page: unknown) => void) | null = null;
    bridgeInvoke.mockImplementation((channel: string, payload?: unknown) => {
      if (channel === CONVERSATION_HISTORY_CHANNEL) {
        return new Promise((resolve) => {
          release = resolve;
        });
      }

      return Promise.resolve(healthyBridge(channel, payload));
    });
    const openPage = vi.fn(() => "conversation-page-7");

    renderSearchPage(openPage);

    const user = userEvent.setup();

    await user.type(screen.getByLabelText("Search query"), "haru");
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(document.querySelector('[data-message-id="message-1"]')).not.toBeNull(),
    );

    const row = document.querySelector<HTMLElement>('[data-message-id="message-1"]');

    if (row === null) throw new Error("the search row was not drawn");

    row.focus();
    await user.keyboard("{Enter}");
    await user.keyboard("{Enter}");

    // The second press joined the read the first one started: one page walk, not
    // two racing ones, and nothing was opened while it was still in flight.
    expect(requestsOn(CONVERSATION_HISTORY_CHANNEL)).toHaveLength(1);
    expect(openPage).not.toHaveBeenCalled();

    await act(async () => {
      release?.(historyPage(["message-1"]));
      await Promise.resolve();
    });

    await waitFor(() => expect(openPage).toHaveBeenCalledTimes(1));
    expect(messageAnchorSnapshot()).toMatchObject({ requestId: expect.any(Number) });
  });

  it("says the message is gone and opens nothing when the conversation ends first", async () => {
    bridgeInvoke.mockImplementation((channel: string, payload?: unknown) =>
      Promise.resolve(
        channel === CONVERSATION_HISTORY_CHANNEL
          ? historyPage([])
          : healthyBridge(channel, payload),
      ),
    );
    const openPage = vi.fn(() => "conversation-page-7");

    renderSearchPage(openPage);
    await searchAndActivate("haru");

    expect(await screen.findByText(EVICTED_SENTENCE)).toBeTruthy();
    expect(openPage).not.toHaveBeenCalled();
    expect(messageAnchorSnapshot()).toBeNull();
  });

  it("does not move a reader whose pane changed while the pages were read", async () => {
    let settle: ((page: unknown) => void) | null = null;
    bridgeInvoke.mockImplementation((channel: string, payload?: unknown) => {
      if (channel === CONVERSATION_HISTORY_CHANNEL) {
        return new Promise((resolve) => {
          settle = resolve;
        });
      }

      return Promise.resolve(healthyBridge(channel, payload));
    });
    const openPage = vi.fn(() => "conversation-page-7");

    renderSearchPage(openPage);
    await searchAndActivate("haru");

    // The reader moves the workspace to another conversation before the page
    // arrives; the pane that asked is no longer the pane on screen.
    act(() => {
      selection.set({ conversationId: "conversation-2" });
    });

    await act(async () => {
      settle?.(historyPage(["message-1"]));
      await Promise.resolve();
    });

    expect(openPage).not.toHaveBeenCalled();
    expect(screen.queryByText(EVICTED_SENTENCE)).toBeNull();
    expect(messageAnchorSnapshot()).toBeNull();
  });
});

/* ------------------------------------------------------------------------- */
/* The table itself                                                          */
/* ------------------------------------------------------------------------- */

describe("the definitions these cases mount", () => {
  it("are the five pages the placement table exposes", () => {
    expect(DESKTOP_DOMAIN_PAGES.map((page) => page.id)).toEqual([
      "search",
      "schedule",
      "memory",
      "topics",
      "dream",
    ]);
    expect(DESKTOP_DOMAIN_PAGES).toEqual([
      desktopSearchPage,
      desktopSchedulePage,
      desktopMemoryPage,
      desktopTopicsPage,
      desktopDreamPage,
    ]);
  });

  it("draw their real bodies, not the shared not-wired placeholders", () => {
    expect(desktopSearchPage.component).not.toBe(searchPage.component);
    expect(desktopSchedulePage.component).not.toBe(schedulePage.component);
    expect(desktopMemoryPage.component).not.toBe(memoryPage.component);
    expect(desktopTopicsPage.component).not.toBe(topicsPage.component);
    expect(desktopDreamPage.component).not.toBe(dreamPage.component);

    for (const page of DESKTOP_DOMAIN_PAGES) {
      expect(page.zone).toBe("main");
    }
  });
});
