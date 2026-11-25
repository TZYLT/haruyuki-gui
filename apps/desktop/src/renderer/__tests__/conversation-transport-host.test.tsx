// @vitest-environment jsdom
/**
 * The owner a compaction prepare travels with.
 *
 * The page deliberately does not know which agent owns the conversation it
 * draws, so it asks its transport for a preview with an empty owner and expects
 * the shell to fill it in. The shell forgot to: the request reached the main
 * process without an `agentId`, and the check on that side refused it, so
 * `/compact` answered "the compaction request is not valid" and never ran.
 *
 * What is checked here is the posted payload, not a private helper: the page's
 * empty owner becomes the window's, a caller that does name an owner keeps it,
 * and a window whose runtime resolved no owner posts nothing at all rather than
 * earning a refusal that blames the wrong thing.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import type { CompactionPhase } from "@haruyuki/core/compaction";
import { useConversationTransport } from "@haruyuki/ui";

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import { ConversationTransportHost, type TransportBridge } from "../conversation-transport-host.js";

/** The conversation these cases compact. */
const CONVERSATION = "conversation-1";

/** The owner the window settled on. */
const WINDOW_OWNER = "agent-1";

/** An owner a page states itself, distinct from the window's so an override shows. */
const PAGE_OWNER = "agent-2";

/**
 * A page stub that asks its transport for one preview when clicked.
 *
 * Mounting the real host and reading its context is the point: a helper exported
 * for a test would prove nothing about what a page's call carries.
 *
 * @param props the owner the caller states, and where the phase goes
 * @returns the trigger
 */
function PrepareProbe({
  owner,
  onPhase,
}: {
  readonly owner: string;
  readonly onPhase: (phase: CompactionPhase) => void;
}): ReactElement {
  const transport = useConversationTransport();

  return (
    <button
      type="button"
      onClick={() => {
        const prepare = transport.compact?.prepare;

        if (prepare === undefined) throw new Error("the window offered no compaction transport");

        void prepare({ conversationId: CONVERSATION, agentId: owner }).then(onPhase);
      }}
    >
      prepare
    </button>
  );
}

/** A bridge whose compaction channel answers a plain refusal. */
function makeBridge(): {
  readonly bridge: TransportBridge;
  readonly invoke: ReturnType<typeof vi.fn>;
} {
  const invoke = vi.fn().mockResolvedValue({ ok: false, code: "REJECTED" });
  const bridge: TransportBridge = { invoke };

  return { bridge, invoke };
}

/**
 * Mount the host over one probe and click it once.
 *
 * @param windowOwner the owner the shell resolved, or `null` before it did
 * @param callerOwner the owner the probe's own call states
 * @param bridge the fake bridge
 * @param onPhase where the answered phase goes
 * @returns the mock the bridge records calls on
 */
async function prepareOnce(
  windowOwner: string | null,
  callerOwner: string,
  bridge: TransportBridge,
  onPhase: (phase: CompactionPhase) => void,
): Promise<void> {
  render(
    <ConversationTransportHost bridge={bridge} conversationId={CONVERSATION} agentId={windowOwner}>
      <PrepareProbe owner={callerOwner} onPhase={onPhase} />
    </ConversationTransportHost>,
  );

  await act(async () => {
    fireEvent.click(screen.getByText("prepare"));
  });
}

describe("a compaction prepare's owner", () => {
  it("posts the window's agent when the caller states none", async () => {
    const { bridge, invoke } = makeBridge();

    await prepareOnce(WINDOW_OWNER, "", bridge, () => undefined);

    expect(invoke).toHaveBeenCalledWith(BRIDGE_CHANNEL_NAMES.compaction, {
      operation: "prepare",
      conversationId: CONVERSATION,
      agentId: WINDOW_OWNER,
    });
  });

  it("keeps the caller's own agent rather than overriding it", async () => {
    const { bridge, invoke } = makeBridge();

    await prepareOnce(WINDOW_OWNER, PAGE_OWNER, bridge, () => undefined);

    expect(invoke).toHaveBeenCalledWith(BRIDGE_CHANNEL_NAMES.compaction, {
      operation: "prepare",
      conversationId: CONVERSATION,
      agentId: PAGE_OWNER,
    });
  });

  it("posts nothing and fails when the runtime resolved no owner", async () => {
    const { bridge, invoke } = makeBridge();
    const onPhase = vi.fn();

    await prepareOnce(null, "", bridge, onPhase);
    await waitFor(() => expect(onPhase).toHaveBeenCalledTimes(1));

    // The check in the main process refuses an ownerless prepare with a sentence
    // about the request's shape. Nothing was sent, so that is not what the reader
    // is told: the phase names the missing owner instead.
    expect(invoke).not.toHaveBeenCalled();
    expect(onPhase).toHaveBeenCalledWith({
      kind: "failed",
      failure: {
        kind: "unknown",
        commandCode: null,
        engineText: "this window has no resolved owner for the conversation it shows",
      },
    });
  });
});
