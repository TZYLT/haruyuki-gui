// @vitest-environment jsdom
/**
 * The reading pane at the level a reader sees it.
 *
 * Every case here mounts the real page and reads the real DOM: the checks are
 * about what ends up on screen when the page is handed synthetic blocks and a
 * container with the geometry a browser would publish. Nothing is stubbed except
 * the container's own measurements, because jsdom has no layout and reports every
 * height as zero -- so the four members the follower reads are stood in, and each
 * case then exercises the decision rather than a copy of it.
 *
 * What each group protects, and therefore what turns red when it is removed:
 *
 * - the distance from the bottom (the threshold) -- deleting it, or widening it
 *   to "any distance", makes the first group's boundary case fail;
 * - the anchor taken before older history is prepended -- deleting it makes the
 *   page jump by the height of the inserted messages, which is the second
 *   group's assertion;
 * - the guard that the anchor only compensates growth *above* the reader --
 *   deleting it drags a reader who was watching an answer grow below them;
 * - the selection capture and restore -- deleting it leaves the selection on
 *   nodes the re-render detached, which the third group reads off the live DOM;
 * - the footer's order (bars, queued line, panel, box) -- moving the bars into
 *   the scroller makes the approval case fail;
 * - the two-sided alignment and the folded successful tool card, which are the
 *   reading column the single conversation body draws.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ApprovalEntity, Block, TextBlock, ToolCallBlock } from "@haruyuki/protocol";
import type { CompactionPhase } from "@haruyuki/core/compaction";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import { ConversationFeedProvider, type ConversationFeedValue } from "../conversation-feed.js";
import {
  ConversationTransportProvider,
  type CompactionTransport,
  type ConversationTransport,
} from "../conversation-transport.js";
import { LiveFeedProvider, type LiveFeedValue } from "../live-feed.js";
import type { PageProps } from "../types.js";
import type { ConversationModelTransport, ModelEffort } from "../conversation-model.js";

import { createConversationAttachments } from "./conversation-attachments.js";
import { conversationPage, type ConversationPageProps } from "./conversation.js";
import { CONVERSATION_FIXTURE } from "../../testing/index.js";

/** The page as the host mounts it. */
const Page = conversationPage.component as unknown as (
  props: ConversationPageProps,
) => React.ReactElement;

/** The props every page needs; no case here drives a host verb. */
const PAGE_PROPS: PageProps = {
  instanceId: "instance-1",
  params: {},
  active: true,
  visible: true,
  setTitle: () => undefined,
  setBadge: () => undefined,
  openPage: () => "next",
  close: () => undefined,
};

/**
 * Build one prose block.
 *
 * Written out field by field for the reason the renderer fixtures are: a builder
 * that forwarded half of itself makes "what does this case actually contain"
 * unanswerable at the call site.
 *
 * @param messageId the message the block belongs to
 * @param text the body
 * @param role who said it
 * @returns the block
 */
function text(messageId: string, text: string, role: TextBlock["role"] = "assistant"): TextBlock {
  return {
    id: `block-${messageId}`,
    messageId,
    runId: role === "user" ? null : "run-1",
    role,
    type: "text",
    text,
    flavor: "markdown",
    status: "complete",
  };
}

/** One tool call that ran and succeeded, so the card is in its folded state. */
const OK_CALL: ToolCallBlock = {
  id: "block-call",
  messageId: "m-agent",
  runId: "run-1",
  role: "assistant",
  type: "tool_call",
  toolCallId: "call-1",
  name: "Bash",
  argumentsText: '{"command":"ls"}',
  result: "Exit code: 0\nsrc",
  status: "success",
  orphan: false,
};

/** A live store with nothing arriving. */
function quiet(): LiveFeedValue {
  return {
    blocks: [],
    streaming: false,
    late: 0,
    apply: () => undefined,
    reset: () => undefined,
  };
}

/** A live store holding one answer that is still growing. */
function streaming(messageId: string, body: string): LiveFeedValue {
  return {
    blocks: [{ ...text(messageId, body), status: "streaming" }],
    streaming: true,
    late: 0,
    apply: () => undefined,
    reset: () => undefined,
  };
}

/** One approval request, as the host hands it over. */
function approval(overrides: Partial<ApprovalEntity> = {}): ApprovalEntity {
  const entity: ApprovalEntity = {
    requestId: "request-1",
    agentId: "agent-1",
    conversationId: "conv-1",
    toolName: "Bash",
    input: { command: "rm -rf build" },
    toolCallId: "call-1",
    suggestions: [{ id: "allow-once", text: "Allow once" }],
    blockedPath: null,
    state: "pending",
    requestedAt: 1_700_000_000_000,
  };

  return Object.assign(entity, overrides);
}

/** The geometry one scroll container reports, with a settable height. */
interface ScrollBox {
  /** What the container reports as its content height. */
  height: number;
  /** What it reports as its own visible height. */
  readonly client: number;
  /** Where it is scrolled to, clamped the way a browser clamps it. */
  top: number;
}

/**
 * Give a container the numbers a browser would publish.
 *
 * jsdom reports every height as zero and clamps every `scrollTop` to zero, so a
 * case that used its values would be asserting on a container that can never
 * scroll. The follower reads only these four members, so standing them in is
 * enough to exercise the real decision.
 *
 * @param node the scroll container
 * @param height the content height
 * @param client the visible height
 * @returns the mutable box the case drives
 */
function makeScrollable(node: HTMLElement, height: number, client = 400): ScrollBox {
  const box: ScrollBox = { height, client, top: 0 };

  Object.defineProperty(node, "scrollHeight", { configurable: true, get: () => box.height });
  Object.defineProperty(node, "clientHeight", { configurable: true, get: () => box.client });
  Object.defineProperty(node, "scrollTop", {
    configurable: true,
    get: () => box.top,
    set: (next: number) => {
      box.top = Math.min(Math.max(next, 0), Math.max(box.height - box.client, 0));
    },
  });

  // jsdom implements neither, and the follower falls back to `scrollTop` when
  // `scrollTo` is absent -- which is the path a real element without it takes too.
  Object.defineProperty(node, "scrollTo", { configurable: true, value: undefined });

  return box;
}

/** What a case may hand a mounted page. */
interface MountOptions {
  /** The history the feed holds. */
  readonly blocks?: readonly Block[];
  /** The live turn, when one is arriving. */
  readonly live?: LiveFeedValue;
  /** Page props beyond the defaults. */
  readonly props?: Partial<ConversationPageProps>;
  /** Feed fields beyond "ready with these blocks". */
  readonly feed?: Partial<ConversationFeedValue>;
  /** A compaction transport, for the cases that need one. */
  readonly compact?: CompactionTransport;
  readonly transport?: Partial<ConversationTransport>;
}

/** A mounted page, and the two setters a case needs to make it change. */
interface Mounted {
  /** Replace the history, as a read or a sent message would. */
  readonly setBlocks: (blocks: readonly Block[], extra?: Partial<ConversationFeedValue>) => void;
  /** Replace the live turn, as a delta would. */
  readonly setLive: (next: LiveFeedValue) => void;
}

/**
 * Mount the page with one feed, one live store and one transport.
 *
 * @param options what this case wants instead of the defaults
 * @returns the setters that re-render the same tree
 */
function mount(options: MountOptions = {}): Mounted {
  let feedValue: ConversationFeedValue = {
    status: "ready",
    blocks: options.blocks ?? [],
    hasMore: false,
    loadOlder: async () => undefined,
    reload: async () => undefined,
    error: null,
    ...options.feed,
  };
  let liveValue = options.live ?? quiet();
  const props: ConversationPageProps = { ...PAGE_PROPS, ...options.props };

  const transport: ConversationTransport = {
    conversationId: "conv-1",
    send: () => Promise.resolve({ kind: "accepted" }),
    stop: () => undefined,
    readDraft: () => Promise.resolve(null),
    writeDraft: () => Promise.resolve(),
    ...(options.compact === undefined ? {} : { compact: options.compact }),
    ...options.transport,
  };

  const tree = (): React.ReactElement => (
    <LocaleProvider locale="en">
      <ConversationTransportProvider value={transport}>
        <ConversationFeedProvider value={feedValue}>
          <LiveFeedProvider value={liveValue}>
            <Page {...props} />
          </LiveFeedProvider>
        </ConversationFeedProvider>
      </ConversationTransportProvider>
    </LocaleProvider>
  );

  const view = render(tree());

  return {
    setBlocks: (blocks, extra = {}) => {
      feedValue = { ...feedValue, blocks, ...extra };
      view.rerender(tree());
    },
    setLive: (next) => {
      liveValue = next;
      view.rerender(tree());
    },
  };
}

/** The one scroller the pane draws. */
function scroller(): HTMLElement {
  return screen.getByTestId("conversation-scroller");
}

/** Tell the page the reader scrolled, the way a browser does. */
async function reportScroll(): Promise<void> {
  await act(async () => {
    scroller().dispatchEvent(new Event("scroll"));
  });
}

describe("the reading container every host mounts", () => {
  it("draws one positioned box and one scroller around the reading column", () => {
    mount({ blocks: [text("m-1", "an answer")] });

    // One scroller, as a section, inside the page's own positioned box -- the
    // container the follower and a reader's scroll position are attached to.
    const box = scroller();

    expect(box.tagName).toBe("SECTION");
    expect(box.getAttribute("aria-label")).toBe("Conversation");
    expect(box.style.height).toBe("100%");
    expect(box.style.overflowY).toBe("auto");
    expect(box.parentElement?.style.position).toBe("relative");
    expect(box.parentElement?.style.height).toBe("100%");
    expect(box.parentElement?.style.minHeight).toBe("0px");

    // The ready body's one stack holds the reading column itself: both shells
    // scroll the same DOM, which is what makes their reading positions
    // comparable.
    const stack = box.firstElementChild;

    expect(stack).not.toBeNull();
    expect((stack as HTMLElement).style.display).toBe("flex");
    expect((stack as HTMLElement).style.flexDirection).toBe("column");
    expect(stack?.children).toHaveLength(1);
    expect((stack as HTMLElement).firstElementChild?.getAttribute("data-testid")).toBe(
      "conversation-reading",
    );
  });

  it("draws the wait inside the same scroller", () => {
    mount({ feed: { status: "loading" } });

    expect(scroller().contains(screen.getByText("Loading"))).toBe(true);
  });

  it("draws the empty state inside the same scroller", () => {
    mount({ feed: { status: "empty" } });

    expect(scroller().contains(screen.getByText("No conversation yet"))).toBe(true);
  });
});

describe("the threshold that decides whether the tail is followed", () => {
  it("treats 24px from the bottom as the bottom and 25px as having left it", async () => {
    mount({ blocks: [text("m-1", "an answer")] });

    const box = makeScrollable(scroller(), 2000, 400);

    // The reachable bottom is 1600, so this sits exactly on the threshold. The
    // product's rule is "within 24px still counts as the bottom", which is what
    // stops a sub-pixel last frame from switching following off mid-answer.
    box.top = 1576;

    await reportScroll();

    expect(screen.queryByTestId("jump-latest")).toBeNull();

    // One pixel further and the reader has made a decision: they are reading
    // something above the end.
    box.top = 1575;

    await reportScroll();

    expect(screen.getByTestId("jump-latest")).toBeDefined();
  });

  it("returns to the newest message and follows again when the control is pressed", async () => {
    mount({ blocks: [text("m-1", "an answer")] });

    const box = makeScrollable(scroller(), 2000, 400);

    box.top = 100;
    await reportScroll();

    fireEvent.click(screen.getByTestId("jump-latest"));

    expect(box.top).toBe(1600);
    expect(screen.queryByTestId("jump-latest")).toBeNull();
  });

  it("follows a streaming append while the reader is at the bottom", () => {
    const mounted = mount({ live: streaming("m-1", "first line") });
    const box = makeScrollable(scroller(), 2000, 400);

    // The answer grows to something taller than the box. A reader who was at the
    // bottom asked for this content, so the viewport moves for it.
    mounted.setLive(streaming("m-1", `${"first line\n\n".repeat(40)}last line`));

    expect(box.top).toBe(1600);
  });

  it("keeps following a stream that starts inside the threshold", async () => {
    const mounted = mount({ blocks: [text("m-1", "an answer")] });
    const box = makeScrollable(scroller(), 2000, 400);

    // Exactly on the threshold: the reader has not left, so the arriving turn
    // still takes them with it rather than growing below the fold.
    box.top = 1576;
    await reportScroll();

    box.height = 2600;
    mounted.setBlocks([text("m-1", "an answer"), text("m-2", "a newer answer")]);

    expect(box.top).toBe(2200);
  });
});

describe("the reading position when history is appended above it", () => {
  it("keeps the reader where they were when older messages are prepended", async () => {
    const mounted = mount({ blocks: [text("m-2", "newer")], feed: { hasMore: true } });
    const box = makeScrollable(scroller(), 2000, 400);

    // The reader is a thousand pixels above the end, reading.
    box.top = 600;
    await reportScroll();

    expect(screen.getByTestId("jump-latest")).toBeDefined();

    // The older page lands: 600px of content is inserted above what was on
    // screen. The browser keeps `scrollTop`, which means the paragraph the reader
    // was on has moved down by 600px -- so the compensation is the whole point.
    box.height = 2600;
    mounted.setBlocks([text("m-1", "older"), text("m-2", "newer")]);

    await waitFor(() => expect(box.top).toBe(1200));

    // Still reading: the page did not take the reader to the end to "help".
    expect(screen.getByTestId("jump-latest")).toBeDefined();
    expect(screen.getByText("older")).toBeDefined();
  });

  it("leaves the reader alone when the growth is below them", async () => {
    const mounted = mount({ blocks: [text("m-1", "an answer")] });
    const box = makeScrollable(scroller(), 2000, 400);

    box.top = 600;
    await reportScroll();

    // A second turn arrives below the fold: nothing was inserted above the
    // reader, so compensating would drag them forward through text they had not
    // asked to move.
    box.height = 2600;
    mounted.setBlocks([text("m-1", "an answer"), text("m-2", "a newer answer")]);

    expect(box.top).toBe(600);
  });
});

describe("the reader's selection while an answer grows", () => {
  it("keeps the selection on live nodes when a delta re-parses the answer", async () => {
    // The per-message region is the reading column's: the selection anchor
    // restores from the message's `data-block-id`, so this is the body that owns
    // the behaviour in both shells.
    const mounted = mount({ blocks: [text("m-1", "first words here")] });

    const turn = document.querySelector<HTMLElement>('[data-block-id="m-1"]');
    const body = screen.getByTestId("message-block-text");
    const node = body.querySelector("p")?.firstChild ?? null;

    expect(turn).not.toBeNull();
    expect(node).not.toBeNull();

    // The reader drags over the first word.
    const range = document.createRange();

    range.setStart(node as Node, 0);
    range.setEnd(node as Node, 5);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);

    // The browser reports a selection change; the pane captures what it can
    // rebuild after the next render.
    await act(async () => {
      document.dispatchEvent(new Event("selectionchange"));
    });

    expect(document.getSelection()?.toString()).toBe("first");

    // The delta arrives and changes the parse: what was one paragraph is now a
    // bold run followed by text, so React replaces the node the selection was in.
    // That is the case the capture exists for -- the range cannot survive it.
    mounted.setBlocks([text("m-1", "**first** words here")]);

    await waitFor(() => expect(document.getSelection()?.toString()).toBe("first"));

    const restored = document.getSelection()?.getRangeAt(0) ?? null;

    expect(restored).not.toBeNull();
    // Pointing into the rendered tree, not into the node the render detached: a
    // range on a detached node reads back the old characters and is a selection
    // the reader cannot copy.
    expect((restored as Range).startContainer.isConnected).toBe(true);
    expect(turn?.contains((restored as Range).startContainer) ?? false).toBe(true);
  });
});

describe("the approval bar", () => {
  it("sits against the bottom, above the box and outside the scroller", () => {
    mount({
      blocks: [text("m-1", "an answer")],
      props: { pendingApprovals: [approval()], onAnswerApproval: () => undefined },
    });

    const bar = screen.getByTestId("approval-bar");
    const footer = document.querySelector("footer.hz-surface__footer");
    const box = screen.getByTestId("composer-input");

    expect(footer).not.toBeNull();
    expect(footer?.contains(bar) ?? false).toBe(true);
    expect(scroller().contains(bar)).toBe(false);

    // Above the box, so a request that blocks the turn is answered where the
    // answer is typed, and the box it blocks is the last thing in the footer.
    expect(bar.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("draws nothing for a request the host has already decided", () => {
    mount({
      blocks: [text("m-1", "an answer")],
      props: {
        pendingApprovals: [approval({ state: "decided" })],
        onAnswerApproval: () => undefined,
      },
    });

    expect(screen.queryByTestId("approval-bar")).toBeNull();
  });
});

describe("recovering from a compaction that did not finish", () => {
  /** The preview one prepare answers. */
  const PREVIEW: CompactionPhase = {
    kind: "preview",
    preview: {
      prepareId: "prep-1",
      model: "deepseek/deepseek-flash",
      overview: "## Open threads",
      blocks: [
        {
          index: 1,
          title: "Greeting",
          createdBy: "summarizer",
          messageCount: 2,
          tokens: 100,
          startsAt: "2026-11-25T10:00:00.000Z",
          sparse: false,
        },
      ],
      suggestionIndex: 1,
      degraded: null,
    },
  };

  /** The handle was spent elsewhere before this pane could use it. */
  const EXPIRED: CompactionPhase = {
    kind: "failed",
    failure: {
      kind: "prepare-expired",
      commandCode: null,
      engineText: "prepare-expired: this preview is no longer pending",
    },
  };

  /** The engine refused for a reason of its own. */
  const FAILED: CompactionPhase = {
    kind: "failed",
    failure: {
      kind: "busy",
      commandCode: null,
      engineText: "busy: another run owns the conversation",
    },
  };

  /**
   * The three steps answering one phase, so a case can stop at the surface it
   * is about.
   *
   * @param phase what a prepare, a commit and a cancel answer
   * @returns the transport
   */
  function compaction(phase: CompactionPhase): CompactionTransport {
    return {
      prepare: () => Promise.resolve(phase),
      commit: () => Promise.resolve(phase),
      cancel: () => Promise.resolve({ kind: "idle" }),
    };
  }

  /**
   * Mount the page with a preview already asked for, and the reader mid-history.
   *
   * The request travels in the page's own params, which is how a host opens the
   * panel without a command: one preview per mount, answered once.
   *
   * @param phase what the compaction steps answer
   * @returns the live box the case drives
   */
  async function mountWithPanel(phase: CompactionPhase): Promise<ScrollBox> {
    mount({
      blocks: [text("m-1", "the message the reader is on"), text("m-2", "and one after it")],
      props: { params: { compaction: "preview" } },
      compact: compaction(phase),
    });

    const box = makeScrollable(scroller(), 2000, 400);

    box.top = 500;
    await reportScroll();

    await waitFor(() => expect(screen.getByTestId("compaction-panel")).toBeDefined());

    return box;
  }

  it("puts the reader back in place when a preview is cancelled", async () => {
    const box = await mountWithPanel(PREVIEW);

    await act(async () => {
      fireEvent.click(screen.getByTestId("compaction-cancel"));
    });

    await waitFor(() => expect(screen.queryByTestId("compaction-panel")).toBeNull());

    expect(box.top).toBe(500);
    expect(screen.getByText("the message the reader is on")).toBeDefined();
  });

  it("offers a fresh preview when the handle expired, and leaves the reader in place", async () => {
    const box = await mountWithPanel(EXPIRED);

    // An expired handle is a thing to redo, not a failure to shout about: the
    // control beside it asks for a new preview.
    expect(screen.getByTestId("compaction-reprepare")).toBeDefined();

    await act(async () => {
      fireEvent.click(screen.getByTestId("compaction-close"));
    });

    await waitFor(() => expect(screen.queryByTestId("compaction-panel")).toBeNull());

    expect(box.top).toBe(500);
    expect(screen.getByText("and one after it")).toBeDefined();
  });

  it("offers a retry after a refusal, and leaves the reader in place", async () => {
    const box = await mountWithPanel(FAILED);

    expect(screen.getByTestId("compaction-retry")).toBeDefined();
    expect(screen.getByTestId("compaction-engine-text").textContent).toContain("another run owns");

    await act(async () => {
      fireEvent.click(screen.getByTestId("compaction-close"));
    });

    await waitFor(() => expect(screen.queryByTestId("compaction-panel")).toBeNull());

    expect(box.top).toBe(500);
    expect(screen.getByText("the message the reader is on")).toBeDefined();
  });
});

describe("the page's single body", () => {
  it("puts attachments and model controls below the input and waits for the model receipt", async () => {
    const handle = "deepseek/deepseek-flash";
    const send = vi.fn<ConversationTransport["send"]>().mockResolvedValue({ kind: "accepted" });
    const listeners = new Set<() => void>();
    let writing = false;
    let effort: ModelEffort = "none";
    const write = vi.fn<ConversationModelTransport["write"]>().mockImplementation(async () => {
      writing = true;
      for (const listener of listeners) listener();
      await Promise.resolve();
      effort = "max";
      writing = false;
      for (const listener of listeners) listener();
      return { ok: true, value: { handle, effort, scope: "conversation" } };
    });
    const model: ConversationModelTransport = {
      read: async () => ({ ok: true, value: { handle, effort, scope: "conversation" } }),
      list: async () => ({
        ok: true,
        value: [
          {
            id: "flash-none",
            handle,
            label: "Flash",
            effort: "none",
            effortOverrides: [],
            isDefault: true,
          },
          {
            id: "flash-max",
            handle,
            label: "Flash",
            effort: "max",
            effortOverrides: [],
            isDefault: false,
          },
        ],
      }),
      write,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      isWriting: () => writing,
    };
    mount({
      transport: {
        agentId: "agent-a",
        send,
        model,
        files: {
          memory: createConversationAttachments(),
          send: async () => ({ outcome: { kind: "accepted" }, stored: true }),
        },
      },
    });
    const input = await screen.findByTestId("composer-input");
    const attach = screen.getByLabelText("Attach a file");
    const trigger = screen.getByTitle("Model & reasoning");
    expect(input.compareDocumentPosition(attach) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(attach.closest(".hz-conversation-toolbar")).toBe(
      trigger.closest(".hz-conversation-toolbar"),
    );
    await waitFor(() => expect(trigger.textContent).toContain("Off"));
    fireEvent.click(trigger);
    const reasoning = await screen.findByLabelText("Reasoning effort");
    fireEvent.change(reasoning, { target: { value: "max" } });
    fireEvent.change(input, { target: { value: "hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    fireEvent.click(screen.getByTestId("composer-send"));
    expect(send).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledWith({ model_id: "flash-max", model_handle: handle });
    await waitFor(() => expect(trigger.textContent).toContain("Maximum"));
    fireEvent.click(screen.getByTestId("composer-send"));
    expect(send).toHaveBeenCalledWith("hello");
  });

  it("draws one body with no visible title band", () => {
    mount({ blocks: [text("m-1", "an answer")] });

    // A dock or editor tab already names the page, so a visible band would print
    // the same words a second time. The heading is kept visually hidden because a
    // page still needs one, and a host without a tab still has to reach it.
    expect(document.querySelector(".hz-surface__title")).toBeNull();
    expect(document.querySelector(".hz-surface__toolbar")).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Conversation" })).toBeDefined();
    // One reading column for every host, with no presentation marker to select on.
    expect(screen.getByTestId("conversation-reading").className).toBe("hz-reading");
    expect(scroller().tagName).toBe("SECTION");
  });

  it("gives the reader's turn the body's bubble contrast", () => {
    mount({
      blocks: [text("m-user", "my question", "user"), text("m-agent", "the answer")],
    });

    const reading = screen.getByTestId("conversation-reading");

    // The body's stylesheet buys the reader's turn its contrast through this pair
    // of hooks on the marked reading column. The shared message sheet is
    // untouched, so a turn outside this body keeps its own bubble.
    expect(
      reading.querySelector(
        '.hz-reading__turn[data-role="user"] .hz-message-text[data-role="user"]',
      ),
    ).not.toBeNull();
    expect(
      reading.querySelector(
        '.hz-reading__turn[data-role="assistant"] .hz-message-text[data-role="assistant"]',
      ),
    ).not.toBeNull();
  });
});

describe("which side a turn is drawn on", () => {
  it("puts the user's turn at the end of the column and the answer at the start", () => {
    mount({
      blocks: [text("m-user", "my question", "user"), text("m-agent", "the answer")],
    });

    const user = document.querySelector<HTMLElement>('[data-block-id="m-user"]');
    const agent = document.querySelector<HTMLElement>('[data-block-id="m-agent"]');
    const reading = screen.getByTestId("conversation-reading");

    expect(user).not.toBeNull();
    expect(agent).not.toBeNull();

    // Both turns are read in one column, which is what makes them comparable at
    // all: two panes' worth of alignment in two boxes would not be a dialogue.
    expect(reading.contains(user) && reading.contains(agent)).toBe(true);

    // The attribute is what the stylesheet can select and the style is what makes
    // it true; a turn that lost either would read as the wrong speaker.
    expect(user?.getAttribute("data-align")).toBe("end");
    expect(user?.style.alignSelf).toBe("flex-end");
    expect(agent?.getAttribute("data-align")).toBe("start");
    expect(agent?.style.alignSelf).toBe("stretch");

    // The speaker's own words are the right-hand bubble; the answer keeps the
    // reading measure.
    expect(screen.getAllByTestId("message-block-text")[0]?.getAttribute("data-role")).toBe("user");
    expect(screen.getAllByTestId("message-block-text")[1]?.getAttribute("data-role")).toBe(
      "assistant",
    );
  });

  it("keeps a successful tool call folded to its one row", () => {
    mount({ blocks: [OK_CALL] });

    const card = screen.getByTestId("message-block-tool_call");

    expect(card.getAttribute("data-outcome")).toBe("ok");
    expect(card.getAttribute("data-collapsible")).toBe("true");

    const toggle = card.querySelector("button");

    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    // Folded means the payload is not in the DOM at all -- not clipped: twenty
    // calls in one conversation stay scannable, and a reader who wants the output
    // opens the one they care about.
    expect(card.querySelector("pre")).toBeNull();
    expect(card.children).toHaveLength(1);
  });
});

describe("the conversation fixture both shells render", () => {
  it("draws the shared blocks as the one reading column", () => {
    mount({ blocks: CONVERSATION_FIXTURE.blocks });

    // The same blocks the desktop and panel host tests mount, so a difference
    // between those two shells cannot hide behind two hand-written fixtures.
    expect(screen.getByText("What does the shared conversation body draw?")).toBeDefined();
    expect(
      screen.getByText("One reading column, shared by the desktop dock and the editor panel."),
    ).toBeDefined();

    const question = document.querySelector<HTMLElement>('[data-block-id="message-question"]');
    const answer = document.querySelector<HTMLElement>('[data-block-id="message-answer"]');

    expect(question?.getAttribute("data-align")).toBe("end");
    expect(answer?.getAttribute("data-align")).toBe("start");

    const card = screen.getByTestId("message-block-tool_call");

    expect(card.getAttribute("data-collapsible")).toBe("true");
    expect(card.querySelector("pre")).toBeNull();
    expect(screen.getByTestId("conversation-reading").className).toBe("hz-reading");
  });
});

/** A live store holding these turns, as if they had just arrived. */
function liveWith(blocks: readonly Block[]): LiveFeedValue {
  return {
    blocks,
    streaming: false,
    late: 0,
    apply: () => undefined,
    reset: () => undefined,
  };
}

/** One compaction summary, as the content model maps it. */
function folded(messageId: string, body: string): Block {
  return {
    id: `${messageId}:summary:0`,
    messageId,
    runId: null,
    role: "system",
    type: "summary",
    summary: body,
    raw: { id: messageId, message_type: "summary_message", summary: body },
  };
}

/** The message ids the topic dividers sit above, in document order. */
function markedMessageIds(): readonly string[] {
  const reading = screen.getByTestId("conversation-reading");

  return Array.from(reading.querySelectorAll<HTMLElement>('[data-testid="topic-divider"]')).map(
    (node) => node.closest<HTMLElement>("[data-block-id]")?.getAttribute("data-block-id") ?? "",
  );
}

/** The two marks and the message rows, in the order the reader meets them. */
function markAndRowOrder(): readonly string[] {
  const reading = screen.getByTestId("conversation-reading");

  return Array.from(
    reading.querySelectorAll<HTMLElement>(
      '[data-testid="compaction-boundary"], [data-testid="topic-divider"], [data-testid^="message-block"]',
    ),
  ).map((node) => node.getAttribute("data-testid") ?? "");
}

/** One conversation's marks, read the same way whichever path produced it. */
interface MarkReading {
  /** The set of message ids a topic divider sits above. */
  readonly topics: ReadonlySet<string>;
  /** The set of message ids a compaction fold sits above. */
  readonly folds: ReadonlySet<string>;
  /** The two marks and the rows, in document order. */
  readonly order: readonly string[];
}

/** Read the marks the page drew. */
function marksDrawn(): MarkReading {
  const reading = screen.getByTestId("conversation-reading");
  const folds = new Set(
    Array.from(reading.querySelectorAll<HTMLElement>('[data-testid="compaction-boundary"]')).map(
      (node) => node.closest<HTMLElement>("[data-block-id]")?.getAttribute("data-block-id") ?? "",
    ),
  );

  return { topics: new Set(markedMessageIds()), folds, order: markAndRowOrder() };
}

/**
 * The topic index of one conversation, as both hosts hand it to the page.
 *
 * Two blocks, so the first names the topic that ends where the second begins:
 * the shape every divider rule reads.
 */
const TOPIC_INDEX = [
  { boundaryMessageId: "m-1", title: "Setting up" },
  { boundaryMessageId: "m-5", title: null },
];

/** The same conversation, whole. */
const WHOLE = [text("m-1", "first"), text("m-3", "second"), text("m-5", "third")];

describe("a reopened conversation marks its topics where a live one does", () => {
  it("sets the same marked message ids from stored history", () => {
    mount({ blocks: WHOLE, props: { topicBoundaries: TOPIC_INDEX } });

    expect(marksDrawn().topics).toEqual(new Set(["m-5"]));
  });

  it("sets the same marked message ids when the turns arrive live", () => {
    // The same conversation, drawn from the live store instead of a stored page:
    // a reader who watched it happen must not see a different set of breaks than
    // one who reopened it afterwards.
    mount({ live: liveWith(WHOLE), props: { topicBoundaries: TOPIC_INDEX } });

    expect(marksDrawn().topics).toEqual(new Set(["m-5"]));
  });

  it("sets the same marked message ids when history and live turns are merged", () => {
    mount({
      blocks: [text("m-1", "first"), text("m-3", "second")],
      live: liveWith([text("m-5", "third")]),
      props: { topicBoundaries: TOPIC_INDEX },
    });

    expect(marksDrawn().topics).toEqual(new Set(["m-5"]));
  });
});

describe("the compaction fold and the topic line on one turn", () => {
  /** One end-of-topic that lands on the fold's own turn. */
  const CUT_AND_TOPIC = [
    { boundaryMessageId: "m-0", title: "Before the fold" },
    { boundaryMessageId: "m-1", title: null },
  ];

  /** A conversation whose oldest kept message is the fold. */
  const FOLDED = [folded("m-1", "The folded history"), text("m-2", "after the fold")];

  it("draws the fold first on a reopened conversation", () => {
    mount({ blocks: FOLDED, props: { topicBoundaries: CUT_AND_TOPIC } });

    const marks = marksDrawn();

    // Both marks name one turn, and the fold is the outer fact: everything below
    // it was kept, and the topic line names a boundary inside that.
    expect(marks.folds).toEqual(new Set(["m-1"]));
    expect(marks.topics).toEqual(new Set(["m-1"]));
    expect(marks.order[0]).toBe("compaction-boundary");
    expect(marks.order[1]).toBe("topic-divider");
  });

  it("draws the fold first when the turns arrive live", () => {
    mount({ live: liveWith(FOLDED), props: { topicBoundaries: CUT_AND_TOPIC } });

    const marks = marksDrawn();

    expect(marks.folds).toEqual(new Set(["m-1"]));
    expect(marks.topics).toEqual(new Set(["m-1"]));
    expect(marks.order[0]).toBe("compaction-boundary");
    expect(marks.order[1]).toBe("topic-divider");
  });

  it("cuts the same set live as it does reopened", () => {
    const reopened = mount({ blocks: FOLDED, props: { topicBoundaries: CUT_AND_TOPIC } });

    expect(marksDrawn().folds).toEqual(new Set(["m-1"]));

    reopened.setLive(liveWith(FOLDED));
    reopened.setBlocks([]);

    expect(marksDrawn().folds).toEqual(new Set(["m-1"]));
  });
});
