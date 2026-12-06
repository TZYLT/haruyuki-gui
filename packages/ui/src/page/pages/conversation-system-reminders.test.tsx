// @vitest-environment jsdom
/**
 * The reminder block the conversation page draws from its host's reading.
 *
 * Every case mounts the real page and reads the real footer. The block itself
 * (its disclosure, its text-only rendering, its per-block open state) is covered
 * beside its own component; what this file protects is the registration: the page
 * draws the block only from the prop it was handed, draws it collapsed, and draws
 * nothing when the host passed nothing.
 *
 * - **an absent prop draws nothing** is the preference gate. The page never asks
 *   the host anything, so a host that read the preference as off passes no prop
 *   and the footer has no reminder in it;
 * - **an empty array draws nothing** is the same rule for a page that was read and
 *   carried no reminder;
 * - **the block starts collapsed and opens on its control** is the rule the
 *   block's own test pins, read here through the page's footer to prove the
 *   registration did not wrap it in something that forces it open.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { LocaleProvider, createTranslator } from "../../i18n/index.js";
import { ConversationFeedProvider, type ConversationFeedValue } from "../conversation-feed.js";
import type { PageProps } from "../types.js";

import { ReminderPreferenceProvider } from "./system-reminder.js";

import { conversationPage, type ConversationPageProps } from "./conversation.js";

const t = createTranslator("en");
const REVEAL = t("page.conversation.systemReminder.reveal");
const SHOW = t("page.conversation.systemReminder.show");
const HIDE = t("page.conversation.systemReminder.hide");

/** The props every page needs; none of these cases drive a host verb. */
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

/** The page as the host mounts it, with the reminder reading this file varies. */
const Page = conversationPage.component as unknown as (
  props: ConversationPageProps,
) => React.ReactElement;

/** A feed with nothing in it, as a conversation that just started. */
const FEED: ConversationFeedValue = {
  status: "ready",
  blocks: [],
  hasMore: false,
  loadOlder: async () => undefined,
  reload: async () => undefined,
  error: null,
};

/** One reminder whose characters must stay literal. */
const REMINDER = { text: "Environment: **not bold**" };

/**
 * Mount the page with the reminders a host would have read.
 *
 * @param reminders the reminders, or `undefined` when the host read the
 *   preference as off
 * @returns the render result
 */
function draw(reminders: readonly { readonly text: string }[] | undefined) {
  return render(
    <LocaleProvider locale="en">
      <ConversationFeedProvider value={FEED}>
        <Page {...PAGE_PROPS} {...(reminders === undefined ? {} : { reminders })} />
      </ConversationFeedProvider>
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

describe("a conversation whose newest turn carried reminders", () => {
  it("draws the block collapsed, in the footer", () => {
    draw([REMINDER]);

    const list = screen.getByTestId("conversation-system-reminders");

    expect(list).toBeDefined();
    // Collapsed: the reminder's text is not in the document until it is opened.
    expect(screen.queryByTestId("conversation-system-reminder-text")).toBeNull();
  });

  it("opens the reminder on its disclosure control", () => {
    draw([REMINDER]);

    fireEvent.click(screen.getByRole("button", { name: REVEAL }));

    expect(screen.getByTestId("conversation-system-reminder-text").textContent).toBe(REMINDER.text);

    fireEvent.click(screen.getByRole("button", { name: HIDE }));

    expect(screen.queryByTestId("conversation-system-reminder-text")).toBeNull();
  });
});

/** One switch reading, as a host that read a stored value would hand it over. */
function preferenceFrom(
  overrides: Partial<{
    show: boolean;
    known: boolean;
    failure: string | null;
    onChange: (show: boolean) => void;
  }> = {},
) {
  return {
    show: false,
    known: true,
    failure: null,
    onChange: () => undefined,
    ...overrides,
  };
}

/** Mount the page with the reminder switch a host offers. */
function drawWith(
  preference: ReturnType<typeof preferenceFrom>,
  reminders?: readonly { readonly text: string }[],
) {
  return render(
    <LocaleProvider locale="en">
      <ReminderPreferenceProvider value={preference}>
        <ConversationFeedProvider value={FEED}>
          <Page {...PAGE_PROPS} {...(reminders === undefined ? {} : { reminders })} />
        </ConversationFeedProvider>
      </ReminderPreferenceProvider>
    </LocaleProvider>,
  );
}

describe("a conversation whose host offers the reminder switch", () => {
  it("draws the switch even though the preference is off and no block was read", () => {
    // The default is off, so a host on the default hands over no reminders at all.
    // The switch is the only way back, which is why it cannot be gated on a block.
    drawWith(preferenceFrom());

    expect(screen.getByTestId("conversation-system-reminder-switch")).toBeTruthy();
    expect(screen.queryByTestId("conversation-system-reminders")).toBeNull();
  });

  it("draws the switch beside the blocks once the preference is on", () => {
    drawWith(preferenceFrom({ show: true }), [REMINDER]);

    expect(screen.getByTestId("conversation-system-reminder-switch")).toBeTruthy();
    expect(screen.getByTestId("conversation-system-reminders")).toBeTruthy();
  });

  it("asks the host for the change without painting it", () => {
    const asked: boolean[] = [];

    drawWith(preferenceFrom({ onChange: (show) => asked.push(show) }));

    const control = screen.getByRole("switch", { name: SHOW });

    fireEvent.click(control);

    expect(asked).toEqual([true]);
    // Controlled: the drawn value is the prop, not the click.
    expect(control.getAttribute("aria-checked")).toBe("false");
  });

  it("says the value is the default until the host has read one", () => {
    drawWith(preferenceFrom({ known: false }));

    expect(screen.getByTestId("conversation-system-reminder-default")).toBeTruthy();
  });

  it("draws the host's failure sentence beside the switch", () => {
    drawWith(preferenceFrom({ failure: "The reminder setting could not be saved." }));

    expect(screen.getByRole("alert").textContent).toBe("The reminder setting could not be saved.");
  });
});

describe("a conversation whose host offers no switch", () => {
  it("draws no control at all rather than an inert one", () => {
    draw(undefined);

    expect(screen.queryByTestId("conversation-system-reminder-switch")).toBeNull();
    expect(screen.queryByTestId("conversation-system-reminder-preference")).toBeNull();
  });
});
