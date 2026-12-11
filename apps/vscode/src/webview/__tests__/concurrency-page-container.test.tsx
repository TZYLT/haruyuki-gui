// @vitest-environment jsdom
/**
 * The concurrent-work page's panel half, from a host message to what the reader
 * sees.
 *
 * The shared body's own suite proves what one injection draws; it can prove
 * nothing about who produced it. The container below is the producer, and the
 * claims here are the ones a screenshot cannot show:
 *
 * - a mounted page asks for the two readings, and a movement the host pushes
 *   afterwards is drawn rather than left as a permanent wait;
 * - a removal posts the engine's row id and draws the engine's own word for why
 *   the row left, which arrives as a separate frame from the removal's answer;
 * - a row the engine no longer had is drawn as the neutral sentence, not as a
 *   failure;
 * - a failed removal draws the host's sentence and the engine's own text;
 * - a failed read draws the section's error state instead of an empty list.
 */

import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import type { PageProps } from "@haruyuki/ui";

import {
  ConcurrencyPageContainer,
  type ConcurrencyPageChannel,
} from "../concurrency-page-container.js";
import type { ConcurrencyPageOutboundMessage } from "../concurrency-page-messages.js";

/** The pair the host confirms in the ordinary case. */
const PAIR = { agentId: "agent-a", conversationId: "default" };

/** Props a page gets from its frame; none of them is read by the container. */
const PROPS: PageProps = {
  instanceId: "page-1",
  params: {},
  active: true,
  visible: true,
  setTitle: () => undefined,
  setBadge: () => undefined,
  openPage: () => "page-2",
  close: () => undefined,
};

/** One channel whose sends are recorded and whose messages a case delivers. */
interface RecordingChannel {
  readonly channel: ConcurrencyPageChannel;
  /** Every message this document posted, in order. */
  readonly posted: ConcurrencyPageOutboundMessage[];
  /** Deliver one host message into the document. */
  deliver(message: unknown): void;
}

/**
 * Build one recording channel.
 *
 * @returns the channel and the halves a case uses
 */
function recordingChannel(): RecordingChannel {
  const posted: ConcurrencyPageOutboundMessage[] = [];
  let listener: ((message: unknown) => void) | null = null;

  return {
    posted,
    channel: {
      post(message: ConcurrencyPageOutboundMessage): void {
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

/** One queue reading with a single removable row. */
function queueReading(): unknown {
  return {
    kind: "ready",
    turns: [{ itemId: "q-1", text: "One more question", paused: false }],
  };
}

/** One update carrying a queue and no runs. */
function update(readings: { queue: unknown; subagents: unknown }): unknown {
  return { kind: "concurrency.page.update", binding: PAIR, readings };
}

/** One answer to a named request. */
function answer(requestId: string, result: unknown): unknown {
  return { kind: "concurrency.page.answer", requestId, binding: PAIR, result };
}

/** @param posted the posted messages @returns the ones of one action */
function sent(
  posted: readonly ConcurrencyPageOutboundMessage[],
  action: string,
): ConcurrencyPageOutboundMessage[] {
  return posted.filter((message) => message.action === action);
}

describe("ConcurrencyPageContainer", () => {
  afterEach(() => {
    cleanup();
  });

  it("asks for the two readings on mount, and draws a movement the host pushes", async () => {
    const port = recordingChannel();

    render(<ConcurrencyPageContainer {...PROPS} channel={port.channel} />);

    expect(sent(port.posted, "read")).toHaveLength(1);

    await act(async () => {
      port.deliver(update({ queue: queueReading(), subagents: { kind: "ready", runs: [] } }));
    });

    // The page opens its queue: the section is the page's reason to exist, so
    // the disclosure starts open and the measured turn is drawn at once.
    expect(screen.getByTestId("queue-toggle").textContent).toBe("Hide the queue");
    expect(screen.getByText("One more question")).toBeTruthy();
  });

  it("removes one row and draws the engine's own reason it left", async () => {
    const port = recordingChannel();

    render(<ConcurrencyPageContainer {...PROPS} channel={port.channel} />);

    await act(async () => {
      port.deliver(update({ queue: queueReading(), subagents: { kind: "ready", runs: [] } }));
    });

    // The reason travels on its own frame, before the removal's answer.
    await act(async () => {
      port.deliver({
        kind: "concurrency.page.departures",
        conversationId: PAIR.conversationId,
        departures: [{ itemId: "q-1", disposition: "dequeued" }],
      });
    });

    await userEvent.click(screen.getByTestId("queue-remove"));

    const removals = sent(port.posted, "remove");

    expect(removals).toHaveLength(1);
    expect(removals[0]?.itemId).toBe("q-1");

    await act(async () => {
      port.deliver(
        answer(removals[0]?.requestId ?? "", {
          ok: true,
          value: { state: "removal", removed: true },
        }),
      );
    });

    expect(screen.getByTestId("queue-notice").textContent).toContain(
      "The engine dequeued that turn.",
    );
    // The list that follows is what proves the removal, so the page asks again.
    expect(sent(port.posted, "read").length).toBeGreaterThan(1);
  });

  it("draws a row the engine no longer had as the neutral sentence", async () => {
    const port = recordingChannel();

    render(<ConcurrencyPageContainer {...PROPS} channel={port.channel} />);

    await act(async () => {
      port.deliver(update({ queue: queueReading(), subagents: { kind: "ready", runs: [] } }));
    });

    await userEvent.click(screen.getByTestId("queue-remove"));

    const requestId = sent(port.posted, "remove")[0]?.requestId ?? "";

    await act(async () => {
      port.deliver(answer(requestId, { ok: true, value: { state: "removal", removed: false } }));
    });

    expect(screen.getByTestId("queue-notice").textContent).toContain(
      "That turn was no longer queued; the queue was read again.",
    );
  });

  it("draws a failed removal with the host's sentence and the engine's text", async () => {
    const port = recordingChannel();

    render(<ConcurrencyPageContainer {...PROPS} channel={port.channel} />);

    await act(async () => {
      port.deliver(update({ queue: queueReading(), subagents: { kind: "ready", runs: [] } }));
    });

    await userEvent.click(screen.getByTestId("queue-remove"));

    const requestId = sent(port.posted, "remove")[0]?.requestId ?? "";

    await act(async () => {
      port.deliver(
        answer(requestId, {
          ok: false,
          failure: {
            kind: "engine",
            message: "the engine refused the removal",
            engineText: "queue item is not removable",
          },
        }),
      );
    });

    const notice = screen.getByTestId("queue-notice");

    expect(notice.textContent).toContain("That turn could not be removed.");
    expect(notice.textContent).toContain("queue item is not removable");
  });

  it("draws a failed read as the section's error state, not as an empty queue", async () => {
    const port = recordingChannel();

    render(<ConcurrencyPageContainer {...PROPS} channel={port.channel} />);

    const requestId = sent(port.posted, "read")[0]?.requestId ?? "";

    await act(async () => {
      port.deliver(
        answer(requestId, {
          ok: false,
          failure: { kind: "transport", message: "the host could not read it", engineText: null },
        }),
      );
    });

    // Both sections draw the failure, so the sentence appears once per reading.
    expect(screen.getAllByText("The queue could not be read").length).toBeGreaterThan(0);
    expect(screen.getAllByText("the host could not read it").length).toBeGreaterThan(0);
  });

  it("ignores a movement filed under another conversation", async () => {
    const port = recordingChannel();

    render(<ConcurrencyPageContainer {...PROPS} channel={port.channel} />);

    await act(async () => {
      port.deliver(update({ queue: queueReading(), subagents: { kind: "ready", runs: [] } }));
    });

    await act(async () => {
      port.deliver({
        kind: "concurrency.page.update",
        binding: { agentId: "agent-a", conversationId: "other" },
        readings: {
          queue: {
            kind: "ready",
            turns: [{ itemId: "q-9", text: "Another conversation", paused: false }],
          },
          subagents: { kind: "ready", runs: [] },
        },
      });
    });

    expect(screen.queryByText("Another conversation")).toBeNull();
    expect(screen.getByText("One more question")).toBeTruthy();
  });
});
