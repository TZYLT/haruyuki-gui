// @vitest-environment jsdom
/**
 * The workspace rail's conversation-creation outcome.
 *
 * The receipt from the main process carries a closed refusal code and its own
 * English log sentence. A translated window must draw the catalogue's own copy
 * for the code, never that sentence -- otherwise a Chinese window shows an
 * English internal detail. These cases pin the mapping and the rendered result,
 * including the in-flight state, and prove the log sentence does not reach the
 * page.
 */

import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider, createTranslator, en, zhCN } from "@haruyuki/ui";

import { BRIDGE_CHANNEL_NAMES, SETTINGS_CHANNELS } from "../../shared/bridge.js";
import { type ConversationOpenTarget } from "../workspace-conversation-list-state.js";
import { createFailureMessage, useWorkspaceNavigation } from "../workspace-navigation.js";

/** What the main process logs for a refusal; it must never be drawn. */
const INTERNAL_DETAIL = "the creation attempt failed unexpectedly";

/** The bridge the window would install, recorded instead of spoken to. */
const wire = vi.hoisted(() => {
  /** One routing function per test, so a case can swap the answers it needs. */
  type Answer = (channel: string, payload: unknown) => Promise<unknown>;

  const calls: { readonly channel: string; readonly payload: unknown }[] = [];
  const refusal = (): Promise<unknown> =>
    Promise.resolve({ ok: false, reason: "the test wired no answer for this channel" });
  let answer: Answer = refusal;

  return {
    calls,
    setAnswer(next: Answer): void {
      answer = next;
    },
    reset(): void {
      calls.length = 0;
      answer = refusal;
    },
    bridge: {
      invoke(channel: string, payload?: unknown): Promise<unknown> {
        calls.push({ channel, payload });
        return answer(channel, payload);
      },
      on(): () => void {
        return () => undefined;
      },
      channelAllowlist: [] as string[],
    },
  };
});

vi.mock("../boot.js", () => ({ shellBridge: wire.bridge }));

/** The one agent the directory reports. */
const ALPHA = { id: "agent-alpha", name: "Alpha" };

/**
 * Point the fake bridge at one directory answer and one create answer.
 *
 * @param create the answer the create channel gives
 */
function wireUp(create: () => Promise<unknown>): void {
  wire.setAnswer((channel) => {
    if (channel === SETTINGS_CHANNELS.invoke) {
      return Promise.resolve({ ok: true, value: [ALPHA] });
    }

    if (channel === BRIDGE_CHANNEL_NAMES.conversationList) {
      return Promise.resolve({ ok: true, rows: [], next: null });
    }

    if (channel === BRIDGE_CHANNEL_NAMES.conversationCreate) return create();
    if (channel === BRIDGE_CHANNEL_NAMES.frameSubmit) return Promise.resolve(undefined);

    return Promise.resolve({ ok: false, reason: "the test wired no answer for this channel" });
  });
}

/** The rail as the window mounts it. */
function Rail(): ReactElement {
  const navigation = useWorkspaceNavigation("agent-alpha");
  const opened: ConversationOpenTarget[] = [];

  return navigation.render({
    openConversation: (target) => {
      opened.push(target);
    },
    isConversationOpen: () => false,
    openPage: () => undefined,
  });
}

/** Let every microtask a settled read queued reach React. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/**
 * Mount the rail and wait for the first reads to land.
 *
 * @returns the mounted view
 */
async function mount(): Promise<ReturnType<typeof render>> {
  let view: ReturnType<typeof render> | undefined;
  await act(async () => {
    view = render(
      <LocaleProvider locale="zh-CN">
        <Rail />
      </LocaleProvider>,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  return view as ReturnType<typeof render>;
}

describe("createFailureMessage", () => {
  const zh = createTranslator("zh-CN");
  const english = createTranslator("en");

  it("maps every closed refusal code to the existing catalogue copy in both locales", () => {
    expect(createFailureMessage(zh, "failed")).toBe(zhCN["page.workspace.createFailed"]);
    expect(createFailureMessage(zh, "uncertain")).toBe(
      zhCN["page.settings.failure.effectUnconfirmed"],
    );
    expect(createFailureMessage(zh, "locked")).toBe(zhCN["page.settings.failure.save"]);

    expect(createFailureMessage(english, "failed")).toBe(en["page.workspace.createFailed"]);
    expect(createFailureMessage(english, "uncertain")).toBe(
      en["page.settings.failure.effectUnconfirmed"],
    );
    expect(createFailureMessage(english, "locked")).toBe(en["page.settings.failure.save"]);
  });

  it("falls back to the generic failure entry for a code it does not know", () => {
    expect(createFailureMessage(zh, "something-new")).toBe(zhCN["page.workspace.createFailed"]);
    expect(createFailureMessage(zh, undefined)).toBe(zhCN["page.workspace.createFailed"]);
  });
});

describe("workspace navigation create outcome", () => {
  it("draws the catalogue copy for an uncertain create and not its English log sentence", async () => {
    wire.reset();
    wireUp(() => Promise.resolve({ ok: false, code: "uncertain", detail: INTERNAL_DETAIL }));
    await mount();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: zhCN["page.workspace.newConversation"] }));
    await settle();

    expect(screen.getByText(zhCN["page.settings.failure.effectUnconfirmed"])).toBeTruthy();
    expect(screen.queryByText(INTERNAL_DETAIL)).toBeNull();
    expect(screen.queryByText(zhCN["page.workspace.createFailed"])).toBeNull();
  });

  it("draws the generic failure copy for a failed create", async () => {
    wire.reset();
    wireUp(() => Promise.resolve({ ok: false, code: "failed", detail: INTERNAL_DETAIL }));
    await mount();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: zhCN["page.workspace.newConversation"] }));
    await settle();

    expect(screen.getByText(zhCN["page.workspace.createFailed"])).toBeTruthy();
    expect(screen.queryByText(INTERNAL_DETAIL)).toBeNull();
  });

  it("says the engine refused a locked create", async () => {
    wire.reset();
    wireUp(() => Promise.resolve({ ok: false, code: "locked", detail: INTERNAL_DETAIL }));
    await mount();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: zhCN["page.workspace.newConversation"] }));
    await settle();

    expect(screen.getByText(zhCN["page.settings.failure.save"])).toBeTruthy();
    expect(screen.queryByText(INTERNAL_DETAIL)).toBeNull();
  });

  it("says a create is in flight while the request travels", async () => {
    wire.reset();
    wireUp(() => new Promise<unknown>(() => undefined));
    const view = await mount();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: zhCN["page.workspace.newConversation"] }));
    await settle();

    expect(screen.getByText(zhCN["page.settings.agent.creating"])).toBeTruthy();

    view.unmount();
  });
});
