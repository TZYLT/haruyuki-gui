// @vitest-environment jsdom
/**
 * The workspace rail: one agent in its header, then the conversation list.
 *
 * The rail is mounted through the production container -- `useWorkspaceNavigation`
 * owns the settings read, the conversation list store and the choice -- so the
 * cases are about what a reader can reach, not about a component in isolation:
 * a directory read lands, the rail draws the agent the window is on, and the
 * list and the new-conversation action keep their existing behaviour below it.
 *
 * The negative half is the point of this surface. The rail must not become a
 * second agent switcher: no other agent is drawn as a row, a button or a group,
 * and a press on the header changes nothing because the header has no sink. The
 * switcher itself lives in the top bar and keeps its own cases; a sidebar test
 * that found a switcher here would be reporting the duplicate this change
 * removes.
 *
 * The bridge is a fake and answers every channel the window would. The calls it
 * records are the proof for the two claims a DOM query cannot make on its own:
 * a press on the header sent no request, and the list below the header still
 * asks for the current agent.
 *
 * The tab half of the rail is checked here too. A row carries the title its
 * conversation keeps, the agent's own direct conversation is opened under a name
 * that says whose it is, and the row the frame reports as open is the row the
 * rail marks -- the same reading a reopened tab produces.
 */

import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { en } from "@haruyuki/ui";

import {
  BRIDGE_CHANNEL_NAMES,
  CONVERSATION_HISTORY_CHANNEL,
  SETTINGS_CHANNELS,
} from "../../shared/bridge.js";
import { type ConversationOpenTarget } from "../workspace-conversation-list-state.js";
import { useWorkspaceNavigation } from "../workspace-navigation.js";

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

/** The agent the window starts on. */
const ALPHA = {
  id: "agent-alpha",
  name: "Alpha",
  description: "Writes the release notes",
};

/** An agent the rail must never draw: not the current one. */
const BETA = {
  id: "agent-beta",
  name: "Beta",
  description: "Reviews the diffs",
};

/** One listed conversation, as the listing page answers. */
const PAGE = {
  ok: true,
  rows: [{ conversationId: "conversation-1", title: "Release notes" }],
  next: null,
};

/** The listing answer for a read that has nothing to show. */
const EMPTY_PAGE = { ok: true, rows: [], next: null };

/** Two listed conversations, so a case can tell one row's state from another's. */
const TWO_ROWS = {
  ok: true,
  rows: [
    { conversationId: "conversation-1", title: "Release notes" },
    { conversationId: "conversation-2", title: "Weekly sync" },
  ],
  next: null,
};

/** The history probe's answer for an agent whose direct conversation has content. */
const LEGACY_WITH_CONTENT = { blocks: [{}], hasMore: false, cursor: null, error: null };

/** The history probe's answer for an agent whose direct conversation is empty. */
const NO_HISTORY = { blocks: [], hasMore: false, cursor: null, error: null };

/**
 * Point the fake bridge at one directory answer and one page answer.
 *
 * @param agents the settings `readAgents` answer
 * @param page the listing answer; defaults to one conversation
 * @param legacy the direct-conversation probe; defaults to an empty history
 */
function wireUp(
  agents: () => Promise<unknown>,
  page: () => Promise<unknown> = () => Promise.resolve(PAGE),
  legacy: () => Promise<unknown> = () => Promise.resolve(NO_HISTORY),
): void {
  wire.setAnswer((channel, payload) => {
    if (channel === SETTINGS_CHANNELS.invoke) {
      const action = (payload as { action?: unknown }).action;

      if (action === "readAgents") return agents();

      return Promise.resolve({
        ok: false,
        failure: { phase: "read", detail: "the test wired no other settings action" },
      });
    }

    if (channel === BRIDGE_CHANNEL_NAMES.conversationList) return page();
    if (channel === BRIDGE_CHANNEL_NAMES.frameSubmit) return Promise.resolve(undefined);

    if (channel === CONVERSATION_HISTORY_CHANNEL) return legacy();

    if (channel === BRIDGE_CHANNEL_NAMES.conversationCreate) {
      return Promise.resolve({ ok: true, conversationId: "created-conversation" });
    }

    return Promise.resolve({ ok: false, reason: "the test wired no answer for this channel" });
  });
}

/** @returns how many directory reads the bridge has answered */
function readCount(): number {
  return wire.calls.filter(
    (call) =>
      call.channel === SETTINGS_CHANNELS.invoke &&
      (call.payload as { action?: unknown }).action === "readAgents",
  ).length;
}

/** The rail as the window mounts it: the container plus the frame's actions. */
interface SidebarProps {
  readonly ready?: boolean;
  /** Receives every conversation the rail opens. */
  readonly opened: ConversationOpenTarget[];
  /** What the frame reports as open; defaults to no tab being open. */
  readonly isOpen?: (target: ConversationOpenTarget) => boolean;
}

/**
 * Mount the production navigation with the frame's three actions.
 *
 * @param props the list opened targets land in, and the frame's open set
 * @returns the rail
 */
function Sidebar({ opened, isOpen, ready = true }: SidebarProps): ReactElement {
  const navigation = useWorkspaceNavigation("agent-alpha", ready);

  return (
    <div data-testid="rail">
      {navigation.render({
        openConversation: (target) => {
          opened.push(target);
        },
        isConversationOpen: isOpen ?? (() => false),
        openPage: () => undefined,
      })}
    </div>
  );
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
 * @param isOpen what the frame reports as open; defaults to nothing
 */
async function mount(
  opened: ConversationOpenTarget[] = [],
  isOpen?: (target: ConversationOpenTarget) => boolean,
): Promise<void> {
  await act(async () => {
    render(<Sidebar opened={opened} {...(isOpen === undefined ? {} : { isOpen })} />);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/**
 * The rail's header section.
 *
 * @returns the header element
 */
function header(): HTMLElement {
  return screen.getByTestId("workspace-agent-header");
}

/**
 * The conversation list's region, when it is drawn.
 *
 * @returns the list region, or `null` while no scope is followed
 */
function listRegion(): HTMLElement | null {
  return screen.queryByRole("region", { name: en["page.workspace.conversations"] });
}

beforeEach(() => {
  wire.reset();
});

describe("workspace navigation sidebar", () => {
  it("waits for the command channel before reading agents and automatically loads on readiness", async () => {
    wireUp(() => Promise.resolve({ ok: true, value: [ALPHA] }));
    const view = render(<Sidebar opened={[]} ready={false} />);
    await settle();
    expect(readCount()).toBe(0);
    view.rerender(<Sidebar opened={[]} ready />);
    await settle();
    expect(readCount()).toBe(1);
    expect(screen.getByText("Alpha")).toBeTruthy();
  });

  it("draws the current agent, then the conversation list, and no other agent", async () => {
    wireUp(() => Promise.resolve({ ok: true, value: [ALPHA, BETA] }));
    await mount();

    const identity = screen.getByTestId("workspace-agent-identity");

    expect(identity.getAttribute("data-agent-id")).toBe("agent-alpha");
    expect(within(identity).getByText("Alpha")).toBeTruthy();
    expect(within(identity).getByText("Writes the release notes")).toBeTruthy();

    // The directory's other agent is not drawn as a row, a button or a group.
    expect(screen.queryByText("Beta")).toBeNull();
    expect(screen.queryByText("Reviews the diffs")).toBeNull();
    expect(screen.queryByRole("button", { name: /Beta/u })).toBeNull();
    expect(screen.queryByRole("group")).toBeNull();
    expect(document.querySelector("[aria-pressed]")).toBeNull();
    expect(within(header()).queryAllByRole("button")).toHaveLength(0);
    expect(within(header()).queryByRole("list")).toBeNull();

    // A switcher on the rail would be the second switch entry this change removes.
    expect(screen.queryByTestId("workspace-agent-switcher")).toBeNull();

    // The conversation list is still there and still after the header.
    const list = listRegion();
    expect(list).not.toBeNull();
    expect(
      header().compareDocumentPosition(list as HTMLElement) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(within(list as HTMLElement).getByRole("button", { name: "Release notes" })).toBeTruthy();
    expect(
      within(list as HTMLElement).getByRole("button", {
        name: en["page.workspace.newConversation"],
      }),
    ).toBeTruthy();
  });

  it("is not an agent control: a press on the header asks for nothing", async () => {
    wireUp(() => Promise.resolve({ ok: true, value: [ALPHA, BETA] }));
    const opened: ConversationOpenTarget[] = [];
    await mount(opened);
    const user = userEvent.setup();
    const before = wire.calls.length;

    await user.click(screen.getByText("Alpha"));
    await settle();

    expect(screen.getByTestId("workspace-agent-identity").getAttribute("data-agent-id")).toBe(
      "agent-alpha",
    );
    expect(screen.queryByText("Beta")).toBeNull();
    expect(wire.calls.length).toBe(before);
    expect(opened).toHaveLength(0);
  });

  it("shows the loading sentence and lists no agent while the read travels", async () => {
    const pending = new Promise<unknown>(() => undefined);

    wireUp(() => pending);
    await mount();

    expect(screen.getByText(en["page.workspace.agentLoading"])).toBeTruthy();
    expect(screen.queryByTestId("workspace-agent-identity")).toBeNull();
    expect(screen.queryByText("Beta")).toBeNull();
    expect(screen.queryByRole("button", { name: /Beta/u })).toBeNull();
    expect(listRegion()).toBeNull();
  });

  it("shows the engine's failure, retries, and draws one agent on recovery", async () => {
    wireUp(() =>
      Promise.resolve({
        ok: false,
        failure: { phase: "read", detail: "agent.list was refused by the engine" },
      }),
    );
    await mount();
    const user = userEvent.setup();

    expect(screen.getByText(en["page.workspace.agentFailed"])).toBeTruthy();
    expect(screen.getByText("agent.list was refused by the engine")).toBeTruthy();
    expect(screen.queryByTestId("workspace-agent-identity")).toBeNull();
    expect(screen.queryByText("Beta")).toBeNull();
    expect(readCount()).toBe(1);

    wireUp(() => Promise.resolve({ ok: true, value: [ALPHA, BETA] }));
    await user.click(screen.getByRole("button", { name: en["page.frame.conversations.retry"] }));
    await settle();

    expect(readCount()).toBe(2);
    expect(screen.getByText("Alpha")).toBeTruthy();
    expect(screen.queryByText("Beta")).toBeNull();
    expect(screen.queryByText("agent.list was refused by the engine")).toBeNull();
  });

  it("says the directory is empty and lists no agent", async () => {
    wireUp(() => Promise.resolve({ ok: true, value: [] }));
    await mount();

    expect(screen.getByText(en["page.workspace.agentEmpty"])).toBeTruthy();
    expect(screen.queryByTestId("workspace-agent-identity")).toBeNull();
    expect(screen.queryByText("Beta")).toBeNull();
    expect(screen.queryByRole("button", { name: /Beta/u })).toBeNull();
    expect(listRegion()).toBeNull();
  });

  it("starts a conversation and opens a listed one, as before", async () => {
    wireUp(() => Promise.resolve({ ok: true, value: [ALPHA, BETA] }));
    const opened: ConversationOpenTarget[] = [];
    await mount(opened);
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: en["page.workspace.newConversation"] }));
    await settle();

    const create = wire.calls.find(
      (call) => call.channel === BRIDGE_CHANNEL_NAMES.conversationCreate,
    );
    expect(create?.payload).toEqual({ agentId: "agent-alpha", retry: false });
    expect(opened).toEqual([{ agentId: "agent-alpha", conversationId: "created-conversation" }]);

    // The refresh the new conversation asks for keeps the list under the header.
    expect(listRegion()).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Release notes" }));

    // A listed conversation is opened with the title its row draws, so the tab
    // can show the same name instead of the tail of the conversation id.
    expect(opened).toContainEqual({
      agentId: "agent-alpha",
      conversationId: "conversation-1",
      title: "Release notes",
    });
  });

  it("does not draw a second agent when the page is empty", async () => {
    wireUp(
      () => Promise.resolve({ ok: true, value: [ALPHA, BETA] }),
      () => Promise.resolve(EMPTY_PAGE),
    );
    await mount();

    expect(screen.getByText("Alpha")).toBeTruthy();
    expect(screen.queryByText("Beta")).toBeNull();
    expect(
      within(listRegion() as HTMLElement).getByRole("button", {
        name: en["page.workspace.newConversation"],
      }),
    ).toBeTruthy();
  });

  it("opens an agent's direct conversation under the agent's own name", async () => {
    wireUp(
      () => Promise.resolve({ ok: true, value: [ALPHA, BETA] }),
      () => Promise.resolve(EMPTY_PAGE),
      () => Promise.resolve(LEGACY_WITH_CONTENT),
    );
    const opened: ConversationOpenTarget[] = [];
    await mount(opened);
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: en["page.workspace.legacy"] }));
    await settle();

    // The id is the engine's `default`; the name is the agent's, because each
    // agent has one and two bare "Primary conversation" tabs would be the same
    // words for different conversations.
    expect(opened).toEqual([
      {
        agentId: "agent-alpha",
        conversationId: "default",
        title: `${en["page.frame.conversations.primary"]} (Alpha)`,
      },
    ]);
  });

  it("marks exactly the rows the frame reports as open", async () => {
    wireUp(
      () => Promise.resolve({ ok: true, value: [ALPHA] }),
      () => Promise.resolve(TWO_ROWS),
    );
    await mount([], (target) => target.conversationId === "conversation-2");

    const open = screen.getByRole("button", { name: /^Weekly sync/u });

    expect(open.getAttribute("aria-current")).toBe("true");
    expect(within(open).getByText(en["page.workspace.open"])).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /^Release notes/u }).getAttribute("aria-current"),
    ).toBeNull();
  });
});
