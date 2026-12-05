// @vitest-environment jsdom
/**
 * The topic page's two halves joined over one channel.
 *
 * The host suite and the document suite each pin their own side against a
 * recorder. This case drives the real pair: the document posts through the real
 * container, the real page link reads the answer through the shared data plane,
 * and the document draws what the link posted. It is the only place that proves
 * the two message vocabularies agree, so a renamed kind or a view field that one
 * side stopped sending fails here rather than in a window nobody launched.
 *
 * The extension host's page registration and the panel's real webview bridge are
 * not exercised: this case joins the two modules, not the editor around them.
 */

import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { TopicPageContainer, type TopicPagePort } from "../../webview/topic-page-container.js";
import { createTopicPageLink } from "../topic-page-link.js";

/** The pair every case runs as, when the host has confirmed one. */
const PAIR = { agentId: "agent-a", conversationId: "conv-1" };

/** One successful command reply. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** One readable topic list answer for the panel's conversation. */
function listAnswer(): unknown {
  return {
    success: true,
    conversation_id: PAIR.conversationId,
    context_message_count: 10,
    markers: [
      {
        id: "marker-1",
        title: "Intro",
        created_by: "user",
        created_at: "2026-01-01T00:00:00.000Z",
        anchor_message_id: "message-1",
        anchor_index: 1,
      },
    ],
    blocks: [
      {
        index: 1,
        title: "Intro",
        marker_id: "marker-1",
        created_by: "user",
        anchor_message_id: null,
        tagged_at: null,
        absorbed_titles: [],
        boundary_message_id: "boundary-1",
        start_index: 1,
        end_index: 2,
        rewind_turns: 0,
        start_marker_anchor_message_id: null,
        message_count: 2,
        tokens: 9,
        starts_at: "2026-01-01T00:00:00.000Z",
        sparse: false,
        compaction: false,
        summary: null,
      },
    ],
  };
}

/** One readable marker write receipt. */
function markAnswer(): unknown {
  return {
    success: true,
    conversation_id: PAIR.conversationId,
    marker_id: "marker-9",
    anchor_message_id: "message-9",
    context_message_count: 12,
    turns_since_previous: null,
  };
}

/** The joined harness: one document, one link and the recording command route. */
interface Joint {
  readonly invoke: ReturnType<typeof vi.fn>;
  readonly calls: CommandCall[];
  readonly bind: (pair: typeof PAIR | null) => void;
  /** Fire the conversation feed's settlement, as the host would. */
  readonly settle: () => void;
}

/**
 * Build one document over one real link.
 *
 * @param reply the command answer the fake child gives
 * @returns the harness and the rendered marker
 */
function join(
  reply: (call: CommandCall) => CommandReply,
): Joint & { readonly element: ReactElement } {
  let listener: ((message: unknown) => void) | null = null;
  let bindingListener: (() => void) | null = null;
  const calls: CommandCall[] = [];
  let pair: typeof PAIR | null = PAIR;

  const invoke = vi.fn(async (call: CommandCall): Promise<CommandReply> => {
    calls.push(call);

    return reply(call);
  });

  const link = createTopicPageLink({
    post: (message) => {
      listener?.(message);
    },
    invoke,
    binding: () => pair,
    onBindingChange: (next) => {
      bindingListener = next;

      return () => {
        bindingListener = null;
      };
    },
    log: vi.fn(),
  });

  const port: TopicPagePort = {
    post: (message) => {
      link.receive(message);
    },
    subscribe: (next) => {
      listener = next;

      return () => {
        listener = null;
      };
    },
  };

  return {
    invoke,
    calls,
    bind(next): void {
      pair = next;
    },
    settle(): void {
      bindingListener?.();
    },
    element: <TopicPageContainer port={port} />,
  };
}

describe("the topic page joined end to end", () => {
  it("draws the engine's reading that the real link answered with", async () => {
    const joint = join(() => answered(listAnswer()));

    render(joint.element);

    await vi.waitFor(() => {
      expect(screen.getByTestId("topic-block-row")).toBeDefined();
    });

    expect(joint.calls[0]).toEqual({
      capability: "topic.list",
      body: { conversation_id: PAIR.conversationId, agent_id: PAIR.agentId },
    });
    expect(screen.getByText("Intro")).toBeDefined();
  });

  it("draws the link's missing-binding sentence without asking the child", async () => {
    const joint = join(() => answered(listAnswer()));

    joint.bind(null);
    render(joint.element);

    await vi.waitFor(() => {
      expect(
        screen.getByText("The topic list has no confirmed conversation to read."),
      ).toBeDefined();
    });

    expect(joint.invoke).not.toHaveBeenCalled();
  });

  it("reads again when the host announces the conversation it confirmed", async () => {
    const joint = join(() => answered(listAnswer()));

    joint.bind(null);
    render(joint.element);

    await vi.waitFor(() => {
      expect(
        screen.getByText("The topic list has no confirmed conversation to read."),
      ).toBeDefined();
    });

    joint.bind(PAIR);

    act(() => {
      joint.settle();
    });

    await vi.waitFor(() => {
      expect(screen.getByTestId("topic-block-row")).toBeDefined();
    });

    expect(screen.queryByText("The topic list has no confirmed conversation to read.")).toBeNull();
  });

  it("writes a marker through both halves and draws the receipt", async () => {
    const user = userEvent.setup();
    const joint = join((call) =>
      answered(call.capability === "topic.mark" ? markAnswer() : listAnswer()),
    );

    render(joint.element);

    await vi.waitFor(() => {
      expect(screen.getByTestId("topic-block-row")).toBeDefined();
    });

    await user.type(screen.getByRole("textbox", { name: "Topic title" }), "Intro");
    await user.click(screen.getByTestId("topic-mark-submit"));

    await vi.waitFor(() => {
      expect(screen.getByTestId("topic-mark-written")).toBeDefined();
    });

    expect(joint.calls.some((call) => call.capability === "topic.mark")).toBe(true);
    expect(
      screen.getByText("Marker marker-9; this is the first marker of the conversation."),
    ).toBeDefined();
  });
});
