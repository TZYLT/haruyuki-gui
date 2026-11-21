// @vitest-environment jsdom
/**
 * The desktop shell's half of the conversation-history seam.
 *
 * Three claims are checked here, and each belongs to a different layer:
 * the recorded wire page becomes blocks in reading order, a page that says
 * `has_more: false` offers no history control, and an engine refusal becomes the
 * page's error state with the engine's own words. The bridge is a fake -- what
 * is under test is the mapping and the state transitions, not Electron.
 */

import { readFileSync } from "node:fs";
import path from "node:path";

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { conversationPage, LocaleProvider } from "@haruyuki/ui";

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import {
  ConversationFeedHost,
  mapMessageListPage,
  readConversationIdentity,
  type ConversationFeedBridge,
  type ConversationIdentity,
} from "../conversation-feed-host.js";

/** The identity these cases ask about. */
const IDENTITY: ConversationIdentity = { agentId: "agent-1", conversationId: "conversation-1" };

/** The page props; none of these cases drive a host verb. */
const PAGE_PROPS = {
  instanceId: "instance-1",
  params: {},
  active: true,
  visible: true,
  setTitle: () => undefined,
  setBadge: () => undefined,
  openPage: () => "next",
  close: () => undefined,
};

/** The recorded `message.list` answer, read as data so the parser sees the wire. */
const FIXTURE = JSON.parse(
  // The jsdom environment rewrites `import.meta.url` to an http URL, so the
  // fixture is resolved from the workspace root the test command runs in.
  readFileSync(
    path.resolve(process.cwd(), "fixtures/content/message-list/message-list-fixture-home.json"),
    "utf8",
  ),
) as { readonly response: unknown };

/** One history entry with a single text part. */
function message(id: string, text: string): Record<string, unknown> {
  return {
    id,
    message_type: "user_message",
    role: "user",
    content: [{ type: "text", text }],
  };
}

/** A fake preload that answers every invoke from a list, in order. */
function bridgeAnswering(...replies: readonly unknown[]): ConversationFeedBridge & {
  invoke: ReturnType<typeof vi.fn>;
} {
  let index = 0;

  return {
    invoke: vi.fn(() => {
      const reply = replies[Math.min(index, replies.length - 1)];
      index += 1;
      return Promise.resolve(reply);
    }),
  };
}

/** Mount the page under the host, which is the composition a user sees. */
function renderFeed(
  bridge: ConversationFeedBridge | null,
  identity: ConversationIdentity | null = IDENTITY,
) {
  const Component = conversationPage.component;

  return render(
    <LocaleProvider locale="en">
      <ConversationFeedHost bridge={bridge} identity={identity}>
        <Component {...PAGE_PROPS} />
      </ConversationFeedHost>
    </LocaleProvider>,
  );
}

describe("mapMessageListPage", () => {
  it("parses the recorded fixture into blocks in reading order", () => {
    const page = mapMessageListPage(FIXTURE.response);

    expect(page.hasMore).toBe(false);
    expect(page.nextBefore).toBe("ui-msg-1");
    expect(page.blocks.length).toBeGreaterThan(0);
    // The fixture is newest first; the first block must be the oldest turn.
    expect(page.blocks[0]).toMatchObject({
      type: "text",
      role: "user",
      text: "Explain how this fixture home stores one conversation, then show the transcript header.",
    });
    // The newest turn is the task notification, so it has to be last.
    expect(page.blocks[page.blocks.length - 1]?.type).toBe("notice");
  });

  it("rejects an answer that carries no page fields", () => {
    expect(() => mapMessageListPage({ messages: [] })).toThrow(TypeError);
  });
});

describe("readConversationIdentity", () => {
  it("accepts a complete pair and refuses half of one", () => {
    expect(readConversationIdentity("?agentId=a&conversationId=c")).toEqual({
      agentId: "a",
      conversationId: "c",
    });
    expect(readConversationIdentity("?agentId=a")).toBeNull();
    expect(readConversationIdentity("")).toBeNull();
  });
});

describe("the desktop conversation feed host", () => {
  it("asks for the fixed pair through the command channel", async () => {
    const bridge = bridgeAnswering({
      ok: true,
      completion: "answered",
      data: FIXTURE.response,
    });

    renderFeed(bridge);

    await screen.findByTestId("message-block-list");

    const payload = bridge.invoke.mock.calls[0]?.[1] as Record<string, unknown> | undefined;

    expect(bridge.invoke.mock.calls[0]?.[0]).toBe(BRIDGE_CHANNEL_NAMES.commandInvoke);
    expect(payload).toMatchObject({
      capability: "message.list",
      body: {
        conversation_id: "conversation-1",
        query: { agent_id: "agent-1", limit: 50, order: "desc" },
      },
    });
    // `message.list` is unscoped on the wire; the agent is named in the query.
    expect(Object.hasOwn(payload ?? {}, "runtime")).toBe(false);
  });

  it("offers no history control when the page says has_more is false", async () => {
    const bridge = bridgeAnswering({
      ok: true,
      completion: "answered",
      data: FIXTURE.response,
    });

    renderFeed(bridge);

    await screen.findByTestId("message-block-list");

    expect(screen.queryByRole("button", { name: "Load older messages" })).toBeNull();
  });

  it("loads the older page with the returned cursor and puts it first", async () => {
    const bridge = bridgeAnswering(
      {
        ok: true,
        completion: "answered",
        data: { messages: [message("m2", "Newer")], next_before: "m2", has_more: true },
      },
      {
        ok: true,
        completion: "answered",
        data: { messages: [message("m1", "Older")], next_before: null, has_more: false },
      },
    );

    renderFeed(bridge);

    await waitFor(() =>
      expect(screen.getAllByTestId("message-block-text").map((node) => node.textContent)).toEqual([
        "Newer",
      ]),
    );

    fireEvent.click(screen.getByRole("button", { name: "Load older messages" }));

    await waitFor(() =>
      expect(screen.getAllByTestId("message-block-text").map((node) => node.textContent)).toEqual([
        "Older",
        "Newer",
      ]),
    );

    const second = bridge.invoke.mock.calls[1]?.[1] as Record<string, unknown> | undefined;

    expect(second).toMatchObject({
      body: { query: { before: "m2" } },
    });
    expect(screen.queryByRole("button", { name: "Load older messages" })).toBeNull();
  });

  it("keeps the loaded page on screen while an older page is in flight", async () => {
    let release: ((reply: unknown) => void) | undefined;
    const invoke = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        completion: "answered",
        data: { messages: [message("m2", "Newer")], next_before: "m2", has_more: true },
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      );

    renderFeed({ invoke });

    await screen.findByText("Newer");

    const button = screen.getByRole("button", { name: "Load older messages" });

    fireEvent.click(button);

    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(true));

    // The host must not swap the conversation for skeletons: the control the
    // user pressed would disappear with the content it was loading next to.
    expect(screen.getByText("Newer")).toBeDefined();
    expect(screen.getByTestId("message-block-list")).toBeDefined();

    await act(async () => {
      release?.({
        ok: true,
        completion: "answered",
        data: { messages: [message("m1", "Older")], next_before: null, has_more: false },
      });
    });

    expect(await screen.findByText("Older")).toBeDefined();
  });

  it("shows the engine's own text when the engine refuses", async () => {
    const bridge = bridgeAnswering({
      ok: false,
      code: "REJECTED",
      detail: "the command was rejected",
      engineText: "Agent agent-1 not found",
    });

    renderFeed(bridge);

    expect(await screen.findByText("Agent agent-1 not found")).toBeDefined();
    expect(screen.getByRole("alert")).toBeDefined();
    // The shell's own log detail must not replace what the engine said.
    expect(screen.queryByText("the command was rejected")).toBeNull();
  });

  it("reports unavailable without asking when the shell has no identity", async () => {
    const bridge = bridgeAnswering({
      ok: true,
      completion: "answered",
      data: FIXTURE.response,
    });

    renderFeed(bridge, null);

    expect(await screen.findByText("Conversation history is not available")).toBeDefined();
    expect(bridge.invoke).not.toHaveBeenCalled();
  });
});
