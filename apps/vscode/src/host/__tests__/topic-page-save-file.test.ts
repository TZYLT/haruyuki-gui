/**
 * The topic page's export write, as the composition root supplies it.
 *
 * The page's link can only offer an export when it was handed a file write, and
 * the composition root is what supplies the editor's own dialogs and filesystem.
 * This case drives `createPageLink` for the topic page rather than the topic link
 * alone, so a root that forgot the port -- or handed it to the wrong page -- fails
 * here: the preview would read but the export control would never appear.
 *
 * The write itself is the link's own suite; what this proves is the hand-over.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";
import type { PageId } from "@haruyuki/ui";

import type { ConversationFeed } from "../conversation-feed.js";
import type { CoreHost } from "../core-host.js";
import type { DisplayPrefsPublished, StatusMessage } from "../panel-messages.js";
import { createPageLink } from "../page-link.js";
import { createPagePosters } from "../page-posters.js";
import type { PanelLink } from "../panel.js";
import type { TopicPageSaveFile } from "../topic-page-export.js";

/** The pair every case runs as, when the host has confirmed one. */
const PAIR = { agentId: "agent-a", conversationId: "conv-1" };

/** One successful command reply. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** One readable topic list answer with a single anchored marker. */
function listAnswer(): unknown {
  return {
    success: true,
    conversation_id: PAIR.conversationId,
    context_message_count: 2,
    markers: [
      {
        id: "marker-1",
        title: "Intro",
        created_by: "user",
        created_at: "2026-01-01T00:00:00.000Z",
        anchor_message_id: "message-1",
        anchor_index: 1,
      },
    ],
    blocks: [],
  };
}

/** One transcript answer: two messages, newest first. */
function transcriptAnswer(): unknown {
  return {
    messages: [
      {
        id: "message-2",
        message_type: "assistant_message",
        content: [{ type: "text", text: "two" }],
      },
      { id: "message-1", message_type: "user_message", content: [{ type: "text", text: "one" }] },
    ],
    has_more: false,
    next_before: null,
  };
}

/** Answer each capability a preview reads. */
function replyFor(call: CommandCall): CommandReply {
  return call.capability === "message.list" ? answered(transcriptAnswer()) : answered(listAnswer());
}

/** What one document posted, and what the command route was asked. */
interface Document {
  readonly posted: Array<Record<string, unknown>>;
  readonly link: PanelLink;
  readonly calls: CommandCall[];
}

/** One save-file fake that records every call and writes the text exactly. */
function saveFileOf(): {
  readonly saveFile: TopicPageSaveFile;
  readonly written: Array<{ path: string; text: string }>;
  readonly confirmed: Array<{ path: string; bytes: number; overwritten: boolean }>;
} {
  const written: Array<{ path: string; text: string }> = [];
  const confirmed: Array<{ path: string; bytes: number; overwritten: boolean }> = [];
  const saveFile: TopicPageSaveFile = {
    choose: async () => "C:\\tmp\\topic-1-intro.md",
    exists: async () => false,
    confirm: async (request) => {
      confirmed.push(request);

      return true;
    },
    write: async (target, text) => {
      written.push({ path: target, text });

      return Buffer.byteLength(text, "utf8");
    },
  };

  return { saveFile, written, confirmed };
}

/**
 * Open one topic document over the real page link.
 *
 * @param options the save write the composition root injects, if any
 * @returns the document and what it posted
 */
function open(options: { readonly saveFile?: TopicPageSaveFile } = {}): Document {
  const posted: Array<Record<string, unknown>> = [];
  const calls: CommandCall[] = [];
  const links = new Map<PageId, Map<string, PanelLink>>();

  const core = {
    onFrame: () => () => undefined,
    onStatus: () => () => undefined,
    invoke: vi.fn(async (call: CommandCall): Promise<CommandReply> => {
      calls.push(call);

      return replyFor(call);
    }),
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

  const link = createPageLink(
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
      ...(options.saveFile === undefined ? {} : { topicSaveFile: options.saveFile }),
    },
    {
      announcementOf: () => null,
      applyDisplayPrefsChange: () => undefined,
      actionOf: () => null,
    },
    concrete,
    "topics",
    null,
  );

  return { posted, link, calls };
}

describe("the topic page's export write at the composition root", () => {
  it("hands the injected write to the page link, so the preview offers the export", async () => {
    const save = saveFileOf();
    const document = open({ saveFile: save.saveFile });

    document.link.receive({ kind: "topic.page.show", requestId: "show-1", selector: "#1" });

    await vi.waitFor(() => {
      expect(document.posted).toHaveLength(1);
    });

    const answer = document.posted[0] as Record<string, unknown>;

    expect(answer["kind"]).toBe("topic.page.show.result");
    expect(answer["canExport"]).toBe(true);
  });

  it("writes through that write, and answers the measured bytes", async () => {
    const save = saveFileOf();
    const document = open({ saveFile: save.saveFile });

    document.link.receive({ kind: "topic.page.show", requestId: "show-1", selector: "#1" });
    await vi.waitFor(() => {
      expect(document.posted).toHaveLength(1);
    });

    const reading = (document.posted[0] as Record<string, unknown>)["reading"] as Record<
      string,
      unknown
    >;
    const completeText = reading["completeText"] as string;
    const bytes = Buffer.byteLength(completeText, "utf8");

    document.link.receive({ kind: "topic.page.export", requestId: "export-1", selector: "#1" });
    await vi.waitFor(() => {
      expect(document.posted).toHaveLength(2);
    });

    expect(save.confirmed).toEqual([
      { path: "C:\\tmp\\topic-1-intro.md", bytes, overwritten: false },
    ]);
    expect(save.written).toEqual([{ path: "C:\\tmp\\topic-1-intro.md", text: completeText }]);
    expect(document.posted[1]).toEqual({
      kind: "topic.page.exported",
      requestId: "export-1",
      path: "C:\\tmp\\topic-1-intro.md",
      bytes,
      overwritten: false,
    });
  });

  it("supplies the editor's own write when the root injects none", async () => {
    const document = open();

    document.link.receive({ kind: "topic.page.show", requestId: "show-1", selector: "#1" });

    await vi.waitFor(() => {
      expect(document.posted).toHaveLength(1);
    });

    // The root's default is a real adapter, not `undefined`: a page built without
    // an injected write still offers the export control. The export is not driven
    // here, because the editor module is only loadable inside an extension host.
    expect((document.posted[0] as Record<string, unknown>)["canExport"]).toBe(true);
  });
});
