// @vitest-environment jsdom
/**
 * The desktop mounts for the five wired domain pages.
 *
 * Five kinds of fact are pinned here. The **wiring**: each mount drives the real
 * container over the real transport and puts the pane's claim into the payload it
 * sends. The **honesty**: a pane with no claim never sends a request and never
 * draws an empty list -- search states the failure, memory states the dropped
 * link, topics states the route's `not-claimed` refusal, schedule states the
 * missing schedule claim, and dream states the missing verified claim. The
 * **widening**: the search widening travels only when the host says the reader
 * asked for it. The **schedule and dream surfaces**: a refused trigger keeps the
 * engine's own sentence, an ambiguous one is `unknown` with no invented run, the
 * delete confirmation travels over the route, and every dream read carries the
 * claim. And the **table**: five definitions point at these mounts, every page is
 * single-instance, an unknown page id resolves to nothing, and each page mounts
 * itself rather than the shared not-wired body.
 *
 * The bridge is a fake throughout, so no preload, engine or main process is
 * involved, and the shared page bodies are the real ones.
 */

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MessageSearchSnippet } from "@haruyuki/core";
import {
  createDockPageRegistry,
  dreamPage,
  memoryPage,
  PAGE_IDS,
  schedulePage,
  searchPage,
  topicsPage,
  type DockPageDefinition,
  type PageProps,
} from "@haruyuki/ui";

const { bridgeInvoke } = vi.hoisted(() => ({ bridgeInvoke: vi.fn() }));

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

vi.mock("../workspace-selection.js", () => ({
  useWorkspaceSelection: () => ({
    home: "home-a",
    agentId: "agent-a",
    conversationId: "conversation-1",
  }),
}));

vi.mock("../runtime-wiring.js", () => ({
  engineReady: {
    subscribe: () => () => undefined,
    get: () => true,
  },
}));

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import { DREAM_RUN_CHANNEL } from "../../shared/channels/dream.js";
import { MESSAGE_SEARCH_CHANNEL } from "../../shared/channels/message-search.js";
import { SCHEDULE_RUN_CHANNEL } from "../../shared/channels/schedule.js";
import {
  DreamDomainPageMount,
  MemoryDomainPageMount,
  ScheduleDomainPageMount,
  SearchDomainPageMount,
  TopicsDomainPageMount,
  projectedSnippetOf,
  type DomainPageBridgeSurface,
  type DomainPageClaim,
  type DomainPagePane,
} from "../domain-page-mounts.js";
import { DREAM_PAGE_NO_CLAIM_SENTENCE } from "../dream-page-container.js";
import { MEMORY_TRANSPORT_CHANNEL } from "../memory-transport.js";
import {
  DESKTOP_DOMAIN_PAGES,
  desktopSchedulePage,
  desktopSearchPage,
  desktopDreamPage,
  desktopMemoryPage,
  desktopTopicsPage,
} from "../pending-page-host.js";
import { SCHEDULE_CLAIM_UNAVAILABLE } from "../schedule-page-state.js";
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
 * Read the operation a domain request names.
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
 * Answer one dream request by the operation it names.
 *
 * @param _channel the channel the call used
 * @param payload the request the page sent
 * @returns the route's answer for that operation
 */
function answerDream(_channel: string, payload: unknown): unknown {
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
 * Answer one schedule request by the operation it names.
 *
 * @param _channel the channel the call used
 * @param payload the request the page sent
 * @returns the route's answer for that operation
 */
function answerSchedule(_channel: string, payload: unknown): unknown {
  switch (operationOf(payload)) {
    case "list":
      return SCHEDULE_LIST_REPLY;
    case "delete":
      return { ok: true, operation: "delete", reading: { found: true } };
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
 * Answer one call on the shell bridge, for the pages mounted through the host
 * table.
 *
 * @param channel the channel the call named
 * @param payload the request, when the call carried one
 * @returns the answer the fake route would give
 */
function answerDomain(channel: string, payload: unknown): unknown {
  switch (channel) {
    case SCHEDULE_RUN_CHANNEL:
      return answerSchedule(channel, payload);
    case DREAM_RUN_CHANNEL:
      return answerDream(channel, payload);
    case MESSAGE_SEARCH_CHANNEL:
      return SEARCH_REPLY;
    case MEMORY_TRANSPORT_CHANNEL:
      return MEMORY_LIST_REPLY;
    default:
      return channel === TOPIC_TRANSPORT_CHANNELS.list ? TOPIC_BLOCKS_REPLY : undefined;
  }
}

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

    render(
      <SearchDomainPageMount
        bridge={bridge}
        pane={PANE}
        claimOf={() => null}
        snippetOf={snippetOf}
      />,
    );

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

describe("the schedule mount", () => {
  it("reads the list with the pane's claim and draws the task", async () => {
    const { bridge, calls } = fakeBridge(() => SCHEDULE_LIST_REPLY);

    render(<ScheduleDomainPageMount bridge={bridge} pane={PANE} claimOf={() => CLAIM} />);

    expect(await screen.findByText("Daily report")).toBeTruthy();
    expect(calls[0]?.channel).toBe(SCHEDULE_RUN_CHANNEL);
    expect(calls[0]?.payload).toMatchObject({
      operation: "list",
      conversationId: "conversation-1",
      claim: CLAIM,
    });
  });

  it("treats the engine's started:false as a refusal and relays its reason", async () => {
    const user = userEvent.setup();
    const { bridge, calls } = fakeBridge((_channel, payload) =>
      operationOf(payload) === "trigger"
        ? {
            ok: true,
            operation: "trigger",
            reading: { started: false, reason: "the task was cancelled by the engine" },
          }
        : SCHEDULE_LIST_REPLY,
    );

    render(<ScheduleDomainPageMount bridge={bridge} pane={PANE} claimOf={() => CLAIM} />);
    await screen.findByText("Daily report");

    await user.click(screen.getByRole("button", { name: "Run now: Daily report" }));

    expect(await screen.findByText("the task was cancelled by the engine")).toBeTruthy();
    expect(screen.queryByText(/Result unknown: the engine did not confirm the run\./)).toBeNull();
    expect(
      calls.filter((call) => operationOf(call.payload) === "trigger")[0]?.payload,
    ).toMatchObject({ operation: "trigger", taskId: "task-1", claim: CLAIM });
  });

  it("draws an ambiguous trigger as unknown and opens the run records", async () => {
    const user = userEvent.setup();
    const onOpenRunLog = vi.fn();
    const { bridge, calls } = fakeBridge((_channel, payload) =>
      operationOf(payload) === "trigger"
        ? { ok: false, code: "timeout", detail: "the engine did not answer", engineText: null }
        : SCHEDULE_LIST_REPLY,
    );

    render(
      <ScheduleDomainPageMount
        bridge={bridge}
        pane={PANE}
        claimOf={() => CLAIM}
        onOpenRunLog={onOpenRunLog}
      />,
    );
    await screen.findByText("Daily report");

    await user.click(screen.getByRole("button", { name: "Run now: Daily report" }));

    expect(
      await screen.findByText(/Result unknown: the engine did not confirm the run\./),
    ).toBeTruthy();
    expect(screen.queryByText(/^Run started\.$/)).toBeNull();
    expect(
      calls.filter((call) => operationOf(call.payload) === "trigger")[0]?.payload,
    ).toMatchObject({ operation: "trigger", taskId: "task-1", claim: CLAIM });

    await user.click(screen.getByRole("button", { name: "Run records: Daily report" }));
    expect(onOpenRunLog).toHaveBeenCalledWith("task-1");
  });

  it("carries the page's delete confirmation over the route", async () => {
    const user = userEvent.setup();
    const { bridge, calls } = fakeBridge((_channel, payload) =>
      operationOf(payload) === "delete"
        ? { ok: true, operation: "delete", reading: { found: true } }
        : SCHEDULE_LIST_REPLY,
    );

    render(<ScheduleDomainPageMount bridge={bridge} pane={PANE} claimOf={() => CLAIM} />);
    await screen.findByText("Daily report");

    await user.click(screen.getByRole("button", { name: "Delete: Daily report" }));
    const dialog = await screen.findByRole("dialog");

    expect(calls.filter((call) => operationOf(call.payload) === "delete")).toHaveLength(0);

    await user.click(within(dialog).getByRole("button", { name: "Delete the task" }));

    expect(await screen.findByText("Deleted Daily report.")).toBeTruthy();
    expect(
      calls.filter((call) => operationOf(call.payload) === "delete")[0]?.payload,
    ).toMatchObject({ operation: "delete", taskId: "task-1", claim: CLAIM });
  });

  it("states the missing schedule claim without sending a request", async () => {
    const { bridge, calls } = fakeBridge(() => SCHEDULE_LIST_REPLY);

    render(<ScheduleDomainPageMount bridge={bridge} pane={PANE} claimOf={() => null} />);

    expect(await screen.findByText(SCHEDULE_CLAIM_UNAVAILABLE)).toBeTruthy();
    expect(calls).toHaveLength(0);
  });
});

describe("the dream mount", () => {
  it("reads status, settings and notes with the pane's claim", async () => {
    const { bridge, calls } = fakeBridge(answerDream);

    render(<DreamDomainPageMount bridge={bridge} pane={PANE} claimOf={() => CLAIM} />);

    expect(await screen.findByText("Remember the release")).toBeTruthy();
    expect((await screen.findAllByText("Enabled")).length).toBeGreaterThan(0);

    const operations = calls.map((call) => operationOf(call.payload));

    expect(operations).toEqual(expect.arrayContaining(["readStatus", "readSettings", "readNotes"]));

    for (const call of calls) {
      expect(call.channel).toBe(DREAM_RUN_CHANNEL);
      expect(call.payload).toMatchObject({ claim: CLAIM });
    }
  });

  it("states the missing claim on every read without sending a request", async () => {
    const { bridge, calls } = fakeBridge(answerDream);

    render(<DreamDomainPageMount bridge={bridge} pane={PANE} claimOf={() => null} />);

    expect((await screen.findAllByText(DREAM_PAGE_NO_CLAIM_SENTENCE)).length).toBeGreaterThan(0);
    expect(calls).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------------- */
/* The placement table                                                       */
/* ------------------------------------------------------------------------- */

/** The sentence each shared not-wired body draws; a real mount draws none. */
const NOT_WIRED_SENTENCES = [
  "Conversation search is not available in this version.",
  "Scheduled tasks are not available in this version.",
  "The memory folder is not wired in this build.",
  "Topic markers are not wired in this build.",
  "Dream runs are not wired in this build.",
] as const;

/**
 * What proves one page's real body drew for the pane the host mocked.
 *
 * Each page is mounted through its registered definition, so these are the
 * surfaces a reader would see, not the mount's props.
 */
const REAL_SURFACES: Readonly<Record<string, () => Promise<void>>> = {
  search: async (): Promise<void> => {
    expect(await screen.findByLabelText("Search query")).toBeTruthy();
  },
  schedule: async (): Promise<void> => {
    expect(await screen.findByText("Daily report")).toBeTruthy();
  },
  memory: async (): Promise<void> => {
    expect(await screen.findByText("notes.md")).toBeTruthy();
  },
  topics: async (): Promise<void> => {
    expect(await screen.findByRole("button", { name: "Blocks" })).toBeTruthy();
  },
  dream: async (): Promise<void> => {
    expect(await screen.findByText("Remember the release")).toBeTruthy();
  },
};

describe("the desktop domain page table", () => {
  it("places every page on its real mount", () => {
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

    // Every page with a route and a container points at a desktop mount; the
    // shared definitions keep their own not-wired bodies for other shells.
    expect(desktopSearchPage.component).not.toBe(searchPage.component);
    expect(desktopSchedulePage.component).not.toBe(schedulePage.component);
    expect(desktopMemoryPage.component).not.toBe(memoryPage.component);
    expect(desktopTopicsPage.component).not.toBe(topicsPage.component);
    expect(desktopDreamPage.component).not.toBe(dreamPage.component);
  });

  it("keeps each page single-instance", () => {
    for (const page of DESKTOP_DOMAIN_PAGES) {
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
});

describe("the pages mounted through the host table", () => {
  beforeEach(() => {
    bridgeInvoke.mockReset();
    bridgeInvoke.mockImplementation((channel: string, payload?: unknown) => {
      // The host resolves its claim through the same bridge before any page
      // reads; a claimed token is what lets a mount read at all.
      if (channel === BRIDGE_CHANNEL_NAMES.conversationBind) {
        return Promise.resolve({ ok: true, token: "claim-1" });
      }

      return Promise.resolve(answerDomain(channel, payload));
    });
  });

  it("issues the schedule page's first list from the registered definition", async () => {
    const SchedulePage = desktopSchedulePage.component;

    render(<SchedulePage {...pageProps()} />);

    expect(await screen.findByText("Daily report")).toBeTruthy();

    const lists = bridgeInvoke.mock.calls.filter(
      ([channel, payload]) => channel === SCHEDULE_RUN_CHANNEL && operationOf(payload) === "list",
    );

    expect(lists.length).toBeGreaterThan(0);
  });

  it("issues the dream page's first status read from the registered definition", async () => {
    const DreamPage = desktopDreamPage.component;

    render(<DreamPage {...pageProps()} />);

    expect(await screen.findByText("Remember the release")).toBeTruthy();

    const statusReads = bridgeInvoke.mock.calls.filter(
      ([channel, payload]) =>
        channel === DREAM_RUN_CHANNEL && operationOf(payload) === "readStatus",
    );

    expect(statusReads.length).toBeGreaterThan(0);
  });

  it("mounts every page itself, not its not-wired body", async () => {
    for (const page of DESKTOP_DOMAIN_PAGES as readonly DockPageDefinition[]) {
      const view = render(<page.component {...pageProps()} />);
      const surface = REAL_SURFACES[page.id];

      expect(surface, page.id).toBeDefined();

      if (surface !== undefined) await surface();

      for (const sentence of NOT_WIRED_SENTENCES) {
        expect(screen.queryByText(sentence), `${page.id} drew the not-wired body`).toBeNull();
      }

      view.unmount();
    }
  });
});

describe("the projected search snippet", () => {
  it("reads the text the route projected for the hit", () => {
    expect(
      projectedSnippetOf({ text: "a matching passage", truncated: false, reason: null }),
    ).toEqual({ text: "a matching passage", truncated: false, reason: null });
  });

  it("states a cut at the length ceiling in the row it draws", () => {
    expect(projectedSnippetOf({ text: "the first 200 characters", truncated: true })).toEqual({
      text: "the first 200 characters…",
      truncated: true,
      reason: null,
    });
  });

  it("states a withheld snippet with its reason instead of an empty match", () => {
    expect(projectedSnippetOf({ text: "", truncated: false, reason: "withheld-message" })).toEqual({
      text: "",
      truncated: false,
      reason: "withheld-message",
    });

    // A reason this build does not know is not repeated as if it did.
    expect(projectedSnippetOf({ text: "", truncated: false, reason: "made-up" })).toEqual({
      text: "",
      truncated: false,
      reason: null,
    });
  });

  it("reports a missing projection as a loss rather than an empty answer", () => {
    expect(projectedSnippetOf(undefined)).toEqual({
      text: "",
      truncated: false,
      reason: "not-a-record",
    });
    expect(projectedSnippetOf({ message_type: "user_message", content: "hi" })).toEqual({
      text: "",
      truncated: false,
      reason: "not-a-record",
    });
  });
});
