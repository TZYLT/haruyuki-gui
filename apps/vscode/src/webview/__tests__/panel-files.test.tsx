// @vitest-environment jsdom
/**
 * The panel's file channel, from a chosen `File` to the receipt.
 *
 * The attach control is the shared page's own native `<input type="file">`; the
 * shell's job is what happens to the `File` object it yields. These cases drive
 * the real panel transport with a real `File` in a jsdom document -- the same DOM
 * APIs a webview offers -- and pin the two things the send side has to get right:
 * the payload crosses the channel with the text, and "stored" is what the host
 * read back, not what acceptance implied.
 */

import { act, render } from "@testing-library/react";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it } from "vitest";

import { useConversationTransport, type ConversationTransport } from "@haruyuki/ui";

import { PanelTransportHost } from "../panel-transport-host.js";

const AGENT = "agent-a";
const CONVERSATION = "conv-1";

/** Every message the page posted towards the host. */
const directed: Record<string, unknown>[] = [];

/** A page handle in place of `acquireVsCodeApi()`. */
const api = {
  postMessage(message: unknown): void {
    directed.push(message as Record<string, unknown>);
  },
  getState: () => ({}),
  setState: () => undefined,
};

/** Let the attachment store's FileReader and promise chains run. */
async function flush(): Promise<void> {
  for (let round = 0; round < 10; round += 1) await Promise.resolve();
  await new Promise((resolve) => {
    setTimeout(resolve, 5);
  });
}

/**
 * One transport captured from a mounted panel.
 *
 * @param conversation a conversation id unique to the case, so the document's
 *   module-level attachment store does not carry one case's files into the next
 */
function mount(conversation: string = CONVERSATION): ConversationTransport {
  const ref: { transport: ConversationTransport | null } = { transport: null };

  function Probe(): ReactElement {
    ref.transport = useConversationTransport();

    return <output data-testid="probe">panel</output>;
  }

  render(
    <PanelTransportHost agentId={AGENT} conversationId={conversation}>
      <Probe />
    </PanelTransportHost>,
  );

  if (ref.transport === null) throw new Error("the transport did not mount");

  return ref.transport;
}

/** The files transport of a panel, which is always present with a binding. */
function filesOf(transport: ConversationTransport): NonNullable<ConversationTransport["files"]> {
  const files = transport.files;

  if (files === undefined) throw new Error("the panel offered no file transport");

  return files;
}

/** One text file, as a native input yields it. */
function noteFile(): File {
  return new File(["Line one\n"], "note.txt", { type: "text/plain" });
}

beforeEach(() => {
  directed.length = 0;
  Object.defineProperty(globalThis, "acquireVsCodeApi", {
    value: () => api,
    configurable: true,
    writable: true,
  });
});

describe("a file chosen in the panel", () => {
  it("becomes the payload of a send, and the receipt says whether it was stored", async () => {
    const transport = mount("conv-files-1");
    const files = filesOf(transport);
    const KEY = { agentId: AGENT, conversationId: "conv-files-1" };

    await act(async () => {
      await files.memory.addFiles(KEY, [noteFile()]);
      await flush();
    });

    const holding = files.memory.snapshot(KEY);

    expect(holding.attachments).toHaveLength(1);

    const id = holding.attachments[0]?.id;

    if (id === undefined) throw new Error("the file was not accepted");

    // A text file needs the reader to confirm the body they previewed.
    files.memory.confirm(KEY, id, true);

    const prepared = files.memory.contentParts(KEY);

    if (!prepared.ok) throw new Error("the confirmed file was not prepared");

    expect(prepared.parts).toEqual([
      { kind: "text", name: "note.txt", mimeType: "text/plain", text: "Line one\n" },
    ]);

    let settled: Awaited<ReturnType<typeof files.send>> | null = null;

    await act(async () => {
      const sending = files.send("hello", prepared.parts);

      await flush();

      const posted = directed.find((message) => message["kind"] === "conversation.send");

      if (posted === undefined) throw new Error("the send was not posted");

      expect(posted["attachments"]).toEqual(prepared.parts);

      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            kind: "conversation.send.result",
            callId: posted["callId"],
            outcome: { kind: "accepted" },
            attachmentStored: true,
          },
        }),
      );

      settled = await sending;
      await flush();
    });

    expect(settled).toEqual({ outcome: { kind: "accepted" }, stored: true });
  });

  it("reports an unconfirmed storage as not stored, so the page keeps the file", async () => {
    const transport = mount("conv-files-2");
    const files = filesOf(transport);
    const KEY = { agentId: AGENT, conversationId: "conv-files-2" };

    await act(async () => {
      await files.memory.addFiles(KEY, [noteFile()]);
      await flush();
    });

    const id = files.memory.snapshot(KEY).attachments[0]?.id;

    if (id === undefined) throw new Error("the file was not accepted");

    files.memory.confirm(KEY, id, true);

    const prepared = files.memory.contentParts(KEY);

    if (!prepared.ok) throw new Error("the confirmed file was not prepared");

    let settled: Awaited<ReturnType<typeof files.send>> | null = null;

    await act(async () => {
      const sending = files.send("hello", prepared.parts);

      await flush();

      const posted = directed.find((message) => message["kind"] === "conversation.send");

      if (posted === undefined) throw new Error("the send was not posted");

      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            kind: "conversation.send.result",
            callId: posted["callId"],
            outcome: { kind: "accepted" },
            attachmentStored: false,
          },
        }),
      );

      settled = await sending;
      await flush();
    });

    expect(settled).toEqual({ outcome: { kind: "accepted" }, stored: false });
    // Nothing on the page cleared the list: only a confirmed receipt does.
    expect(files.memory.snapshot(KEY).attachments).toHaveLength(1);
  });

  it("keeps the file when the send itself is refused", async () => {
    const transport = mount("conv-files-3");
    const files = filesOf(transport);
    const KEY = { agentId: AGENT, conversationId: "conv-files-3" };

    await act(async () => {
      await files.memory.addFiles(KEY, [noteFile()]);
      await flush();
    });

    const id = files.memory.snapshot(KEY).attachments[0]?.id;

    if (id === undefined) throw new Error("the file was not accepted");

    files.memory.confirm(KEY, id, true);

    const prepared = files.memory.contentParts(KEY);

    if (!prepared.ok) throw new Error("the confirmed file was not prepared");

    let settled: Awaited<ReturnType<typeof files.send>> | null = null;

    await act(async () => {
      const sending = files.send("hello", prepared.parts);

      await flush();

      const posted = directed.find((message) => message["kind"] === "conversation.send");

      if (posted === undefined) throw new Error("the send was not posted");

      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            kind: "conversation.send.result",
            callId: posted["callId"],
            outcome: { kind: "failed", reason: "The engine refused the message." },
          },
        }),
      );

      settled = await sending;
      await flush();
    });

    expect(settled).toEqual({
      outcome: { kind: "failed", reason: "The engine refused the message." },
      stored: false,
    });
    expect(files.memory.snapshot(KEY).attachments).toHaveLength(1);
  });
});
