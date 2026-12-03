// @vitest-environment jsdom
/**
 * The attachment send path, from the desktop's real transport host, against the
 * shared attachment and draft fixtures.
 *
 * What this file grades
 *   The shared page's attach control, the renderer's real file transport
 *   (`ConversationTransportHost`), and the receipt's two facts: a send the main
 *   process stored clears the tray and the draft, and a send it refused keeps
 *   both. The editor regression drives the same fixture through its own
 *   transport; both compare the same visible name and the same retained state.
 *
 * Why the transport host rather than a hand-built transport
 *   The attachment list, the send payload and the trust pair are the shell's
 *   half of this path; mounting the renderer's own host is what makes the bridge
 *   call under test the one the application makes.
 */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  ConversationFeedProvider,
  LiveFeedProvider,
  LocaleProvider,
  type ConversationFeedValue,
  type LiveFeedValue,
  type PageProps,
} from "@haruyuki/ui";
import { ATTACHMENT_FIXTURE, CONVERSATION_FIXTURE, DRAFT_FIXTURE } from "@haruyuki/ui/testing";

import type { TransportBridge } from "../conversation-transport-host.js";
import { ConversationTransportHost } from "../conversation-transport-host.js";
import { desktopConversationPage } from "../conversation-page-host.js";

/** The pair the desktop shell resolved for this pane. */
const PAIR = {
  agentId: CONVERSATION_FIXTURE.agentId,
  conversationId: CONVERSATION_FIXTURE.conversationId,
};

/** The props the frame hands every page instance. */
const PAGE_PROPS: PageProps = {
  instanceId: "conversation-horizontal-files",
  params: {},
  active: true,
  visible: true,
  setTitle: () => undefined,
  setBadge: () => undefined,
  openPage: () => "next",
  close: () => undefined,
};

/** A ready feed holding the conversation both shells render. */
const FEED: ConversationFeedValue = {
  status: "ready",
  blocks: CONVERSATION_FIXTURE.blocks,
  hasMore: false,
  loadOlder: async () => undefined,
  reload: async () => undefined,
  error: null,
};

/** The live store every case starts from. */
const LIVE: LiveFeedValue = {
  blocks: [],
  streaming: false,
  late: 0,
  apply: () => undefined,
  reset: () => undefined,
};

/** The one send reply this case's main process answers with. */
interface Wire {
  readonly invoke: ReturnType<typeof vi.fn>;
  /** Set the reply the send channel answers with. */
  replyWith(value: unknown): void;
}

/** A bridge whose send channel answers one configured reply. */
function wire(): Wire {
  let sendReply: unknown = { ok: true };

  const invoke = vi.fn(async (channel: string) => {
    if (channel === "bridge:control.conversation.send") return sendReply;
    // The claim and the draft read answer nothing this case reads; a refusal is
    // an honest answer for a host that is not running an engine.
    return { ok: false };
  });

  return {
    invoke,
    replyWith(value: unknown): void {
      sendReply = value;
    },
  };
}

/** Mount the registered page under the renderer's real transport host. */
function mount(cable: Wire): ReturnType<typeof render> {
  return render(
    <LocaleProvider locale="en">
      <ConversationTransportHost
        bridge={{ invoke: cable.invoke } as unknown as TransportBridge}
        conversationId={PAIR.conversationId}
        agentId={PAIR.agentId}
        tabId="tab-horizontal"
      >
        <ConversationFeedProvider value={FEED}>
          <LiveFeedProvider value={LIVE}>
            <desktopConversationPage.component {...PAGE_PROPS} />
          </LiveFeedProvider>
        </ConversationFeedProvider>
      </ConversationTransportHost>
    </LocaleProvider>,
  );
}

/** The send calls the bridge recorded, in order. */
function sendCalls(cable: Wire): Record<string, unknown>[] {
  return cable.invoke.mock.calls
    .filter(([channel]) => channel === "bridge:control.conversation.send")
    .map(([, payload]) => payload as Record<string, unknown>);
}

/** Choose the shared file through the page's own native control. */
async function chooseFile(
  panel: ReturnType<typeof render>,
  user: ReturnType<typeof userEvent.setup>,
): Promise<void> {
  const input = panel.container.querySelector<HTMLInputElement>('input[type="file"]');

  if (input === null) throw new Error("the page drew no attach control");

  await user.upload(
    input,
    new File([ATTACHMENT_FIXTURE.text], ATTACHMENT_FIXTURE.name, {
      type: ATTACHMENT_FIXTURE.mimeType,
    }),
  );
  await screen.findByText(ATTACHMENT_FIXTURE.name);
}

/** Confirm the text attachment's previewed body, then type the draft. */
async function prepareDraft(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(screen.getByRole("checkbox"));
  await user.type(screen.getByTestId("composer-input"), DRAFT_FIXTURE);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("the desktop shell's attachment send", () => {
  it("sends the shared file with the trusted pair and clears the tray when stored", async () => {
    const user = userEvent.setup();
    const cable = wire();
    const panel = mount(cable);

    cable.replyWith({ ok: true, attachmentStored: true });

    await chooseFile(panel, user);
    await prepareDraft(user);
    await user.click(screen.getByTestId("composer-send"));

    await waitFor(() => {
      expect(sendCalls(cable)).toHaveLength(1);
    });

    // The payload names the file the reader chose, with the body the preview
    // showed, and the pair this pane was bound to -- never a pair the page
    // guessed.
    expect(sendCalls(cable)[0]).toMatchObject({
      text: DRAFT_FIXTURE,
      attachments: [
        {
          kind: "text",
          name: ATTACHMENT_FIXTURE.name,
          mimeType: ATTACHMENT_FIXTURE.mimeType,
          text: ATTACHMENT_FIXTURE.text,
        },
      ],
      target: PAIR,
    });

    await waitFor(() => {
      expect(screen.queryByText(ATTACHMENT_FIXTURE.name)).toBeNull();
    });
    await waitFor(() => {
      expect(screen.getByTestId<HTMLTextAreaElement>("composer-input").value).toBe("");
    });
  });

  it("keeps the attachment and the draft when the main process refused the send", async () => {
    const user = userEvent.setup();
    const cable = wire();
    const panel = mount(cable);
    const reason = "the engine refused the message";

    cable.replyWith({ ok: false, engineText: reason });

    await chooseFile(panel, user);
    await prepareDraft(user);
    await user.click(screen.getByTestId("composer-send"));

    await waitFor(() => {
      expect(sendCalls(cable)).toHaveLength(1);
    });

    // A refusal is not a send: the file and the text the reader chose are still
    // theirs, and the engine's own sentence is on screen.
    await waitFor(() => {
      expect(screen.getAllByText(reason).length).toBeGreaterThan(0);
    });
    expect(screen.getByText(ATTACHMENT_FIXTURE.name)).toBeTruthy();
    expect(screen.getByTestId<HTMLTextAreaElement>("composer-input").value).toBe(DRAFT_FIXTURE);
  });
});
