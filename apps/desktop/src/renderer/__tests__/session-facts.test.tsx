// @vitest-environment jsdom
/**
 * The desktop shell's session facts: subagent runs, topic boundaries, and the
 * open transcript.
 *
 * What is checked here is the path each fact travels -- a `session.result` frame
 * becomes the page's `subagents` prop, a topic reply becomes `topicBoundaries`,
 * and a click on the anchor opens one run's own transcript -- together with the
 * three rules that are easy to lose and impossible to see on screen:
 *
 * 1. A fact nobody has answered is **absent**, never an empty list. An empty list
 *    is the engine saying there is nothing there, and the page draws nothing for
 *    either, so the difference only exists in the props a page receives.
 * 2. A conversation change clears the reading. The old runs are not this
 *    conversation's, and a stale anchor looks exactly like a right one.
 * 3. A run with no conversation of its own is `unavailable`, and its transcript is
 *    never read from the conversation the reader was already looking at.
 *
 * The page is mounted through the shared `PageHost` because the seam being proved
 * is the one that component assembles from the frame's facts: a page mounted
 * directly here would prove the page's own logic, which its own cases cover. The
 * first case mounts a probe page instead, because "the key is absent" is
 * invisible in the real page's drawing.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import type { Block, SubagentEntity } from "@haruyuki/protocol";
import {
  ConversationFeedProvider,
  createBadgeStore,
  createDockPageRegistry,
  FrameHostProvider,
  LiveFeedProvider,
  LocaleProvider,
  PageHost,
  registerSamplePages,
  type ConversationFeedValue,
  type DockPlacement,
  type FrameHost,
  type LiveFeedValue,
  type PagePanelParams,
  type PageProps,
  type PageRegistry,
} from "@haruyuki/ui";

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import { SessionFactsHost } from "../session-facts-host.js";
import {
  createSubagentsStore,
  SUBAGENTS_INSTANCE_ID,
  type SubagentsBridgeSurface,
} from "../subagents.js";
import { createTopicBoundariesStore, notifyTopicBoundariesChanged } from "../topics.js";

/** The identity the boundary is handed. */
const AGENT = "agent-local-1";
const CONVERSATION = "default";

/** One answer block, so the page has a message to draw. */
const BLOCK_A: Block = {
  id: "b-1",
  messageId: "m-1",
  runId: "run-1",
  role: "assistant",
  type: "text",
  text: "the first message",
  flavor: "markdown",
  status: "complete",
};

/** A second message, so a divider has somewhere to sit. */
const BLOCK_B: Block = {
  id: "b-2",
  messageId: "m-5",
  runId: "run-2",
  role: "assistant",
  type: "text",
  text: "the second message",
  flavor: "markdown",
  status: "complete",
};

/** A ready feed holding both messages. */
const FEED: ConversationFeedValue = {
  status: "ready",
  blocks: [BLOCK_A, BLOCK_B],
  hasMore: false,
  error: null,
  loadOlder: async () => undefined,
  reload: async () => undefined,
};

/** A live store with no blocks of its own. */
function live(streaming = false): LiveFeedValue {
  return { blocks: [], streaming, late: 0, apply: () => undefined, reset: () => undefined };
}

/** One run, as the selector answers with it. */
function run(overrides: Partial<SubagentEntity> = {}): SubagentEntity {
  return {
    subagentId: "sub-1",
    parentAgentId: AGENT,
    conversationId: "sub-conversation",
    type: "explore",
    description: "read the wiring",
    status: "running",
    totalTokens: 120,
    durationMs: 900,
    error: null,
    ...overrides,
  };
}

/** One `session.result` frame, as the main process delivers it. */
function resultFrame(value: unknown, reqId: string, ok = true): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: "session.result",
    body: ok
      ? {
          ok: true,
          selector: "entity.subagents",
          params: { conversationId: CONVERSATION },
          revision: 1,
          epoch: 0,
          value,
        }
      : { ok: false, selector: "entity.subagents", code: "SESSION_BAD_PARAMS" },
    reqId,
  });
}

/** A bridge that records what the shell asked it to do. */
function fakeBridge(): SubagentsBridgeSurface & {
  invoke: ReturnType<typeof vi.fn>;
  frames(): Record<string, unknown>[];
  historyCalls(): Record<string, unknown>[];
} {
  const frames: string[] = [];
  const history: Record<string, unknown>[] = [];

  const invoke = vi.fn((channel: string, payload?: unknown) => {
    if (channel === BRIDGE_CHANNEL_NAMES.frameSubmit && typeof payload === "string") {
      frames.push(payload);

      return Promise.resolve({ ok: true });
    }

    if (channel === BRIDGE_CHANNEL_NAMES.conversationHistory) {
      history.push(payload as Record<string, unknown>);

      return Promise.resolve({
        blocks: [BLOCK_A],
        hasMore: false,
        cursor: null,
        error: null,
      });
    }

    if (channel === BRIDGE_CHANNEL_NAMES.topicBoundaries) {
      return Promise.resolve({
        boundaries: [
          { boundaryMessageId: "m-1", title: "Setting up" },
          { boundaryMessageId: "m-5", title: null },
        ],
        error: null,
      });
    }

    return Promise.resolve(null);
  });

  return {
    invoke,
    frames: () => frames.map((frame) => JSON.parse(frame) as Record<string, unknown>),
    historyCalls: () => history,
  };
}

/** The dock the desktop builds, plus a page that records the props it is handed. */
function sampleRegistry(): PageRegistry<DockPlacement> {
  const registry = createDockPageRegistry();

  registerSamplePages(registry);

  // A shell-defined page carries its own placement, so the sample table does not
  // have to answer for it.
  registry.register({
    id: "probe",
    titleKey: "page.conversation.title",
    icon: "info",
    zone: "main",
    minWidth: 480,
    component: ProbePage,
  });

  return registry;
}

/** What the probe page last received. */
const probed: Record<string, unknown>[] = [];

/** A page that records the props it was handed, and draws nothing. */
function ProbePage(props: PageProps<Record<string, unknown>>): ReactElement {
  probed.push(props as unknown as Record<string, unknown>);

  return <div data-testid="probe" />;
}

/** The dockview panel props `PageHost` reads. */
type PanelProps = Parameters<typeof PageHost>[0];

/** @returns fake panel props for one instance of a page */
function panelProps(pageId: string, id: string): PanelProps {
  return {
    api: {
      id,
      isVisible: true,
      isActive: true,
      setTitle: vi.fn(),
      close: vi.fn(),
      setActive: vi.fn(),
    },
    params: { pageId } satisfies PagePanelParams,
  } as unknown as PanelProps;
}

/** The frame host the desktop builds. */
function hostOf(registry: PageRegistry<DockPlacement>): FrameHost {
  return {
    registry,
    badges: createBadgeStore(),
    openPage: vi.fn(() => "opened"),
    closeTab: vi.fn(),
    hideTab: vi.fn(),
  };
}

/** What a mount needs to be assembled. */
interface MountOptions {
  readonly bridge: SubagentsBridgeSurface | null;
  readonly pageId?: string;
  readonly agentId?: string | null;
  readonly conversationId?: string | null;
  readonly streaming?: boolean;
  readonly subagents?: ReturnType<typeof createSubagentsStore>;
  readonly topics?: ReturnType<typeof createTopicBoundariesStore>;
}

/** Mount the frame with the session-facts boundary inside it. */
function mount(options: MountOptions): {
  readonly subagents: ReturnType<typeof createSubagentsStore>;
  readonly topics: ReturnType<typeof createTopicBoundariesStore>;
} {
  const subagents =
    options.subagents ??
    createSubagentsStore({ bridge: options.bridge, instanceId: SUBAGENTS_INSTANCE_ID });
  const topics = options.topics ?? createTopicBoundariesStore({ bridge: options.bridge });

  const pageId = options.pageId ?? "conversation";

  // The probe's record belongs to one mount: a leftover entry from an earlier
  // case would make "the page never received this key" pass on a stale render.
  probed.length = 0;

  render(
    <LocaleProvider locale="en">
      <FrameHostProvider value={hostOf(sampleRegistry())}>
        <LiveFeedProvider value={live(options.streaming ?? false)}>
          <ConversationFeedProvider value={FEED}>
            <SessionFactsHost
              bridge={options.bridge}
              subagents={subagents}
              topics={topics}
              agentId={options.agentId === undefined ? AGENT : options.agentId}
              conversationId={
                options.conversationId === undefined ? CONVERSATION : options.conversationId
              }
            >
              <PageHost {...panelProps(pageId, `${pageId}-1`)} />
            </SessionFactsHost>
          </ConversationFeedProvider>
        </LiveFeedProvider>
      </FrameHostProvider>
    </LocaleProvider>,
  );

  return { subagents, topics };
}

/** The reqId of the last frame the store submitted. */
function lastRequestId(bridge: ReturnType<typeof fakeBridge>): string {
  const frames = bridge.frames();
  const last = frames[frames.length - 1];

  return String(last?.["reqId"]);
}

describe("the desktop subagent reading", () => {
  it("asks the selector once per conversation, by name and with the id", () => {
    const bridge = fakeBridge();

    mount({ bridge });

    const frames = bridge.frames();

    expect(frames).toHaveLength(1);

    const sent = frames[0];

    expect(sent?.["t"]).toBe("session.select");
    expect(sent?.["seq"]).toBe(0);
    expect((sent?.["body"] as Record<string, unknown>)["selector"]).toBe("entity.subagents");
    expect((sent?.["body"] as Record<string, unknown>)["params"]).toEqual({
      conversationId: CONVERSATION,
    });
  });

  it("hands the page the runs the engine answered with", async () => {
    const bridge = fakeBridge();

    const { subagents } = mount({ bridge, pageId: "probe" });

    await waitFor(() => expect(bridge.frames()).toHaveLength(1));

    act(() => {
      subagents.receive(
        resultFrame(
          [run(), run({ subagentId: "sub-2", status: "completed" })],
          lastRequestId(bridge),
        ),
      );
    });

    await waitFor(() => expect(screen.queryAllByTestId("probe")).toHaveLength(1));

    const latest = probed[probed.length - 1] ?? {};
    const handed = latest["subagents"] as readonly SubagentEntity[] | undefined;

    expect(handed).toHaveLength(2);
    expect(handed?.[0]?.subagentId).toBe("sub-1");
    expect(handed?.[0]?.status).toBe("running");
    expect(handed?.[1]?.status).toBe("completed");
  });

  it("omits the key entirely before an answer, and keeps an empty list a real answer", async () => {
    const bridge = fakeBridge();

    const { subagents } = mount({ bridge, pageId: "probe" });

    // Nothing has answered: the page is handed no `subagents` at all. Passing `[]`
    // here would be claiming the engine said nothing was delegated.
    const before = probed[probed.length - 1] ?? {};

    expect("subagents" in before).toBe(false);
    expect("onOpenTranscript" in before).toBe(false);

    await waitFor(() => expect(bridge.frames()).toHaveLength(1));

    act(() => {
      subagents.receive(resultFrame([], lastRequestId(bridge)));
    });

    await waitFor(() => {
      const latest = probed[probed.length - 1] ?? {};

      expect("subagents" in latest).toBe(true);
    });

    const after = probed[probed.length - 1] ?? {};

    // An empty list is the engine's answer, and it still supplies no verb: there
    // is no run to open.
    expect(after["subagents"]).toEqual([]);
    expect("onOpenTranscript" in after).toBe(false);
  });

  it("keeps the reading absent when the selector refuses", async () => {
    const bridge = fakeBridge();

    const { subagents } = mount({ bridge, pageId: "probe" });

    await waitFor(() => expect(bridge.frames()).toHaveLength(1));

    act(() => {
      subagents.receive(resultFrame(null, lastRequestId(bridge), false));
    });

    const latest = probed[probed.length - 1] ?? {};

    // A refusal is not "no subagents": the page is told nothing rather than being
    // told there is nothing.
    expect("subagents" in latest).toBe(false);
    expect(subagents.get()).toBeNull();
  });

  it("drops an answer to a question the reader has moved on from", async () => {
    const bridge = fakeBridge();

    const { subagents } = mount({ bridge, conversationId: CONVERSATION });

    await waitFor(() => expect(bridge.frames()).toHaveLength(1));

    const retired = lastRequestId(bridge);

    // The reader switched conversation: the reading is cleared and a new question
    // is asked. The old answer is now worthless, and applying it would put one
    // conversation's delegation on another's page.
    act(() => {
      subagents.watch("another-conversation");
    });

    expect(subagents.get()).toBeNull();

    act(() => {
      subagents.receive(resultFrame([run()], retired));
    });

    expect(subagents.get()).toBeNull();
  });

  it("asks again when a turn ends, and not before", async () => {
    const bridge = fakeBridge();
    const subagents = createSubagentsStore({
      bridge,
      instanceId: SUBAGENTS_INSTANCE_ID,
    });
    const topics = createTopicBoundariesStore({ bridge });

    const tree = (streaming: boolean): ReactElement => (
      <LocaleProvider locale="en">
        <FrameHostProvider value={hostOf(sampleRegistry())}>
          <LiveFeedProvider value={live(streaming)}>
            <ConversationFeedProvider value={FEED}>
              <SessionFactsHost
                bridge={bridge}
                subagents={subagents}
                topics={topics}
                agentId={AGENT}
                conversationId={CONVERSATION}
              >
                <PageHost {...panelProps("probe", "probe-1")} />
              </SessionFactsHost>
            </ConversationFeedProvider>
          </LiveFeedProvider>
        </FrameHostProvider>
      </LocaleProvider>
    );

    const { rerender } = render(tree(false));

    await waitFor(() => expect(bridge.frames()).toHaveLength(1));

    const topicReads = (): number =>
      bridge.invoke.mock.calls.filter((call) => call[0] === BRIDGE_CHANNEL_NAMES.topicBoundaries)
        .length;

    await waitFor(() => expect(topicReads()).toBe(1));

    // A re-render while the turn is still over asks nothing: the trigger is the
    // edge, not the render. Nothing here polls.
    rerender(tree(false));

    expect(bridge.frames()).toHaveLength(1);
    expect(topicReads()).toBe(1);

    // The turn starts streaming, then stops: that is the one moment the engine may
    // have written a run or a topic marker, so both are asked again exactly once.
    rerender(tree(true));

    expect(bridge.frames()).toHaveLength(1);
    expect(topicReads()).toBe(1);

    rerender(tree(false));

    await waitFor(() => expect(bridge.frames()).toHaveLength(2));
    await waitFor(() => expect(topicReads()).toBe(2));
  });

  it("clears the page's reading when the conversation changes", async () => {
    const bridge = fakeBridge();
    const subagents = createSubagentsStore({
      bridge,
      instanceId: SUBAGENTS_INSTANCE_ID,
    });
    const topics = createTopicBoundariesStore({ bridge });

    subagents.watch(CONVERSATION);
    subagents.receive(resultFrame([run()], lastRequestId(bridge)));

    expect(subagents.get()).toHaveLength(1);

    // A different conversation's runs are not these, and its answer has not
    // arrived: the store forgets the reading rather than carrying a stranger's
    // delegation onto the new page.
    subagents.watch("another-conversation");

    expect(subagents.get()).toBeNull();
    expect(topics.get()).toBeNull();
  });
});

describe("the desktop topic boundaries", () => {
  it("reaches the page as dividers once answered, and not before", async () => {
    const bridge = fakeBridge();

    mount({ bridge });

    // Before an answer the page draws no divider, and the boundary holds no
    // boundaries to give it.
    expect(screen.queryAllByTestId("topic-divider")).toHaveLength(0);

    await waitFor(() =>
      expect(
        bridge.invoke.mock.calls.some((call) => call[0] === BRIDGE_CHANNEL_NAMES.topicBoundaries),
      ).toBe(true),
    );

    const request = bridge.invoke.mock.calls.find(
      (call) => call[0] === BRIDGE_CHANNEL_NAMES.topicBoundaries,
    )?.[1] as Record<string, unknown> | undefined;

    // The agent id travels with the conversation: the implicit default
    // conversation is keyed per agent, and a request naming only the conversation
    // is answered "not found".
    expect(request).toEqual({ agentId: AGENT, conversationId: CONVERSATION });

    await waitFor(() => expect(screen.queryAllByTestId("topic-divider")).toHaveLength(1));

    // Only the named block that has a successor is drawn, and it is drawn with the
    // title of the block it ends.
    expect(screen.getByTestId("topic-divider").textContent).toContain("Setting up");
  });

  it("keeps the boundaries absent when the read is refused", async () => {
    const invoke = vi.fn((channel: string) => {
      if (channel === BRIDGE_CHANNEL_NAMES.topicBoundaries) {
        return Promise.resolve({ boundaries: [], error: "the backend is not running" });
      }

      return Promise.resolve({ ok: true });
    });

    const topics = createTopicBoundariesStore({ bridge: { invoke } });

    topics.watch(AGENT, CONVERSATION);

    await waitFor(() => expect(invoke).toHaveBeenCalled());

    // A refusal is a failed read, not an index with no markers: the reading stays
    // unknown so the page draws no divider and claims nothing.
    expect(topics.get()).toBeNull();
  });
});

describe("the desktop transcript", () => {
  it("opens the run's own conversation, never the one the reader was reading", async () => {
    const bridge = fakeBridge();

    const { subagents } = mount({ bridge });

    await waitFor(() => expect(bridge.frames()).toHaveLength(1));

    act(() => {
      subagents.receive(
        resultFrame([run({ conversationId: "sub-conversation" })], lastRequestId(bridge)),
      );
    });

    await waitFor(() => expect(screen.queryAllByTestId("subagent-anchor")).toHaveLength(1));

    fireEvent.click(screen.getByTestId("subagent-anchor"));

    await waitFor(() => expect(bridge.historyCalls()).toHaveLength(1));

    // The run's own conversation, with the parent agent that owns it.
    expect(bridge.historyCalls()[0]).toEqual({
      agentId: AGENT,
      conversationId: "sub-conversation",
    });

    await waitFor(() => expect(screen.queryAllByTestId("transcript-ready")).toHaveLength(1));

    // Closing the panel removes it and leaves the page where it was.
    fireEvent.click(screen.getByTestId("transcript-close"));

    await waitFor(() => expect(screen.queryAllByTestId("subagent-transcript")).toHaveLength(0));
    expect(screen.queryAllByTestId("conversation-scroller")).toHaveLength(1);
  });

  it("says unavailable for a run with no conversation of its own, and reads nothing", async () => {
    const bridge = fakeBridge();

    const { subagents } = mount({ bridge });

    await waitFor(() => expect(bridge.frames()).toHaveLength(1));

    act(() => {
      subagents.receive(resultFrame([run({ conversationId: null })], lastRequestId(bridge)));
    });

    await waitFor(() => expect(screen.queryAllByTestId("subagent-anchor")).toHaveLength(1));

    fireEvent.click(screen.getByTestId("subagent-anchor"));

    await waitFor(() => expect(screen.queryAllByTestId("transcript-unavailable")).toHaveLength(1));

    // The one assertion this test exists for: the parent conversation the reader
    // was already reading is never used as a substitute. Falling back would show
    // the parent's messages under the subagent's name.
    expect(bridge.historyCalls()).toHaveLength(0);
    expect(
      bridge.invoke.mock.calls.some((call) => call[0] === BRIDGE_CHANNEL_NAMES.conversationHistory),
    ).toBe(false);
  });
});

describe("the turn-end edge when a tool is still running", () => {
  /**
   * One running tool call, as the page would hold it mid-turn.
   *
   * @param status the call's status
   * @returns the block
   */
  function toolCall(status: "running" | "success"): Block {
    return {
      id: "tool:call_1",
      messageId: "m-tool",
      runId: null,
      role: "tool",
      type: "tool_call",
      toolCallId: "call_1",
      name: "TopicMark",
      argumentsText: "{}",
      result: status === "success" ? "ok" : null,
      status,
      orphan: false,
    };
  }

  it("waits for the tool, because text stops before the turn does", async () => {
    // The defect a real run reported: an agent marks a topic *as a tool call*, so
    // reading the index when the text stopped returned the index from before the
    // mark, and the divider only appeared after a restart.
    const bridge = fakeBridge();
    const subagents = createSubagentsStore({ bridge, instanceId: SUBAGENTS_INSTANCE_ID });
    const topics = createTopicBoundariesStore({ bridge });

    const tree = (streaming: boolean, blocks: readonly Block[]): ReactElement => (
      <LocaleProvider locale="en">
        <FrameHostProvider value={hostOf(sampleRegistry())}>
          <LiveFeedProvider
            value={{ blocks, streaming, late: 0, apply: () => undefined, reset: () => undefined }}
          >
            <ConversationFeedProvider value={FEED}>
              <SessionFactsHost
                bridge={bridge}
                subagents={subagents}
                topics={topics}
                agentId={AGENT}
                conversationId={CONVERSATION}
              >
                <PageHost {...panelProps("probe", "probe-1")} />
              </SessionFactsHost>
            </ConversationFeedProvider>
          </LiveFeedProvider>
        </FrameHostProvider>
      </LocaleProvider>
    );

    const topicReads = (): number =>
      bridge.invoke.mock.calls.filter((call) => call[0] === BRIDGE_CHANNEL_NAMES.topicBoundaries)
        .length;

    // Mid-turn: text streaming, tool running.
    const { rerender } = render(tree(true, [toolCall("running")]));

    await waitFor(() => expect(topicReads()).toBe(1));

    // The text stops but the tool is still running. Reading now would return the
    // index from before the mark, so nothing is asked.
    rerender(tree(false, [toolCall("running")]));

    expect(topicReads()).toBe(1);

    // The tool finishes. This is the first moment the marker can exist.
    rerender(tree(false, [toolCall("success")]));

    await waitFor(() => expect(topicReads()).toBe(2));
  });

  it("still fires when the turn ends with no tool at all", async () => {
    // The plain case must not regress: a turn with no tool calls is over when its
    // text stops, and that edge still refreshes.
    const bridge = fakeBridge();
    const subagents = createSubagentsStore({ bridge, instanceId: SUBAGENTS_INSTANCE_ID });
    const topics = createTopicBoundariesStore({ bridge });

    const tree = (streaming: boolean): ReactElement => (
      <LocaleProvider locale="en">
        <FrameHostProvider value={hostOf(sampleRegistry())}>
          <LiveFeedProvider value={live(streaming)}>
            <ConversationFeedProvider value={FEED}>
              <SessionFactsHost
                bridge={bridge}
                subagents={subagents}
                topics={topics}
                agentId={AGENT}
                conversationId={CONVERSATION}
              >
                <PageHost {...panelProps("probe", "probe-1")} />
              </SessionFactsHost>
            </ConversationFeedProvider>
          </LiveFeedProvider>
        </FrameHostProvider>
      </LocaleProvider>
    );

    const topicReads = (): number =>
      bridge.invoke.mock.calls.filter((call) => call[0] === BRIDGE_CHANNEL_NAMES.topicBoundaries)
        .length;

    const { rerender } = render(tree(true));

    await waitFor(() => expect(topicReads()).toBe(1));

    rerender(tree(false));

    await waitFor(() => expect(topicReads()).toBe(2));
  });

  it("reloads history on turn end and refreshes topics on cross-pane notification", async () => {
    const bridge = fakeBridge();
    const subagents = createSubagentsStore({ bridge, instanceId: SUBAGENTS_INSTANCE_ID });
    const topics = createTopicBoundariesStore({ bridge });
    const reload = vi.fn(async () => undefined);

    const tree = (streaming: boolean): ReactElement => (
      <LocaleProvider locale="en">
        <FrameHostProvider value={hostOf(sampleRegistry())}>
          <LiveFeedProvider value={live(streaming)}>
            <ConversationFeedProvider value={{ ...FEED, reload }}>
              <SessionFactsHost
                bridge={bridge}
                subagents={subagents}
                topics={topics}
                agentId={AGENT}
                conversationId={CONVERSATION}
              >
                <PageHost {...panelProps("probe", "probe-1")} />
              </SessionFactsHost>
            </ConversationFeedProvider>
          </LiveFeedProvider>
        </FrameHostProvider>
      </LocaleProvider>
    );

    const topicReads = (): number =>
      bridge.invoke.mock.calls.filter((call) => call[0] === BRIDGE_CHANNEL_NAMES.topicBoundaries)
        .length;

    const { rerender } = render(tree(true));
    await waitFor(() => expect(topicReads()).toBe(1));

    rerender(tree(false));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(topicReads()).toBe(2));

    act(() => {
      notifyTopicBoundariesChanged(CONVERSATION);
    });
    await waitFor(() => expect(topicReads()).toBe(3));
  });
});
