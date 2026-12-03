/**
 * The send path with files: who reads them, and what "stored" means.
 *
 * The page builds the payload, the host validates it and turns it into engine
 * content, and only the message listing proves the engine stored that content.
 * A test on either half alone can pass while the seam drops the files or claims a
 * storage nobody observed, so the routing case drives the real page link.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { createPanelSender } from "../conversation-send.js";
import { readSendRequest } from "../chat-messages.js";
import { createPageLink } from "../page-link.js";
import { createPagePosters } from "../page-posters.js";
import type { PanelLink } from "../panel.js";
import type { DisplayPrefsPublished, StatusMessage } from "../panel-messages.js";
import type { ConversationFeed } from "../conversation-feed.js";
import type { CoreHost } from "../core-host.js";
import type { SendOutcome } from "@haruyuki/ui";

const PAIR = { agentId: "agent-a", conversationId: "default" };

function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** A PNG header the boundary reads without decoding pixels. */
function pngBase64(): string {
  const bytes = Buffer.alloc(33);

  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12, "ascii");
  bytes.writeUInt32BE(10, 16);
  bytes.writeUInt32BE(10, 20);
  bytes.set([8, 6, 0, 0, 0], 24);

  return bytes.toString("base64");
}

/** One image attachment as the page sends it. */
function imagePayload(): Record<string, unknown> {
  return { kind: "image", name: "shot.png", mimeType: "image/png", dataBase64: pngBase64() };
}

/** One text attachment as the page sends it. */
function textPayload(): Record<string, unknown> {
  return { kind: "text", name: "note.txt", text: "Line one\n" };
}

describe("reading a send that carries files", () => {
  it("accepts a message whose files are its content", () => {
    expect(readSendRequest({ kind: "conversation.send", text: "", attachments: [] })).toEqual({
      kind: "conversation.send",
      text: "",
      attachments: [],
    });
  });

  it("keeps the text-only refusal for a message with no files", () => {
    expect(readSendRequest({ kind: "conversation.send", text: "   " })).toEqual({
      kind: "refused",
      reason: "A message must carry text.",
    });
  });

  it("refuses a file list this host cannot read", () => {
    expect(
      readSendRequest({ kind: "conversation.send", text: "hi", attachments: "shot.png" }),
    ).toEqual({ kind: "refused", reason: "A message's attachments must be a list." });

    expect(
      readSendRequest({
        kind: "conversation.send",
        text: "hi",
        attachments: Array.from({ length: 9 }, imagePayload),
      }),
    ).toEqual({ kind: "refused", reason: "A message may carry at most 8 attachments." });
  });
});

describe("the send path with files", () => {
  const files = {
    attachments: [{ kind: "text" as const, name: "note.txt", text: "Line one\n" }],
  };
  const stored = {
    id: "new-id",
    role: "user",
    content: [
      { type: "text", text: "<system-reminder>…" },
      { type: "text", text: "hello" },
      { type: "text", text: "Attachment: note.txt\n\nLine one\n" },
    ],
  };

  it("sends the engine content parts and reports the stored receipt", async () => {
    let pages = 0;
    const invoke = vi.fn(async (call: CommandCall) => {
      if (call.capability === "conversation.switch")
        return answered({
          runtime: { agent_id: PAIR.agentId, conversation_id: PAIR.conversationId },
          mode_applied: true,
        });

      if (call.capability === "message.list") {
        pages += 1;

        return answered({ messages: pages === 1 ? [] : [stored] });
      }

      return answered({ disposition: "started" });
    });
    const sender = createPanelSender({ invoke: invoke as never });

    await expect(sender.send("hello", files)).resolves.toEqual({
      ok: true,
      disposition: "started",
      attachmentStored: true,
    });

    const sendCall = invoke.mock.calls.find(
      ([call]) => (call as CommandCall).capability === "message.send",
    )?.[0] as CommandCall;

    expect(sendCall.body).toEqual({
      payload: {
        kind: "create_message",
        image_failure_mode: "strict",
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "hello" },
              { type: "text", text: "Attachment: note.txt\n\nLine one\n" },
            ],
          },
        ],
      },
    });
  });

  it("does not claim storage the conversation does not show", async () => {
    const invoke = vi.fn(async (call: CommandCall) => {
      if (call.capability === "conversation.switch")
        return answered({
          runtime: { agent_id: PAIR.agentId, conversation_id: PAIR.conversationId },
          mode_applied: true,
        });
      if (call.capability === "message.list") return answered({ messages: [] });

      return answered({ disposition: "started" });
    });
    const sender = createPanelSender({ invoke: invoke as never });

    await expect(sender.send("hello", files)).resolves.toMatchObject({
      ok: true,
      attachmentStored: false,
    });
  });

  it("does not read history for a send that carries no files", async () => {
    const invoke = vi.fn(async (call: CommandCall) => {
      if (call.capability === "conversation.switch")
        return answered({
          runtime: { agent_id: PAIR.agentId, conversation_id: PAIR.conversationId },
          mode_applied: true,
        });

      return answered({ disposition: "started" });
    });
    const sender = createPanelSender({ invoke: invoke as never });

    await expect(sender.send("hello")).resolves.toEqual({ ok: true, disposition: "started" });
    expect(invoke.mock.calls.map(([call]) => (call as CommandCall).capability)).toEqual([
      "conversation.switch",
      "message.send",
    ]);
  });
});

/** A promise a test settles to make the engine answer late. */
function deferred<T>(): { readonly promise: Promise<T>; readonly resolve: (value: T) => void } {
  let resolve = (_value: T): void => undefined;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });

  return { promise, resolve };
}

/** Wait until one of the fake engine's calls happened. */
async function waitUntil(check: () => boolean, what: string): Promise<void> {
  for (let round = 0; round < 200; round += 1) {
    if (check()) return;
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  }

  throw new Error(`the ${what} never happened`);
}

describe("the fence across a send's waits", () => {
  const files = {
    attachments: [{ kind: "text" as const, name: "note.txt", text: "Line one\n" }],
  };

  it("does not send when the home changes while the baseline is read", async () => {
    let home = "home-a";
    const baseline = deferred<CommandReply>();
    const calls: string[] = [];
    const invoke = vi.fn(async (call: CommandCall) => {
      calls.push(call.capability);

      if (call.capability === "conversation.switch")
        return answered({
          runtime: { agent_id: PAIR.agentId, conversation_id: PAIR.conversationId },
          mode_applied: true,
        });

      if (call.capability === "message.list") return baseline.promise;

      return answered({ disposition: "started" });
    });
    const sender = createPanelSender({
      invoke: invoke as never,
      fence: { capture: () => home, current: (token) => token === home },
    });

    const sending = sender.send("hello", files);

    await waitUntil(() => calls.includes("message.list"), "baseline read");

    // Another home now serves the same agent and conversation ids. The baseline
    // still answers for the old one, and the send must not reach the new one.
    home = "home-b";
    baseline.resolve(answered({ messages: [] }));

    await expect(sending).resolves.toEqual({
      ok: false,
      code: "REJECTED",
      engineText: null,
      detail: "The engine home changed; reopen this conversation.",
    });
    expect(calls).not.toContain("message.send");
    expect(calls.filter((capability) => capability === "message.list")).toHaveLength(1);
  });

  it("reports a send that already left as unconfirmed and reads nothing back", async () => {
    let home = "home-a";
    const calls: string[] = [];
    const invoke = vi.fn(async (call: CommandCall) => {
      calls.push(call.capability);

      if (call.capability === "conversation.switch")
        return answered({
          runtime: { agent_id: PAIR.agentId, conversation_id: PAIR.conversationId },
          mode_applied: true,
        });

      if (call.capability === "message.list") return answered({ messages: [] });

      if (call.capability === "message.send") {
        // The message left the old connection; the home is replaced while the
        // acknowledgement travels back.
        home = "home-b";

        return answered({ disposition: "started" });
      }

      return answered({});
    });
    const sender = createPanelSender({
      invoke: invoke as never,
      fence: { capture: () => home, current: (token) => token === home },
    });

    await expect(sender.send("hello", files)).resolves.toEqual({
      ok: true,
      disposition: "started",
      attachmentStored: false,
    });
    // The baseline is the only history read: the receipt never asked the new
    // engine whether it stored a message it never received.
    expect(calls.filter((capability) => capability === "message.list")).toHaveLength(1);
  });
});

describe("a page send with files through the real link", () => {
  /** What the host's post function delivered into the page. */
  interface Sent {
    readonly posted: Record<string, unknown>[];
    readonly chat: ReturnType<typeof vi.fn>;
    readonly link: PanelLink;
  }

  /**
   * Build one page link over a chat spy.
   *
   * @param answer what the chat verb answers
   * @returns the link, the spy and the messages posted back into the page
   */
  function hostWith(answer: SendOutcome & { readonly attachmentStored?: boolean }): Sent {
    const posted: Record<string, unknown>[] = [];
    const chat = vi.fn(async () => answer);
    const links = new Map<"conversation", Map<string, PanelLink>>();
    const core = {
      onFrame: () => () => undefined,
      onStatus: () => () => undefined,
      invoke: vi.fn(),
      sessionRequest: () => undefined,
      announce: () => undefined,
    } as unknown as CoreHost;
    const feed = {
      identity: PAIR,
      settled: true,
      resolve: async () => undefined,
      adopt: () => undefined,
      subscribe: () => () => undefined,
      publish: () => undefined,
    } as unknown as ConversationFeed;
    const concrete = {
      webview: {
        postMessage(message: unknown): void {
          posted.push(message as Record<string, unknown>);
        },
      },
    } as unknown as Parameters<typeof createPageLink>[2];

    createPageLink(
      {
        core,
        conversation: feed,
        prefs: { set: () => undefined },
        log: { write: () => undefined, event: () => undefined } as never,
        statusPosters: createPagePosters<StatusMessage>(),
        prefsPosters: createPagePosters<DisplayPrefsPublished>(),
        links,
        publishDisplayPrefs: () => undefined,
        lastStatus: () => null,
        rememberStatus: () => undefined,
        handleAction: () => undefined,
        chat: {
          send: chat as never,
          stop: () => undefined,
          readDraft: async () => null,
          writeDraft: async () => undefined,
        },
      },
      {
        announcementOf: () => null,
        applyDisplayPrefsChange: () => undefined,
        actionOf: () => null,
      },
      concrete,
      "conversation",
      "one",
    );

    const link = links.get("conversation")?.get("one");

    if (link === undefined) throw new Error("the link did not register itself");

    return { posted, chat, link };
  }

  /** Let the link's promises run. */
  async function flush(): Promise<void> {
    for (let round = 0; round < 10; round += 1) await Promise.resolve();
  }

  it("validates the payload, sends it with the text, and forwards the receipt", async () => {
    const host = hostWith({ kind: "accepted", attachmentStored: true });

    host.link.receive({
      kind: "conversation.send",
      callId: "send-1",
      text: "hello",
      attachments: [imagePayload(), textPayload()],
    });
    await flush();

    expect(host.chat).toHaveBeenCalledWith("hello", {
      attachments: [
        {
          kind: "image",
          name: "shot.png",
          mimeType: "image/png",
          dataBase64: pngBase64(),
        },
        { kind: "text", name: "note.txt", text: "Line one\n" },
      ],
    });
    expect(host.posted.at(-1)).toEqual({
      kind: "conversation.send.result",
      callId: "send-1",
      outcome: { kind: "accepted" },
      attachmentStored: true,
    });
  });

  it("refuses a payload the host cannot read without asking the engine to send it", async () => {
    const host = hostWith({ kind: "accepted" });

    host.link.receive({
      kind: "conversation.send",
      callId: "send-2",
      text: "hello",
      attachments: [{ kind: "image", name: "shot.png", mimeType: "image/png", dataBase64: "!!" }],
    });
    await flush();

    expect(host.chat).not.toHaveBeenCalled();
    expect(host.posted.at(-1)).toEqual({
      kind: "conversation.send.result",
      callId: "send-2",
      outcome: { kind: "failed", reason: "This message's attachments could not be read." },
    });
  });
});
