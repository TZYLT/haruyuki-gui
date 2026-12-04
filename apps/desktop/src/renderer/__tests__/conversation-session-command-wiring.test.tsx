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
 * store will file a receipt under. A page that cannot name its owner is offered no
 * commands at all, which is the refusal the shared layer draws on its own.
 */

import { act, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { conversationCommandScopeKey, useConversationTransport } from "@haruyuki/ui";

import type { ConversationHistoryReply } from "../../shared/bridge.js";
import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import { ConversationTransportHost, type TransportBridge } from "../conversation-transport-host.js";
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

  return {
    opened,
    create: createSpy,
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
      currentAgentId: () => OWNER,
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
}): Promise<Received> {
  const sink: Received = { commands: undefined };
  const bridge = makeBridge();

  render(
    <ConversationTransportHost
      bridge={bridge}
      conversationId={CONVERSATION}
      agentId={props.agentId === undefined ? OWNER : props.agentId}
      draftHome={DRAFT_HOME}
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

  it("offers no commands when the window resolved no owner", async () => {
    const { ports } = harness();
    const sink = await mount({ ports, agentId: null });

    expect(sink.commands).toBeUndefined();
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
