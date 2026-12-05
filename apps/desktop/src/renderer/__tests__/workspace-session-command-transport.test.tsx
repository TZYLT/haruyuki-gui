// @vitest-environment jsdom
/**
 * The session commands a Desktop page can run, in one confirmed binding.
 *
 * What these cases pin is the mapping a reader sees, not a helper: which paths a
 * window advertises, what each one does to the frame, and which answer keeps the
 * input exactly where it was. The binding facts are supplied the way the host
 * supplies them, so a case can move the window's agent and watch a late answer
 * become "unestablished" instead of landing in another workspace.
 *
 * The refusal cases are the other half of every command: a create that produced
 * nothing, a resume target that names another agent, and a read that threw all end
 * without navigating, which is what leaves the reader's draft for them to fix.
 */

import { render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import type { ReloadCommandResult } from "@haruyuki/ui";

import type { ConversationHistoryReply } from "../../shared/bridge.js";
import {
  buildConversationCommandTransport,
  runSessionCommand,
  SessionCommandProvider,
  sessionCommandAvailability,
  useSessionCommandPorts,
  sessionCommandPortsWithConversationIo,
  type SessionBtwReply,
  type SessionCommandBinding,
  type SessionCommandPorts,
} from "../workspace-session-command-transport.js";
import type { WorkspaceConversationCommandIo } from "../workspace-conversation-command-io.js";
import type {
  WorkspaceCreateOutcome,
  WorkspaceResumeOutcome,
} from "../workspace-session-commands.js";

/** The binding every case starts from: one home, one activation, one pair. */
function binding(overrides: Partial<SessionCommandBinding> = {}): SessionCommandBinding {
  return {
    homeId: "dh-0123456789abcdef",
    connectionGeneration: "3",
    agentId: "agent-alpha",
    conversationId: "conversation-1",
    ...overrides,
  };
}

/** One empty history page. */
const EMPTY_HISTORY: ConversationHistoryReply = {
  blocks: [],
  hasMore: false,
  cursor: null,
  error: null,
};

/** What one case's window recorded while a command ran. */
interface Harness {
  readonly ports: SessionCommandPorts;
  readonly opened: { readonly agentId: string; readonly conversationId: string }[];
  /** The agent the window shows; a case moves it to mean "the reader switched". */
  readonly state: { agent: string | null };
}

/**
 * Build the window's verbs over recorded answers.
 *
 * @param answers the per-command answers this case wires
 * @returns the verbs and what they recorded
 */
function harness(
  answers: {
    create?: (agentId: string) => Promise<WorkspaceCreateOutcome>;
    resume?: (query: string | null) => Promise<WorkspaceResumeOutcome>;
    readHistory?: (
      target: { readonly agentId: string; readonly conversationId: string },
      before: string | null,
    ) => Promise<ConversationHistoryReply>;
    rename?: (
      target: { agentId: string; conversationId: string },
      title: string,
    ) => Promise<ReloadCommandResult>;
    fork?: (target: {
      agentId: string;
      conversationId: string;
    }) => Promise<Awaited<ReturnType<NonNullable<SessionCommandPorts["fork"]>>>>;
    btw?: (
      target: { agentId: string; conversationId: string },
      question: string,
    ) => Promise<SessionBtwReply>;
  } = {},
): Harness {
  const opened: Harness["opened"] = [];
  const state: Harness["state"] = { agent: "agent-alpha" };

  const ports: SessionCommandPorts = {
    create:
      answers.create ??
      (() =>
        Promise.resolve({
          status: "created",
          agentId: "agent-alpha",
          conversationId: "conversation-2",
          reused: false,
        })),
    resume:
      answers.resume ??
      (() =>
        Promise.resolve({
          status: "resolved",
          target: { agentId: "agent-alpha", conversationId: "conversation-2" },
          title: "Weekly sync",
        })),
    open: (target) => {
      opened.push(target);
    },
    readHistory: answers.readHistory ?? (() => Promise.resolve(EMPTY_HISTORY)),
    currentAgentId: () => state.agent,
    ...(answers.rename === undefined ? {} : { rename: answers.rename }),
    ...(answers.fork === undefined ? {} : { fork: answers.fork }),
    ...(answers.btw === undefined ? {} : { btw: answers.btw }),
  };

  return { ports, opened, state };
}

describe("the paths a Desktop window advertises", () => {
  it("offers only the commands it can perform here", () => {
    const { ports } = harness();
    const advertised = sessionCommandAvailability(ports, binding());

    expect([...advertised].sort()).toEqual(["messages history", "new", "resume", "session id"]);
  });

  it("does not advertise a hidden compatibility word or an unwired one", () => {
    const { ports } = harness();

    for (const path of ["clear", "messages clear", "session rename", "fork", "btw"]) {
      expect(sessionCommandAvailability(ports, binding()).has(path)).toBe(false);
    }
  });

  it("advertises rename and fork only when the window wired their adapter", () => {
    const { ports } = harness({
      rename: () => Promise.resolve({ kind: "completed", output: null }),
      fork: () => Promise.resolve({ kind: "forked", conversationId: "branch-1" }),
      btw: () =>
        Promise.resolve({
          kind: "sent",
          branch: { agentId: "agent-alpha", conversationId: "branch-1" },
        }),
    });

    const advertised = sessionCommandAvailability(ports, binding());

    expect(advertised.has("session rename")).toBe(true);
    expect(advertised.has("fork")).toBe(true);
    expect(advertised.has("btw")).toBe(true);
  });

  it("needs a bound conversation for the commands that act on the page's own", () => {
    const { ports } = harness();
    const advertised = sessionCommandAvailability(ports, binding({ conversationId: null }));

    expect(advertised.has("new")).toBe(true);
    expect(advertised.has("resume")).toBe(true);
    expect(advertised.has("session id")).toBe(false);
    expect(advertised.has("messages history")).toBe(false);
  });

  it("keeps the host's binding key verbatim", () => {
    const transport = buildConversationCommandTransport({
      binding: binding(),
      ports: harness().ports,
      scopeKey: "the-host-key",
    });

    expect(transport.scopeKey).toBe("the-host-key");
    expect(transport.supports("new")).toBe(true);
    expect(transport.supports("clear")).toBe(false);
  });
});

describe("/new", () => {
  it("creates for the bound agent and opens the conversation it answered", async () => {
    const create = vi.fn(async () => ({
      status: "created" as const,
      agentId: "agent-alpha",
      conversationId: "conversation-2",
      reused: false,
    }));
    const { ports, opened } = harness({ create });

    const reply = await runSessionCommand("new", "", binding(), ports);

    expect(create).toHaveBeenCalledExactlyOnceWith("agent-alpha");
    expect(opened).toEqual([{ agentId: "agent-alpha", conversationId: "conversation-2" }]);
    // A completion is the only answer that lets the page consume the line: the
    // new conversation's draft slot is separate, so nothing carries over.
    expect(reply).toEqual({ kind: "completed", output: null });
  });

  it("keeps the input when the create produced nothing", async () => {
    const { ports, opened } = harness({
      create: () =>
        Promise.resolve({ status: "refused", agentId: "agent-alpha", code: "in-flight" }),
    });

    const reply = await runSessionCommand("new", "", binding(), ports);

    expect(opened).toEqual([]);
    expect(reply).toEqual({ kind: "refused", reason: null });
  });

  it("says the outcome is unestablished when the create may have happened", async () => {
    const { ports, opened } = harness({
      create: () =>
        Promise.resolve({ status: "unknown", agentId: "agent-alpha", code: "uncertain" }),
    });

    const reply = await runSessionCommand("new", "", binding(), ports);

    expect(opened).toEqual([]);
    expect(reply).toEqual({ kind: "unknown" });
  });

  it("does not open a conversation created for an agent the reader left", async () => {
    const { ports, opened, state } = harness();

    state.agent = "agent-beta";

    const reply = await runSessionCommand("new", "", binding(), ports);

    expect(opened).toEqual([]);
    expect(reply).toEqual({ kind: "unknown" });
  });
});

describe("/resume", () => {
  it("opens the confirmed target the listing read back", async () => {
    const resume = vi.fn(async () => ({
      status: "resolved" as const,
      target: { agentId: "agent-alpha", conversationId: "conversation-2" },
      title: "Weekly sync",
    }));
    const { ports, opened } = harness({ resume });

    const reply = await runSessionCommand("resume", "conversation-2", binding(), ports);

    expect(resume).toHaveBeenCalledExactlyOnceWith("conversation-2", "agent-alpha");
    expect(opened).toEqual([{ agentId: "agent-alpha", conversationId: "conversation-2" }]);
    expect(reply).toEqual({ kind: "completed", output: null });
  });

  it("names the pane binding's own agent to the listing", async () => {
    const resume = vi.fn(async (_query: string | null, _agentId?: string | null) => ({
      status: "resolved" as const,
      target: { agentId: "agent-beta", conversationId: "conversation-9" },
      title: null,
    }));
    const { ports, opened, state } = harness({ resume });

    state.agent = "agent-beta";

    const reply = await runSessionCommand("resume", "", binding({ agentId: "agent-beta" }), ports);

    // The pane's binding, not the window's rail, is the scope the listing is
    // read under: the transport must forward it rather than silently dropping
    // the second argument.
    expect(resume).toHaveBeenCalledExactlyOnceWith(null, "agent-beta");
    expect(opened).toEqual([{ agentId: "agent-beta", conversationId: "conversation-9" }]);
    expect(reply).toEqual({ kind: "completed", output: null });
  });

  it("never opens another agent's conversation", async () => {
    const { ports, opened } = harness({
      resume: () =>
        Promise.resolve({
          status: "resolved",
          target: { agentId: "agent-beta", conversationId: "conversation-9" },
          title: null,
        }),
    });

    const reply = await runSessionCommand("resume", "conversation-9", binding(), ports);

    expect(opened).toEqual([]);
    expect(reply).toEqual({ kind: "refused", reason: null });
  });

  it("keeps the input when the argument names nothing the listing holds", async () => {
    const { ports, opened } = harness({
      resume: () =>
        Promise.resolve({
          status: "not-found",
          agentId: "agent-alpha",
          conversationId: "conversation-404",
        }),
    });

    const reply = await runSessionCommand("resume", "conversation-404", binding(), ports);

    expect(opened).toEqual([]);
    expect(reply).toEqual({ kind: "refused", reason: null });
  });

  it("names the ids a bare request lists instead of opening one", async () => {
    const { ports, opened } = harness({
      resume: () =>
        Promise.resolve({
          status: "choices",
          agentId: "agent-alpha",
          rows: [
            { agentId: "agent-alpha", conversationId: "conversation-1", title: "One" },
            { agentId: "agent-alpha", conversationId: "conversation-2", title: "Two" },
          ],
          hasMore: false,
        }),
    });

    const reply = await runSessionCommand("resume", "", binding(), ports);

    expect(opened).toEqual([]);
    expect(reply).toEqual({ kind: "completed", output: "conversation-1, conversation-2" });
  });

  it("passes the listing's own refusal sentence through", async () => {
    const { ports } = harness({
      resume: () =>
        Promise.resolve({
          status: "refused",
          agentId: "agent-alpha",
          code: "read-refused",
          reason: "the engine refused the listing",
        }),
    });

    await expect(runSessionCommand("resume", "", binding(), ports)).resolves.toEqual({
      kind: "refused",
      reason: "the engine refused the listing",
    });
  });

  it("reports no answer as unestablished rather than as a refusal", async () => {
    const { ports } = harness({
      resume: () =>
        Promise.resolve({ status: "unknown", agentId: "agent-alpha", code: "transport" }),
    });

    await expect(runSessionCommand("resume", "", binding(), ports)).resolves.toEqual({
      kind: "unknown",
    });
  });
});

describe("/session id", () => {
  it("answers the host's confirmed conversation id", async () => {
    const reply = await runSessionCommand("session id", "", binding(), harness().ports);

    expect(reply).toEqual({ kind: "completed", output: "conversation-1" });
  });

  it("refuses when the page shows no conversation", async () => {
    const reply = await runSessionCommand(
      "session id",
      "",
      binding({ conversationId: null }),
      harness().ports,
    );

    expect(reply).toEqual({ kind: "refused", reason: null });
  });

  it("reports unestablished after the reader moved", async () => {
    const { ports, state } = harness();

    state.agent = "agent-beta";

    await expect(runSessionCommand("session id", "", binding(), ports)).resolves.toEqual({
      kind: "unknown",
    });
  });
});

describe("/messages history", () => {
  it("reads the bound pair rather than anything the input said", async () => {
    const readHistory = vi.fn(
      (_target: { agentId: string; conversationId: string }, _before: string | null) =>
        Promise.resolve(EMPTY_HISTORY),
    );
    const { ports } = harness({ readHistory });

    const reply = await runSessionCommand("messages history", "ignored", binding(), ports);

    expect(readHistory).toHaveBeenCalledExactlyOnceWith(
      { agentId: "agent-alpha", conversationId: "conversation-1" },
      null,
    );
    expect(reply).toEqual({ kind: "completed", output: null });
  });

  it("shows the engine's own words when the read was refused", async () => {
    const { ports } = harness({
      readHistory: () => Promise.resolve({ ...EMPTY_HISTORY, error: "the engine is busy" }),
    });

    await expect(runSessionCommand("messages history", "", binding(), ports)).resolves.toEqual({
      kind: "refused",
      reason: "the engine is busy",
    });
  });

  it("reports a call that threw as nobody answering", async () => {
    const { ports } = harness({ readHistory: () => Promise.reject(new Error("dropped")) });

    await expect(runSessionCommand("messages history", "", binding(), ports)).resolves.toEqual({
      kind: "unknown",
    });
  });
});

describe("the optional rename and fork adapters", () => {
  it("renames the bound conversation with the title as typed", async () => {
    const rename = vi.fn(async () => ({ kind: "completed" as const, output: null }));
    const { ports } = harness({ rename });

    const reply = await runSessionCommand(
      "session rename",
      "  weekly sync planning  ",
      binding(),
      ports,
    );

    expect(rename).toHaveBeenCalledExactlyOnceWith(
      { agentId: "agent-alpha", conversationId: "conversation-1" },
      "weekly sync planning",
    );
    expect(reply).toEqual({ kind: "completed", output: null });
  });

  it("opens the branch a fork reported", async () => {
    const fork = vi.fn(async () => ({ kind: "forked" as const, conversationId: "branch-1" }));
    const { ports, opened } = harness({ fork });

    const reply = await runSessionCommand("fork", "", binding(), ports);

    expect(fork).toHaveBeenCalledExactlyOnceWith({
      agentId: "agent-alpha",
      conversationId: "conversation-1",
    });
    expect(opened).toEqual([{ agentId: "agent-alpha", conversationId: "branch-1" }]);
    expect(reply).toEqual({ kind: "completed", output: null });
  });

  it("keeps the input when the fork was refused", async () => {
    const { ports, opened } = harness({
      fork: () => Promise.resolve({ kind: "refused", reason: "nothing to branch" }),
    });

    await expect(runSessionCommand("fork", "", binding(), ports)).resolves.toEqual({
      kind: "refused",
      reason: "nothing to branch",
    });
    expect(opened).toEqual([]);
  });

  it("refuses both when the window wired no adapter", async () => {
    const { ports } = harness();

    await expect(runSessionCommand("session rename", "x", binding(), ports)).resolves.toEqual({
      kind: "refused",
      reason: null,
    });
    await expect(runSessionCommand("fork", "", binding(), ports)).resolves.toEqual({
      kind: "refused",
      reason: null,
    });
    await expect(runSessionCommand("btw", "why", binding(), ports)).resolves.toEqual({
      kind: "refused",
      reason: null,
    });
  });
});

describe("/btw", () => {
  it("asks in the branch the fork reported, never in the parent", async () => {
    const btw = vi.fn(async () => ({
      kind: "sent" as const,
      branch: { agentId: "agent-alpha", conversationId: "branch-1" },
    }));
    const { ports, opened } = harness({ btw });

    const reply = await runSessionCommand("btw", "  why is the sky blue  ", binding(), ports);

    expect(btw).toHaveBeenCalledExactlyOnceWith(
      { agentId: "agent-alpha", conversationId: "conversation-1" },
      "why is the sky blue",
    );
    expect(opened).toEqual([{ agentId: "agent-alpha", conversationId: "branch-1" }]);
    expect(reply).toEqual({ kind: "completed", output: null });
  });

  it("opens the branch it created even when the question did not leave", async () => {
    const { ports, opened } = harness({
      btw: () =>
        Promise.resolve({
          kind: "failed" as const,
          branch: { agentId: "agent-alpha", conversationId: "branch-1" },
          reason: "the send was refused",
        }),
    });

    await expect(runSessionCommand("btw", "why", binding(), ports)).resolves.toEqual({
      kind: "refused",
      reason: "the send was refused",
    });
    // Recoverable, not repeated: the branch exists, so the reader can ask there.
    expect(opened).toEqual([{ agentId: "agent-alpha", conversationId: "branch-1" }]);
  });

  it("keeps the reader where they are when no branch was created", async () => {
    const { ports, opened } = harness({
      btw: () => Promise.resolve({ kind: "failed" as const, branch: null, reason: null }),
    });

    await expect(runSessionCommand("btw", "why", binding(), ports)).resolves.toEqual({
      kind: "refused",
      reason: null,
    });
    expect(opened).toEqual([]);
  });

  it("does not navigate when the outcome of a launched branch is unestablished", async () => {
    const { ports, opened } = harness({
      btw: () =>
        Promise.resolve({
          kind: "unknown" as const,
          branch: { agentId: "agent-alpha", conversationId: "branch-1" },
        }),
    });

    await expect(runSessionCommand("btw", "why", binding(), ports)).resolves.toEqual({
      kind: "unknown",
    });
    // The branch is where the reader can read the result back, so opening it is
    // not a claim that the send landed.
    expect(opened).toEqual([{ agentId: "agent-alpha", conversationId: "branch-1" }]);
  });

  it("does not follow a branch opened after the reader switched agents", async () => {
    const { ports, opened, state } = harness({
      btw: vi.fn(async () => {
        state.agent = "agent-beta";

        return {
          kind: "sent" as const,
          branch: { agentId: "agent-alpha", conversationId: "branch-1" },
        };
      }),
    });

    await expect(runSessionCommand("btw", "why", binding(), ports)).resolves.toEqual({
      kind: "unknown",
    });
    expect(opened).toEqual([]);
  });
});

describe("the conversation write verbs", () => {
  /**
   * A write handle over recorded answers.
   *
   * @param answers the three verbs this case wires
   * @returns the handle and its recorders
   */
  function fakeIo(
    answers: Partial<WorkspaceConversationCommandIo> = {},
  ): WorkspaceConversationCommandIo {
    return {
      rename:
        answers.rename ??
        (async () => ({
          status: "renamed" as const,
          target: { agentId: "agent-alpha", conversationId: "conversation-1" },
          title: "New",
        })),
      fork:
        answers.fork ??
        (async () => ({
          status: "forked" as const,
          parent: { agentId: "agent-alpha", conversationId: "conversation-1" },
          branch: { agentId: "agent-alpha", conversationId: "branch-1" },
          title: null,
        })),
      btw:
        answers.btw ??
        (async () => ({
          status: "sent" as const,
          parent: { agentId: "agent-alpha", conversationId: "conversation-1" },
          branch: { agentId: "agent-alpha", conversationId: "branch-1" },
          title: null,
        })),
      isWriting: () => false,
      dispose: () => undefined,
    };
  }

  it("maps a proved rename to a completion and passes a refusal through", async () => {
    const refusedIo = fakeIo({
      rename: async () => ({
        status: "refused",
        agentId: "agent-alpha",
        code: "bad-title",
        reason: "Use a shorter title.",
      }),
    });

    const completed = await runSessionCommand(
      "session rename",
      "New",
      binding(),
      fakePortsWith(fakeIo()),
    );
    const refused = await runSessionCommand(
      "session rename",
      "New",
      binding(),
      fakePortsWith(refusedIo),
    );

    expect(completed).toEqual({ kind: "completed", output: null });
    expect(refused).toEqual({ kind: "refused", reason: "Use a shorter title." });
  });

  it("maps an unproved rename to unestablished, never a refusal", async () => {
    const io = fakeIo({
      rename: async () => ({
        status: "unknown",
        agentId: "agent-alpha",
        code: "unproven",
        reason: null,
      }),
    });

    await expect(
      runSessionCommand("session rename", "New", binding(), fakePortsWith(io)),
    ).resolves.toEqual({ kind: "unknown" });
  });

  it("opens the branch a proved fork named", async () => {
    const { ports, opened } = harness();
    const io = fakeIo();
    const wired = sessionCommandPortsWithConversationIo(ports, io);

    const reply = await runSessionCommand("fork", "", binding(), wired);

    expect(reply).toEqual({ kind: "completed", output: null });
    expect(opened).toEqual([{ agentId: "agent-alpha", conversationId: "branch-1" }]);
  });

  it("maps a refused fork with the module's own sentence", async () => {
    const io = fakeIo({
      fork: async () => ({
        status: "refused",
        agentId: "agent-alpha",
        code: "in-flight",
        reason: null,
      }),
    });

    await expect(runSessionCommand("fork", "", binding(), fakePortsWith(io))).resolves.toEqual({
      kind: "refused",
      reason: null,
    });
  });

  it("carries the branch of a branch-and-ask that failed after the fork", async () => {
    const { ports, opened } = harness();
    const io = fakeIo({
      btw: async () => ({
        status: "failed",
        stage: "send",
        parent: { agentId: "agent-alpha", conversationId: "conversation-1" },
        branch: { agentId: "agent-alpha", conversationId: "branch-1" },
        code: "send-refused",
        reason: "The send was refused.",
      }),
    });

    const reply = await runSessionCommand(
      "btw",
      "why",
      binding(),
      sessionCommandPortsWithConversationIo(ports, io),
    );

    expect(reply).toEqual({ kind: "refused", reason: "The send was refused." });
    expect(opened).toEqual([{ agentId: "agent-alpha", conversationId: "branch-1" }]);
  });

  it("carries the branch of an unconfirmed branch-and-ask", async () => {
    const { ports, opened } = harness();
    const io = fakeIo({
      btw: async () => ({
        status: "unknown",
        stage: "send",
        parent: null,
        branch: { agentId: "agent-alpha", conversationId: "branch-1" },
        code: "send-unconfirmed",
        reason: null,
      }),
    });

    const reply = await runSessionCommand(
      "btw",
      "why",
      binding(),
      sessionCommandPortsWithConversationIo(ports, io),
    );

    expect(reply).toEqual({ kind: "unknown" });
    expect(opened).toEqual([{ agentId: "agent-alpha", conversationId: "branch-1" }]);
  });

  it("advertises the three write paths once the handle is wired", () => {
    const wired = sessionCommandPortsWithConversationIo(harness().ports, fakeIo());
    const advertised = sessionCommandAvailability(wired, binding());

    expect(advertised.has("session rename")).toBe(true);
    expect(advertised.has("fork")).toBe(true);
    expect(advertised.has("btw")).toBe(true);
  });

  /** @param io a write handle @returns ports carrying it without a separate mapping step */
  function fakePortsWith(io: WorkspaceConversationCommandIo): SessionCommandPorts {
    return sessionCommandPortsWithConversationIo(harness().ports, io);
  }
});

/** A probe that reads the verbs a page subtree would read. */ function PortsProbe({
  onRead,
}: {
  readonly onRead: (ports: unknown) => void;
}): ReactElement {
  onRead(useSessionCommandPorts());

  return <span>probe</span>;
}

describe("the window's provider", () => {
  it("hands the verbs down and answers null outside", () => {
    const { ports } = harness();
    const inside = vi.fn();
    const outside = vi.fn();

    render(
      <SessionCommandProvider ports={ports}>
        <PortsProbe onRead={inside} />
      </SessionCommandProvider>,
    );
    expect(inside).toHaveBeenLastCalledWith(ports);

    render(<PortsProbe onRead={outside} />);
    expect(outside).toHaveBeenLastCalledWith(null);
    expect(screen.getAllByText("probe")).toHaveLength(2);
  });
});
