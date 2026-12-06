// @vitest-environment jsdom
/**
 * The reminder blocks and their one preference control, as a reader sees them.
 *
 * Every case mounts the real components and reads the real DOM. What each group
 * protects, and therefore what turns red when it is removed:
 *
 * - the preference gate -- a block drawn while the preference is off makes the
 *   first group fail, and a page that merely hid it would still be found by
 *   `getByTestId`;
 * - the collapsed default -- deleting the disclosure state makes the body
 *   visible before any click, which the second group asserts against;
 * - the text-only rendering -- swapping the text child for the message renderer
 *   makes the markup case find a real element instead of literal characters;
 * - one open state per block -- sharing it makes the last case open the second
 *   reminder when the first is opened;
 * - the controlled preference -- painting the requested value instead of the
 *   value passed in makes the switch case disagree with its prop.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider, createTranslator } from "../../i18n/index.js";

import {
  SystemReminderBlock,
  SystemReminderPreference,
  SystemReminders,
  type ConversationReminder,
} from "./system-reminder.js";

const t = createTranslator("en");

/** The sentences the components resolve, read through the same catalogue. */
const LABEL = t("page.conversation.systemReminder.label");
const EXPLANATION = t("page.conversation.systemReminder.explanation");
const REVEAL = t("page.conversation.systemReminder.reveal");
const HIDE = t("page.conversation.systemReminder.hide");
const SHOW = t("page.conversation.systemReminder.show");

/**
 * Mount one subtree with the English catalogue above it.
 *
 * @param node the subtree
 * @returns the render result
 */
function mount(node: React.ReactElement): ReturnType<typeof render> {
  return render(<LocaleProvider locale="en">{node}</LocaleProvider>);
}

/** One reminder whose text carries characters that must stay literal. */
const REMINDER: ConversationReminder = {
  text: "Environment: **not bold**\n<b>not an element</b>\n`not code`",
};

describe("the preference gate", () => {
  it("draws nothing while the reader has the preference off", () => {
    mount(<SystemReminders reminders={[REMINDER]} show={false} />);

    expect(screen.queryByTestId("conversation-system-reminders")).toBeNull();
    expect(screen.queryByTestId("conversation-system-reminder")).toBeNull();
    expect(screen.queryByText(LABEL)).toBeNull();
  });

  it("draws the blocks once the reader has it on", () => {
    mount(<SystemReminders reminders={[REMINDER]} show />);

    expect(screen.getByTestId("conversation-system-reminders")).toBeTruthy();
    expect(screen.getByTestId("conversation-system-reminder-label").textContent).toBe(LABEL);
  });

  it("draws nothing for a message that carries no reminder", () => {
    mount(<SystemReminders reminders={[]} show />);

    expect(screen.queryByTestId("conversation-system-reminders")).toBeNull();
  });
});

describe("the block", () => {
  it("starts collapsed, with the engine explanation already visible", () => {
    mount(<SystemReminderBlock reminder={REMINDER} />);

    expect(screen.getByTestId("conversation-system-reminder-explanation").textContent).toBe(
      EXPLANATION,
    );
    expect(screen.queryByTestId("conversation-system-reminder-text")).toBeNull();

    const disclosure = screen.getByRole("button", { name: REVEAL });

    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  });

  it("opens and closes the reminder text on its disclosure control", () => {
    mount(<SystemReminderBlock reminder={REMINDER} />);

    fireEvent.click(screen.getByRole("button", { name: REVEAL }));

    const body = screen.getByTestId("conversation-system-reminder-text");

    expect(body.textContent).toBe(REMINDER.text);
    expect(screen.getByRole("button", { name: HIDE }).getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: HIDE }));

    expect(screen.queryByTestId("conversation-system-reminder-text")).toBeNull();
  });

  it("renders the reminder as text, never as markup", () => {
    const { container } = mount(<SystemReminderBlock reminder={REMINDER} />);

    fireEvent.click(screen.getByRole("button", { name: REVEAL }));

    // Literal characters survive, and none of them became an element.
    expect(screen.getByTestId("conversation-system-reminder-text").textContent).toBe(REMINDER.text);
    expect(container.querySelector("b")).toBeNull();
    expect(container.querySelector("strong")).toBeNull();
    expect(container.querySelector("code")).toBeNull();
  });

  it("keeps one open state per block", () => {
    mount(
      <SystemReminders
        reminders={[{ text: "first reminder" }, { text: "second reminder" }]}
        show
      />,
    );

    const disclosures = screen.getAllByRole("button", { name: REVEAL });

    expect(disclosures).toHaveLength(2);

    fireEvent.click(disclosures[0] as HTMLElement);

    expect(screen.getAllByTestId("conversation-system-reminder-text")).toHaveLength(1);
    expect(screen.getByTestId("conversation-system-reminder-text").textContent).toBe(
      "first reminder",
    );
    expect(screen.getByRole("button", { name: REVEAL })).toBeTruthy();
  });
});

describe("the preference control", () => {
  it("draws the state it was handed and asks the host for a change", () => {
    const onChange = vi.fn();

    mount(<SystemReminderPreference show={false} onChange={onChange} failure={null} />);

    const control = screen.getByRole("switch", { name: SHOW });

    expect(control.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText(EXPLANATION)).toBeTruthy();

    fireEvent.click(control);

    expect(onChange).toHaveBeenCalledWith(true);
    // Controlled: the requested state is not painted until the host reads a
    // value back, so the switch still shows the prop it was given.
    expect(control.getAttribute("aria-checked")).toBe("false");
  });

  it("draws the host's failure sentence and nothing when there is none", () => {
    const { unmount } = mount(
      <SystemReminderPreference
        show
        onChange={() => undefined}
        failure="The reminder setting could not be saved."
      />,
    );

    expect(screen.getByRole("alert").textContent).toBe("The reminder setting could not be saved.");

    unmount();
    mount(<SystemReminderPreference show onChange={() => undefined} failure={null} />);

    expect(screen.queryByRole("alert")).toBeNull();
  });
});
