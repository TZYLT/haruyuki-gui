// @vitest-environment jsdom
/**
 * The memory page's reachability: which pair the panel presents, from the host's
 * own rule down to the graph the document draws.
 *
 * ## What the two existing suites cannot say
 *
 * `../memory-page-link.test.ts` pins the host half against a recording port and
 * `../../webview/__tests__/memory-page-container.test.tsx` pins the document half
 * against a recorder of its own. Each of them can pass while the pair one half
 * presents is not the pair the other half draws, because neither reads the other.
 * This case joins the real pair: the document posts through the real container,
 * the real page link reads the answer through the shared data plane, and the
 * document draws what the link posted.
 *
 * ## Why the pair comes from `pageTargetOf` and not from a fixture
 *
 * The bug this case guards against is a *resolution* bug: a page that reads its
 * pair from the wrong place draws the wrong memory (or none) for a conversation
 * that is open and readable. A hand-built feed with a pair in it would skip that
 * resolution, so the pair here is produced the same way the panel link factory
 * produces it (`../controller-panel-link.ts`): `pageTargetOf` decides whether the
 * page's params pin a pair, and a page that pins none follows the window's feed.
 * Only the editor around those functions is absent.
 *
 * ## What each case pins
 *
 * 1. A tab whose params pin a pair: the document is told that pair, the read is
 *    sent with it, and the graph the same answer carried is drawn.
 * 2. A tab whose params pin nothing and a window that resolved no conversation:
 *    the host says why, the document draws that sentence and no graph, and no
 *    read is sent.
 * 3. A tab whose params name half a pair: the whole window pair is presented,
 *    never the pinned half mixed with the window's other half.
 */

import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply, ConversationTarget } from "@haruyuki/core";
import { createTranslator, type PageId } from "@haruyuki/ui";

import { createConversationFeed } from "../conversation-feed.js";
import type { CoreHost } from "../core-host.js";
import { createPageLink } from "../page-link.js";
import { createPagePosters } from "../page-posters.js";
import type { DisplayPrefsPublished, StatusMessage } from "../panel-messages.js";
import { pageTargetOf } from "../page-target.js";
import type { PanelLink } from "../panel.js";
import { MemoryPageContainer, type MemoryPagePort } from "../../webview/memory-page-container.js";

/** The pair the memory tab's params pin, as `/memory palace` pins it. */
const PINNED = { agentId: "agent-pinned", conversationId: "conv-pinned" } as const;

/** The pair the window itself resolved, which a pinned tab must not use. */
const WINDOW_PAIR: ConversationTarget = { agentId: "agent-window", conversationId: "default" };

/** The reason the host gives when it has no confirmed conversation. */
const NO_BINDING_REASON = "This memory page has no confirmed conversation, so nothing was read.";

/** The translator every case asserts through, so copy is read from the catalogue. */
const t = createTranslator("en");

/** One successful command reply. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** One command refusal: a child that is not there. */
const UNAVAILABLE: CommandReply = { ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE" };

/**
 * One `memory.list` answer with the references the engine resolved.
 *
 * The listing names two files and one link between them, so a graph drawn from
 * this answer has two nodes and one edge -- and a page that never read the folder
 * has neither.
 *
 * @returns the answer's data
 */
function listAnswer(): unknown {
  return {
    success: true,
    entries: [
      {
        relative_path: "today.md",
        is_system: false,
        description: null,
        content: "the body the reader will not see here",
        size: 12,
        kind: "markdown",
        references: ["plan.md"],
      },
      {
        relative_path: "plan.md",
        is_system: false,
        description: null,
        content: "",
        size: 9,
        kind: "markdown",
        references: [],
      },
    ],
    done: true,
    total: 2,
    memfs_enabled: true,
    memfs_initialized: true,
  };
}

/** One opened memory document: its host link and the two directions it speaks. */
interface Document {
  readonly link: PanelLink;
  /** Every message the host posted into this document, in order. */
  readonly received: Array<Record<string, unknown>>;
  /** The container's channel, over the same two directions. */
  readonly port: MemoryPagePort;
  /** Every request this document posted back to the host. */
  readonly sent: Array<Record<string, unknown>>;
}

/** What one case hands the document it opens. */
interface OpenOptions {
  /** The page's persisted params, as the panel host passes them on. */
  readonly params: Readonly<Record<string, unknown>>;
  /** The window's own conversation feed. */
  readonly windowFeed: ReturnType<typeof createConversationFeed>;
  /** Every command this case's child answers. */
  readonly calls: CommandCall[];
  /** What the child answers one call with. */
  readonly reply: (call: CommandCall) => CommandReply;
}

/**
 * Open one memory document through the real page link.
 *
 * The pair decision mirrors `createControllerPanelLink`: the page's params are
 * offered to {@link pageTargetOf}, and only a page that pins nothing follows the
 * window's feed. The link itself is the shell's real `createPageLink`, so the
 * memory direction, its stamping and its releases are the ones the panel uses.
 *
 * The document is treated as already listening when the link is built, which is
 * the order `assemblePanel` uses: it fills the document before it builds the two
 * directions. A message posted before the container's own subscription therefore
 * reaches it when that subscription is installed.
 *
 * @param options the page's params, the window's feed and the command route
 * @returns the document, already listening
 */
function openMemoryDocument(options: OpenOptions): Document {
  const received: Array<Record<string, unknown>> = [];
  const sent: Array<Record<string, unknown>> = [];
  const listeners = new Set<(message: unknown) => void>();

  // The factory's own rule, in the same order the panel link factory applies it.
  const target = pageTargetOf(options.params, options.windowFeed.identity);
  const feed =
    target === null
      ? options.windowFeed
      : createConversationFeed({
          target,
          invoke: (call) => Promise.resolve(options.reply(call)),
          generation: () => 0,
        });

  const core = {
    onFrame: () => () => undefined,
    onStatus: () => () => undefined,
    invoke: (call: CommandCall) => {
      options.calls.push(call);

      return Promise.resolve(options.reply(call));
    },
    sessionRequest: () => undefined,
    announce: () => undefined,
  } as unknown as CoreHost;

  // The factory registers the link in this map as its last act, which is how the
  // panel host finds it again; reading it back here is the same lookup.
  const links = new Map<PageId, Map<string, PanelLink>>();

  let link: PanelLink | null = null;

  const concrete = {
    active: true,
    webview: {
      postMessage(message: unknown): void {
        received.push(message as Record<string, unknown>);

        for (const listener of [...listeners]) listener(message);
      },
    },
  } as unknown as Parameters<typeof createPageLink>[2];

  const port: MemoryPagePort = {
    post(message: unknown): void {
      sent.push(message as Record<string, unknown>);
      link?.receive(message);
    },
    subscribe(listener: (message: unknown) => void): () => void {
      listeners.add(listener);

      // The document was already listening when the link was built; a message
      // posted into it before this subscription is the host's statement, not a
      // past event, so it is delivered now.
      for (const message of received) listener(message);

      return () => {
        listeners.delete(listener);
      };
    },
  };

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
    },
    {
      announcementOf: () => null,
      applyDisplayPrefsChange: () => undefined,
      actionOf: () => null,
    },
    concrete,
    "memory",
    "memory-1",
  );

  const opened = links.get("memory")?.get("memory-1");

  if (opened === undefined) throw new Error("the memory page's link was not registered");

  link = opened;

  return { link: opened, received, port, sent };
}

/**
 * The binding statement the host posted into a document, if it posted one.
 *
 * @param document the opened document @returns the statement, or `undefined`
 */
function bindingOf(
  document: Document,
): { readonly scope?: { readonly agentId?: string } | null; readonly reason?: string } | undefined {
  const found = document.received.find((message) => message["kind"] === "memory.page.binding");

  return found as
    { readonly scope?: { readonly agentId?: string } | null; readonly reason?: string } | undefined;
}

/**
 * The `memory.list` calls a document's host sent.
 *
 * @param calls every command the child heard @returns the list reads
 */
function listCalls(calls: readonly CommandCall[]): readonly CommandCall[] {
  return calls.filter((call) => call.capability === "memory.list");
}

describe("the pair a memory page presents", () => {
  it("presents the pair its params pin, and draws the graph from the read", async () => {
    const calls: CommandCall[] = [];

    // The tab `/memory palace` opened: it pins both halves, so the window's own
    // pair (a conversation that is not this tab's) must not be presented.
    const document = openMemoryDocument({
      params: { ...PINNED, home: "home-a" },
      windowFeed: createConversationFeed({
        // A window feed that has already settled on its pair; it never has to
        // resolve again, so its route answers nothing.
        target: WINDOW_PAIR,
        invoke: () => Promise.resolve(UNAVAILABLE),
        generation: () => 0,
      }),
      calls,
      reply: (call) => (call.capability === "memory.list" ? answered(listAnswer()) : answered({})),
    });

    render(<MemoryPageContainer t={t} port={document.port} />);

    // The host stated the scope when it built the direction: the pair is the
    // tab's own, not the window's.
    expect(bindingOf(document)?.scope?.agentId).toBe(PINNED.agentId);

    // The document read the folder it was told it may read, and the command the
    // host sent names the pinned pair both as the read's agent and as the
    // envelope's runtime.
    await waitFor(() => expect(listCalls(calls)).toHaveLength(1));

    const list = listCalls(calls)[0] as
      { body?: Record<string, unknown>; runtime?: Record<string, unknown> } | undefined;

    expect(list?.body?.["agent_id"]).toBe(PINNED.agentId);
    expect(list?.runtime).toEqual({
      agent_id: PINNED.agentId,
      conversation_id: PINNED.conversationId,
    });

    // The graph is the answer's own: two entries, one resolved reference.
    const graph = await screen.findByTestId("memory-graph");

    expect(graph.getAttribute("data-agent")).toBe(PINNED.agentId);
    expect(screen.getByTestId("memory-graph-drawing").getAttribute("data-nodes")).toBe("2");
    expect(screen.getByTestId("memory-graph-drawing").getAttribute("data-links")).toBe("1");
    expect(screen.queryByTestId("memory-disconnected")).toBeNull();

    document.link.dispose();
  });

  it("says why and draws no graph when the window resolved no conversation", async () => {
    const calls: CommandCall[] = [];

    // A window whose child answered no agent: `resolve()` settles on none, which
    // is the state a page opened before the pair exists must draw rather than
    // reading memory nobody named.
    const windowFeed = createConversationFeed({
      invoke: () => Promise.resolve(UNAVAILABLE),
      generation: () => 0,
    });

    await windowFeed.resolve();

    expect(windowFeed.identity).toBeNull();

    const document = openMemoryDocument({
      params: {},
      windowFeed,
      calls,
      reply: () => UNAVAILABLE,
    });

    render(<MemoryPageContainer t={t} port={document.port} />);

    // The host's statement: no scope, and one sentence naming the fact.
    expect(bindingOf(document)?.scope).toBeNull();
    expect(bindingOf(document)?.reason).toBe(NO_BINDING_REASON);

    // The page draws the host's own sentence and no graph at all.
    const disconnected = await screen.findByTestId("memory-disconnected");

    expect(disconnected.textContent).toContain(NO_BINDING_REASON);
    expect(screen.queryByTestId("memory-graph")).toBeNull();
    expect(screen.queryByTestId("memory-graph-drawing")).toBeNull();

    // And nothing was read: the zero reads are the page's answer, not a failure
    // that happened to produce none.
    expect(document.sent).toEqual([]);
    expect(calls).toEqual([]);

    document.link.dispose();
  });

  it("presents the whole window pair when the params name only half a pair", async () => {
    const calls: CommandCall[] = [];

    // Half a pinned pair is not a pin: the page follows the window instead of
    // presenting the named agent beside the window's conversation.
    const document = openMemoryDocument({
      params: { agentId: PINNED.agentId },
      windowFeed: createConversationFeed({
        // A window feed that has already settled on its pair; it never has to
        // resolve again, so its route answers nothing.
        target: WINDOW_PAIR,
        invoke: () => Promise.resolve(UNAVAILABLE),
        generation: () => 0,
      }),
      calls,
      reply: (call) => (call.capability === "memory.list" ? answered(listAnswer()) : answered({})),
    });

    render(<MemoryPageContainer t={t} port={document.port} />);

    expect(bindingOf(document)?.scope?.agentId).toBe(WINDOW_PAIR.agentId);

    await waitFor(() => expect(listCalls(calls)).toHaveLength(1));

    const list = listCalls(calls)[0] as { runtime?: Record<string, unknown> } | undefined;

    // Never the pinned half with the window's other half: the caller supplied
    // one half, so it gets neither half of its own.
    expect(list?.runtime).toEqual({
      agent_id: WINDOW_PAIR.agentId,
      conversation_id: WINDOW_PAIR.conversationId,
    });

    document.link.dispose();
  });
});
