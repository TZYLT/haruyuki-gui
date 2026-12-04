// @vitest-environment jsdom
/**
 * The two reading commands, and the one thing they must not do.
 *
 * `/context` and `/usage` are local actions: they put a page in front of the
 * reader and the conversation gains nothing -- no message leaves, none draws, no
 * receipt stands in for one, and the engine is never asked for anything. These
 * cases drive the real hook with the real composer, because "says nothing" is a
 * property of what the reader sees rather than of a returned value.
 */

import { act, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import { Composer } from "../composer/index.js";
import type { ReloadCommandResult } from "../conversation-transport.js";
import { createDraftShare, type DraftShare } from "../drafts/index.js";
import { LiveFeedProvider, type LiveFeedValue } from "../live-feed.js";
import type { SendOutcome } from "../use-composer.js";

import { ConversationCommandFeedback } from "./conversation-command-feedback.js";
import { useConversationLive, type ConversationLiveOptions } from "./conversation-live.js";

/** A live store with no turn in flight. */
function idleFeed(): LiveFeedValue {
  return {
    blocks: [],
    streaming: false,
    late: 0,
    apply: (): void => undefined,
    reset: (): void => undefined,
  };
}

/** The hook with the two bits of chrome the page puts around its box. */
function Harness({ options }: { readonly options: ConversationLiveOptions }): ReactElement {
  const live = useConversationLive(options, []);

  return (
    <>
      {/* Where a refusal or a receipt would appear. */}
      <ConversationCommandFeedback live={live} />
      <Composer
        value={live.draft}
        onChange={live.setDraft}
        onSend={live.submit}
        onStop={live.composer.stop}
        state={live.composer.state}
        locked={live.locked}
      />
    </>
  );
}

/** What one mounted box offers the cases below. */
interface Mounted {
  /** Every message handed to the transport, in order. */
  readonly sent: string[];
  /** Every draft write, in order. */
  readonly written: Array<[string, string]>;
  /** Asked to compact, if anything does. */
  readonly compaction: ReturnType<typeof vi.fn>;
  readonly share: DraftShare;
}

/**
 * Mount the live half with the box already holding one line.
 *
 * @param initialText what the reader has typed
 * @param settings the host verbs the case wants to watch
 * @returns the logs the assertions read
 */
function mountLive(
  initialText: string,
  settings: {
    readonly openPage?: (pageId: string, params?: Record<string, unknown>) => void;
    readonly reload?: ConversationLiveOptions["reload"];
    readonly commands?: ConversationLiveOptions["commands"];
  } = {},
): Mounted {
  const sent: string[] = [];
  const written: Array<[string, string]> = [];
  const compaction = vi.fn();
  const share = createDraftShare();

  share.set("conv-1", initialText);

  const options: ConversationLiveOptions = {
    conversationId: "conv-1",
    send: (text: string) => {
      sent.push(text);

      return Promise.resolve<SendOutcome>({ kind: "accepted" });
    },
    stop: (): void => undefined,
    readDraft: () => Promise.resolve(null),
    writeDraft: (conversationId, text) => {
      written.push([conversationId, text]);

      return Promise.resolve();
    },
    drafts: share,
    onCompaction: compaction,
    ...(settings.openPage === undefined ? {} : { openPage: settings.openPage }),
    ...(settings.reload === undefined ? {} : { reload: settings.reload }),
    ...(settings.commands === undefined ? {} : { commands: settings.commands }),
  };

  render(
    <LocaleProvider locale="zh-CN">
      <LiveFeedProvider value={idleFeed()}>
        <Harness options={options} />
      </LiveFeedProvider>
    </LocaleProvider>,
  );

  return { sent, written, compaction, share };
}

/** Press the box's send button the way the reader does. */
async function send(): Promise<void> {
  await act(async () => {
    screen.getByTestId("composer-send").click();
  });
}

describe("the two reading commands", () => {
  it("opens the context page from /context and says nothing in the conversation", async () => {
    const opened = vi.fn();
    const harness = mountLive("/context", { openPage: opened });

    await send();

    expect(opened).toHaveBeenCalledTimes(1);
    expect(opened).toHaveBeenCalledWith("context", { conversationId: "conv-1" });

    // No message left, none drew, no receipt stood in for one, and the box is
    // empty because the command consumed the line it was written on.
    expect(harness.sent).toEqual([]);
    expect(harness.compaction).not.toHaveBeenCalled();
    expect(screen.queryByRole("status")).toBeNull();
    expect(harness.share.get("conv-1")).toBe("");
  });

  it("puts the usage section in view for /usage", async () => {
    const opened = vi.fn();
    const harness = mountLive("/usage", { openPage: opened });

    await send();

    expect(opened).toHaveBeenCalledTimes(1);
    expect(opened).toHaveBeenCalledWith("context", {
      conversationId: "conv-1",
      section: "usage",
    });
    expect(harness.sent).toEqual([]);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("opens the shell's settings from /settings and leaves the conversation untouched", async () => {
    const opened = vi.fn();
    const harness = mountLive("/settings", { openPage: opened });

    await send();

    expect(opened).toHaveBeenCalledExactlyOnceWith("settings");
    expect(harness.sent).toEqual([]);
    expect(harness.share.get("conv-1")).toBe("");
  });

  it.each([["/context"], ["/usage"]])(
    "asks the runtime for nothing when %s runs",
    async (typed) => {
      const run = vi.fn(() =>
        Promise.resolve<ReloadCommandResult>({ kind: "completed", output: null }),
      );
      const opened = vi.fn();
      const harness = mountLive(typed, {
        openPage: opened,
        reload: { availability: "supported", scopeKey: "scope-1", run },
      });

      await send();

      expect(opened).toHaveBeenCalledTimes(1);
      expect(harness.sent).toEqual([]);
      // The engine's one command is the only request this page can hand it; a
      // reading command must never reach it.
      expect(run).not.toHaveBeenCalled();
    },
  );

  it("keeps the word in the box when the page cannot be opened yet", async () => {
    const harness = mountLive("/context");

    await send();

    // Nothing happens and nothing is said: the reader's text is not turned into
    // a message nobody typed, and it is not thrown away either.
    expect(harness.sent).toEqual([]);
    expect(harness.share.get("conv-1")).toBe("/context");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("keeps an unknown command available to edit without sending it", async () => {
    const opened = vi.fn();
    const harness = mountLive("/cmpact", { openPage: opened });

    await send();

    expect(opened).not.toHaveBeenCalled();
    expect(harness.sent).toEqual([]);
    expect(screen.getByRole("status").textContent).toBe("未知命令");
    expect(screen.queryByRole("button", { name: "按普通消息发送" })).toBeNull();
    expect(harness.share.get("conv-1")).toBe("/cmpact");
  });
});

describe("command receipts in the composer", () => {
  it("asks for the legacy rename target and preserves the draft on cancellation", async () => {
    const run = vi.fn(async (): Promise<ReloadCommandResult> => ({
      kind: "completed",
      output: "已重命名",
    }));
    const draft = "/rename 新会话";
    const harness = mountLive(draft, {
      commands: { scopeKey: "binding", supports: () => true, run },
    });

    await send();
    expect(run).not.toHaveBeenCalled();
    await act(async () => screen.getByRole("button", { name: "取消" }).click());
    expect(harness.share.get("conv-1")).toBe(draft);

    await send();
    await act(async () => screen.getByRole("button", { name: "重命名当前会话" }).click());
    expect(run).toHaveBeenCalledExactlyOnceWith("session rename", "新会话");
    expect(screen.getByRole("status").textContent).toBe("已重命名");
    expect(harness.share.get("conv-1")).toBe("");
    expect(harness.sent).toEqual([]);
  });

  it("routes an advertised mod with its raw arguments and keeps a refused command editable", async () => {
    const run = vi.fn(async (): Promise<ReloadCommandResult> => ({
      kind: "refused",
      reason: "不可执行",
    }));
    const draft = '/lab-echo "中文  文本"';
    const harness = mountLive(draft, {
      commands: {
        scopeKey: "binding",
        supports: (path) => path === "lab-echo",
        runtimeWords: [{ id: "lab-echo", description: "Echo", usage: "[text]" }],
        run,
      },
    });

    await send();
    expect(run).toHaveBeenCalledExactlyOnceWith("lab-echo", '"中文  文本"');
    expect(screen.getByRole("status").textContent).toBe("不可执行");
    expect(harness.share.get("conv-1")).toBe(draft);
    expect(harness.sent).toEqual([]);
  });
});
