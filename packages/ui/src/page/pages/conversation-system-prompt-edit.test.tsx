// @vitest-environment jsdom
/**
 * The bare `/agent system` box, driven through the real page and the real
 * feedback component.
 *
 * What this proves
 *   The bare path opens the reader's own box instead of sending an empty
 *   argument; the text the reader writes is applied through the same command path
 *   and the same binding a typed line uses; an explicit argument still runs
 *   straight through without opening anything; and none of the four answers --
 *   cancel, refusal, unknown, or a target switch -- takes the reader's text away.
 *   The line a successful write leaves is the host's own read-back, not a
 *   sentence this page invented.
 *
 * What this does not prove
 *   That an engine accepts the prompt. The host's verb is a fake promise here, so
 *   these cases establish the shared surface: which verb is called with which
 *   text, what the reader keeps, and what reaches the conversation -- nothing.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import { Composer } from "../composer/index.js";
import type {
  ConversationCommandTransport,
  ReloadCommandResult,
} from "../conversation-transport.js";
import { createDraftShare, type DraftShare } from "../drafts/index.js";
import { LiveFeedProvider, type LiveFeedValue } from "../live-feed.js";
import type { SendOutcome } from "../use-composer.js";

import { ConversationCommandFeedback } from "./conversation-command-feedback.js";
import { useConversationLive, type ConversationLiveOptions } from "./conversation-live.js";

/** The canonical path the command tree resolves this box to. */
const PATH = "agent system";

/** The line the reader types, and the box's accessible name. */
const BOX = `/${PATH}`;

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

/** What one fake host records and answers. */
interface HostSpy {
  readonly transport: ConversationCommandTransport;
  /** Every run this host was asked for, in order. */
  readonly calls: Array<readonly [string, string]>;
  /** Queue the answer the next run gets. */
  answer(next: ReloadCommandResult): void;
}

/**
 * A host whose transport carries the paths the case allows.
 *
 * @param paths the paths this build advertises; the default is the prompt path
 * @returns the transport, its call log and the answer queue
 */
function hostOf(paths: readonly string[] = [PATH]): HostSpy {
  const calls: Array<[string, string]> = [];
  const answers: ReloadCommandResult[] = [];

  const transport: ConversationCommandTransport = {
    scopeKey: "scope-1",
    supports: (path: string) => paths.includes(path),
    run: (path: string, args: string) => {
      calls.push([path, args]);

      return Promise.resolve(answers.shift() ?? { kind: "completed", output: null });
    },
  };

  return { transport, calls, answer: (next) => void answers.push(next) };
}

/** The hook with the same two bits of chrome the page puts around its box. */
function Harness({ options }: { readonly options: ConversationLiveOptions }): ReactElement {
  const live = useConversationLive(options, []);

  return (
    <>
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

/** What one mounted page offers the cases below. */
interface Mounted {
  /** Every message handed to the conversation, in order. */
  readonly sent: string[];
  /** The draft store, for the line the box holds. */
  readonly share: DraftShare;
  /** Show the page again, possibly as another binding. */
  readonly show: (next: {
    readonly commands?: ConversationCommandTransport;
    readonly agentId?: string;
  }) => void;
}

/**
 * Mount the live half with the box already holding one line.
 *
 * @param text what the reader has typed into the composer
 * @param commands the host's transport, when the case wires one
 * @returns the conversation's log, the draft share and a re-show verb
 */
function mountLive(text: string, commands?: ConversationCommandTransport): Mounted {
  const sent: string[] = [];
  const share = createDraftShare();

  share.set("conv-1", text);

  const optionsFor = (
    transport: ConversationCommandTransport | undefined,
    agentId: string | undefined,
  ): ConversationLiveOptions => ({
    conversationId: "conv-1",
    ...(agentId === undefined ? {} : { agentId }),
    send: (message: string) => {
      sent.push(message);

      return Promise.resolve<SendOutcome>({ kind: "accepted" });
    },
    stop: (): void => undefined,
    readDraft: () => Promise.resolve(null),
    writeDraft: () => Promise.resolve(),
    drafts: share,
    ...(transport === undefined ? {} : { commands: transport }),
  });

  const tree = (
    transport: ConversationCommandTransport | undefined,
    agentId: string | undefined,
  ): ReactElement => (
    <LocaleProvider locale="zh-CN">
      <LiveFeedProvider value={idleFeed()}>
        <Harness options={optionsFor(transport, agentId)} />
      </LiveFeedProvider>
    </LocaleProvider>
  );

  const rendered = render(tree(commands, undefined));

  return {
    sent,
    share,
    show: (next) => rendered.rerender(tree(next.commands, next.agentId)),
  };
}

/** Press the composer's send button the way the reader does. */
async function send(): Promise<void> {
  await act(async () => {
    screen.getByTestId("composer-send").click();
  });
}

/** The prompt box, already narrowed to the textarea it is. */
function box(): HTMLTextAreaElement {
  return screen.getByRole("textbox", { name: BOX }) as HTMLTextAreaElement;
}

/** The Apply button, by the word the catalogue gives it. */
function apply(): HTMLButtonElement {
  return screen.getByRole("button", { name: "应用" }) as HTMLButtonElement;
}

/** Type into the prompt box. */
function writePrompt(value: string): void {
  fireEvent.change(box(), { target: { value } });
}

/** Press one of the box's buttons. */
async function press(button: HTMLButtonElement): Promise<void> {
  await act(async () => {
    button.click();
  });
}

describe("the bare system prompt editor", () => {
  it("opens the reader's own box instead of sending an empty argument", async () => {
    const host = hostOf();

    const live = mountLive(BOX, host.transport);

    await send();

    expect(box().value).toBe("");
    // Nothing was applied on the reader's behalf, and nothing became a message.
    expect(host.calls).toEqual([]);
    expect(live.sent).toEqual([]);
  });

  it("applies the text the reader wrote and shows the host's read-back", async () => {
    const host = hostOf();

    host.answer({ kind: "completed", output: "be terse" });

    const live = mountLive(BOX, host.transport);

    await send();
    writePrompt("be terse");
    await press(apply());

    // One run of the same path, with the reader's words as the argument.
    expect(host.calls).toEqual([[PATH, "be terse"]]);
    expect(live.sent).toEqual([]);
    // The box closed because the text was spent, and the line is the read-back.
    expect(screen.queryByRole("textbox", { name: BOX })).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("be terse");
    expect(live.share.get("conv-1")).toBe("");
  });

  it("runs an explicit argument straight through without opening the box", async () => {
    const host = hostOf();

    const live = mountLive(`${BOX} be terse`, host.transport);

    await send();

    expect(host.calls).toEqual([[PATH, "be terse"]]);
    expect(live.sent).toEqual([]);
    expect(screen.queryByRole("textbox", { name: BOX })).toBeNull();
  });

  it("keeps the text when the host cannot say what happened", async () => {
    const host = hostOf();

    host.answer({ kind: "unknown" });

    const live = mountLive(BOX, host.transport);

    await send();
    writePrompt("keep me");
    await press(apply());

    expect(box().value).toBe("keep me");
    expect(screen.getByRole("status").textContent).toContain("命令结果未知");
    expect(live.sent).toEqual([]);
  });

  it("keeps the text when the host refuses the write", async () => {
    const host = hostOf();

    host.answer({ kind: "refused", reason: null });

    const live = mountLive(BOX, host.transport);

    await send();
    writePrompt("keep me too");
    await press(apply());

    expect(box().value).toBe("keep me too");
    expect(screen.getByRole("status").textContent).toContain("命令被拒绝");
    expect(live.sent).toEqual([]);
  });

  it("keeps the text and the typed line when the reader cancels", async () => {
    const host = hostOf();

    const live = mountLive(BOX, host.transport);

    await send();
    writePrompt("not yet");
    await press(screen.getByRole("button", { name: "取消" }) as HTMLButtonElement);

    expect(screen.queryByRole("textbox", { name: BOX })).toBeNull();
    expect(host.calls).toEqual([]);
    // The composer still holds the line the box was opened from, and opening it
    // again shows the sentence the reader had written.
    expect(live.share.get("conv-1")).toBe(BOX);
    await send();
    expect(box().value).toBe("not yet");
  });

  it("does not empty the box when the page switches to another agent", async () => {
    const host = hostOf();

    const live = mountLive(BOX, host.transport);

    await send();
    writePrompt("half written");

    // The confirmed binding moved: another agent, the same box in front of the
    // reader. The text they were writing is not the binding's to discard.
    live.show({ commands: host.transport, agentId: "agent-b" });

    expect(box().value).toBe("half written");
    expect(host.calls).toEqual([]);
  });

  it("opens an inert box where this build has no writer, and says why", async () => {
    const host = hostOf([]);

    mountLive(BOX, host.transport);

    await send();

    expect(box()).toBeTruthy();
    expect(apply().disabled).toBe(true);
    expect(screen.getByRole("status").textContent).toContain("此版本尚未接通这项操作。");
    expect(host.calls).toEqual([]);
  });

  it("applies nothing while the page is read-only", async () => {
    const host = hostOf();
    const share = createDraftShare();
    const sent: string[] = [];

    share.set("conv-1", BOX);

    render(
      <LocaleProvider locale="zh-CN">
        <LiveFeedProvider value={idleFeed()}>
          <Harness
            options={{
              conversationId: "conv-1",
              active: false,
              send: (message: string) => {
                sent.push(message);

                return Promise.resolve<SendOutcome>({ kind: "accepted" });
              },
              stop: () => undefined,
              readDraft: () => Promise.resolve(null),
              writeDraft: () => Promise.resolve(),
              drafts: share,
              commands: host.transport,
            }}
          />
        </LiveFeedProvider>
      </LocaleProvider>,
    );

    await send();

    // A read-only pane's box is a mirror: no prompt box, no run, no message.
    expect(screen.queryByRole("textbox", { name: BOX })).toBeNull();
    expect(host.calls).toEqual([]);
    expect(sent).toEqual([]);
  });
});
