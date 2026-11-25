// @vitest-environment jsdom
/**
 * The panel's compaction verb, over the webview's own channel.
 *
 * The regression these cases pin: the panel shell exposed no `compact` at all,
 * so a page read the refusing fallback and drew "this window has no engine to
 * compact with yet" while the extension host held a working channel. The cases
 * below mount the real provider, read the verb through the page's own hook, and
 * follow one prepare from the posted message to its parsed answer.
 */

import { act, render } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { CommandReply } from "@haruyuki/core";
import { useConversationTransport } from "@haruyuki/ui";
import type { CompactionTransport } from "@haruyuki/ui";

import { PanelTransportHost } from "../panel-transport-host.js";

/** Every message this page posted to the host. */
const posted: unknown[] = [];

/** A page handle in place of `acquireVsCodeApi()`. */
const api = {
  postMessage(message: unknown): void {
    posted.push(message);
  },
  getState: () => ({}),
  setState: () => undefined,
};

/** The preview table the engine reports, minimal but complete. */
const REPORT = {
  model: "deepseek/deepseek-flash",
  overview: "the story so far",
  suggestion_index: 1,
  degraded: false,
  degraded_kind: null,
  blocks: [
    {
      index: 1,
      title: "Session start",
      created_by: "summarizer",
      message_count: 2,
      tokens: 10,
      starts_at: "2026-01-01T00:00:00.000Z",
    },
  ],
};

/** A successful answer, as the command layer delivers it. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/**
 * Hand the document a message the way the extension host would.
 *
 * @param data the message body
 */
function fromHost(data: unknown): void {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data }));
  });
}

/**
 * Mount the provider over a child that reads the transport.
 *
 * @returns the page's compaction verb, which the regression left undefined
 */
function mount(): CompactionTransport | undefined {
  const captured: { compact: CompactionTransport | undefined } = { compact: undefined };

  function Capture(): ReactElement {
    captured.compact = useConversationTransport().compact;

    return <output data-testid="ready">ready</output>;
  }

  render(
    <PanelTransportHost conversationId="conv-1">
      <Capture />
    </PanelTransportHost>,
  );

  return captured.compact;
}

/**
 * Read the verb, failing loudly when the shell supplied none.
 *
 * @param compact what the mount captured
 * @returns the same value, narrowed
 */
function requireCompact(compact: CompactionTransport | undefined): CompactionTransport {
  if (compact === undefined) {
    throw new Error("the panel supplied no compaction verb");
  }

  return compact;
}

/**
 * The compaction calls this page posted.
 *
 * @returns only `compaction.invoke` messages, in the order they left
 */
function compactionRequests(): Record<string, unknown>[] {
  return posted.filter(
    (message): message is Record<string, unknown> =>
      typeof message === "object" &&
      message !== null &&
      (message as { kind?: unknown }).kind === "compaction.invoke",
  );
}

beforeEach(() => {
  posted.length = 0;
  Object.defineProperty(globalThis, "acquireVsCodeApi", {
    value: () => api,
    configurable: true,
    writable: true,
  });
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "acquireVsCodeApi");
});

describe("the panel's compaction transport", () => {
  it("is present, so the page is never told this window cannot compact", () => {
    const compact = mount();

    expect(compact).toBeDefined();
    expect(compact?.prepare).toBeTypeOf("function");
    expect(compact?.commit).toBeTypeOf("function");
    expect(compact?.cancel).toBeTypeOf("function");
  });

  it("posts a prepare for the conversation and settles with the parsed preview", async () => {
    const compact = requireCompact(mount());

    const phase = compact.prepare({ conversationId: "conv-1", agentId: "agent-1" });

    expect(posted).toHaveLength(1);

    const request = posted[0] as Record<string, unknown>;

    expect(request).toMatchObject({
      kind: "compaction.invoke",
      operation: "prepare",
      conversationId: "conv-1",
      agentId: "agent-1",
    });
    expect(request["callId"]).toBeTypeOf("string");

    // The answer comes back on the channel's own event, paired by the id the
    // sender minted. A page that never hears it must not be left waiting.
    fromHost({
      kind: "compaction.reply",
      callId: request["callId"],
      reply: answered({ prepare_id: "p-1", topic_report: REPORT }),
    });

    await expect(phase).resolves.toMatchObject({
      kind: "preview",
      preview: { prepareId: "p-1", blocks: [{ index: 1, title: "Session start" }] },
    });
  });

  it("refuses a prepare when neither side can name the owner, without posting", async () => {
    const compact = requireCompact(mount());

    // No identity has reached this document, so the shell's resolver answers
    // null and the sender refuses the incomplete request instead of sending what
    // the host channel would answer as a bad payload.
    const phase = compact.prepare({ conversationId: "conv-1", agentId: "" });

    await expect(phase).resolves.toMatchObject({
      kind: "failed",
      failure: { commandCode: "COMMAND_BAD_PAYLOAD" },
    });
    expect(compactionRequests()).toHaveLength(0);
  });

  it("fills the owner from the identity the host published", async () => {
    const compact = requireCompact(mount());

    // The first call creates the session the resolver reads, so the identity the
    // host publishes next has somewhere to land. The page names no owner in
    // either call: that is what every page does.
    await compact.prepare({ conversationId: "conv-1", agentId: "" });

    fromHost({ kind: "conversation.identity", agentId: "agent-9", conversationId: "conv-1" });

    const pending = compact.prepare({ conversationId: "conv-1", agentId: "" });
    const requests = compactionRequests();
    const request = requests[0];

    expect(requests).toHaveLength(1);
    expect(request).toMatchObject({
      operation: "prepare",
      conversationId: "conv-1",
      agentId: "agent-9",
    });

    if (request === undefined) throw new Error("the prepare posted nothing");

    fromHost({
      kind: "compaction.reply",
      callId: request["callId"],
      reply: answered({ prepare_id: "p-1", topic_report: REPORT }),
    });

    await expect(pending).resolves.toMatchObject({ kind: "preview" });
  });
});
