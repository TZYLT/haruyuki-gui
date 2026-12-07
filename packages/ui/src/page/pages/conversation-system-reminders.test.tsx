// @vitest-environment jsdom
/**
 * Engine-injected system reminders inside the conversation reading stream.
 *
 * Reminders are rendered collapsed inline beside the turn they belong to, never
 * in the composer footer, and are hidden when the reminder preference is off.
 */

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { Block } from "@haruyuki/protocol";

import { LocaleProvider, createTranslator } from "../../i18n/index.js";
import { ConversationFeedProvider, type ConversationFeedValue } from "../conversation-feed.js";
import type { PageProps } from "../types.js";

import {
  ReminderPreferenceProvider,
  type ConversationReminder,
  type ReminderPreferenceReading,
} from "./system-reminder.js";
import { conversationPage, type ConversationPageProps } from "./conversation.js";

afterEach(cleanup);

const t = createTranslator("en");
const REVEAL = t("page.conversation.systemReminder.reveal");
const HIDE = t("page.conversation.systemReminder.hide");

const PAGE_PROPS: PageProps = {
  instanceId: "instance-1",
  params: {},
  active: true,
  visible: true,
  setTitle: () => undefined,
  setBadge: () => undefined,
  openPage: () => "next",
  close: () => undefined,
};

const Page = conversationPage.component as unknown as (
  props: ConversationPageProps,
) => React.ReactElement;

const USER_BLOCK: Block = {
  id: "m-1:text:0",
  messageId: "m-1",
  runId: null,
  role: "user",
  type: "text",
  flavor: "markdown",
  text: "Hello",
  streaming: false,
  raw: { id: "m-1", message_type: "user_message", content: "Hello" },
};

const FEED: ConversationFeedValue = {
  status: "ready",
  blocks: [USER_BLOCK],
  hasMore: false,
  loadOlder: async () => undefined,
  reload: async () => undefined,
  error: null,
};

const REMINDER: ConversationReminder = {
  messageId: "m-1",
  text: "Environment: **not bold**",
};

function draw(
  reminders: readonly ConversationReminder[] | undefined,
  preference?: ReminderPreferenceReading,
) {
  const inner = (
    <ConversationFeedProvider value={FEED}>
      <Page {...PAGE_PROPS} {...(reminders === undefined ? {} : { reminders })} />
    </ConversationFeedProvider>
  );

  return render(
    <LocaleProvider locale="en">
      {preference === undefined ? (
        inner
      ) : (
        <ReminderPreferenceProvider value={preference}>{inner}</ReminderPreferenceProvider>
      )}
    </LocaleProvider>,
  );
}

describe("a conversation whose host passed no reading", () => {
  it("draws no reminder block at all", () => {
    draw(undefined);

    expect(screen.queryByTestId("conversation-system-reminders")).toBeNull();
    expect(screen.queryByTestId("conversation-system-reminder")).toBeNull();
  });

  it("draws no block for an empty reading", () => {
    draw([]);

    expect(screen.queryByTestId("conversation-system-reminders")).toBeNull();
  });
});

describe("inline turn reminders in the conversation stream", () => {
  it("draws reminders collapsed inside the matching turn, never in the footer", () => {
    draw([REMINDER]);

    const turn = document.querySelector<HTMLElement>('[data-block-id="m-1"]');
    const footer = document.querySelector<HTMLElement>(".hz-surface__footer");

    expect(turn).not.toBeNull();
    expect(within(turn!).getByTestId("conversation-system-reminders")).toBeDefined();
    expect(footer?.querySelector('[data-testid="conversation-system-reminders"]')).toBeNull();
    expect(screen.queryByTestId("conversation-system-reminder-text")).toBeNull();
  });

  it("opens and closes an inline reminder on its disclosure control", () => {
    draw([REMINDER]);

    fireEvent.click(screen.getByRole("button", { name: REVEAL }));
    expect(screen.getByTestId("conversation-system-reminder-text").textContent).toBe(REMINDER.text);

    fireEvent.click(screen.getByRole("button", { name: HIDE }));
    expect(screen.queryByTestId("conversation-system-reminder-text")).toBeNull();
  });

  it("hides reminders when the preference is off and never renders the switch in the conversation page", () => {
    draw([REMINDER], {
      show: false,
      known: true,
      failure: null,
      onChange: () => undefined,
    });

    expect(screen.queryByTestId("conversation-system-reminders")).toBeNull();
    expect(screen.queryByTestId("conversation-system-reminder-switch")).toBeNull();
  });

  it("shows inline reminders when the preference is on without rendering the switch", () => {
    draw([REMINDER], {
      show: true,
      known: true,
      failure: null,
      onChange: () => undefined,
    });

    expect(screen.getByTestId("conversation-system-reminders")).toBeTruthy();
    expect(screen.queryByTestId("conversation-system-reminder-switch")).toBeNull();
  });
});
