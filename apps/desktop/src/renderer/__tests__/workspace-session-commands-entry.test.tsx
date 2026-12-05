// @vitest-environment jsdom
/**
 * The command entry into the workspace's session actions, through the real rail.
 *
 * The container this mounts is the production one, so the case is about what a
 * reader can reach, not about a helper: a command entry calls the same `create`
 * the rail's own button calls, the created conversation is handed to the frame,
 * the listing is read again, and the row that comes back is drawn as the open one.
 * That last step is the visible result -- the tab is the frame's, the row and its
 * marker are this rail's.
 *
 * The refusal case is the other half: a locked create draws the catalogue's own
 * sentence in this window's language, never the main process's log sentence, and
 * hands nothing to the frame.
 *
 * The resume cases state the pair a command surface receives: the confirmed owner
 * and conversation, the choices a bare request offers, and the not-found answer.
 * Opening that pair is the frame's decision and is not exercised here.
 */

import { act, render, screen, within } from "@testing-library/react";
import { type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { LocaleProvider, zhCN } from "@haruyuki/ui";

import {
  BRIDGE_CHANNEL_NAMES,
  CONVERSATION_HISTORY_CHANNEL,
  SETTINGS_CHANNELS,
} from "../../shared/bridge.js";
import { type ConversationOpenTarget } from "../workspace-conversation-list-state.js";
import { useWorkspaceNavigation } from "../workspace-navigation.js";
import { type WorkspaceResumeOutcome } from "../workspace-session-commands.js";

/** What the main process logs for a refusal; it must never be drawn. */
const INTERNAL_DETAIL = "the creator is locked";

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

/** One listing answer with nothing in it. */
const EMPTY_PAGE = { ok: true, rows: [], next: null };

/** The listing answer that carries a conversation the engine just created. */
const CREATED_PAGE = {
  ok: true,
  rows: [{ conversationId: "created-1", title: null }],
  next: null,
};

/** The listing answer a resume case looks through. */
const LISTED_PAGE = {
  ok: true,
  rows: [{ conversationId: "conversation-2", title: "Weekly sync" }],
  next: null,
};

/** The answers one case wires; every channel the window reads answers from here. */
interface Answers {
  /** The create channel's answer. */
  create: () => Promise<unknown>;
  /** The listing answers, in call order; the last one repeats. */
  pages: (() => Promise<unknown>)[];
}

const answers: Answers = {
  create: () => Promise.resolve({ ok: true, conversationId: "created-1" }),
  pages: [() => Promise.resolve(EMPTY_PAGE)],
};

/**
 * Point the fake bridge at this case's answers.
 *
 * @param create the create channel's answer
 * @param pages the listing answers, in call order
 */
function wireUp(create: () => Promise<unknown>, pages: (() => Promise<unknown>)[]): void {
  answers.create = create;
  answers.pages = pages;

  wire.setAnswer((channel) => {
    if (channel === SETTINGS_CHANNELS.invoke) {
      return Promise.resolve({ ok: true, value: [ALPHA] });
    }

    if (channel === BRIDGE_CHANNEL_NAMES.conversationList) {
      const first = answers.pages.length > 1 ? answers.pages.shift() : answers.pages[0];

      return first === undefined ? Promise.resolve(EMPTY_PAGE) : first();
    }

    if (channel === BRIDGE_CHANNEL_NAMES.conversationCreate) return answers.create();
    if (channel === CONVERSATION_HISTORY_CHANNEL) {
      return Promise.resolve({ blocks: [], hasMore: false, cursor: null, error: null });
    }
    if (channel === BRIDGE_CHANNEL_NAMES.frameSubmit) return Promise.resolve(undefined);

    return Promise.resolve({ ok: false, reason: "the test wired no answer for this channel" });
  });
}

/** The container the rail is mounted through, plus the frame's open set. */
type Navigation = ReturnType<typeof useWorkspaceNavigation>;

/** What a case keeps while the rail is mounted. */
interface Sink {
  /** Receives every conversation the rail or the command entry opens. */
  readonly opened: ConversationOpenTarget[];
  /** The container, so a case can call what a command entry calls. */
  navigation: Navigation | null;
}

/**
 * The rail as the window mounts it, drawing the frame's open set from `sink`.
 *
 * @param props the sink this rail reports through
 * @returns the mounted rail
 */
function Rail({ sink }: { readonly sink: Sink }): ReactElement {
  const navigation = useWorkspaceNavigation("agent-alpha");
  sink.navigation = navigation;

  return navigation.render({
    openConversation: (target) => {
      sink.opened.push(target);
    },
    isConversationOpen: (target) =>
      sink.opened.some(
        (entry) =>
          entry.agentId === target.agentId && entry.conversationId === target.conversationId,
      ),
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
 * @param sink where opened targets and the container are recorded
 */
async function mount(sink: Sink): Promise<void> {
  await act(async () => {
    render(
      <LocaleProvider locale="zh-CN">
        <Rail sink={sink} />
      </LocaleProvider>,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** @returns a sink whose navigation is filled in by mounting */
function sink(): Sink {
  return { opened: [], navigation: null };
}

beforeEach(() => {
  wire.reset();
});

describe("the command entry into a new conversation", () => {
  it("opens the created conversation and draws the row the listing reads back", async () => {
    wireUp(
      () => Promise.resolve({ ok: true, conversationId: "created-1", reused: false }),
      [() => Promise.resolve(EMPTY_PAGE), () => Promise.resolve(CREATED_PAGE)],
    );
    const test = sink();
    await mount(test);

    await act(async () => {
      await test.navigation?.create("agent-alpha", (target) => {
        test.opened.push(target);
      });
    });
    await settle();

    // The frame is asked for the pair the creator named, and the rail reads the
    // list again so the conversation it just made is a row rather than a claim.
    expect(test.opened).toEqual([{ agentId: "agent-alpha", conversationId: "created-1" }]);

    const row = screen.getByRole("button", {
      name: new RegExp(zhCN["page.workspace.untitled"]),
    });

    expect(row.getAttribute("aria-current")).toBe("true");
    expect(within(row).getByText(zhCN["page.workspace.open"])).toBeTruthy();
  });

  it("draws the catalogue sentence for a locked create and opens nothing", async () => {
    wireUp(
      () => Promise.resolve({ ok: false, code: "locked", detail: INTERNAL_DETAIL }),
      [() => Promise.resolve(EMPTY_PAGE)],
    );
    const test = sink();
    await mount(test);

    await act(async () => {
      await test.navigation?.create("agent-alpha", (target) => {
        test.opened.push(target);
      });
    });
    await settle();

    expect(screen.getByText(zhCN["page.settings.failure.save"])).toBeTruthy();
    expect(screen.queryByText(INTERNAL_DETAIL)).toBeNull();
    expect(test.opened).toEqual([]);
  });

  it("asks once for a repeated command entry while the first is in flight", async () => {
    let release: (value: unknown) => void = () => undefined;
    const receipt = new Promise<unknown>((resolve) => {
      release = resolve;
    });

    wireUp(() => receipt, [() => Promise.resolve(EMPTY_PAGE)]);
    const test = sink();
    await mount(test);

    const open = (target: ConversationOpenTarget): void => {
      test.opened.push(target);
    };

    await act(async () => {
      void test.navigation?.create("agent-alpha", open);
      void test.navigation?.create("agent-alpha", open);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await act(async () => {
      release({ ok: true, conversationId: "created-once" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const creates = wire.calls.filter(
      (call) => call.channel === BRIDGE_CHANNEL_NAMES.conversationCreate,
    );

    expect(creates).toHaveLength(1);
    expect(test.opened).toEqual([{ agentId: "agent-alpha", conversationId: "created-once" }]);
  });
});

describe("the command entry into a resume", () => {
  it("returns the confirmed owner and conversation for a listed id", async () => {
    wireUp(() => Promise.resolve(EMPTY_PAGE), [() => Promise.resolve(LISTED_PAGE)]);
    const test = sink();
    await mount(test);

    let outcome: WorkspaceResumeOutcome | undefined;

    await act(async () => {
      outcome = await test.navigation?.resume("conversation-2");
    });

    expect(outcome).toEqual({
      status: "resolved",
      target: { agentId: "agent-alpha", conversationId: "conversation-2" },
      title: "Weekly sync",
    });
  });

  it("offers the listing back for a bare request", async () => {
    wireUp(() => Promise.resolve(EMPTY_PAGE), [() => Promise.resolve(LISTED_PAGE)]);
    const test = sink();
    await mount(test);

    let outcome: WorkspaceResumeOutcome | undefined;

    await act(async () => {
      outcome = await test.navigation?.resume();
    });

    expect(outcome).toMatchObject({
      status: "choices",
      agentId: "agent-alpha",
      hasMore: false,
      rows: [{ conversationId: "conversation-2", title: "Weekly sync" }],
    });
  });

  it("reports an id the listing does not carry as not found", async () => {
    wireUp(() => Promise.resolve(EMPTY_PAGE), [() => Promise.resolve(LISTED_PAGE)]);
    const test = sink();
    await mount(test);

    let outcome: WorkspaceResumeOutcome | undefined;

    await act(async () => {
      outcome = await test.navigation?.resume("deleted-or-elsewhere");
    });

    expect(outcome).toEqual({
      status: "not-found",
      agentId: "agent-alpha",
      conversationId: "deleted-or-elsewhere",
    });
  });

  it("resolves inside the pinned pane's agent, not the window's", async () => {
    wireUp(() => Promise.resolve(EMPTY_PAGE), [() => Promise.resolve(LISTED_PAGE)]);
    const test = sink();
    await mount(test);

    let outcome: WorkspaceResumeOutcome | undefined;

    await act(async () => {
      outcome = await test.navigation?.resume("conversation-2", "agent-beta");
    });

    // The pin's owner is the target: the window's rail still shows `agent-alpha`,
    // and the row this read returns is stamped with the agent the pane is bound to.
    expect(outcome).toEqual({
      status: "resolved",
      target: { agentId: "agent-beta", conversationId: "conversation-2" },
      title: "Weekly sync",
    });

    const reads = wire.calls.filter(
      (call) => call.channel === BRIDGE_CHANNEL_NAMES.conversationList,
    );

    expect(reads.at(-1)?.payload).toMatchObject({ agentId: "agent-beta" });
  });
});
