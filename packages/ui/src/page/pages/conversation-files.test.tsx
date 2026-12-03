// @vitest-environment jsdom
/**
 * The attachment send path: what leaves, what stays, and what refuses to start.
 *
 * The rules this file pins are the ones a reader would notice as lost data: an
 * image with no text must still be a message, an unconfirmed text file must not
 * leave before the reader has read it, and a send that failed or that the engine
 * would not confirm must leave both the typed text and the attachments where the
 * reader can try again. Each case asserts against the real attachment service and
 * the real component; only the IPC boundary is faked.
 */

import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";

import { LocaleProvider } from "../../i18n/index.js";
import { Composer } from "../composer/index.js";
import type { ConversationTransport } from "../conversation-transport.js";
import type { AttachmentKey } from "../drafts/conversation-attachments.js";
import { createDraftShare } from "../drafts/index.js";
import { LiveFeedProvider, type LiveFeedValue } from "../live-feed.js";
import {
  useComposerState,
  type SendOutcome,
  type UseComposerStateOptions,
} from "../use-composer.js";
import {
  createConversationAttachments,
  type AttachmentPayload,
} from "./conversation-attachments.js";
import {
  ConversationFiles,
  sendWithConversationFiles,
  useConversationFiles,
} from "./conversation-files.js";
import { useConversationLive, type ConversationLiveOptions } from "./conversation-live.js";

/** One conversation of one agent. */
const KEY: AttachmentKey = { agentId: "agent-a", conversationId: "default" };

/** The sentence the page shows when a text attachment is not confirmed yet. */
const CONFIRM = "Confirm the text file before sending it";

/** The host's send, when nothing is attached: it must not be reached instead. */
function fallbackSend(): (text: string) => Promise<SendOutcome> {
  return vi.fn(async (_text: string): Promise<SendOutcome> => ({ kind: "accepted" }));
}

/** What the fake IPC boundary answers. */
interface SendReply {
  readonly outcome: SendOutcome;
  readonly stored: boolean;
}

/** One call the page made across the IPC boundary. */
interface SentCall {
  readonly text: string;
  readonly parts: readonly AttachmentPayload[];
}

/**
 * A conversation's attachment service, plus the boundary it sends through.
 *
 * @param reply the answer the boundary gives, or a function of the call
 * @returns the service, its files transport, and the calls it recorded
 */
function harness(reply: SendReply | ((call: SentCall) => SendReply | Promise<SendReply>)) {
  const memory = createConversationAttachments();

  memory.retain(KEY);

  const calls: SentCall[] = [];
  const send = vi.fn(
    async (text: string, parts: readonly AttachmentPayload[]): Promise<SendReply> => {
      const call: SentCall = { text, parts };

      calls.push(call);

      return typeof reply === "function" ? reply(call) : reply;
    },
  );
  const files: NonNullable<ConversationTransport["files"]> = { memory, send };

  return { memory, files, calls, send };
}

/** A PNG header stating the given size. Only the header is read, not the pixels. */
function pngFile(name: string, width: number, height: number): File {
  const bytes = new Uint8Array(33);
  const view = new DataView(bytes.buffer);

  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  view.setUint32(8, 13);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  bytes.set([8, 6, 0, 0, 0], 24);

  return new File([bytes], name, { type: "image/png" });
}

/** One text file, UTF-8 encoded. */
function textFile(name: string, text: string): File {
  return new File([text], name, { type: "text/plain" });
}

/** Mount the composer hook through a minimal component and return its latest value. */
function mountComposer(options: UseComposerStateOptions): {
  readonly current: () => ReturnType<typeof useComposerState>;
} {
  const seen: Array<ReturnType<typeof useComposerState>> = [];

  function Probe(): null {
    seen.push(useComposerState(options));

    return null;
  }

  render(<Probe />);

  return {
    current: () => {
      const last = seen.at(-1);

      if (last === undefined) throw new Error("the probe never mounted");

      return last;
    },
  };
}

/** Mount the page's attachment shell around one conversation. */
function Host({
  files,
  locked = false,
}: {
  readonly files?: NonNullable<ConversationTransport["files"]>;
  readonly locked?: boolean;
}): ReactElement {
  const state = useConversationFiles(files, KEY.agentId, KEY.conversationId);

  return (
    <LocaleProvider locale="en">
      <ConversationFiles state={state} locked={locked}>
        <div data-testid="page-child" />
      </ConversationFiles>
    </LocaleProvider>
  );
}

describe("sendWithConversationFiles", () => {
  it("sends an image with no text at all", async () => {
    // A screenshot pasted into an empty box is a message. The text is optional;
    // the attachment is the content.
    const fallback = fallbackSend();
    const { memory, files, calls, send } = harness({
      outcome: { kind: "accepted" },
      stored: true,
    });

    await memory.addFiles(KEY, [pngFile("shot.png", 12, 9)]);

    const result = await sendWithConversationFiles(fallback, files, KEY, "", CONFIRM);

    expect(result.kind).toBe("accepted");
    expect(fallback).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.text).toBe("");
    expect(calls[0]?.parts).toEqual([
      expect.objectContaining({ kind: "image", name: "shot.png", mimeType: "image/png" }),
    ]);
    // Confirmed storage is the only receipt that may empty the list.
    expect(memory.snapshot(KEY).attachments).toEqual([]);
  });

  it("refuses to send a text file the reader has not confirmed", async () => {
    const fallback = fallbackSend();
    const { memory, files, calls, send } = harness({
      outcome: { kind: "accepted" },
      stored: true,
    });
    const added = await memory.addFiles(KEY, [textFile("notes.txt", "token=secret\n")]);
    const record = added.accepted[0];

    if (record === undefined) throw new Error("the text file was not accepted");

    const blocked = await sendWithConversationFiles(fallback, files, KEY, "hi", CONFIRM);

    // The page's own sentence, and nothing left: the list is still waiting for
    // the reader, and the engine never saw the file.
    expect(blocked).toEqual({ kind: "failed", reason: CONFIRM });
    expect(send).not.toHaveBeenCalled();
    expect(fallback).not.toHaveBeenCalled();
    expect(memory.snapshot(KEY).attachments).toHaveLength(1);

    // The gate is the confirmation, not text files as such: one statement from
    // the reader is enough, and the payload carries the previewed body unchanged.
    memory.confirm(KEY, record.id);

    const sent = await sendWithConversationFiles(fallback, files, KEY, "hi", CONFIRM);

    expect(sent.kind).toBe("accepted");
    expect(calls).toEqual([
      {
        text: "hi",
        parts: [
          { kind: "text", name: "notes.txt", mimeType: "text/plain", text: "token=secret\n" },
        ],
      },
    ]);
  });

  it("falls back to the plain send when nothing is attached", async () => {
    const fallback = fallbackSend();
    const { files, send } = harness({ outcome: { kind: "accepted" }, stored: true });

    const result = await sendWithConversationFiles(fallback, files, KEY, "hello", CONFIRM);

    expect(result).toEqual({ kind: "accepted" });
    expect(fallback).toHaveBeenCalledWith("hello");
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps the attachments and reports the sender's own words when the send fails", async () => {
    const fallback = fallbackSend();
    const { memory, files } = harness({
      outcome: { kind: "failed", reason: "the channel closed" },
      stored: false,
    });

    await memory.addFiles(KEY, [pngFile("shot.png", 12, 9)]);

    const result = await sendWithConversationFiles(fallback, files, KEY, "hi", CONFIRM);

    // `failed` is the arm the page's send wrapper leaves the draft alone for, and
    // the attachments stay so a retry sends the same message rather than a
    // message missing the file that explains it.
    expect(result).toEqual({ kind: "failed", reason: "the channel closed" });
    expect(fallback).not.toHaveBeenCalled();

    const state = memory.snapshot(KEY);

    expect(state.attachments).toHaveLength(1);
    expect(state.notices).toEqual([
      { code: "send-failed", fileName: null, limit: null, detail: "the channel closed" },
    ]);
  });

  it("keeps the draft when the engine would not confirm it stored the attachments", async () => {
    const fallback = fallbackSend();
    const { memory, files } = harness({
      outcome: { kind: "accepted" },
      stored: false,
    });

    await memory.addFiles(KEY, [pngFile("shot.png", 12, 9)]);

    const result = await sendWithConversationFiles(fallback, files, KEY, "hi", CONFIRM);

    // `retainDraft` is the one signal the page's send wrapper reads to keep the
    // typed text: an accepted message whose files were not proven written is not
    // a send the reader may forget. The list is kept and the reason is visible.
    expect(result).toEqual({ kind: "accepted", retainDraft: true });

    const state = memory.snapshot(KEY);

    expect(state.attachments).toHaveLength(1);
    expect(state.notices.map((notice) => notice.code)).toEqual(["send-unknown"]);
  });

  it("leaves the failed text in the composer so a retry does not need the box", async () => {
    const fallback = fallbackSend();
    const { memory, files } = harness({
      outcome: { kind: "failed", reason: "the channel closed" },
      stored: false,
    });

    await memory.addFiles(KEY, [pngFile("shot.png", 12, 9)]);

    const probe = mountComposer({
      send: (text) => sendWithConversationFiles(fallback, files, KEY, text, CONFIRM),
      stop: () => undefined,
    });

    await act(async () => {
      await probe.current().send("please retry");
    });

    expect(probe.current().state).toBe("idle");
    expect(probe.current().failedText).toBe("please retry");
    expect(memory.snapshot(KEY).attachments).toHaveLength(1);
  });
});

describe("ConversationFiles", () => {
  it("adds a chosen file to the conversation and draws it beside the page", async () => {
    const memory = createConversationAttachments();
    const files: NonNullable<ConversationTransport["files"]> = {
      memory,
      send: async () => ({ outcome: { kind: "accepted" }, stored: true }),
    };
    // The control's `accept` list is the shell's business and user-event's
    // filter does not read a wildcard such as `text/*`; the page decides what it
    // takes, so the test hands the file over and lets that decision run.
    const user = userEvent.setup({ applyAccept: false });

    memory.retain(KEY);
    render(<Host files={files} />);

    expect(screen.getByTestId("page-child")).toBeTruthy();

    await user.upload(screen.getByLabelText("Attach a file"), textFile("notes.txt", "hello\n"));

    await waitFor(() => {
      expect(memory.snapshot(KEY).attachments).toHaveLength(1);
    });

    await waitFor(() => {
      expect(screen.getByTestId("attachment-tray")).toBeTruthy();
    });

    expect(screen.getAllByTestId("attachment-item")).toHaveLength(1);
  });

  it("does not take a file while the panel may not write", () => {
    const memory = createConversationAttachments();
    const files: NonNullable<ConversationTransport["files"]> = {
      memory,
      send: async () => ({ outcome: { kind: "accepted" }, stored: true }),
    };

    render(<Host files={files} locked />);

    // Two panels share one conversation and one draft; the unfocused one may not
    // add a file to a message the other one is writing.
    expect((screen.getByLabelText("Attach a file") as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByTestId("attachment-tray")).toBeNull();
  });

  it("draws the page alone when the shell has no attachment transport", () => {
    render(<Host />);

    expect(screen.getByTestId("page-child")).toBeTruthy();
    expect(screen.queryByLabelText("Attach a file")).toBeNull();
    expect(screen.queryByTestId("attachment-tray")).toBeNull();
  });
});

/** The live half with a real composer: the same wiring the page renders. */
function LiveHarness(props: { readonly options: ConversationLiveOptions }): ReactElement {
  const live = useConversationLive(props.options, []);

  return (
    <Composer
      value={live.draft}
      onChange={live.setDraft}
      onSend={live.submit}
      onStop={live.composer.stop}
      state={live.composer.state}
      locked={live.locked}
      hasAttachments={props.options.hasAttachments === true}
    />
  );
}

/** A live store with no turn in it: this case is about the box, not an answer. */
function idleLive(): LiveFeedValue {
  return {
    blocks: [],
    streaming: false,
    late: 0,
    apply: (): void => undefined,
    reset: (): void => undefined,
  };
}

describe("the attachment-only send", () => {
  it("sends the attachment on Enter when the box is empty", async () => {
    // The reader pastes a screenshot and presses Enter. There is no text at all,
    // so the box must still reach the attachment transport with the parts and an
    // empty body -- rather than do nothing, or fall back to sending prose the
    // engine reads as a message with no file.
    const memory = createConversationAttachments();
    const fallback = fallbackSend();
    const calls: SentCall[] = [];
    const files: NonNullable<ConversationTransport["files"]> = {
      memory,
      send: vi.fn(async (text: string, parts: readonly AttachmentPayload[]) => {
        calls.push({ text, parts });

        return { outcome: { kind: "accepted" as const }, stored: true };
      }),
    };
    const options: ConversationLiveOptions = {
      conversationId: "conv-1",
      hasAttachments: true,
      send: (text) => sendWithConversationFiles(fallback, files, KEY, text, CONFIRM),
      stop: () => undefined,
      readDraft: () => Promise.resolve(""),
      writeDraft: () => Promise.resolve(),
      drafts: createDraftShare(),
    };

    await memory.addFiles(KEY, [pngFile("shot.png", 12, 9)]);

    render(
      <LocaleProvider locale="en">
        <LiveFeedProvider value={idleLive()}>
          <LiveHarness options={options} />
        </LiveFeedProvider>
      </LocaleProvider>,
    );

    const input = screen.getByTestId("composer-input") as HTMLTextAreaElement;

    // The box is ready for the reader only once the stored draft has been read;
    // before that, "empty" and "not read yet" look the same on screen.
    await waitFor(() => {
      expect(input.dataset["draftState"]).toBe("empty");
    });

    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });

    await waitFor(() => {
      expect(calls).toHaveLength(1);
    });

    expect(calls).toEqual([
      { text: "", parts: [expect.objectContaining({ kind: "image", name: "shot.png" })] },
    ]);
    expect(fallback).not.toHaveBeenCalled();

    // A confirmed send is the one receipt that empties the list.
    await waitFor(() => {
      expect(memory.snapshot(KEY).attachments).toEqual([]);
    });
  });
});

describe("the file control and the validator", () => {
  it("accepts every text format its own control offers", async () => {
    const memory = createConversationAttachments();
    const files: NonNullable<ConversationTransport["files"]> = {
      memory,
      send: async () => ({ outcome: { kind: "accepted" }, stored: true }),
    };

    render(<Host files={files} />);

    const input = screen.getByLabelText("Attach a file") as HTMLInputElement;
    const tokens = input.accept
      .split(",")
      .map((token) => token.trim())
      .filter((token) => token !== "");

    // Every entry is a shape this module can decide: one of the image types, the
    // text wildcard, a structured text type, or an extension.
    for (const token of tokens) {
      expect(
        /^image\/(png|jpeg|webp|gif)$/.test(token) ||
          token === "text/*" ||
          token === "application/json" ||
          token === "application/yaml" ||
          token === "application/x-yaml" ||
          /^\.[a-z]+$/.test(token),
      ).toBe(true);
    }

    // The formats a reader reported as refused are offered.
    for (const token of ["text/*", ".md", ".log", ".json", ".yaml", ".yml"]) {
      expect(tokens).toContain(token);
    }

    // What the picker hands over for each text shape the control offers.
    const reported: Record<string, string> = {
      ".txt": "text/plain",
      ".md": "text/markdown",
      ".markdown": "text/markdown",
      ".log": "text/plain",
      ".json": "application/json",
      ".yaml": "",
      ".yml": "application/yaml",
    };

    for (const token of tokens.filter((entry) => !entry.startsWith("image/"))) {
      let file: File;

      if (token === "text/*") {
        file = textFile("note.txt", "hello\n");
      } else if (token.startsWith(".")) {
        expect(reported[token]).toBeDefined();
        file = new File(["body\n"], `chosen${token}`, { type: reported[token] ?? "" });
      } else {
        // A structured type the platform reports; the name carries no extension.
        file = new File(["body\n"], "chosen", { type: token });
      }

      const service = createConversationAttachments();
      const accepted = await service.addFiles(KEY, [file]);

      expect(accepted.rejected).toEqual([]);
      expect(accepted.accepted).toHaveLength(1);
    }
  });
});

describe("a confirmed send and the reasons on screen", () => {
  it("clears the old send-unknown reason once a later send is confirmed", async () => {
    const fallback = fallbackSend();
    let round = 0;
    const { memory, files } = harness(() => {
      round += 1;

      return round === 1
        ? { outcome: { kind: "accepted" as const }, stored: false }
        : { outcome: { kind: "accepted" as const }, stored: true };
    });

    await memory.addFiles(KEY, [pngFile("shot.png", 12, 9)]);

    const unsettled = await sendWithConversationFiles(fallback, files, KEY, "hi", CONFIRM);

    expect(unsettled).toEqual({ kind: "accepted", retainDraft: true });
    expect(memory.snapshot(KEY).notices.map((notice) => notice.code)).toEqual(["send-unknown"]);

    // The retry is confirmed: the file is gone, and the reason it kept from the
    // first attempt must go with it.
    const settled = await sendWithConversationFiles(fallback, files, KEY, "hi", CONFIRM);

    expect(settled).toEqual({ kind: "accepted" });
    expect(memory.snapshot(KEY).attachments).toHaveLength(0);
    expect(memory.snapshot(KEY).notices).toHaveLength(0);
  });

  it("keeps what arrived while the send was in flight", async () => {
    const fallback = fallbackSend();
    let service: ReturnType<typeof createConversationAttachments> | undefined;
    const harnessed = harness(async () => {
      if (service === undefined) throw new Error("the harness is not wired");

      // The reader drops two more files while the first send waits for a receipt.
      await service.addFiles(KEY, [pngFile("late.png", 12, 12), pngFile("banner.png", 2500, 100)]);

      return { outcome: { kind: "accepted" as const }, stored: true };
    });

    const { memory, files } = harnessed;

    service = memory;

    await service.addFiles(KEY, [pngFile("shot.png", 10, 10)]);
    service.settleSend(KEY, { kind: "unknown", reason: "no reply" });

    const sent = await sendWithConversationFiles(fallback, files, KEY, "hi", CONFIRM);

    expect(sent.kind).toBe("accepted");

    const state = service.snapshot(KEY);

    // The file that left is gone; the one that arrived meanwhile and the reason it
    // was refused are still the reader's to see.
    expect(state.attachments.map((attachment) => attachment.name)).toEqual(["late.png"]);
    expect(state.notices.map((notice) => notice.code)).toEqual(["image-dimensions-exceeded"]);
  });
});
