// @vitest-environment jsdom
/**
 * The send path drawing the question.
 *
 * The store can draw a sent message, but only the send path knows the moment it
 * was accepted. These cases pin the join: a send that succeeded leaves a block,
 * and a send that failed leaves none -- the reader's words must not appear in the
 * conversation as though the engine had taken them.
 */

import { describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";

import { useConversationTransport } from "@haruyuki/ui";

import { ConversationTransportHost } from "../conversation-transport-host.js";
import { createLiveFeedStore } from "../live-feed-store.js";

/** A bridge whose send answers with one fixed reply. */
function bridgeAnswering(reply: unknown) {
  return {
    invoke: vi.fn(async (channel: string) =>
      channel.includes("conversation.send") ? reply : null,
    ),
  };
}

/** The transport the host provides, captured for the test to drive. */
type Captured = { send?: (text: string) => Promise<{ kind: string }> };

/** A probe that hands the provided transport out. */
function probe(captured: Captured): () => null {
  return function Probe(): null {
    captured.send = useConversationTransport().send as (text: string) => Promise<{ kind: string }>;

    return null;
  };
}

/** Mount the host with one conversation on screen. */
function mount(
  reply: unknown,
  captured: Captured,
): { readonly live: ReturnType<typeof createLiveFeedStore> } {
  const live = createLiveFeedStore(() => "conv-1");
  const Probe = probe(captured);

  render(
    <ConversationTransportHost
      bridge={bridgeAnswering(reply) as never}
      conversationId="conv-1"
      live={live}
    >
      <Probe />
    </ConversationTransportHost>,
  );

  return { live };
}

describe("sending draws the question", () => {
  it("puts the sent text on screen when the engine accepted it", async () => {
    const captured: Captured = {};
    const { live } = mount({ ok: true, disposition: "started" }, captured);

    const outcome = await captured.send?.("写三句话");

    expect(outcome?.kind).not.toBe("failed");

    const blocks = live.getSnapshot().blocks;

    expect(blocks).toHaveLength(1);
    expect((blocks[0] as { text: string }).text).toBe("写三句话");
  });

  it("draws nothing when the send was refused", async () => {
    const captured: Captured = {};
    const { live } = mount({ ok: false, code: "NOT_CONNECTED", detail: "not ready" }, captured);

    await captured.send?.("写三句话");

    // A refused message is not part of the conversation; drawing it would say the
    // engine took words it never received.
    expect(live.getSnapshot().blocks).toHaveLength(0);
  });
});

describe("a window whose conversation arrives after the first render", () => {
  it("still draws the question once the id is known", async () => {
    const captured: Captured = {};
    const live = createLiveFeedStore(() => "conv-1");
    const Probe = probe(captured);
    const bridge = bridgeAnswering({ ok: true, disposition: "started" });

    // The id is null on the first render, which is every launch: the runtime has
    // not answered yet. A send callback closed over that first null would never
    // draw anything, which is exactly why messages after the first vanished.
    const view = render(
      <ConversationTransportHost bridge={bridge as never} conversationId={null} live={live}>
        <Probe />
      </ConversationTransportHost>,
    );

    view.rerender(
      <ConversationTransportHost bridge={bridge as never} conversationId="conv-1" live={live}>
        <Probe />
      </ConversationTransportHost>,
    );

    await captured.send?.("写三句话");

    expect(live.getSnapshot().blocks).toHaveLength(1);
  });
});
