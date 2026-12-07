// @vitest-environment jsdom
/**
 * The footer's display preferences: the reminder rows and the formula switch.
 *
 * Every case mounts the real page and reads the real footer, so what is protected
 * is the registration rather than either component: the page draws the panel, the
 * panel draws both rows, and each row honours its own provider.
 *
 * - **the panel draws both rows** is the composition rule. A page that mounted
 *   only the reminder surface would pass the reminder cases and fail these.
 * - **the formula switch appears without any reminder** is the property that makes
 *   the two preferences independent: the reminder default is off, so a footer that
 *   gated the formula row on a drawn reminder would never reach it on a fresh
 *   profile.
 * - **no provider draws no switch** is the "no host store" case. The page must not
 *   invent an inert control for a window that cannot read, write or confirm it.
 * - **a default reading says so** is the sentence a reader needs before the stored
 *   choice arrives; it must disappear once it has.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { createTranslator, LocaleProvider } from "../../i18n/index.js";
import { ConversationFeedProvider, type ConversationFeedValue } from "../conversation-feed.js";
import { RenderMathProvider, type RenderMathReading } from "../render-math.js";
import type { PageProps } from "../types.js";

import { ReminderPreferenceProvider } from "./system-reminder.js";

import { conversationPage, type ConversationPageProps } from "./conversation.js";

const t = createTranslator("en");
const SHOW_REMINDERS = t("page.conversation.systemReminder.show");
const SHOW_MATH = t("page.conversation.renderMath.show");
const DEFAULT_NOTE = t("page.conversation.renderMath.defaultOn");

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

/** The page as the host mounts it, with the readings this file varies. */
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

/** One reading of the formula switch, as a host that read one would hand it over. */
function mathReading(overrides: Partial<RenderMathReading> = {}): RenderMathReading {
  return {
    render: true,
    known: true,
    failure: null,
    onChange: () => undefined,
    ...overrides,
  };
}

/**
 * Mount the page with the two readings a host may offer.
 *
 * @param math the formula reading, or `undefined` when the host offers none
 * @returns the render result
 */
function draw(math: RenderMathReading | undefined) {
  return render(
    <LocaleProvider locale="en">
      <RenderMathProvider value={math}>
        <ReminderPreferenceProvider
          value={{ show: false, known: true, failure: null, onChange: () => undefined }}
        >
          <ConversationFeedProvider value={FEED}>
            <Page {...PAGE_PROPS} />
          </ConversationFeedProvider>
        </ReminderPreferenceProvider>
      </RenderMathProvider>
    </LocaleProvider>,
  );
}

describe("a footer whose host offers both readings", () => {
  it("draws the reminder switch and the formula switch side by side", () => {
    draw(mathReading());

    expect(screen.getByRole("switch", { name: SHOW_REMINDERS })).toBeTruthy();
    expect(screen.getByRole("switch", { name: SHOW_MATH })).toBeTruthy();
  });

  it("draws the formula switch even though no reminder was read", () => {
    // The reminder default is off, so a host on the default hands over no block at
    // all. The formula switch is a separate preference and must still be there.
    draw(mathReading());

    expect(screen.queryByTestId("conversation-system-reminders")).toBeNull();
    expect(screen.getByTestId("conversation-render-math-switch")).toBeTruthy();
  });

  it("asks the host for the formula change without painting it", () => {
    const asked: boolean[] = [];

    draw(mathReading({ onChange: (next) => asked.push(next) }));

    const control = screen.getByRole("switch", { name: SHOW_MATH });

    fireEvent.click(control);

    expect(asked).toEqual([false]);
    // Controlled: the drawn value is the reading, not the click.
    expect(control.getAttribute("aria-checked")).toBe("true");
  });

  it("says the value is the default until the host has read one", () => {
    draw(mathReading({ known: false }));

    expect(screen.getByTestId("conversation-render-math-default").textContent).toBe(DEFAULT_NOTE);
  });

  it("drops the default note once a stored value arrived", () => {
    draw(mathReading({ render: false }));

    expect(screen.queryByTestId("conversation-render-math-default")).toBeNull();
    expect(screen.getByTestId("conversation-render-math-explanation")).toBeTruthy();
  });

  it("draws the host's failure sentence beside the formula switch", () => {
    draw(mathReading({ failure: "Your formula setting could not be saved." }));

    expect(screen.getByRole("alert").textContent).toBe("Your formula setting could not be saved.");
  });
});

describe("a footer whose host offers no formula reading", () => {
  it("draws no formula switch at all", () => {
    draw(undefined);

    expect(screen.queryByTestId("conversation-render-math-preference")).toBeNull();
    expect(screen.queryByRole("switch", { name: SHOW_MATH })).toBeNull();
  });

  it("still draws the reminder switch", () => {
    draw(undefined);

    expect(screen.getByRole("switch", { name: SHOW_REMINDERS })).toBeTruthy();
  });
});
