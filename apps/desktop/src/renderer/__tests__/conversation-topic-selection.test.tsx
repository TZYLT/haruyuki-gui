// @vitest-environment jsdom
/**
 * The numbered-topic selection as the compaction panel sees it.
 *
 * The panel asks the shell to preselect one numbered row of a conversation's
 * topic index. Two things make that request safe, and both are checked here on the
 * payload the page can see: the request presents the pane's own claim (the route
 * resolves it; a pair alone is an assertion), and the answer is consumed only for
 * the conversation and the number it was asked about.
 *
 * The refusal cases are the point of the exact guard: an answer that names a
 * different row, an unreadable answer, and an answer that arrives after the reader
 * switched conversations all leave the panel with nothing to preselect, rather
 * than moving the reader's cut to a row nobody chose.
 */

import { act, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { useConversationTransport } from "@haruyuki/ui";

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import { ConversationTransportHost, type TransportBridge } from "../conversation-transport-host.js";

/** The conversation this pane shows. */
const CONVERSATION = "conversation-1";

/** The conversation the reader moves to. */
const OTHER_CONVERSATION = "conversation-2";

/** The agent the window resolved. */
const OWNER = "agent-1";

/** The claim the fake bind channel issues. */
const TOKEN = "claim-token-1";

/** What one selection came to, as the page reads it. */
type Selection =
  | {
      readonly ok: true;
      readonly selection: { readonly number: number; readonly boundaryMessageId: string };
    }
  | { readonly ok: false; readonly reason: string };

/** A page stub that performs one numbered selection when pressed. */
function SelectProbe({
  number,
  onResult,
}: {
  readonly number: number;
  readonly onResult: (result: Selection | undefined) => void;
}): ReactElement {
  const transport = useConversationTransport();

  return (
    <button
      type="button"
      onClick={() => {
        const select = transport.compact?.selectBlock;

        if (select === undefined) throw new Error("the window offered no numbered selection");

        void select(number).then(onResult);
      }}
    >
      select
    </button>
  );
}

/**
 * A bridge whose bind channel issues one claim and whose topic channel answers.
 *
 * @param reply what the topic channel answers, when this case answers at once
 * @param claim what the bind channel answers
 * @returns the bridge and its recorder
 */
function makeBridge(
  reply: unknown = { ok: true, selection: { number: 2, boundaryMessageId: "message-2" } },
  claim: unknown = { ok: true, token: TOKEN },
): { readonly bridge: TransportBridge; readonly invoke: ReturnType<typeof vi.fn> } {
  const invoke = vi.fn(async (channel: string) =>
    channel === BRIDGE_CHANNEL_NAMES.conversationBind ? claim : reply,
  );

  return { bridge: { invoke }, invoke };
}

/**
 * Mount the host, let the claim settle, and press the probe once.
 *
 * @param reply what the topic channel answers
 * @param options the number to ask for, the world's claim, and the conversation
 * @returns once the answer was recorded
 */
async function press(
  reply: unknown,
  options: { readonly number?: number; readonly claim?: unknown } = {},
): Promise<{
  readonly result: Selection | undefined;
  readonly invoke: ReturnType<typeof vi.fn>;
}> {
  const { bridge, invoke } = makeBridge(reply, options.claim);
  let result: Selection | undefined;
  const number = options.number ?? 2;

  render(
    <ConversationTransportHost
      bridge={bridge}
      conversationId={CONVERSATION}
      agentId={OWNER}
      tabId="pane-1"
    >
      <SelectProbe number={number} onResult={(settled) => (result = settled)} />
    </ConversationTransportHost>,
  );

  // The claim is verified by the main process, so it settles on a microtask.
  await act(async () => {
    await Promise.resolve();
  });

  await act(async () => {
    screen.getByRole("button", { name: "select" }).click();
  });

  return { result, invoke };
}

/** @param invoke the recorder @returns the request the topic channel carried, if any */
function selectCall(
  invoke: ReturnType<typeof vi.fn>,
): readonly [string, Record<string, unknown>] | undefined {
  return invoke.mock.calls.find((entry) => entry[0] === BRIDGE_CHANNEL_NAMES.topicSelection) as
    [string, Record<string, unknown>] | undefined;
}

describe("a numbered topic selection from a page", () => {
  it("posts the pane's claim, its pair and the number the reader chose", async () => {
    const { invoke } = await press({
      ok: true,
      selection: { number: 2, boundaryMessageId: "m-2" },
    });
    const call = selectCall(invoke);

    expect(call?.[0]).toBe(BRIDGE_CHANNEL_NAMES.topicSelection);
    expect(call?.[1]).toEqual({
      token: TOKEN,
      agentId: OWNER,
      conversationId: CONVERSATION,
      number: 2,
    });
  });

  it("answers the selection it read back", async () => {
    const { result } = await press({
      ok: true,
      selection: { number: 2, boundaryMessageId: "message-2" },
    });

    expect(result).toEqual({
      ok: true,
      selection: { number: 2, boundaryMessageId: "message-2" },
    });
  });

  it("does not consume a different row than the one asked for", async () => {
    const { result } = await press({
      ok: true,
      selection: { number: 3, boundaryMessageId: "message-3" },
    });

    expect(result?.ok).toBe(false);
  });

  it("does not consume a selection that names no boundary", async () => {
    const { result } = await press({ ok: true, selection: { number: 2, boundaryMessageId: "" } });

    expect(result?.ok).toBe(false);
  });

  it("shows the engine's own words when the route refused", async () => {
    const { result } = await press({ ok: false, reason: "topic 2 does not exist" });

    expect(result).toEqual({ ok: false, reason: "topic 2 does not exist" });
  });

  it("answers nothing readable rather than preselecting an invented row", async () => {
    const { result } = await press({ ok: true });

    expect(result?.ok).toBe(false);
  });

  it("does not consume an answer that lands after the reader moved conversations", async () => {
    let answer: (value: unknown) => void = () => undefined;
    const topic = new Promise<unknown>((settle) => {
      answer = settle;
    });
    const invoke = vi.fn(async (channel: string) => {
      if (channel === BRIDGE_CHANNEL_NAMES.conversationBind) return { ok: true, token: TOKEN };
      if (channel === BRIDGE_CHANNEL_NAMES.topicSelection) return topic;

      return { ok: false, reason: "the test wired no answer" };
    });
    let result: Selection | undefined;

    const view = render(
      <ConversationTransportHost
        bridge={{ invoke }}
        conversationId={CONVERSATION}
        agentId={OWNER}
        tabId="pane-1"
      >
        <SelectProbe number={2} onResult={(settled) => (result = settled)} />
      </ConversationTransportHost>,
    );

    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      screen.getByRole("button", { name: "select" }).click();
    });

    // The reader switches panes before the index answers.
    view.rerender(
      <ConversationTransportHost
        bridge={{ invoke }}
        conversationId={OTHER_CONVERSATION}
        agentId={OWNER}
        tabId="pane-1"
      >
        <SelectProbe number={2} onResult={(settled) => (result = settled)} />
      </ConversationTransportHost>,
    );

    await act(async () => {
      answer({ ok: true, selection: { number: 2, boundaryMessageId: "message-2" } });
      await topic;
    });

    expect(result?.ok).toBe(false);
  });

  it("asks nothing when this pane has no claim", async () => {
    const { result, invoke } = await press(
      { ok: true, selection: { number: 2, boundaryMessageId: "message-2" } },
      { claim: { ok: false, code: "NOT_READY" } },
    );

    expect(result?.ok).toBe(false);
    expect(selectCall(invoke)).toBeUndefined();
  });
});
