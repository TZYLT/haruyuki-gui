// @vitest-environment jsdom
/**
 * The pending-prefix question as the page sees it.
 *
 * The page's classifier decides what an answer means; the shell's job is to carry
 * the question to the one route that can answer it, with the pair the report needs,
 * and to hand the reply back in a shape the page can classify. The posted payload
 * is checked rather than a private helper because that payload is the contract: the
 * engine keys its implicit `default` conversation by agent, so a report asked for
 * with the wrong owner is a different report rather than a failure.
 *
 * What is deliberately not checked here: what an empty report means and how the
 * engine's refusals are worded. Both belong to the page and the main process, and
 * both are covered there.
 */

import { act, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { useConversationTransport } from "@haruyuki/ui";

import { CONTEXT_PENDING_CHANNEL } from "../../shared/channels/context-pending.js";
import { ConversationTransportHost, type TransportBridge } from "../conversation-transport-host.js";

/** The conversation these cases ask about. */
const CONVERSATION = "conversation-1";

/** The agent this window resolved for it. */
const OWNER = "agent-1";

/** A report the engine could have produced. */
const FACTS = {
  hasSnapshot: true,
  hasPending: true,
  memoryReachable: true,
  dirty: false,
  tools: { changed: false, added: [], removed: [] },
} as const;

/** One bridge, and the spy behind its one verb. */
interface MadeBridge {
  readonly bridge: TransportBridge;
  readonly invoke: ReturnType<typeof vi.fn>;
}

/**
 * A page stub that asks its transport one pending question when clicked.
 *
 * Mounting the real host and reading its context is the point: a helper exported
 * for a test would prove nothing about what a page's call carries.
 *
 * @param props where the answer goes
 * @returns the trigger
 */
function AskProbe({ onResult }: { readonly onResult: (result: unknown) => void }): ReactElement {
  const transport = useConversationTransport();

  return (
    <button
      type="button"
      onClick={() => {
        const ask = transport.contextPending?.ask;

        if (ask === undefined) {
          // No route at all: the page learns nothing, which is what "this build
          // cannot ask" looks like from here.
          onResult(null);
          return;
        }

        void ask(CONVERSATION).then(onResult);
      }}
    >
      ask
    </button>
  );
}

/**
 * A bridge whose every channel answers one given value.
 *
 * @param reply the answer
 * @returns the bridge and its spy
 */
function makeBridge(reply: unknown): MadeBridge {
  const invoke = vi.fn().mockResolvedValue(reply);

  return { bridge: { invoke }, invoke };
}

/**
 * A bridge that throws instead of answering, as a dropped pipe would.
 *
 * @param reason what the call throws
 * @returns the bridge and its spy
 */
function makeFailingBridge(reason: Error): MadeBridge {
  const invoke = vi.fn().mockRejectedValue(reason);

  return { bridge: { invoke }, invoke };
}

/**
 * Mount the host and press the probe once.
 *
 * @param made the bridge and its spy
 * @param agentId the owner the window resolved, or `null`
 * @returns the recorded answer, and what the bridge was asked
 */
async function pressWith(
  made: MadeBridge,
  agentId: string | null = OWNER,
): Promise<{ readonly result: unknown; readonly invoke: ReturnType<typeof vi.fn> }> {
  const seen: { result: unknown } = { result: undefined };

  render(
    <ConversationTransportHost
      bridge={made.bridge}
      conversationId={CONVERSATION}
      agentId={agentId}
      tabId="pane-1"
    >
      <AskProbe
        onResult={(settled) => {
          seen.result = settled;
        }}
      />
    </ConversationTransportHost>,
  );

  await act(async () => {
    screen.getByRole("button", { name: "ask" }).click();
  });

  return { result: seen.result, invoke: made.invoke };
}

/**
 * Mount the host over one answering bridge and press the probe once.
 *
 * @param reply what the bridge answers
 * @param agentId the owner the window resolved, or `null`
 * @returns the recorded answer, and what the bridge was asked
 */
async function press(
  reply: unknown,
  agentId: string | null = OWNER,
): Promise<{ readonly result: unknown; readonly invoke: ReturnType<typeof vi.fn> }> {
  return pressWith(makeBridge(reply), agentId);
}

/** The pending request the bridge was asked to carry, when it was asked at all. */
function askCall(
  invoke: ReturnType<typeof vi.fn>,
): readonly [string, Record<string, unknown>] | undefined {
  return invoke.mock.calls.find((entry) => entry[0] === CONTEXT_PENDING_CHANNEL) as
    [string, Record<string, unknown>] | undefined;
}

describe("a pending-prefix question from a page", () => {
  it("posts the pane's conversation and its owner on the pending route", async () => {
    const { invoke } = await press({ kind: "report", report: FACTS });
    const call = askCall(invoke);

    expect(call?.[0]).toBe(CONTEXT_PENDING_CHANNEL);
    expect(call?.[1]).toEqual({ conversationId: CONVERSATION, agentId: OWNER });
  });

  it("hands the engine's facts to the page", async () => {
    const { result } = await press({ kind: "report", report: FACTS });

    // The report travels untouched: what an empty one means is the page's
    // question, and a second narrowing here would be a second reading of it.
    expect(result).toEqual({ kind: "report", report: FACTS });
  });

  it("keeps the engine's refusal, including whether it called itself unsupported", async () => {
    const { result } = await press({
      kind: "refused",
      reason: "not_supported: this backend has no frozen prefix",
      unsupported: true,
    });

    expect(result).toEqual({
      kind: "refused",
      reason: "not_supported: this backend has no frozen prefix",
      unsupported: true,
    });
  });

  it("reads an unreadable answer as no answer, not as an empty report", async () => {
    const { result } = await press(undefined);

    // An empty report is a claim that the engine compared and found nothing; an
    // answer this layer cannot read is nobody having said that.
    expect(result).toEqual({ kind: "no-answer", reason: "the shell answered nothing" });
  });

  it("reads a thrown call as no answer", async () => {
    const { result } = await pressWith(makeFailingBridge(new Error("the pipe closed")));

    // A call that threw is a question nobody answered, not a missing capability:
    // a build too old to know the command sends no frame at all.
    expect(result).toEqual({ kind: "no-answer", reason: "the pipe closed" });
  });

  it("posts nothing when the window resolved no owner", async () => {
    const { result, invoke } = await press({ kind: "report", report: FACTS }, null);

    // No owner means no report can be attributed: the page is told it cannot ask
    // rather than being shown somebody else's prefix.
    expect(askCall(invoke)).toBeUndefined();
    expect(result).toBeNull();
  });
});
