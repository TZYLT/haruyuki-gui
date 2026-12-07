// @vitest-environment jsdom
/**
 * Display preferences: system-reminder and render-math switches live in Settings
 * under the Display route and are not rendered in the conversation page footer.
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { createTranslator, LocaleProvider } from "../../i18n/index.js";
import { ConversationFeedProvider, type ConversationFeedValue } from "../conversation-feed.js";
import { RenderMathProvider, type RenderMathReading } from "../render-math.js";
import { SettingsPageProvider, settingsPage } from "../settings/index.js";
import type { PageProps } from "../types.js";

import { ReminderPreferenceProvider, type ReminderPreferenceReading } from "./system-reminder.js";
import { conversationPage, type ConversationPageProps } from "./conversation.js";

afterEach(cleanup);

const t = createTranslator("en");
const SHOW_REMINDERS = t("page.conversation.systemReminder.show");
const SHOW_MATH = t("page.conversation.renderMath.show");
const DEFAULT_NOTE = t("page.conversation.renderMath.defaultOn");
const DISPLAY_ROUTE = t("page.settings.desktop.display");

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

const Conversation = conversationPage.component as unknown as (
  props: ConversationPageProps,
) => React.ReactElement;
const Settings = settingsPage.component as unknown as (props: PageProps) => React.ReactElement;

const FEED: ConversationFeedValue = {
  status: "ready",
  blocks: [],
  hasMore: false,
  loadOlder: async () => undefined,
  reload: async () => undefined,
  error: null,
};

const EMPTY_SETTINGS_ACTIONS = {
  main: {
    readProviders: async () => ({ ok: true as const, value: [] }),
    readAgents: async () => ({ ok: true as const, value: [] }),
    readSession: async () => ({
      ok: true as const,
      value: {
        permissionLevel: "default" as const,
        rules: [],
        workingDirectory: null,
        toolset: null,
        locked: false,
      },
    }),
  },
};

function mathReading(overrides: Partial<RenderMathReading> = {}): RenderMathReading {
  return {
    render: true,
    known: true,
    failure: null,
    onChange: () => undefined,
    ...overrides,
  };
}

function reminderReading(
  overrides: Partial<ReminderPreferenceReading> = {},
): ReminderPreferenceReading {
  return {
    show: false,
    known: true,
    failure: null,
    onChange: () => undefined,
    ...overrides,
  };
}

function drawSettings(
  math: RenderMathReading | undefined,
  reminder: ReminderPreferenceReading | undefined,
) {
  return render(
    <LocaleProvider locale="en">
      <RenderMathProvider value={math}>
        <ReminderPreferenceProvider value={reminder}>
          <SettingsPageProvider
            value={{
              actions: EMPTY_SETTINGS_ACTIONS as never,
              scope: null,
              generation: 0,
            }}
          >
            <Settings {...PAGE_PROPS} />
          </SettingsPageProvider>
        </ReminderPreferenceProvider>
      </RenderMathProvider>
    </LocaleProvider>,
  );
}

describe("conversation page does not render display preference switches", () => {
  it("keeps both switches out of the conversation footer", () => {
    render(
      <LocaleProvider locale="en">
        <RenderMathProvider value={mathReading()}>
          <ReminderPreferenceProvider value={reminderReading()}>
            <ConversationFeedProvider value={FEED}>
              <Conversation {...PAGE_PROPS} />
            </ConversationFeedProvider>
          </ReminderPreferenceProvider>
        </RenderMathProvider>
      </LocaleProvider>,
    );

    expect(screen.queryByRole("switch", { name: SHOW_REMINDERS })).toBeNull();
    expect(screen.queryByRole("switch", { name: SHOW_MATH })).toBeNull();
  });
});

describe("settings page display section", () => {
  it("draws both switches under the Display route and forwards controlled updates", () => {
    const askedMath: boolean[] = [];
    const askedReminder: boolean[] = [];

    drawSettings(
      mathReading({ onChange: (next) => askedMath.push(next) }),
      reminderReading({ onChange: (next) => askedReminder.push(next) }),
    );

    fireEvent.click(screen.getByRole("button", { name: DISPLAY_ROUTE }));

    const reminderSwitch = screen.getByRole("switch", { name: SHOW_REMINDERS });
    const mathSwitch = screen.getByRole("switch", { name: SHOW_MATH });

    fireEvent.click(reminderSwitch);
    fireEvent.click(mathSwitch);

    expect(askedReminder).toEqual([true]);
    expect(askedMath).toEqual([false]);
    expect(reminderSwitch.getAttribute("aria-checked")).toBe("false");
    expect(mathSwitch.getAttribute("aria-checked")).toBe("true");
  });

  it("shows default notes and failure alerts in the Display route", () => {
    drawSettings(
      mathReading({ known: false, failure: "Your formula setting could not be saved." }),
      reminderReading({ known: false }),
    );

    fireEvent.click(screen.getByRole("button", { name: DISPLAY_ROUTE }));

    expect(screen.getByTestId("conversation-render-math-default").textContent).toBe(DEFAULT_NOTE);
    expect(screen.getByTestId("conversation-system-reminder-default")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("Your formula setting could not be saved.");
  });

  it("omits the Display route when neither preference is offered by the host", () => {
    drawSettings(undefined, undefined);

    expect(screen.queryByRole("button", { name: DISPLAY_ROUTE })).toBeNull();
  });
});
