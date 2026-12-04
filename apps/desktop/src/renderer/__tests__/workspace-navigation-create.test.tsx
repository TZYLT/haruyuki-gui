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
 *
 * The second half follows the press past the receipt: which conversation the
 * frame is asked to open, how often one press may ask, and what a press that
 * outlived the agent it belonged to does. Those are the behaviours a command
 * entry will share with this button, so they are stated here rather than only in
 * a whole-window case.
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

/** Another agent, so a case can move the workspace while a create is travelling. */
const BETA = { id: "agent-beta", name: "Beta" };

/**
 * Point the fake bridge at one directory answer and one create answer.
 *
 * @param create the answer the create channel gives
 * @param agents the directory the settings read answers with
 */
function wireUp(create: () => Promise<unknown>, agents: readonly unknown[] = [ALPHA]): void {
  wire.setAnswer((channel) => {
    if (channel === SETTINGS_CHANNELS.invoke) {
      return Promise.resolve({ ok: true, value: agents });
    }

    if (channel === BRIDGE_CHANNEL_NAMES.conversationList) {
      return Promise.resolve({ ok: true, rows: [], next: null });
    }

    if (channel === BRIDGE_CHANNEL_NAMES.conversationCreate) return create();
    if (channel === BRIDGE_CHANNEL_NAMES.frameSubmit) return Promise.resolve(undefined);

    return Promise.resolve({ ok: false, reason: "the test wired no answer for this channel" });
  });
}

/** The container the rail is mounted through, as a case may need to reach it. */
type Navigation = ReturnType<typeof useWorkspaceNavigation>;

/** What a case hands the rail and receives back from it. */
interface RailProps {
  /** Receives every conversation the rail asks the frame to open. */
  readonly opened: ConversationOpenTarget[];
  /** The container, once built, for a case that moves the target mid-flight. */
  readonly handle?: { navigation: Navigation | null };
}

/** The rail as the window mounts it: the production container plus the frame's actions. */
function Rail({ opened, handle }: RailProps): ReactElement {
  const navigation = useWorkspaceNavigation("agent-alpha");
  if (handle !== undefined) handle.navigation = navigation;

  return navigation.render({
    openConversation: (target) => {
      opened.push(target);
    },
    isConversationOpen: () => false,
    openPage: () => undefined,
  });
}

/** A promise a case settles by hand, so a request can be held in flight. */
interface Deferred {
  readonly promise: Promise<unknown>;
  readonly resolve: (value: unknown) => void;
}

/**
 * @returns a promise and the resolver that settles it
 */
function deferred(): Deferred {
  let resolve: (value: unknown) => void = () => undefined;
  const promise = new Promise<unknown>((settle) => {
    resolve = settle;
  });

  return { promise, resolve };
}

/** @returns every create request the bridge was asked to carry, in order */
function createCalls(): { readonly channel: string; readonly payload: unknown }[] {
  return wire.calls.filter((call) => call.channel === BRIDGE_CHANNEL_NAMES.conversationCreate);
}

/** @returns the agent of every listing read the bridge answered, in order */
function listedAgents(): unknown[] {
  return wire.calls
    .filter((call) => call.channel === BRIDGE_CHANNEL_NAMES.conversationList)
    .map((call) => (call.payload as { agentId?: unknown } | undefined)?.agentId);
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
 * @param opened where opened conversations are recorded
 * @param handle receives the container, for a case that changes its target
 * @returns the mounted view
 */
async function mount(
  opened: ConversationOpenTarget[] = [],
  handle: { navigation: Navigation | null } = { navigation: null },
): Promise<ReturnType<typeof render>> {
  let view: ReturnType<typeof render> | undefined;
  await act(async () => {
    view = render(
      <LocaleProvider locale="zh-CN">
        <Rail opened={opened} handle={handle} />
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

describe("the conversation a new-chat press resolves to", () => {
  it("opens the empty conversation the creator adopted instead of making another", async () => {
    wire.reset();
    wireUp(() => Promise.resolve({ ok: true, conversationId: "empty-existing", reused: true }));
    const opened: ConversationOpenTarget[] = [];
    await mount(opened);
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: zhCN["page.workspace.newConversation"] }));
    await settle();

    // The adopted conversation is opened as it is: the rail asks the engine for
    // nothing else, and the listed conversations are read again to show it.
    expect(opened).toEqual([{ agentId: "agent-alpha", conversationId: "empty-existing" }]);
    expect(createCalls()).toHaveLength(1);
    expect(listedAgents()).toEqual(["agent-alpha", "agent-alpha"]);
  });

  it("asks once when a second request for the same agent arrives in flight", async () => {
    wire.reset();
    const receipt = deferred();
    wireUp(() => receipt.promise);
    const opened: ConversationOpenTarget[] = [];
    const handle: { navigation: Navigation | null } = { navigation: null };
    await mount(opened, handle);
    const user = userEvent.setup();
    const button = screen.getByRole("button", { name: zhCN["page.workspace.newConversation"] });

    await user.click(button);
    await settle();

    // The rail's own action is disabled while a create travels. A command entry
    // calling the same container has no such control, so the container refuses
    // the repetition itself instead of relying on a surface to do it.
    expect(button.hasAttribute("disabled")).toBe(true);

    await act(async () => {
      void handle.navigation?.create("agent-alpha", (target) => opened.push(target));
      void handle.navigation?.create("agent-alpha", (target) => opened.push(target));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(createCalls()).toHaveLength(1);
    expect(opened).toEqual([]);

    await act(async () => {
      receipt.resolve({ ok: true, conversationId: "created-once" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // One request travelled, so exactly one conversation is opened, and the
    // repeated calls left nothing of their own to land later.
    expect(opened).toEqual([{ agentId: "agent-alpha", conversationId: "created-once" }]);
  });

  it("drops a create whose answer arrives after the workspace moved to another agent", async () => {
    wire.reset();
    const receipt = deferred();
    wireUp(() => receipt.promise, [ALPHA, BETA]);
    const opened: ConversationOpenTarget[] = [];
    const handle: { navigation: Navigation | null } = { navigation: null };
    await mount(opened, handle);
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: zhCN["page.workspace.newConversation"] }));
    await settle();

    await act(async () => {
      handle.navigation?.select("agent-beta");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await act(async () => {
      receipt.resolve({ ok: true, conversationId: "created-for-alpha" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // The answer names the agent the press belonged to, and the window has moved
    // on: opening it would show another agent's conversation here, so it is not
    // opened and no failure is drawn for a conversation that does exist.
    expect(opened).toEqual([]);
    expect(listedAgents()).toEqual(["agent-alpha", "agent-beta"]);
    expect(screen.queryByText(zhCN["page.workspace.createFailed"])).toBeNull();
  });

  it("repeats an unattributed create with the retry flag and then opens it", async () => {
    wire.reset();
    wireUp(() => Promise.resolve({ ok: false, code: "uncertain", detail: INTERNAL_DETAIL }));
    const opened: ConversationOpenTarget[] = [];
    await mount(opened);
    const user = userEvent.setup();
    const button = screen.getByRole("button", { name: zhCN["page.workspace.newConversation"] });

    await user.click(button);
    await settle();

    expect(screen.getByText(zhCN["page.settings.failure.effectUnconfirmed"])).toBeTruthy();
    expect(opened).toEqual([]);

    // The reader has seen the question; the next press asks the main process to
    // forget it, which is the only path past a create it could not attribute.
    wireUp(() => Promise.resolve({ ok: true, conversationId: "created-on-retry" }));
    await user.click(button);
    await settle();

    expect(createCalls().map((call) => call.payload)).toEqual([
      { agentId: "agent-alpha", retry: false },
      { agentId: "agent-alpha", retry: true },
    ]);
    expect(opened).toEqual([{ agentId: "agent-alpha", conversationId: "created-on-retry" }]);
    expect(screen.queryByText(zhCN["page.settings.failure.effectUnconfirmed"])).toBeNull();
  });

  it("says the generic failure when the request itself fails", async () => {
    wire.reset();
    wireUp(() => Promise.reject(new Error("the bridge could not carry the request")));
    const opened: ConversationOpenTarget[] = [];
    await mount(opened);
    const user = userEvent.setup();
    const button = screen.getByRole("button", { name: zhCN["page.workspace.newConversation"] });

    await user.click(button);
    await settle();

    // A rejected request is not a refusal with a code: there is nothing to
    // attribute and nothing to open, so the page says the same generic sentence
    // the failed receipt draws and keeps the reader where they are.
    expect(screen.getByText(zhCN["page.workspace.createFailed"])).toBeTruthy();
    expect(opened).toEqual([]);
    expect(button.hasAttribute("disabled")).toBe(false);
  });
});
