/**
 * The wiring between the session verbs and the editor: the seams the session
 * module cannot own.
 *
 * The session module's own behaviour is graded next to it; this file grades the
 * adapters. Every case asserts what actually left the adapter -- the argument
 * the create entry received, the rows the picker was offered, the target the
 * sender bound, and the reply the panel channel carries -- because each of those
 * is a place where a plausible-looking adapter writes into the wrong
 * conversation.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import {
  AGENT_A_ID,
  DEFAULT_CONVERSATION_ID,
  answered,
  refused,
} from "./support/workspace-fixtures.js";
import type { PanelCommandScope } from "../../shared/panel-command-messages.js";
import type {
  ConversationActions,
  ForkResult,
  RenameResult,
} from "../workspace-conversation-actions.js";
import type {
  SessionResumeRow,
  SessionTarget,
  WorkspaceSessionCommands,
} from "../workspace-session-commands.js";
import type { WorkspaceCommandOutcome } from "../workspace-commands.js";
import {
  createSessionPanelDispatch,
  createWorkspaceSessionCommandWiring,
  sessionCommandOfPath,
  type SessionPanelDispatch,
  type SessionWiringRuntime,
  type WorkspaceSessionDispatcher,
} from "../workspace-session-command-wiring.js";

/** The editor module the wiring imports; only the picker is reachable here. */
vi.mock("vscode", () => ({
  window: {
    showQuickPick: (): Promise<undefined> => Promise.resolve(undefined),
  },
}));

/** The home and child every target in this suite was read under. */
const HOME = "/homes/current";
const GENERATION = 4;

/** The window's focused conversation. */
const FOCUSED = { home: HOME, agentId: AGENT_A_ID, conversationId: "conv-1" } as const;

/** One conversation row the navigation state draws. */
interface Row {
  readonly agentId: string;
  readonly conversationId: string;
  readonly title: string | null;
}

/** What the adapters recorded while one case ran. */
interface Recorded {
  readonly createArgs: unknown[][];
  readonly opens: unknown[];
  readonly renameCalls: { target: unknown; title: string }[];
  readonly forkCalls: unknown[];
  readonly senderTargets: SessionTarget[];
  readonly startCalls: { agentId: string; conversationId: string }[];
  readonly sendCalls: string[];
  refreshes(): number;
}

/** What one case installs over the defaults. */
interface HarnessOptions {
  /** The rows the navigation state holds. */
  readonly rows?: readonly Row[];
  /** What the create entry answers. */
  readonly created?: WorkspaceCommandOutcome;
  /** What the picker answers; the first offered row by default. */
  readonly pick?: (offered: readonly SessionResumeRow[]) => SessionResumeRow | undefined;
  /** The phase the runtime reports. */
  readonly phase?: string;
  /** The selected agent the workspace reports, or `null`. */
  readonly selectedAgent?: string | null;
  /** Whether a focused conversation exists. */
  readonly focused?: boolean;
  /** The pair the sender's bind answers. */
  readonly bound?: { readonly agentId: string; readonly conversationId: string };
  /** How one send answers. */
  readonly sendResult?:
    { readonly ok: true } | { readonly ok: false; readonly code: string; readonly detail: string };
}

/** The wiring under test, its dispatcher and what it recorded. */
interface Harness {
  readonly dispatcher: WorkspaceSessionDispatcher;
  readonly panel: SessionPanelDispatch;
  readonly commands: WorkspaceSessionCommands;
  readonly runtime: SessionWiringRuntime;
  readonly recorded: Recorded;
}

/** The default navigation rows: the primary conversation and two listed ones. */
const ROWS: readonly Row[] = [
  { agentId: AGENT_A_ID, conversationId: DEFAULT_CONVERSATION_ID, title: "Primary" },
  { agentId: AGENT_A_ID, conversationId: "conv-1", title: "Old title" },
  { agentId: AGENT_A_ID, conversationId: "conv-2", title: null },
];

/**
 * Build the wiring over recording seams.
 *
 * @param options what one case overrides
 * @returns the dispatcher, the panel half and the recordings
 */
function harness(options: HarnessOptions = {}): Harness {
  const createArgs: unknown[][] = [];
  const opens: unknown[] = [];
  const renameCalls: { target: unknown; title: string }[] = [];
  const forkCalls: unknown[] = [];
  const senderTargets: SessionTarget[] = [];
  const startCalls: { agentId: string; conversationId: string }[] = [];
  const sendCalls: string[] = [];
  let refreshes = 0;

  const runtime: SessionWiringRuntime = {
    connection: () => ({
      home: HOME,
      generation: GENERATION,
      phase: options.phase ?? "connected",
    }),
    async invoke(_home, call: CommandCall): Promise<CommandReply> {
      if (call.capability !== "conversation.get") {
        return refused("UNKNOWN_COMMAND", `no fixture for ${call.capability}`);
      }

      const id = call.body["conversation_id"];

      return typeof id === "string"
        ? answered({
            conversation: {
              id,
              agent_id: AGENT_A_ID,
              hidden: false,
              summary: "Read back",
            },
          })
        : refused("REJECTED", "the read named no conversation");
    },
  };

  const actions: Pick<ConversationActions, "rename" | "fork"> = {
    async rename(target, title): Promise<RenameResult> {
      renameCalls.push({ target, title });

      return { ok: true, code: "RENAMED", target, title, stale: false };
    },
    async fork(target): Promise<ForkResult> {
      forkCalls.push(target);

      return {
        ok: true,
        code: "FORKED",
        parent: target,
        conversation: { ...target, conversationId: "fork-1" },
        stale: false,
      };
    },
  };

  const commands = {
    async newConversation(...args: unknown[]): Promise<WorkspaceCommandOutcome> {
      createArgs.push(args);

      return (
        options.created ?? {
          kind: "opened",
          target: { home: HOME, agentId: AGENT_A_ID, conversationId: "conv-new" },
        }
      );
    },
    async openConversation(requested?: unknown): Promise<WorkspaceCommandOutcome> {
      opens.push(requested);

      return {
        kind: "opened",
        target: { agentId: AGENT_A_ID, conversationId: "conv-1", title: "Old title" },
      };
    },
  };

  const dispatcher = createWorkspaceSessionCommandWiring({
    runtime,
    actions,
    scopes: {
      current: () => ({
        agentId: options.selectedAgent === undefined ? AGENT_A_ID : options.selectedAgent,
        conversationId: options.focused === false ? null : FOCUSED.conversationId,
      }),
      focused: () =>
        options.focused === false ? null : options.selectedAgent === null ? null : FOCUSED,
      navigation: {
        state: () => ({ rows: options.rows ?? ROWS }),
        async refresh() {
          refreshes += 1;
        },
      },
    },
    commands,
    locale: "en",
    log: () => undefined,
    createSender: (target) => {
      senderTargets.push(target);

      const bound = options.bound ?? {
        agentId: target.agentId,
        conversationId: target.conversationId,
      };

      return {
        async start(known) {
          if (known !== null) startCalls.push({ ...known });

          return {
            ok: true,
            pair: { ...bound },
            createdAgent: false,
          };
        },
        async send(text) {
          sendCalls.push(text);

          if (options.sendResult !== undefined) {
            return options.sendResult.ok
              ? { ok: true, disposition: "started" }
              : {
                  ok: false,
                  code: options.sendResult.code as never,
                  engineText: null,
                  detail: options.sendResult.detail,
                };
          }

          return { ok: true, disposition: "started" };
        },
      };
    },
    ...(options.pick === undefined
      ? {}
      : {
          pick: async (offered) => options.pick?.(offered),
        }),
  });

  return {
    dispatcher,
    panel: createSessionPanelDispatch(dispatcher, runtime),
    commands: dispatcher.commands,
    runtime,
    recorded: {
      createArgs,
      opens,
      renameCalls,
      forkCalls,
      senderTargets,
      startCalls,
      sendCalls,
      refreshes: () => refreshes,
    },
  };
}

/** The binding a page's command channel already checked. */
function scope(overrides: Partial<PanelCommandScope> = {}): PanelCommandScope {
  return { agentId: AGENT_A_ID, conversationId: "conv-1", ...overrides };
}

describe("the create seam", () => {
  it("calls the registered entry with no argument and keeps its conversation", async () => {
    const h = harness();

    const outcome = await h.dispatcher.dispatch("new");

    expect(h.recorded.createArgs).toEqual([[]]);
    expect(outcome).toEqual({
      kind: "created",
      command: "new",
      target: {
        home: HOME,
        agentId: AGENT_A_ID,
        conversationId: "conv-new",
        generation: GENERATION,
      },
      reused: null,
    });
  });

  it("adds no open of its own: the create entry already revealed the conversation", async () => {
    const h = harness();

    await h.dispatcher.dispatch("new");

    expect(h.recorded.opens).toEqual([]);
  });

  it("keeps the create entry's refusal reason key", async () => {
    const h = harness({
      created: {
        kind: "unavailable",
        reason: { code: "WORKSPACE_CREATE_UNAVAILABLE", reasonKey: "page.workspace.createFailed" },
      },
    });

    const outcome = await h.dispatcher.dispatch("new");

    expect(outcome).toMatchObject({
      kind: "refused",
      code: "UNAVAILABLE",
      reasonKey: "page.workspace.createFailed",
      draft: "kept",
    });
  });
});

describe("the resume seams", () => {
  it("offers the tree's rows without the primary conversation", async () => {
    let offered: readonly { readonly conversationId: string }[] = [];
    const h = harness({
      pick: (rows) => {
        offered = rows;

        return rows[1];
      },
    });

    const outcome = await h.dispatcher.dispatch("resume");

    expect(offered.map((row) => row.conversationId)).toEqual(["conv-1", "conv-2"]);
    expect(outcome).toMatchObject({
      kind: "opened",
      command: "resume",
      target: { agentId: AGENT_A_ID, conversationId: "conv-2", generation: GENERATION },
    });
    expect(h.recorded.opens).toEqual([
      { home: HOME, agentId: AGENT_A_ID, conversationId: "conv-2" },
    ]);
  });

  it("draws no picker when the agent has nothing listed", async () => {
    const h = harness({
      rows: [{ agentId: AGENT_A_ID, conversationId: DEFAULT_CONVERSATION_ID, title: null }],
      pick: () => {
        throw new Error("the picker must not open");
      },
    });

    const outcome = await h.dispatcher.dispatch("resume");

    expect(outcome).toMatchObject({ kind: "refused", code: "NO_TARGET" });
  });

  it("treats a dismissed picker as a quiet ending and opens nothing", async () => {
    const h = harness({ pick: () => undefined });

    const outcome = await h.dispatcher.dispatch("resume");

    expect(outcome).toEqual({ kind: "handled", command: "resume", reason: "dismissed" });
    expect(h.recorded.opens).toEqual([]);
  });
});

describe("the write verbs", () => {
  it("renames through the same actions instance and reads the list again", async () => {
    const h = harness();

    const outcome = await h.dispatcher.dispatch("rename", { title: "New name" });

    expect(h.recorded.renameCalls).toHaveLength(1);
    expect(h.recorded.renameCalls[0]?.title).toBe("New name");
    expect(h.recorded.renameCalls[0]?.target).toMatchObject({
      agentId: AGENT_A_ID,
      conversationId: "conv-1",
      scope: { home: HOME, generation: GENERATION },
    });
    expect(outcome).toMatchObject({
      kind: "renamed",
      command: "rename",
      title: "New name",
      target: { home: HOME, agentId: AGENT_A_ID, conversationId: "conv-1", generation: GENERATION },
    });
    expect(h.recorded.refreshes()).toBe(1);
  });

  it("forks through the same actions instance and publishes the child", async () => {
    const h = harness();

    const outcome = await h.dispatcher.dispatch("fork");

    expect(h.recorded.forkCalls).toHaveLength(1);
    expect(outcome).toMatchObject({
      kind: "forked",
      command: "fork",
      target: { conversationId: "fork-1" },
      parent: { conversationId: "conv-1" },
    });
    expect(h.recorded.refreshes()).toBe(1);
  });
});

describe("the follow-up on a branch", () => {
  it("binds the branch before sending and reports the conversation it bound", async () => {
    const h = harness();

    const outcome = await h.dispatcher.dispatch("btw", { prompt: "Why is that?" });

    expect(h.recorded.senderTargets).toEqual([
      { home: HOME, agentId: AGENT_A_ID, conversationId: "fork-1", generation: GENERATION },
    ]);
    expect(h.recorded.startCalls).toEqual([{ agentId: AGENT_A_ID, conversationId: "fork-1" }]);
    expect(h.recorded.sendCalls).toEqual(["Why is that?"]);
    expect(outcome).toMatchObject({
      kind: "sent",
      command: "btw",
      target: { conversationId: "fork-1" },
      draft: "consumed",
    });
  });

  it("sends nothing when the bind answers another conversation", async () => {
    const h = harness({ bound: { agentId: AGENT_A_ID, conversationId: "conv-1" } });

    const outcome = await h.dispatcher.dispatch("btw", { prompt: "Why is that?" });

    expect(h.recorded.sendCalls).toEqual([]);
    expect(outcome).toMatchObject({
      kind: "refused",
      command: "btw",
      code: "SEND_FAILED",
      target: { conversationId: "fork-1" },
    });
  });

  it("reports a silent send as unknown so the branch is read again", async () => {
    const h = harness({
      sendResult: { ok: false, code: "TIMEOUT", detail: "the engine never answered" },
    });

    const outcome = await h.dispatcher.dispatch("btw", { prompt: "Why is that?" });

    expect(outcome).toMatchObject({ kind: "unknown", command: "btw", code: "SEND_UNKNOWN" });
  });
});

describe("the panel command channel", () => {
  it("maps the canonical paths this module owns", () => {
    expect(sessionCommandOfPath("new")).toBe("new");
    expect(sessionCommandOfPath("resume")).toBe("resume");
    expect(sessionCommandOfPath("session rename")).toBe("rename");
    expect(sessionCommandOfPath("fork")).toBe("fork");
    expect(sessionCommandOfPath("btw")).toBe("btw");
    expect(sessionCommandOfPath("agent rename")).toBeNull();
  });

  it("answers a rename with the checked binding and the arguments as the title", async () => {
    const h = harness();

    const reply = await h.panel.run(scope(), "session rename", "  New name  ");

    expect(reply).toEqual({ ok: true, completion: "answered", data: { output: null } });
    expect(h.recorded.renameCalls[0]?.title).toBe("New name");
    expect(h.recorded.renameCalls[0]?.target).toMatchObject({
      scope: { home: HOME, generation: GENERATION },
      conversationId: "conv-1",
    });
  });

  it("answers a blank title as a bad request rather than writing an empty name", async () => {
    const h = harness();

    const reply = await h.panel.run(scope(), "session rename", "   ");

    expect(reply).toMatchObject({ ok: false, code: "COMMAND_BAD_PAYLOAD" });
    expect(h.recorded.renameCalls).toEqual([]);
  });

  it("carries the follow-up into the branch the panel named", async () => {
    const h = harness();

    const reply = await h.panel.run(scope(), "btw", "a side question");

    expect(reply).toEqual({ ok: true, completion: "answered", data: { output: null } });
    expect(h.recorded.startCalls).toEqual([{ agentId: AGENT_A_ID, conversationId: "fork-1" }]);
    expect(h.recorded.sendCalls).toEqual(["a side question"]);
  });

  it("refuses a path another surface owns instead of running it", async () => {
    const h = harness();

    const reply = await h.panel.run(scope(), "agent rename", "Someone");

    expect(reply).toMatchObject({ ok: false, code: "COMMAND_UNKNOWN_CAPABILITY" });
    expect(h.recorded.renameCalls).toEqual([]);
  });

  it("answers a disconnected window with the connection code", async () => {
    const h = harness({ phase: "failed" });

    const reply = await h.panel.run(scope(), "new", "");

    expect(reply).toMatchObject({ ok: false, code: "NOT_CONNECTED" });
  });
});

describe("the dispatcher's target capture", () => {
  it("refuses a verb with no confirmable conversation rather than guessing one", async () => {
    const h = harness({ focused: false, selectedAgent: null });

    const outcome = await h.dispatcher.dispatch("rename", { title: "New name" });

    expect(outcome).toMatchObject({ kind: "refused", code: "INVALID_ARGUMENT", draft: "kept" });
    expect(h.recorded.renameCalls).toEqual([]);
  });

  it("lets a caller that already read the four facts pass them instead", async () => {
    const h = harness({ focused: false, selectedAgent: null });
    const explicit: SessionTarget = {
      home: HOME,
      agentId: AGENT_A_ID,
      conversationId: "conv-2",
      generation: GENERATION,
    };

    const outcome = await h.dispatcher.dispatch("fork", { target: explicit });

    expect(outcome).toMatchObject({ kind: "forked", parent: { conversationId: "conv-2" } });
  });
});
