// @vitest-environment jsdom
/**
 * The topic page's panel half, from a host frame to the state the body draws.
 *
 * The shared body is handed one reading and draws it, so it can prove nothing
 * about who produced that reading. The container below is the producer, and the
 * claims about it are the ones a screenshot cannot show:
 *
 * - the document reads the default shape once it has a host, and posts nothing
 *   in a plain browser where no answer could arrive;
 * - an answer is applied only under the request id it answers, so a late answer
 *   for a previous shape cannot repaint the page;
 * - a refusal and every other failure keep their own heading and the host's
 *   sentence verbatim;
 * - an empty reading is a successful empty state, not a failure;
 * - the agent-wide reading keeps its degradation notice, its reasons and the
 *   conversations it could not read beside the rows;
 * - the write form exists only with a host, sends one checked title, and draws
 *   the host's receipt or refusal;
 * - the registered definition mounts this container on the panel's own channel.
 */

import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { LocaleProvider, topicsPage, type PageProps } from "@haruyuki/ui";

import { resetWebviewApi } from "../bridge.js";
import {
  TopicPageContainer,
  withTopicPageContainer,
  type TopicPageOutboundMessage,
  type TopicPagePort,
} from "../topic-page-container.js";

/** One recording channel whose answers the case delivers. */
interface RecordingPort {
  readonly port: TopicPagePort;
  /** Every message this document posted, in order. */
  readonly posted: TopicPageOutboundMessage[];
  /** Deliver one host message into the document. */
  deliver(message: unknown): void;
}

/**
 * Build one recording channel.
 *
 * @returns the channel and the two halves a case uses
 */
function recordingPort(): RecordingPort {
  const posted: TopicPageOutboundMessage[] = [];
  let listener: ((message: unknown) => void) | null = null;

  return {
    posted,
    port: {
      post(message: TopicPageOutboundMessage): void {
        posted.push(message);
      },
      subscribe(next: (message: unknown) => void): () => void {
        listener = next;

        return () => {
          listener = null;
        };
      },
    },
    deliver(message: unknown): void {
      listener?.(message);
    },
  };
}

/** One block row as the host maps it. */
function blockRow(index = 1, title: string | null = "Intro"): unknown {
  return {
    index,
    title,
    markerNumber: null,
    anchorMessageId: "message-1",
    boundaryMessageId: "boundary-1",
    messageCount: 2,
    tokens: 9,
    absorbedTitles: [],
    sparse: false,
  };
}

/** One ready blocks reading. */
function blocksReading(blocks: readonly unknown[] = [blockRow()]): unknown {
  return { mode: "blocks", conversationId: "conv-1", contextMessageCount: 10, blocks };
}

/** One marker row as the host maps it. */
function markerRow(number = 1, title = "Intro"): unknown {
  return {
    number,
    title,
    author: "user",
    createdAt: "2026-01-01T00:00:00.000Z",
    anchorMessageId: "message-1",
    anchorInContext: true,
    boundaryMessageId: "boundary-1",
  };
}

/** One ready context reading. */
function contextReading(markers: readonly unknown[] = [markerRow()]): unknown {
  return {
    mode: "context",
    conversationId: "conv-1",
    contextMessageCount: 10,
    markers,
  };
}

/** One ready agent-wide reading with the degradation the host forwarded. */
function allReading(): unknown {
  return {
    mode: "all",
    agentId: "agent-a",
    markers: [
      { ...(markerRow(2, "Build the page") as Record<string, unknown>), conversationId: "conv-1" },
    ],
    degradation: {
      reasons: ["no-agent-wide-wire", "enumeration-truncated"],
      unreadableConversations: [
        { conversationId: "conv-2", message: "this conversation is hidden" },
      ],
      capped: true,
    },
  };
}

/** One failure arm as the host states it. */
function failure(kind: "refused" | "failed", message: string): unknown {
  return { kind, message };
}

afterEach(() => {
  resetWebviewApi();
  Reflect.deleteProperty(globalThis, "acquireVsCodeApi");
});

describe("the document's first read", () => {
  it("reads the default shape once it has a host", () => {
    const channel = recordingPort();

    render(<TopicPageContainer port={channel.port} />);

    expect(channel.posted).toHaveLength(1);
    expect(channel.posted[0]).toMatchObject({ kind: "topic.page.list", mode: "blocks" });
    expect(screen.getByTestId("topic-loading")).toBeDefined();
  });

  it("asks nothing in a plain browser, where no answer could arrive", () => {
    render(<TopicPageContainer />);

    // No host handle: the page draws its own idle state rather than a wait that
    // nobody can end, and it offers no write form.
    expect(screen.getByTestId("topic-idle")).toBeDefined();
    expect(screen.queryByTestId("topic-loading")).toBeNull();
    expect(screen.queryByTestId("topic-mark-form")).toBeNull();
    expect(screen.getByTestId("topic-mark-unavailable")).toBeDefined();
  });
});

describe("a ready reading", () => {
  it("draws the host's blocks", () => {
    const channel = recordingPort();

    render(<TopicPageContainer port={channel.port} />);

    act(() => {
      channel.deliver({
        kind: "topic.page.result",
        requestId: channel.posted[0]?.requestId ?? "",
        reading: blocksReading(),
      });
    });

    expect(screen.getByTestId("topic-block-row")).toBeDefined();
    expect(screen.getByText("Intro")).toBeDefined();
    expect(screen.queryByTestId("topic-loading")).toBeNull();
  });

  it("draws an empty reading as a successful empty state", () => {
    const channel = recordingPort();

    render(<TopicPageContainer port={channel.port} />);

    act(() => {
      channel.deliver({
        kind: "topic.page.result",
        requestId: channel.posted[0]?.requestId ?? "",
        reading: blocksReading([]),
      });
    });

    expect(screen.getByTestId("topic-empty")).toBeDefined();
    expect(screen.getByText("No topic blocks yet")).toBeDefined();
  });

  it("applies an answer only under its own request id", () => {
    const channel = recordingPort();

    render(<TopicPageContainer port={channel.port} />);

    act(() => {
      channel.deliver({
        kind: "topic.page.result",
        requestId: "someone-else",
        reading: blocksReading(),
      });
    });

    expect(screen.getByTestId("topic-loading")).toBeDefined();
    expect(screen.queryByTestId("topic-block-row")).toBeNull();
  });

  it("drops a late answer for the shape the reader left", async () => {
    const user = userEvent.setup();
    const channel = recordingPort();

    render(<TopicPageContainer port={channel.port} />);

    await user.click(screen.getByTestId("topic-mode-context"));

    expect(channel.posted).toHaveLength(2);
    expect(channel.posted[1]).toMatchObject({ kind: "topic.page.list", mode: "context" });

    // The blocks answer was asked for by the shape that is no longer on screen.
    act(() => {
      channel.deliver({
        kind: "topic.page.result",
        requestId: channel.posted[0]?.requestId ?? "",
        reading: blocksReading(),
      });
    });

    expect(screen.getByTestId("topic-loading")).toBeDefined();

    act(() => {
      channel.deliver({
        kind: "topic.page.result",
        requestId: channel.posted[1]?.requestId ?? "",
        reading: contextReading(),
      });
    });

    expect(screen.getByTestId("topic-marker-row")).toBeDefined();
    expect(screen.queryByTestId("topic-block-row")).toBeNull();
  });
});

describe("the binding announcement", () => {
  it("reads again after a first read answered before a conversation existed", () => {
    const channel = recordingPort();

    render(<TopicPageContainer port={channel.port} />);

    act(() => {
      channel.deliver({
        kind: "topic.page.failed",
        requestId: channel.posted[0]?.requestId ?? "",
        failure: failure("failed", "The topic list has no confirmed conversation to read."),
      });
    });

    act(() => {
      channel.deliver({
        kind: "topic.page.binding",
        agentId: "agent-a",
        conversationId: "conv-1",
      });
    });

    expect(channel.posted).toHaveLength(2);
    expect(channel.posted[1]).toMatchObject({ kind: "topic.page.list", mode: "blocks" });
  });

  it("keeps a ready reading that already belongs to the announced pair", () => {
    const channel = recordingPort();

    render(<TopicPageContainer port={channel.port} />);

    act(() => {
      channel.deliver({
        kind: "topic.page.result",
        requestId: channel.posted[0]?.requestId ?? "",
        reading: blocksReading(),
      });
    });

    act(() => {
      channel.deliver({
        kind: "topic.page.binding",
        agentId: "agent-a",
        conversationId: "conv-1",
      });
    });

    expect(channel.posted).toHaveLength(1);
  });

  it("reads again when the announced conversation is not the one drawn", () => {
    const channel = recordingPort();

    render(<TopicPageContainer port={channel.port} />);

    act(() => {
      channel.deliver({
        kind: "topic.page.result",
        requestId: channel.posted[0]?.requestId ?? "",
        reading: blocksReading(),
      });
    });

    act(() => {
      channel.deliver({
        kind: "topic.page.binding",
        agentId: "agent-a",
        conversationId: "conv-2",
      });
    });

    expect(channel.posted).toHaveLength(2);
  });
});

describe("the failure arms", () => {
  it("draws the host's failure sentence and retries under a new id", async () => {
    const user = userEvent.setup();
    const channel = recordingPort();

    render(<TopicPageContainer port={channel.port} />);

    act(() => {
      channel.deliver({
        kind: "topic.page.failed",
        requestId: channel.posted[0]?.requestId ?? "",
        failure: failure("failed", "The topic list has no confirmed conversation to read."),
      });
    });

    expect(screen.getByText("The topic list has no confirmed conversation to read.")).toBeDefined();
    expect(screen.getByText("Topics could not be read")).toBeDefined();

    await user.click(screen.getByTestId("topic-retry"));

    expect(channel.posted).toHaveLength(2);
    expect(channel.posted[1]).toMatchObject({ kind: "topic.page.list", mode: "blocks" });
    expect(channel.posted[1]?.requestId).not.toBe(channel.posted[0]?.requestId);
  });

  it("labels the engine's own refusal differently from every other failure", () => {
    const refused = recordingPort();
    const failed = recordingPort();

    const first = render(<TopicPageContainer port={refused.port} />);

    act(() => {
      refused.deliver({
        kind: "topic.page.failed",
        requestId: refused.posted[0]?.requestId ?? "",
        failure: failure("refused", "the engine says no"),
      });
    });

    expect(screen.getByText("The engine refused the topic request")).toBeDefined();
    expect(screen.getByText("the engine says no")).toBeDefined();

    first.unmount();

    render(<TopicPageContainer port={failed.port} />);

    act(() => {
      failed.deliver({
        kind: "topic.page.failed",
        requestId: failed.posted[0]?.requestId ?? "",
        failure: failure("failed", "the channel closed"),
      });
    });

    expect(screen.getByText("Topics could not be read")).toBeDefined();
    expect(screen.getByText("the channel closed")).toBeDefined();
  });
});

describe("the agent-wide shape", () => {
  it("draws the degradation, its reasons and the conversations it could not read", async () => {
    const user = userEvent.setup();
    const channel = recordingPort();

    render(<TopicPageContainer port={channel.port} />);

    await user.click(screen.getByTestId("topic-mode-all"));

    act(() => {
      channel.deliver({
        kind: "topic.page.result",
        requestId: channel.posted[1]?.requestId ?? "",
        reading: allReading(),
      });
    });

    const notice = screen.getByTestId("topic-all-degradation");

    expect(notice).toBeDefined();
    expect(
      screen.getByText(
        "This list is not one engine snapshot. The engine has no agent-wide topic list, so it was assembled by reading one conversation at a time.",
      ),
    ).toBeDefined();
    expect(
      screen.getByText("The engine exposes no agent-wide list wire for topics."),
    ).toBeDefined();
    expect(
      screen.getByText("The conversation list was truncated, so some conversations were not read."),
    ).toBeDefined();
    expect(screen.getByText("Conversations that could not be read (1)")).toBeDefined();
    expect(screen.getByText("conv-2: this conversation is hidden")).toBeDefined();
    expect(screen.getByTestId("topic-all-row")).toBeDefined();
  });
});

describe("the marker write", () => {
  it("sends one checked title and draws the receipt", async () => {
    const user = userEvent.setup();
    const channel = recordingPort();

    render(<TopicPageContainer port={channel.port} />);

    const field = screen.getByRole("textbox", { name: "Topic title" });

    await user.type(field, "Build the page");
    await user.click(screen.getByTestId("topic-mark-submit"));

    const mark = channel.posted.find((message) => message.kind === "topic.page.mark");

    expect(mark).toMatchObject({ kind: "topic.page.mark", title: "Build the page" });

    act(() => {
      channel.deliver({
        kind: "topic.page.marked",
        requestId: mark?.requestId ?? "",
        markerId: "marker-9",
        turnsSincePrevious: 3,
      });
    });

    expect(screen.getByTestId("topic-mark-written")).toBeDefined();
    expect(screen.getByText("Marker marker-9.")).toBeDefined();
  });

  it("keeps the engine's refusal on the write", async () => {
    const user = userEvent.setup();
    const channel = recordingPort();

    render(<TopicPageContainer port={channel.port} />);

    await user.type(screen.getByRole("textbox", { name: "Topic title" }), "A topic");
    await user.click(screen.getByTestId("topic-mark-submit"));

    const mark = channel.posted.find((message) => message.kind === "topic.page.mark");

    act(() => {
      channel.deliver({
        kind: "topic.page.mark.failed",
        requestId: mark?.requestId ?? "",
        failure: failure("refused", "this conversation is read-only"),
      });
    });

    expect(screen.getByTestId("topic-mark-refused")).toBeDefined();
    expect(screen.getByText("this conversation is read-only")).toBeDefined();
  });

  it("drops a receipt for a write this page is not waiting on", async () => {
    const user = userEvent.setup();
    const channel = recordingPort();

    render(<TopicPageContainer port={channel.port} />);

    await user.type(screen.getByRole("textbox", { name: "Topic title" }), "A topic");
    await user.click(screen.getByTestId("topic-mark-submit"));

    act(() => {
      channel.deliver({
        kind: "topic.page.marked",
        requestId: "someone-else",
        markerId: "marker-9",
        turnsSincePrevious: null,
      });
    });

    expect(screen.queryByTestId("topic-mark-written")).toBeNull();
  });
});

describe("the registered page", () => {
  it("mounts the container on the panel's own channel", () => {
    const posted: Record<string, unknown>[] = [];

    // The handle the editor provides: one `acquireVsCodeApi`, one postMessage.
    Reflect.set(globalThis, "acquireVsCodeApi", () => ({
      postMessage(message: unknown): void {
        posted.push(message as Record<string, unknown>);
      },
    }));
    resetWebviewApi();

    const definition = withTopicPageContainer(topicsPage);
    const Page = definition.component;
    const props: PageProps = {
      instanceId: "topics-1",
      params: {},
      active: true,
      visible: true,
      setTitle: () => undefined,
      setBadge: () => undefined,
      openPage: () => "opened",
      close: () => undefined,
    };

    render(
      <LocaleProvider locale="en">
        <Page {...props} />
      </LocaleProvider>,
    );

    // The wrapper kept the shared definition's identity, so the tab this mounts
    // is still the catalogued topics page.
    expect(definition.id).toBe(topicsPage.id);
    expect(definition.titleKey).toBe(topicsPage.titleKey);
    expect(definition.icon).toBe(topicsPage.icon);
    expect(definition.component).not.toBe(topicsPage.component);

    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ kind: "topic.page.list", mode: "blocks" });
    expect(screen.getByTestId("topic-loading")).toBeDefined();
  });

  it("draws the host's answer on the real channel", () => {
    const posted: Record<string, unknown>[] = [];

    Reflect.set(globalThis, "acquireVsCodeApi", () => ({
      postMessage(message: unknown): void {
        posted.push(message as Record<string, unknown>);
      },
    }));
    resetWebviewApi();

    const Page = withTopicPageContainer(topicsPage).component;
    const props: PageProps = {
      instanceId: "topics-2",
      params: {},
      active: true,
      visible: true,
      setTitle: () => undefined,
      setBadge: () => undefined,
      openPage: () => "opened",
      close: () => undefined,
    };

    render(
      <LocaleProvider locale="en">
        <Page {...props} />
      </LocaleProvider>,
    );

    const requestId = posted[0]?.["requestId"];

    act(() => {
      globalThis.dispatchEvent(
        new MessageEvent("message", {
          data: { kind: "topic.page.result", requestId, reading: contextReading() },
        }),
      );
    });

    const row = screen.getByTestId("topic-marker-row");

    expect(row).toBeDefined();
    expect(within(row).getByText("#1")).toBeDefined();
  });
});

/** One ready preview reading, in the shared view shape. */
function showReading(): unknown {
  return {
    target: {
      number: 1,
      title: "Intro",
      author: "user",
      createdAt: "2026-01-01T00:00:00.000Z",
      evicted: false,
    },
    text: "Topic: Intro\n\nThe topic ends at the newest message of the session.\n\n1. user:\none",
    completeText: "Topic: Intro\n\n1. user:\none",
    bytes: 80,
    budgetBytes: 8000,
    completeBytes: 20,
    truncated: true,
    messageCount: 1,
    shownMessageCount: 1,
    omittedMessageCount: 0,
  };
}

/** Render the document with a ready context reading, so a marker row has its preview. */
async function renderWithMarkers(channel: RecordingPort): Promise<void> {
  render(<TopicPageContainer port={channel.port} />);

  act(() => {
    channel.deliver({
      kind: "topic.page.result",
      requestId: channel.posted[0]?.requestId ?? "",
      reading: contextReading(),
    });
  });
}

describe("the preview direction", () => {
  it("posts the row's selector and draws the host's reading", async () => {
    const user = userEvent.setup();
    const channel = recordingPort();

    await renderWithMarkers(channel);

    const row = screen.getByTestId("topic-marker-row");

    await user.click(within(row).getByRole("button", { name: "Preview #1" }));

    const previewRequest = channel.posted[1];

    expect(previewRequest).toMatchObject({ kind: "topic.page.show", selector: "#1" });

    act(() => {
      channel.deliver({
        kind: "topic.page.show.result",
        requestId: previewRequest?.requestId ?? "",
        reading: showReading(),
        canExport: true,
      });
    });

    expect(screen.getByTestId("topic-show-preview")).toBeDefined();
    expect(screen.getByText(/The topic ends at the newest message of the session/)).toBeDefined();
    expect(screen.getByTestId("topic-show-export")).toBeDefined();
  });

  it("draws no export control when the host cannot write a file", async () => {
    const user = userEvent.setup();
    const channel = recordingPort();

    await renderWithMarkers(channel);
    await user.click(
      within(screen.getByTestId("topic-marker-row")).getByRole("button", { name: "Preview #1" }),
    );

    const previewRequest = channel.posted[1];

    act(() => {
      channel.deliver({
        kind: "topic.page.show.result",
        requestId: previewRequest?.requestId ?? "",
        reading: showReading(),
        canExport: false,
      });
    });

    expect(screen.queryByTestId("topic-show-export")).toBeNull();
  });

  it("posts an export for the selector the preview was drawn from", async () => {
    const user = userEvent.setup();
    const channel = recordingPort();

    await renderWithMarkers(channel);
    await user.click(
      within(screen.getByTestId("topic-marker-row")).getByRole("button", { name: "Preview #1" }),
    );

    const previewRequest = channel.posted[1];

    act(() => {
      channel.deliver({
        kind: "topic.page.show.result",
        requestId: previewRequest?.requestId ?? "",
        reading: showReading(),
        canExport: true,
      });
    });

    await user.click(screen.getByTestId("topic-show-export"));

    expect(channel.posted[2]).toMatchObject({
      kind: "topic.page.export",
      selector: previewRequest?.kind === "topic.page.show" ? previewRequest.selector : "",
    });
  });

  it("keeps the preview when the export was cancelled", async () => {
    const user = userEvent.setup();
    const channel = recordingPort();

    await renderWithMarkers(channel);
    await user.click(
      within(screen.getByTestId("topic-marker-row")).getByRole("button", { name: "Preview #1" }),
    );

    const previewRequest = channel.posted[1];

    act(() => {
      channel.deliver({
        kind: "topic.page.show.result",
        requestId: previewRequest?.requestId ?? "",
        reading: showReading(),
        canExport: true,
      });
    });

    await user.click(screen.getByTestId("topic-show-export"));

    const exportRequest = channel.posted[2];

    act(() => {
      channel.deliver({
        kind: "topic.page.export.cancelled",
        requestId: exportRequest?.requestId ?? "",
      });
    });

    expect(screen.getByTestId("topic-show-preview")).toBeDefined();
  });

  it("draws the host's sentence when the export wrote nothing", async () => {
    const user = userEvent.setup();
    const channel = recordingPort();

    await renderWithMarkers(channel);
    await user.click(
      within(screen.getByTestId("topic-marker-row")).getByRole("button", { name: "Preview #1" }),
    );

    const previewRequest = channel.posted[1];

    act(() => {
      channel.deliver({
        kind: "topic.page.show.result",
        requestId: previewRequest?.requestId ?? "",
        reading: showReading(),
        canExport: true,
      });
    });

    await user.click(screen.getByTestId("topic-show-export"));

    const exportRequest = channel.posted[2];

    act(() => {
      channel.deliver({
        kind: "topic.page.export.failed",
        requestId: exportRequest?.requestId ?? "",
        failure: failure("failed", "the file holds 12 bytes after a 42-byte write"),
      });
    });

    expect(screen.getByTestId("topic-show-error")).toBeDefined();
    expect(screen.getByText("the file holds 12 bytes after a 42-byte write")).toBeDefined();
  });
});
