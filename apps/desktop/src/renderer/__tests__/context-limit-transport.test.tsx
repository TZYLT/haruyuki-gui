// @vitest-environment jsdom
/**
 * The context-window write as the page sees it.
 *
 * The page's policy decides which window a reader asked for; the shell's job is to
 * carry it to the one route that can write it and to read the answer back into
 * something the page may draw. The posted payload is checked rather than a helper
 * because that payload is the contract: a missing owner, a dropped flag or a
 * missing pane claim is a write against the wrong entity -- or one the main
 * process cannot attribute to this pane -- and the page would then show a window
 * for a conversation nobody changed.
 *
 * What is deliberately not checked here: that the engine moved and that the store
 * holds the number. Both happen in the main process and are covered there.
 */

import { act, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import {
  useConversationTransport,
  type ContextLimitTransport,
  type ContextLimitWriteResult,
} from "@haruyuki/ui";

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import { ConversationTransportHost, type TransportBridge } from "../conversation-transport-host.js";

/** The conversation these cases write. */
const CONVERSATION = "conversation-1";

/** The agent this window resolved for it. */
const OWNER = "agent-1";

/** The claim the fake bind channel issues for the pane. */
const TOKEN = "claim-token-1";

/** What one press of the probe asked for. */
const CHANGE = { tokens: 128_000, reset: false, override: true } as const;

/**
 * A page stub that performs one write when pressed.
 *
 * @param props where the answer goes
 * @returns the trigger
 */
function WriteProbe({
  onResult,
}: {
  readonly onResult: (result: ContextLimitWriteResult | null) => void;
}): ReactElement {
  const transport = useConversationTransport();

  return (
    <button
      type="button"
      onClick={() => {
        const write = transport.contextLimit?.write;

        if (write === undefined) throw new Error("the window offered no context-limit write");

        void write(CONVERSATION, CHANGE).then(onResult);
      }}
    >
      write
    </button>
  );
}

/**
 * A bridge whose bind channel issues one claim and whose write channel answers a
 * given value.
 *
 * @param reply what the write channel answers
 * @param claim what the bind channel answers
 * @returns the bridge and its recorder
 */
function makeBridge(
  reply: unknown,
  claim: unknown = { ok: true, token: TOKEN },
): {
  readonly bridge: TransportBridge;
  readonly invoke: ReturnType<typeof vi.fn>;
} {
  const invoke = vi.fn(async (channel: string) =>
    channel === BRIDGE_CHANNEL_NAMES.conversationBind ? claim : reply,
  );

  return { bridge: { invoke }, invoke };
}

/**
 * Mount the host, let the pane's claim settle, and press the probe once.
 *
 * The claim is a promise the host fires when it mounts, and the write reads the
 * token from it at press time; a test that clicked in the same tick as the render
 * would press before the token exists.
 *
 * @param reply what the write channel answers
 * @param options the owner the window resolved, and the claim's answer
 * @returns the recorded result of the write, and what the bridge was asked
 */
async function press(
  reply: unknown,
  options: { readonly agentId?: string | null; readonly claim?: unknown } = {},
): Promise<{
  readonly result: ContextLimitWriteResult | null;
  readonly invoke: ReturnType<typeof vi.fn>;
}> {
  const { bridge, invoke } = makeBridge(reply, options.claim);
  let result: ContextLimitWriteResult | null = null;

  render(
    <ConversationTransportHost
      bridge={bridge}
      conversationId={CONVERSATION}
      agentId={options.agentId === undefined ? OWNER : options.agentId}
      tabId="pane-1"
    >
      <WriteProbe onResult={(settled) => (result = settled)} />
    </ConversationTransportHost>,
  );

  // The claim is verified by the main process, so it settles on a microtask.
  await act(async () => {
    await Promise.resolve();
  });

  await act(async () => {
    screen.getByRole("button", { name: "write" }).click();
  });

  return { result, invoke };
}

/** The write request the bridge was asked to carry, when it was asked at all. */
function writeCall(
  invoke: ReturnType<typeof vi.fn>,
): readonly [string, Record<string, unknown>] | undefined {
  return invoke.mock.calls.find((entry) => entry[0] === BRIDGE_CHANNEL_NAMES.contextLimit) as
    [string, Record<string, unknown>] | undefined;
}

describe("a context-window write from a page", () => {
  it("posts the window, the pane's conversation, its owner and its claim", async () => {
    const { invoke } = await press({ ok: true, tokens: 128_000 });
    const call = writeCall(invoke);

    expect(call?.[0]).toBe(BRIDGE_CHANNEL_NAMES.contextLimit);
    expect(call?.[1]).toEqual({
      conversationId: CONVERSATION,
      agentId: OWNER,
      token: TOKEN,
      tokens: 128_000,
      reset: false,
      override: true,
    });
  });

  it("answers applied when the main process wrote it", async () => {
    const { result } = await press({ ok: true, tokens: 128_000 });

    expect(result).toEqual({ kind: "applied" });
  });

  it("carries the main process's own sentence when it refused", async () => {
    const { result } = await press({ ok: false, reason: "the engine refused the window" });

    // A refusal is a sentence, not a code: the page draws it as it stands.
    expect(result).toEqual({ kind: "refused", reason: "the engine refused the window" });
  });

  it("refuses rather than reporting success when the answer is not readable", async () => {
    const { result } = await press(undefined);

    // An unreadable answer must not let the page spend the reader's line: the one
    // thing worse than a refusal is a claim that the window moved when it did not.
    expect(result).toEqual({ kind: "refused", reason: "the shell answered nothing" });
  });

  it("posts nothing when the window resolved no owner", async () => {
    const { invoke } = await press({ ok: true, tokens: 1 }, { agentId: null });

    expect(writeCall(invoke)).toBeUndefined();
  });

  it("refuses a window it cannot name the owner of", async () => {
    const { result } = await press({ ok: true, tokens: 1 }, { agentId: null });

    expect(result).toEqual({
      kind: "refused",
      reason: "This window has not resolved the agent that owns its conversation.",
    });
  });

  it("posts nothing before the pane's claim is verified", async () => {
    // A pane that mounts before the engine has answered is an ordinary moment. The
    // main process can only write a conversation a claim names, so an unclaimed
    // pane is refused here rather than sending a pair the route would reject.
    const { invoke, result } = await press(
      { ok: true, tokens: 1 },
      { claim: { ok: false, reason: "not-ready" } },
    );

    expect(writeCall(invoke)).toBeUndefined();
    expect(result).toEqual({
      kind: "refused",
      reason: "This pane has not finished binding to its conversation.",
    });
  });
});
