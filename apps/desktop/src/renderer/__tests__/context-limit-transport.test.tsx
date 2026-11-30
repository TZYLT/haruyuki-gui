// @vitest-environment jsdom
/**
 * The context-window write as the page sees it.
 *
 * The page's policy decides which window a reader asked for; the shell's job is to
 * carry it to the one route that can write it and to read the answer back into
 * something the page may draw. The posted payload is checked rather than a helper
 * because that payload is the contract: a missing owner or a dropped flag is a
 * write against the wrong entity, and the page would then show a window for a
 * conversation nobody changed.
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

/** A bridge whose every channel answers one given value. */
function makeBridge(reply: unknown): {
  readonly bridge: TransportBridge;
  readonly invoke: ReturnType<typeof vi.fn>;
} {
  const invoke = vi.fn().mockResolvedValue(reply);

  return { bridge: { invoke }, invoke };
}

/**
 * Mount the host and press the probe once.
 *
 * @param reply what the bridge answers
 * @param agentId the owner the window resolved, or `null`
 * @returns the recorded result of the write, and what the bridge was asked
 */
async function press(
  reply: unknown,
  agentId: string | null = OWNER,
): Promise<{
  readonly result: ContextLimitWriteResult | null;
  readonly invoke: ReturnType<typeof vi.fn>;
}> {
  const { bridge, invoke } = makeBridge(reply);
  let result: ContextLimitWriteResult | null = null;

  render(
    <ConversationTransportHost
      bridge={bridge}
      conversationId={CONVERSATION}
      agentId={agentId}
      tabId="pane-1"
    >
      <WriteProbe onResult={(settled) => (result = settled)} />
    </ConversationTransportHost>,
  );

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
  it("posts the window, the pane's conversation and its owner", async () => {
    const { invoke } = await press({ ok: true, tokens: 128_000 });
    const call = writeCall(invoke);

    expect(call?.[0]).toBe(BRIDGE_CHANNEL_NAMES.contextLimit);
    expect(call?.[1]).toEqual({
      conversationId: CONVERSATION,
      agentId: OWNER,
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
    const { invoke } = await press({ ok: true, tokens: 1 }, null);

    expect(writeCall(invoke)).toBeUndefined();
  });

  it("refuses a window it cannot name the owner of", async () => {
    const { result } = await press({ ok: true, tokens: 1 }, null);

    expect(result).toEqual({
      kind: "refused",
      reason: "This window has not resolved the agent that owns its conversation.",
    });
  });
});
