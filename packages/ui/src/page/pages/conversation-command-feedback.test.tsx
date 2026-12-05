// @vitest-environment jsdom
/**
 * The one follow-up a completed command receipt may offer.
 *
 * The receipt model gained one optional member: a host-supplied button. These
 * cases pin the three things that member must not change:
 *
 * - a receipt without it draws exactly as before -- no button appears;
 * - a receipt with it draws one labelled button whose press calls the host's own
 *   verb, once;
 * - the arms that are not a completion (refused, unknown, pending) never draw
 *   it, because a follow-up on a failure would invite a press that has nothing to
 *   open.
 *
 * The command used to produce the receipt is an ordinary wired one (`/doctor`):
 * the member is part of the receipt, not a property of the feedback command.
 */

import { act, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import { Composer } from "../composer/index.js";
import type {
  ConversationCommandTransport,
  ReloadCommandResult,
} from "../conversation-transport.js";
import { createDraftShare } from "../drafts/index.js";
import { LiveFeedProvider, type LiveFeedValue } from "../live-feed.js";
import type { SendOutcome } from "../use-composer.js";

import { readConversationCommand } from "../conversation-command-tree.js";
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

/**
 * Mount the live half with one command already typed.
 *
 * @param typed the line the reader submitted
 * @param answer what the host's command verb answers
 * @returns the share the draft lives in
 */
function mountCommand(typed: string, answer: () => Promise<ReloadCommandResult>): unknown {
  const share = createDraftShare();

  share.set("conv-1", typed);

  const commands: ConversationCommandTransport = {
    scopeKey: "binding-1",
    supports: () => true,
    run: () => answer(),
  };

  const options: ConversationLiveOptions = {
    conversationId: "conv-1",
    send: () => Promise.resolve<SendOutcome>({ kind: "accepted" }),
    stop: (): void => undefined,
    readDraft: () => Promise.resolve(null),
    writeDraft: () => Promise.resolve(),
    drafts: share,
    onCompaction: () => undefined,
    commands,
  };

  render(
    <LocaleProvider locale="zh-CN">
      <LiveFeedProvider value={idleFeed()}>
        <Harness options={options} />
      </LiveFeedProvider>
    </LocaleProvider>,
  );

  return share;
}

/** Press the box's send button the way the reader does. */
async function send(): Promise<void> {
  await act(async () => {
    screen.getByTestId("composer-send").click();
  });
}

describe("a completed receipt without a follow-up", () => {
  it("draws the host's line and no button", async () => {
    mountCommand("/doctor", () =>
      Promise.resolve({ kind: "completed", output: "the diagnosis ran" }),
    );

    await send();

    expect(screen.getByRole("status").textContent).toBe("the diagnosis ran");
    expect(screen.queryByRole("button", { name: "Open location" })).toBeNull();
  });
});

describe("a completed receipt with a follow-up", () => {
  it("draws one labelled button and calls the host's verb once", async () => {
    const open = vi.fn();

    mountCommand("/doctor", () =>
      Promise.resolve({
        kind: "completed",
        output: "saved the report",
        action: { label: "Open location", run: open },
      }),
    );

    await send();

    const button = screen.getByRole("button", { name: "Open location" });

    await act(async () => button.click());

    expect(open).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status").textContent).toBe("saved the report");
  });

  it("keeps the button keyboard-reachable", async () => {
    mountCommand("/doctor", () =>
      Promise.resolve({
        kind: "completed",
        output: "saved the report",
        action: { label: "Open location", run: (): void => undefined },
      }),
    );

    await send();

    const button = screen.getByRole("button", { name: "Open location" });

    // A real button is focusable and activates on Enter/Space; the receipt does
    // not narrow that with a tab index or a pointer-only handler.
    expect(button.getAttribute("tabindex")).toBeNull();
    expect(button.tagName).toBe("BUTTON");
  });
});

describe("a receipt that is not a completion", () => {
  it("offers no button when the command was refused", async () => {
    mountCommand("/doctor", () => Promise.resolve({ kind: "refused", reason: "not now" }));

    await send();

    expect(screen.getByRole("status").textContent).toBe("not now");
    expect(screen.queryByRole("button", { name: "Open location" })).toBeNull();
  });

  it("offers no button when the outcome is unknown", async () => {
    mountCommand("/doctor", () => Promise.resolve({ kind: "unknown" }));

    await send();

    expect(screen.queryByRole("button", { name: "Open location" })).toBeNull();
  });

  it("offers no button while the command is still running", async () => {
    let settle: ((result: ReloadCommandResult) => void) | undefined;

    mountCommand(
      "/doctor",
      () =>
        new Promise<ReloadCommandResult>((resolve) => {
          settle = resolve;
        }),
    );

    await send();

    expect(screen.queryByRole("button", { name: "Open location" })).toBeNull();

    await act(async () => settle?.({ kind: "completed", output: "done" }));

    expect(screen.getByRole("status").textContent).toBe("done");
  });
});

describe("the path this receipt belongs to", () => {
  it("is offered by the shared catalogue, so the input entry can reach a host", () => {
    // `/maintenance feedback` was declared with a `not-wired` barrier while the
    // command had no host behind it. A receipt cannot appear for a path the tree
    // still refuses, so this pins the one data line that makes the entry reach
    // the pane's own command section.
    const reading = readConversationCommand("/maintenance feedback", () => undefined);

    expect(reading.kind).toBe("command");
    if (reading.kind === "command") expect(reading.path).toBe("maintenance feedback");
  });
});
