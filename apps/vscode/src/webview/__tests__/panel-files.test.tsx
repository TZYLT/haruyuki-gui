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
 * One mounted panel, and the transport it hands its page right now.
 *
 * `latest` rather than a captured value: the page follows the host's binding, so
 * a case that changes the pair must read what the page is given after the change.
 */
interface MountedPanel {
  /** The transport the provider currently hands the page. */
  latest(): ConversationTransport;
  /** Repaint the panel with another pair, as the host does when the feed moves. */
  rerender(agentId: string | null, conversationId: string | null): void;
}

/**
 * Mount one panel.
 *
 * @param conversation a conversation id unique to the case, so the document's
 *   module-level attachment store does not carry one case's files into the next
 * @param agentId the trusted agent the host published, or `null` before it has one
 * @returns the panel handle
 */
function mount(conversation: string = CONVERSATION, agentId: string | null = AGENT): MountedPanel {
  const ref: { transport: ConversationTransport | null } = { transport: null };

  function Probe(): ReactElement {
    ref.transport = useConversationTransport();

    return <output data-testid="probe">panel</output>;
  }

  const latest = (): ConversationTransport => {
    if (ref.transport === null) throw new Error("the transport did not mount");

    return ref.transport;
  };

  const view = render(
    <PanelTransportHost agentId={agentId} conversationId={conversation}>
      <Probe />
    </PanelTransportHost>,
  );

  latest();

  return {
    latest,
    rerender: (nextAgentId, nextConversationId) => {
      view.rerender(
        <PanelTransportHost agentId={nextAgentId} conversationId={nextConversationId}>
          <Probe />
        </PanelTransportHost>,
      );
    },
  };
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

/** A PNG header stating a legal size; only the header is read, not the pixels. */
function imageFile(): File {
  const bytes = new Uint8Array(33);
  const view = new DataView(bytes.buffer);

  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  view.setUint32(8, 13);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, 40);
  view.setUint32(20, 30);
  bytes.set([8, 6, 0, 0, 0], 24);

  return new File([bytes], "shot.png", { type: "image/png" });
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
    const transport = mount("conv-files-1").latest();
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
    const transport = mount("conv-files-2").latest();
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
    const transport = mount("conv-files-3").latest();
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

describe("the owner the page reads", () => {
  it("carries no agent until the host knows one, then follows every pair change", async () => {
    const panel = mount("conv-owner-1", null);

    // A fresh panel whose host has not adopted a pair: no owner, and so no file
    // transport for the page to draw an attach control around.
    expect(panel.latest().agentId).toBeUndefined();
    expect(panel.latest().files).toBeUndefined();

    panel.rerender(AGENT, "conv-owner-1");

    expect(panel.latest().agentId).toBe(AGENT);
    expect(panel.latest().files).toBeDefined();

    const first = { agentId: AGENT, conversationId: "conv-owner-1" };
    const memory = filesOf(panel.latest()).memory;

    await act(async () => {
      await memory.addFiles(first, [imageFile()]);
      await flush();
    });

    expect(memory.snapshot(first).attachments).toHaveLength(1);

    // The host moved the panel to another conversation of another agent. The
    // transport must hand the page the new owner, never the one it had before.
    panel.rerender("agent-b", "conv-owner-2");

    expect(panel.latest().agentId).toBe("agent-b");
    expect(panel.latest().agentId).not.toBe(AGENT);

    const next = { agentId: "agent-b", conversationId: "conv-owner-2" };

    expect(filesOf(panel.latest()).memory.snapshot(next).attachments).toHaveLength(0);

    await act(async () => {
      await filesOf(panel.latest()).memory.addFiles(next, [imageFile()]);
      await flush();
    });

    // The file chosen under the new pair lands under it, which is what the page's
    // owner lookup keys on; a stale owner would have put it elsewhere.
    expect(filesOf(panel.latest()).memory.snapshot(next).attachments).toHaveLength(1);
  });
});
