// @vitest-environment jsdom
/**
 * The session commands a conversation page actually receives.
 *
 * The unit cases beside this file drive the runner; this one mounts the real
 * transport host and reads what a page would read, because the wiring is the
 * deliverable: the commands must arrive on `ConversationTransport.commands`, filed
 * under the binding the host confirmed, and pressing one must reach the window's
 * session actions rather than a second copy of them.
 *
 * The binding is checked with the shared key function, so the four facts the host
 * passed -- home, activation, owner, conversation -- are the ones the shared run
 * store will file a receipt under. A pane whose window resolved no owner is
 * offered none of the commands that act on a conversation: every family that
 * names a target is withheld, and the one word that survives is the window's own
 * display preference, which names no agent because the window that stores it is
 * the whole of its scope.
 */

import { act, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ConversationFeedProvider,
  LiveFeedProvider,
  LocaleProvider,
  conversationCommandScopeKey,
  useConversationTransport,
  type ConversationFeedValue,
  type LiveFeedValue,
  type PageProps,
} from "@haruyuki/ui";

import type { ConversationHistoryReply } from "../../shared/bridge.js";
import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import { publishClearSupport } from "../clear-support-store.js";
import { desktopConversationPage } from "../conversation-page-host.js";
import { ConversationTransportHost, type TransportBridge } from "../conversation-transport-host.js";
import { SYSTEM_REMINDER_COMMAND_PATH } from "../system-reminder-command.js";
import type { WorkspaceConversationCommandIo } from "../workspace-conversation-command-io.js";
import type { SessionCommandPorts } from "../workspace-session-command-transport.js";
import type { WorkspaceCreateOutcome } from "../workspace-session-commands.js";

/** The conversation this pane shows. */
const CONVERSATION = "conversation-1";

/** The owner the window settled on. */
const OWNER = "agent-alpha";

/** The home and activation the window bound. */
const DRAFT_HOME = { home: "dh-0123456789abcdef", generation: 2 };

/** One pair a session action answered. */
interface Opened {
  readonly agentId: string;
  readonly conversationId: string;
}

/** What a case's window recorded. */
interface Harness {
  readonly ports: SessionCommandPorts;
  readonly opened: Opened[];
  readonly create: ReturnType<typeof vi.fn>;
  /** The agent the window's rail shows; a case moves it to mean a switch. */
  readonly window: { agent: string | null };
}

/**
 * Build the window's verbs over recorded answers.
 *
 * @param create the create answer this case wires
 * @returns the verbs and what they recorded
 */
function harness(
  create: () => Promise<WorkspaceCreateOutcome> = () =>
    Promise.resolve({
      status: "created",
      agentId: OWNER,
      conversationId: "conversation-2",
      reused: false,
    }),
): Harness {
  const opened: Opened[] = [];
  const createSpy = vi.fn(create);
  const window: { agent: string | null } = { agent: OWNER };

  return {
    opened,
    create: createSpy,
    window,
    ports: {
      create: createSpy,
      resume: () =>
        Promise.resolve({
          status: "resolved",
          target: { agentId: OWNER, conversationId: "conversation-3" },
          title: null,
        }),
      open: (target) => {
        opened.push(target);
      },
      readHistory: (): Promise<ConversationHistoryReply> =>
        Promise.resolve({ blocks: [], hasMore: false, cursor: null, error: null }),
      currentAgentId: () => window.agent,
    },
  };
}

/** A bridge that answers nothing useful; these cases never travel. */
function makeBridge(): TransportBridge {
  return { invoke: vi.fn().mockResolvedValue({ ok: false, code: "NOT_READY" }) };
}

/** The commands the mounted host handed the page, and how to run one. */
interface Received {
  readonly commands: ReturnType<typeof useConversationTransport>["commands"];
}

/** A page stub that records the commands its transport carries. */
function Probe({ sink }: { readonly sink: Received }): ReactElement {
  const transport = useConversationTransport();

  (sink as { commands: unknown }).commands = transport.commands;

  return <span>probe</span>;
}

/**
 * Mount the host over the probe and wait for its first render.
 *
 * @param props the host props this case needs
 * @returns the sink a case reads and runs through
 */
async function mount(props: {
  readonly ports?: SessionCommandPorts;
  readonly agentId?: string | null;
  readonly conversationId?: string;
  readonly selected?: boolean;
}): Promise<Received> {
  const sink: Received = { commands: undefined };
  const bridge = makeBridge();

  render(
    <ConversationTransportHost
      bridge={bridge}
      conversationId={props.conversationId ?? CONVERSATION}
      agentId={props.agentId === undefined ? OWNER : props.agentId}
      draftHome={DRAFT_HOME}
      {...(props.selected === undefined ? {} : { selected: props.selected })}
      {...(props.ports === undefined ? {} : { sessionCommands: props.ports })}
    >
      <Probe sink={sink} />
    </ConversationTransportHost>,
  );

  await waitFor(() => expect(screen.getByText("probe")).toBeTruthy());

  return sink;
}

describe("the commands a conversation page receives", () => {
  it("files them under the binding the host confirmed", async () => {
    const { ports } = harness();
    const sink = await mount({ ports });

    expect(sink.commands?.scopeKey).toBe(
      conversationCommandScopeKey({
        homeId: DRAFT_HOME.home,
        connectionGeneration: String(DRAFT_HOME.generation),
        agentId: OWNER,
        conversationId: CONVERSATION,
      }),
    );
    expect(sink.commands?.supports("new")).toBe(true);
    expect(sink.commands?.supports("resume")).toBe(true);
    expect(sink.commands?.supports("session id")).toBe(true);
    expect(sink.commands?.supports("messages history")).toBe(true);
    // The hidden compatibility words stay refused: the page offers `/new`.
    expect(sink.commands?.supports("clear")).toBe(false);
    expect(sink.commands?.supports("messages clear")).toBe(false);
  });

  it("never offers an unwired path to a page that would draw a completion", async () => {
    const { ports } = harness();
    const sink = await mount({ ports });

    for (const path of ["session rename", "fork", "btw", "doctor"]) {
      expect(sink.commands?.supports(path)).toBe(false);
    }
  });

  it("runs /new through the window's session action and opens what it created", async () => {
    const { ports, opened, create } = harness();
    const sink = await mount({ ports });

    let reply: Awaited<ReturnType<NonNullable<typeof sink.commands>["run"]>> | undefined;
    await act(async () => {
      reply = await sink.commands?.run("new", "");
    });

    expect(create).toHaveBeenCalledExactlyOnceWith(OWNER);
    expect(opened).toEqual([{ agentId: OWNER, conversationId: "conversation-2" }]);
    expect(reply).toEqual({ kind: "completed", output: null });
  });

  it("keeps the reader's input when the create produced nothing", async () => {
    const { ports, opened } = harness(() =>
      Promise.resolve({ status: "refused", agentId: OWNER, code: "in-flight" }),
    );
    const sink = await mount({ ports });

    let reply: Awaited<ReturnType<NonNullable<typeof sink.commands>["run"]>> | undefined;
    await act(async () => {
      reply = await sink.commands?.run("new", "");
    });

    // Only a completion lets the page consume the line, so this is what leaves
    // the reader's draft for them to fix.
    expect(reply).toEqual({ kind: "refused", reason: null });
    expect(opened).toEqual([]);
  });

  it("opens the conversation /resume resolved", async () => {
    const { ports, opened } = harness();
    const sink = await mount({ ports });

    await act(async () => {
      await sink.commands?.run("resume", "");
    });

    expect(opened).toEqual([{ agentId: OWNER, conversationId: "conversation-3" }]);
  });

  it("offers no conversation commands when the window resolved no owner", async () => {
    const { ports } = harness();
    const sink = await mount({ ports, agentId: null });

    // Every family that names an engine target is withheld. A command run against
    // an owner this window never resolved would reach the engine, and file its
    // receipt, under a target nobody confirmed -- which is the failure this case
    // exists to prevent.
    for (const path of [
      "new",
      "resume",
      "session id",
      "messages history",
      "session rename",
      "fork",
      "doctor",
    ]) {
      expect(sink.commands?.supports(path) ?? false, path).toBe(false);
    }

    // The slot is present, and its key states the owner as *unknown* rather than
    // borrowing one: the third part is the shared unnamed marker, which is a
    // distinct binding and never a wildcard. Nothing here is the previous or a
    // default owner's binding.
    expect(sink.commands?.scopeKey).toBe(
      conversationCommandScopeKey({
        homeId: DRAFT_HOME.home,
        connectionGeneration: String(DRAFT_HOME.generation),
        agentId: null,
        conversationId: CONVERSATION,
      }),
    );

    // One word survives, and it is the window's own display preference: what the
    // window draws needs no agent, so a pane is offered it before a conversation
    // is chosen. It is the only path this ownerless slot answers.
    expect(sink.commands?.supports(SYSTEM_REMINDER_COMMAND_PATH)).toBe(true);
  });

  it("reaches no engine verb when a command is pressed without an owner", async () => {
    const base = harness();
    // Every verb that would travel records its own press, so a command that
    // escaped the withholding is caught even though it resolves.
    const pressed: string[] = [];
    const create = vi.fn(async (agentId: string) => {
      pressed.push("create");

      return base.ports.create(agentId);
    });
    const resume = vi.fn(async () => {
      pressed.push("resume");

      return base.ports.resume(null);
    });
    const readHistory = vi.fn(async () => {
      pressed.push("readHistory");

      return base.ports.readHistory({ agentId: OWNER, conversationId: CONVERSATION }, null);
    });
    const open = vi.fn((target: { agentId: string; conversationId: string }) => {
      pressed.push("open");
      base.ports.open(target);
    });
    const ports: SessionCommandPorts = {
      ...base.ports,
      create,
      resume,
      readHistory,
      open,
    };
    const sink = await mount({ ports, agentId: null });

    // `supports` is false for these, but a page may still ask: the slot must
    // answer with a refusal rather than dispatch to a family for an owner the
    // window never resolved.
    for (const path of ["new", "resume", "session rename", "messages history"]) {
      let reply: Awaited<ReturnType<NonNullable<typeof sink.commands>["run"]>> | undefined;

      await act(async () => {
        reply = await sink.commands?.run(path, "");
      });

      expect(reply, path).toEqual({ kind: "refused", reason: null });
    }

    expect(pressed).toEqual([]);
    expect(create).not.toHaveBeenCalled();
    expect(resume).not.toHaveBeenCalled();
    expect(readHistory).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(base.opened).toEqual([]);
    // The window's own session action was never asked for a conversation.
    expect(base.create).not.toHaveBeenCalled();
  });

  it("offers no session commands when the window has no session owner", async () => {
    const sink = await mount({});

    for (const path of ["new", "resume", "session id", "messages history"]) {
      expect(sink.commands?.supports(path) ?? false).toBe(false);
    }
  });
});

/** A bridge that issues one pane claim and answers nothing else useful. */
function makeClaimingBridge(): TransportBridge {
  return {
    invoke: vi.fn(async (channel: string) =>
      channel === BRIDGE_CHANNEL_NAMES.conversationBind
        ? { ok: true, token: "claim-token-1" }
        : { ok: false, code: "NOT_READY" },
    ),
  };
}

describe("the conversation write verbs on the page's commands", () => {
  /** The claim the fake bind channel issues. */
  const TOKEN = "claim-token-1";

  it("advertises rename, fork and branch-and-ask once the pane has a write handle", async () => {
    const { ports } = harness();
    const renamed: unknown[] = [];
    const writable: SessionCommandPorts = {
      ...ports,
      conversationIo: () => ({
        rename: async (target, title) => {
          renamed.push({ target, title });

          return { status: "renamed", target, title };
        },
        fork: async (parent) => ({
          status: "forked",
          parent,
          branch: { agentId: OWNER, conversationId: "branch-1" },
          title: null,
        }),
        btw: async (parent) => ({
          status: "sent",
          parent,
          branch: { agentId: OWNER, conversationId: "branch-1" },
          title: null,
        }),
        isWriting: () => false,
        dispose: () => undefined,
      }),
    };
    const sink = await mount({ ports: writable });

    expect(sink.commands?.supports("session rename")).toBe(true);
    expect(sink.commands?.supports("fork")).toBe(true);
    expect(sink.commands?.supports("btw")).toBe(true);

    let reply: Awaited<ReturnType<NonNullable<typeof sink.commands>["run"]>> | undefined;
    await act(async () => {
      reply = await sink.commands?.run("session rename", "Weekly sync");
    });

    expect(reply).toEqual({ kind: "completed", output: null });
    expect(renamed).toEqual([
      {
        target: { agentId: OWNER, conversationId: CONVERSATION },
        title: "Weekly sync",
      },
    ]);
  });

  it("builds the write handle over this pane's claim, not a pair the page names", async () => {
    const { ports } = harness();
    let read: (() => string | null) | undefined;
    let calls = 0;
    const writable: SessionCommandPorts = {
      ...ports,
      conversationIo: (claimToken) => {
        calls += 1;
        read = claimToken;

        return {
          rename: async (target, title) => ({ status: "renamed", target, title }),
          fork: async (parent) => ({
            status: "forked",
            parent,
            branch: { agentId: OWNER, conversationId: "branch-1" },
            title: null,
          }),
          btw: async (parent) => ({
            status: "sent",
            parent,
            branch: { agentId: OWNER, conversationId: "branch-1" },
            title: null,
          }),
          isWriting: () => false,
          dispose: () => undefined,
        };
      },
    };

    render(
      <ConversationTransportHost
        bridge={makeClaimingBridge()}
        conversationId={CONVERSATION}
        agentId={OWNER}
        draftHome={DRAFT_HOME}
        tabId="pane-1"
        sessionCommands={writable}
      >
        <Probe sink={{ commands: undefined }} />
      </ConversationTransportHost>,
    );

    // The claim is verified by the main process, so it settles on a microtask.
    await act(async () => {
      await Promise.resolve();
    });

    expect(calls).toBe(1);
    expect(read?.()).toBe(TOKEN);
  });
});

/**
 * A pane pinned to another agent than the window shows.
 *
 * The window's rail names one workspace, but a pinned conversation page draws a
 * conversation that belongs to another agent. The window's current agent is not
 * evidence that this pane's binding moved, so no command here may be answered as
 * unestablished merely because the two differ.
 */
describe("a pane pinned to another agent than the window shows", () => {
  /** The agent the pinned pane's conversation belongs to. */
  const PINNED_AGENT = "agent-beta";
  /** The conversation the pinned pane shows. */
  const PINNED_CONVERSATION = "conversation-pinned";

  afterEach(() => {
    // The clear proof is module-level state, so every case starts from "none".
    publishClearSupport(null);
  });

  /**
   * Mount the host for the pinned pair while the window stays on its own agent.
   *
   * @param ports the window's verbs
   * @returns the commands the pinned page received
   */
  async function mountPinned(ports: SessionCommandPorts): Promise<Received> {
    return mount({
      ports,
      agentId: PINNED_AGENT,
      conversationId: PINNED_CONVERSATION,
      selected: true,
    });
  }

  /** The reply type the composed slot produces. */
  type Reply = Awaited<ReturnType<NonNullable<Received["commands"]>["run"]>>;

  it("answers /session id from the pane's own binding", async () => {
    const { ports } = harness();
    const sink = await mountPinned(ports);

    let reply: Reply | undefined;
    await act(async () => {
      reply = await sink.commands?.run("session id", "");
    });

    expect(reply).toEqual({ kind: "completed", output: PINNED_CONVERSATION });
  });

  it("runs /new for the pane's agent and opens what it created", async () => {
    const created = "conversation-created";
    const { ports, opened, create } = harness(() =>
      Promise.resolve({
        status: "created",
        agentId: PINNED_AGENT,
        conversationId: created,
        reused: false,
      }),
    );
    const sink = await mountPinned(ports);

    let reply: Reply | undefined;
    await act(async () => {
      reply = await sink.commands?.run("new", "");
    });

    expect(create).toHaveBeenCalledExactlyOnceWith(PINNED_AGENT);
    expect(opened).toEqual([{ agentId: PINNED_AGENT, conversationId: created }]);
    expect(reply).toEqual({ kind: "completed", output: null });
  });

  it("runs /clear on the pinned pane once the runtime proved it", async () => {
    publishClearSupport({ supported: true, reason: null });

    const created = "conversation-cleared";
    const { ports, opened, create } = harness(() =>
      Promise.resolve({
        status: "created",
        agentId: PINNED_AGENT,
        conversationId: created,
        reused: false,
      }),
    );
    const sink = await mountPinned(ports);

    expect(sink.commands?.supports("clear")).toBe(true);

    let reply: Reply | undefined;
    await act(async () => {
      reply = await sink.commands?.run("clear", "");
    });

    expect(create).toHaveBeenCalledExactlyOnceWith(PINNED_AGENT);
    expect(opened).toEqual([{ agentId: PINNED_AGENT, conversationId: created }]);
    expect(reply).toEqual({ kind: "completed", output: null });
  });

  it("reads history for the pane's own pair", async () => {
    const { ports } = harness();
    const readHistory = vi.fn(
      (_target: { agentId: string; conversationId: string }, _before: string | null) =>
        Promise.resolve<ConversationHistoryReply>({
          blocks: [],
          hasMore: false,
          cursor: null,
          error: null,
        }),
    );
    const sink = await mountPinned({ ...ports, readHistory });

    let reply: Reply | undefined;
    await act(async () => {
      reply = await sink.commands?.run("messages history", "");
    });

    expect(readHistory).toHaveBeenCalledExactlyOnceWith(
      { agentId: PINNED_AGENT, conversationId: PINNED_CONVERSATION },
      null,
    );
    expect(reply).toEqual({ kind: "completed", output: null });
  });

  it("keeps working when the window moves away and back to its own agent", async () => {
    const { ports, window } = harness();
    const sink = await mountPinned(ports);

    /** Press `/session id` and read what the page would draw. */
    async function press(): Promise<Reply | undefined> {
      let reply: Reply | undefined;
      await act(async () => {
        reply = await sink.commands?.run("session id", "");
      });

      return reply;
    }

    expect(await press()).toEqual({ kind: "completed", output: PINNED_CONVERSATION });

    window.agent = "agent-gamma";
    expect(await press()).toEqual({ kind: "completed", output: PINNED_CONVERSATION });

    window.agent = OWNER;
    expect(await press()).toEqual({ kind: "completed", output: PINNED_CONVERSATION });
  });

  it("keeps the pane's target after the window showed its agent and moved away", async () => {
    const { ports, opened, window } = harness();
    let release: ((outcome: WorkspaceCreateOutcome) => void) | undefined;
    const create = vi.fn(
      () =>
        new Promise<WorkspaceCreateOutcome>((resolve) => {
          release = resolve;
        }),
    );
    // The edge the window's agent cannot judge: this pane is pinned, and the
    // window happens to show the same agent when the command is pressed.
    window.agent = PINNED_AGENT;

    const sink = await mountPinned({ ...ports, create });

    let reply: Reply | undefined;
    await act(async () => {
      const running = sink.commands?.run("new", "");

      // The window moves while the create travels, as it would on a switch.
      window.agent = OWNER;
      release?.({
        status: "created",
        agentId: PINNED_AGENT,
        conversationId: "conversation-after-move",
        reused: false,
      });
      reply = await running;
    });

    expect(create).toHaveBeenCalledExactlyOnceWith(PINNED_AGENT);
    expect(opened).toEqual([{ agentId: PINNED_AGENT, conversationId: "conversation-after-move" }]);
    expect(reply).toEqual({ kind: "completed", output: null });
  });

  it("still reports a following pane's late create as unestablished", async () => {
    const { ports, opened, window } = harness();
    let release: ((outcome: WorkspaceCreateOutcome) => void) | undefined;
    const create = vi.fn(
      () =>
        new Promise<WorkspaceCreateOutcome>((resolve) => {
          release = resolve;
        }),
    );
    const sink = await mount({ ports: { ...ports, create } });

    let reply: Reply | undefined;
    await act(async () => {
      const running = sink.commands?.run("new", "");

      // The reader moves the window while the create travels.
      window.agent = "agent-gamma";
      release?.({
        status: "created",
        agentId: OWNER,
        conversationId: "conversation-late",
        reused: false,
      });
      reply = await running;
    });

    expect(create).toHaveBeenCalledExactlyOnceWith(OWNER);
    expect(opened).toEqual([]);
    expect(reply).toEqual({ kind: "unknown" });
  });
});

/**
 * A pinned pane's write verbs, from the line a reader actually types.
 *
 * The command slot is the seam the conversation page reads, so mounting the
 * registered page under the transport host is what makes these cases an entry
 * test rather than a runner test. The window shows the pane's own agent when the
 * command is pressed and moves while the write travels: the only fact that can
 * keep the pane's target then is the host's statement that this pane is pinned.
 */
describe("a pinned pane's write commands from the conversation entry", () => {
  /** The agent the pinned pane's conversation belongs to. */
  const PINNED_AGENT = "agent-beta";
  /** The conversation the pinned pane shows. */
  const PINNED_CONVERSATION = "conversation-pinned";
  /** The branch the fake write handle reports. */
  const BRANCH = { agentId: PINNED_AGENT, conversationId: "branch-b" } as const;

  /** The props the frame hands every page instance. */
  const PAGE_PROPS: PageProps = {
    instanceId: "pane-b",
    params: {},
    active: true,
    visible: true,
    setTitle: () => undefined,
    setBadge: () => undefined,
    openPage: () => "next",
    close: () => undefined,
  };

  /** A feed with no history: these cases only type a command. */
  const FEED: ConversationFeedValue = {
    status: "ready",
    blocks: [],
    hasMore: false,
    loadOlder: async () => undefined,
    reload: async () => undefined,
    error: null,
  };

  /** A live store with nothing arriving. */
  function idleLive(): LiveFeedValue {
    return {
      blocks: [],
      streaming: false,
      late: 0,
      apply: () => undefined,
      reset: () => undefined,
    };
  }

  /** A bridge that answers the draft channels and nothing else. */
  function draftBridge(): TransportBridge {
    return {
      invoke: vi.fn(async (channel: string) => {
        if (channel === BRIDGE_CHANNEL_NAMES.draftRead) return { text: "" };
        if (channel === BRIDGE_CHANNEL_NAMES.draftWrite) return { ok: true };

        return { ok: false, code: "NOT_READY" };
      }),
    };
  }

  /** A promise a case settles by hand, so the window can move mid-request. */
  function deferred<T>(): {
    readonly promise: Promise<T>;
    readonly resolve: (value: T) => void;
  } {
    let settle: (value: T) => void = () => undefined;
    const promise = new Promise<T>((resolve) => {
      settle = resolve;
    });

    return { promise, resolve: (value) => settle(value) };
  }

  /** The pane's write handle, with the verbs a case settles by hand. */
  function fakeIo(
    overrides: Partial<WorkspaceConversationCommandIo>,
  ): WorkspaceConversationCommandIo {
    return {
      rename: async (target, title) => ({ status: "renamed", target, title }),
      fork: async (parent) => ({ status: "forked", parent, branch: BRANCH, title: null }),
      btw: async (parent) => ({ status: "sent", parent, branch: BRANCH, title: null }),
      isWriting: () => false,
      dispose: () => undefined,
      ...overrides,
    };
  }

  /** Mount the registered page under the host that supplies this pane's slot. */
  function mountPinnedPage(ports: SessionCommandPorts): void {
    render(
      <LocaleProvider locale="en">
        <ConversationFeedProvider value={FEED}>
          <LiveFeedProvider value={idleLive()}>
            <ConversationTransportHost
              bridge={draftBridge()}
              selected
              conversationId={PINNED_CONVERSATION}
              agentId={PINNED_AGENT}
              draftHome={DRAFT_HOME}
              tabId="pane-b"
              sessionCommands={ports}
            >
              <desktopConversationPage.component {...PAGE_PROPS} />
            </ConversationTransportHost>
          </LiveFeedProvider>
        </ConversationFeedProvider>
      </LocaleProvider>,
    );
  }

  /** Type one command line and submit it, the way the reader does. */
  async function submit(line: string): Promise<void> {
    const input = screen.getByTestId("composer-input") as HTMLTextAreaElement;

    await act(async () => {
      input.dispatchEvent(new Event("focus", { bubbles: true }));
    });

    // The draft is controlled, so the prototype setter is what makes the
    // element look changed to the page's own change handler.
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;

      setter?.call(input, line);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
  }

  /** One mounted pinned pane, with the window and the opened targets it records. */
  function mountWriteCase(io: WorkspaceConversationCommandIo): Harness {
    const shell = harness();
    const ports: SessionCommandPorts = {
      ...shell.ports,
      conversationIo: () => io,
    };

    // The window happens to show the pinned pane's own agent at press time.
    shell.window.agent = PINNED_AGENT;
    mountPinnedPage(ports);

    return shell;
  }

  it("renames the pane's conversation and reports the completion", async () => {
    const renamed = deferred<Awaited<ReturnType<WorkspaceConversationCommandIo["rename"]>>>();
    const rename = vi.fn(
      (_target: { readonly agentId: string; readonly conversationId: string }, _title: string) =>
        renamed.promise,
    );
    const shell = mountWriteCase(fakeIo({ rename }));

    await submit("/session rename Weekly sync");
    await waitFor(() => expect(rename).toHaveBeenCalled());

    // The window moves while the write travels.
    shell.window.agent = OWNER;
    await act(async () => {
      renamed.resolve({
        status: "renamed",
        target: { agentId: PINNED_AGENT, conversationId: PINNED_CONVERSATION },
        title: "Weekly sync",
      });
    });

    expect(rename).toHaveBeenCalledExactlyOnceWith(
      { agentId: PINNED_AGENT, conversationId: PINNED_CONVERSATION },
      "Weekly sync",
    );
    // The receipt, not just the request: an unknown answer would leave a line
    // the reader cannot act on and keep the draft they already spent.
    await waitFor(() => expect(screen.getByText("Command completed.")).toBeTruthy());
  });

  it("forks the pane's conversation and opens the branch", async () => {
    const forked = deferred<Awaited<ReturnType<WorkspaceConversationCommandIo["fork"]>>>();
    const fork = vi.fn(() => forked.promise);
    const shell = mountWriteCase(fakeIo({ fork }));

    await submit("/fork");
    await waitFor(() => expect(fork).toHaveBeenCalled());

    shell.window.agent = OWNER;
    await act(async () => {
      forked.resolve({
        status: "forked",
        parent: { agentId: PINNED_AGENT, conversationId: PINNED_CONVERSATION },
        branch: BRANCH,
        title: null,
      });
    });

    expect(fork).toHaveBeenCalledExactlyOnceWith({
      agentId: PINNED_AGENT,
      conversationId: PINNED_CONVERSATION,
    });
    expect(shell.opened).toEqual([BRANCH]);
    await waitFor(() => expect(screen.getByText("Command completed.")).toBeTruthy());
  });

  it("asks the pane's branch-and-ask question and opens the branch", async () => {
    const asked = deferred<Awaited<ReturnType<WorkspaceConversationCommandIo["btw"]>>>();
    const btw = vi.fn(
      (_target: { agentId: string; conversationId: string }, _text: string) => asked.promise,
    );
    const shell = mountWriteCase(fakeIo({ btw }));

    await submit("/btw what does --force do");
    await waitFor(() => expect(btw).toHaveBeenCalled());

    shell.window.agent = OWNER;
    await act(async () => {
      asked.resolve({
        status: "sent",
        parent: { agentId: PINNED_AGENT, conversationId: PINNED_CONVERSATION },
        branch: BRANCH,
        title: null,
      });
    });

    expect(btw).toHaveBeenCalledExactlyOnceWith(
      { agentId: PINNED_AGENT, conversationId: PINNED_CONVERSATION },
      "what does --force do",
    );
    expect(shell.opened).toEqual([BRANCH]);
    await waitFor(() => expect(screen.getByText("Command completed.")).toBeTruthy());
  });
});
