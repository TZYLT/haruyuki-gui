/**
 * The session commands: new, resume, rename, fork and a follow-up on a fork.
 *
 * The write verbs under these commands are the real ones over a scripted engine;
 * the create, picker and send paths are the seams the composition root installs.
 * Every case asserts the calls that actually went out (capability, body, order)
 * and the receipt, because a receipt naming the wrong conversation is exactly the
 * failure this module exists to prevent.
 *
 * One group crosses a whole normal entry: a command argument, the trust check,
 * the create entry, the list refresh and the open -- and asserts the target the
 * shell would show. The follow-up group proves the message is bound to the
 * branch, not to the parent it was forked from.
 *
 * Not integrated here, and therefore not covered: the extension's command
 * registration, the editor picker the resume seam draws, the panel sender the
 * follow-up binds, and the composer that clears or keeps the draft. Each of those
 * is one composition-root adapter outside this module.
 */

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { AGENT_A_ID, AGENT_B_ID, answered, refused } from "./support/workspace-fixtures.js";
import type { ConversationActionRuntime } from "../workspace-conversation-action-io.js";
import { createConversationActions } from "../workspace-conversation-actions.js";
import type {
  SessionResumeRow,
  SessionResumeSeams,
  SessionSend,
  SessionTarget,
  WorkspaceSessionCommands,
} from "../workspace-session-commands.js";
import { createWorkspaceSessionCommands } from "../workspace-session-commands.js";
import type { WorkspaceCommandOutcome } from "../workspace-commands.js";

/** The home and generation every target in this suite was read under. */
const HOME = "/homes/current";
const GENERATION = 4;

/** One conversation row the scripted engine holds. */
interface Row {
  readonly id: string;
  readonly agentId: string;
  summary: string;
  readonly hidden: boolean;
}

/** The engine and the calls it received. */
interface World {
  readonly home: string;
  generation: number;
  phase: string;
  readonly rows: Row[];
  readonly calls: CommandCall[];
  forks: number;
  creates: number;
}

/** One scripted answer that replaces the automatic one for its capability. */
type ScriptedAnswer = (call: CommandCall) => CommandReply | undefined;

/** What the runtime does beyond answering from the world. */
interface RuntimeHooks {
  /** Answer one capability from a script, or `undefined` to keep the default. */
  readonly answer?: ScriptedAnswer;
  /** Runs before a conversation record is answered; a case can move the scope here. */
  readonly afterGet?: () => void;
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A world with one agent's two conversations. */
function world(overrides: Partial<World> = {}): World {
  return {
    home: HOME,
    generation: GENERATION,
    phase: "connected",
    rows: [
      { id: "conv-1", agentId: AGENT_A_ID, summary: "Old title", hidden: false },
      { id: "conv-2", agentId: AGENT_A_ID, summary: "Second", hidden: false },
    ],
    calls: [],
    forks: 0,
    creates: 0,
    ...overrides,
  };
}

/** One conversation as the retrieve and update answers carry it. */
function recordOf(row: Row): Record<string, unknown> {
  return { id: row.id, agent_id: row.agentId, hidden: row.hidden, summary: row.summary };
}

/** The row one conversation id names, or `null`. */
function rowOf(state: World, conversationId: string | null): Row | null {
  return conversationId === null
    ? null
    : (state.rows.find((row) => row.id === conversationId) ?? null);
}

/** The body field one conversation id is read from. */
function conversationIdOf(call: CommandCall): string | null {
  const value = call.body["conversation_id"];

  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * The engine: reads answer from the world, writes change it, and each answer is
 * the record the write left behind, so a read back needs no second mock.
 *
 * @param state the world the engine serves
 * @param hooks scripted answers and the scope-move hook
 * @returns the runtime the verbs and this module read
 */
function runtimeOf(state: World, hooks: RuntimeHooks = {}): ConversationActionRuntime {
  return {
    connection: () => ({ home: state.home, generation: state.generation, phase: state.phase }),
    async invoke(_home, call) {
      state.calls.push(call);

      const scripted = hooks.answer?.(call);

      if (scripted !== undefined) return scripted;

      const conversationId = conversationIdOf(call);

      switch (call.capability) {
        case "conversation.get": {
          hooks.afterGet?.();

          const row = rowOf(state, conversationId);

          return row === null
            ? refused("REJECTED", "conversation not found")
            : answered({ conversation: recordOf(row) });
        }

        case "conversation.update": {
          const changes = isRecord(call.body["body"]) ? call.body["body"] : {};
          const row = rowOf(state, conversationId);

          if (row === null) return answered({ conversation: null });

          if (typeof changes["summary"] === "string") row.summary = changes["summary"];

          return answered({ conversation: recordOf(row) });
        }

        case "conversation.fork": {
          const parent = rowOf(state, conversationId);

          state.forks += 1;

          const childId = `fork-${state.forks}`;

          state.rows.push({
            id: childId,
            agentId: parent?.agentId ?? AGENT_A_ID,
            summary: "Branch",
            hidden: false,
          });

          return answered({ conversation: { id: childId } });
        }

        case "conversation.create": {
          state.creates += 1;

          const agentId =
            typeof call.body["agent_id"] === "string" ? call.body["agent_id"] : AGENT_A_ID;
          const id = `created-${state.creates}`;

          state.rows.push({ id, agentId, summary: "", hidden: false });

          return answered({ conversation: { id, agent_id: agentId } });
        }

        case "message.list":
          return answered({ messages: [] });

        default:
          return refused("UNKNOWN_COMMAND", `the engine does not implement ${call.capability}`);
      }
    },
  };
}

/** One target with the suite's defaults; a case overrides the fact it is about. */
function target(overrides: Partial<SessionTarget> = {}): SessionTarget {
  return {
    home: HOME,
    agentId: AGENT_A_ID,
    conversationId: "conv-1",
    generation: GENERATION,
    ...overrides,
  };
}

/** The rows the resume seam lists by default: the world's conversations. */
function listedRows(state: World): SessionResumeRow[] {
  return state.rows.map((row) => ({
    agentId: row.agentId,
    conversationId: row.id,
    title: row.summary,
  }));
}

/** What one harness installs; an omitted seam means "leave it installed". */
interface HarnessOptions {
  /** `false` leaves the create seam uninstalled. */
  readonly create?: false | (() => Promise<WorkspaceCommandOutcome>);
  /** What the create seam answers, when it is installed with the default answer. */
  readonly commandOutcome?: WorkspaceCommandOutcome;
  /** `false` leaves the resume seam uninstalled. */
  readonly resume?: false;
  /** The rows the resume seam lists. */
  readonly rows?: readonly SessionResumeRow[];
  /** What the picker answers; omitted picks the first offered row. */
  readonly pick?: (offered: readonly SessionResumeRow[]) => SessionResumeRow | undefined;
  /** `false` leaves the send seam uninstalled. */
  readonly send?: false | SessionSend;
  /** The selected agent the runtime reports, or the suite's default. */
  readonly currentAgent?: () => string | null;
  /** Scripted answers and the scope-move hook. */
  readonly hooks?: RuntimeHooks;
}

/** The handle under test and what the seams recorded. */
interface Harness {
  readonly commands: WorkspaceSessionCommands;
  readonly state: World;
  readonly opens: SessionTarget[];
  readonly sends: { readonly target: SessionTarget; readonly text: string }[];
  /** How many times the create seam was asked. */
  creates(): number;
  refreshes(): number;
}

/**
 * Build the module over a scripted engine and recording seams.
 *
 * @param state the engine world
 * @param options the seams to install and the answers they give
 * @returns the handle and the recordings
 */
function harness(state: World, options: HarnessOptions = {}): Harness {
  const opens: SessionTarget[] = [];
  const sends: { target: SessionTarget; text: string }[] = [];
  let creates = 0;
  let refreshes = 0;

  const runtime = runtimeOf(state, options.hooks ?? {});
  const actions = createConversationActions({ runtime });

  const create =
    options.create === false
      ? undefined
      : (options.create ??
        (async () => {
          creates += 1;

          return options.commandOutcome ?? { kind: "done" };
        }));

  let resume: SessionResumeSeams | undefined;

  if (options.resume !== false) {
    const rows = options.rows ?? listedRows(state);

    resume = {
      rows: () => rows,
      pick: async (offered) => (options.pick === undefined ? offered[0] : options.pick(offered)),
      open(target) {
        opens.push(target);
      },
    };
  }

  const defaultSend: SessionSend = async (sendTarget, text) => {
    sends.push({ target: sendTarget, text });

    return { ok: true, conversationId: sendTarget.conversationId };
  };
  const send = options.send === false ? undefined : (options.send ?? defaultSend);

  const commands = createWorkspaceSessionCommands({
    runtime,
    actions,
    ...(create === undefined ? {} : { create }),
    ...(resume === undefined ? {} : { resume }),
    ...(send === undefined ? {} : { send }),
    currentAgent: options.currentAgent ?? (() => AGENT_A_ID),
    refresh: () => {
      refreshes += 1;
    },
    log: () => undefined,
  });

  return {
    commands,
    state,
    opens,
    sends,
    creates: () => creates,
    refreshes: () => refreshes,
  };
}

describe("target trust", () => {
  it("refuses a target read in another engine home and calls nothing", async () => {
    const state = world();
    const h = harness(state);

    const outcome = await h.commands.forkConversation({
      target: target({ home: "/homes/other" }),
    });

    expect(outcome).toMatchObject({ kind: "refused", code: "STALE_HOME", draft: "kept" });
    expect(state.calls).toHaveLength(0);
  });

  it("accepts the same home spelled another way", async () => {
    const state = world();
    const h = harness(state);

    const outcome = await h.commands.resumeConversation({
      target: target({ home: "/homes/./current" }),
    });

    expect(outcome).toMatchObject({ kind: "opened", command: "resume" });
  });

  it("refuses a target whose connection generation moved", async () => {
    const state = world();
    const h = harness(state);

    const outcome = await h.commands.renameConversation({
      target: target({ generation: GENERATION - 1 }),
      title: "Renamed",
    });

    expect(outcome).toMatchObject({
      kind: "refused",
      code: "STALE_GENERATION",
      recovery: "refresh-list",
    });
    expect(state.calls).toHaveLength(0);
  });

  it("refuses a command while the engine is not connected", async () => {
    const state = world({ phase: "starting" });
    const h = harness(state);

    const outcome = await h.commands.newConversation({ target: target() });

    expect(outcome).toMatchObject({ kind: "refused", code: "NOT_CONNECTED" });
    expect(state.calls).toHaveLength(0);
  });

  it("refuses a conversation that belongs to another selected agent", async () => {
    const state = world();
    const h = harness(state, { currentAgent: () => AGENT_B_ID });

    const outcome = await h.commands.forkConversation({ target: target() });

    expect(outcome).toMatchObject({ kind: "refused", code: "AGENT_MOVED" });
    expect(state.calls).toHaveLength(0);
  });

  it("refuses an argument that does not name a scoped conversation", async () => {
    const state = world();
    const h = harness(state);

    const outcome = await h.commands.forkConversation({ agentId: AGENT_A_ID });

    expect(outcome).toMatchObject({ kind: "refused", code: "INVALID_ARGUMENT" });
    expect(state.calls).toHaveLength(0);
  });
});

describe("new conversation", () => {
  it("shows the conversation the create command opened, stamped with the live generation", async () => {
    const state = world();
    const h = harness(state, {
      commandOutcome: {
        kind: "opened",
        target: { agentId: AGENT_A_ID, conversationId: "conv-9" },
      },
    });

    const outcome = await h.commands.newConversation({ target: target() });

    expect(outcome).toMatchObject({
      kind: "created",
      command: "new",
      reused: null,
      target: {
        home: HOME,
        agentId: AGENT_A_ID,
        conversationId: "conv-9",
        generation: GENERATION,
      },
    });
    // The create command already opened the panel and refreshed the tree.
    expect(h.creates()).toBe(1);
    expect(h.opens).toHaveLength(0);
    expect(h.refreshes()).toBe(0);
  });

  it("reports a conversation the command created in a home this window left", async () => {
    const state = world();
    const h = harness(state, {
      commandOutcome: {
        kind: "opened",
        target: { home: "/homes/old", agentId: AGENT_A_ID, conversationId: "conv-9" },
      },
    });

    const outcome = await h.commands.newConversation({ target: target() });

    expect(outcome).toMatchObject({ kind: "unknown", code: "STALE_HOME", draft: "kept" });
  });

  it("refuses a conversation the create command opened for another agent", async () => {
    const state = world();
    const h = harness(state, {
      commandOutcome: {
        kind: "opened",
        target: { agentId: AGENT_B_ID, conversationId: "conv-b" },
      },
    });

    const outcome = await h.commands.newConversation({ target: target() });

    expect(outcome).toMatchObject({ kind: "refused", code: "WRONG_AGENT" });
  });

  it("hands a quiet create answer back without inventing a target", async () => {
    const state = world();
    const h = harness(state);

    const outcome = await h.commands.newConversation({ target: target() });

    expect(outcome).toMatchObject({ kind: "handled", reason: "quiet" });
    expect(h.creates()).toBe(1);
  });

  it("reports the create command's own reason key when it cannot proceed", async () => {
    const state = world();
    const h = harness(state, {
      commandOutcome: {
        kind: "unavailable",
        reason: {
          code: "WORKSPACE_AGENT_UNAVAILABLE",
          reasonKey: "page.workspace.agentFailed",
        },
      },
    });

    const outcome = await h.commands.newConversation({ target: target() });

    expect(outcome).toMatchObject({
      kind: "refused",
      code: "UNAVAILABLE",
      reasonKey: "page.workspace.agentFailed",
      draft: "kept",
    });
  });

  it("reports a create command that failed as unknown, because it may have written", async () => {
    const state = world();
    const h = harness(state, { commandOutcome: { kind: "refused", code: "FAILED" } });

    const outcome = await h.commands.newConversation({ target: target() });

    expect(outcome).toMatchObject({
      kind: "unknown",
      code: "CREATE_UNKNOWN",
      recovery: "refresh-list",
      draft: "kept",
    });
  });

  it("reports a create command that could not confirm the live home", async () => {
    const state = world();
    const h = harness(state, { commandOutcome: { kind: "refused", code: "UNCONFIRMED_HOME" } });

    const outcome = await h.commands.newConversation({ target: target() });

    expect(outcome).toMatchObject({ kind: "refused", code: "NOT_CONNECTED" });
  });

  it("reports a create command that threw as unknown", async () => {
    const state = world();
    const h = harness(state, {
      create: async () => {
        throw new Error("the panel action threw");
      },
    });

    const outcome = await h.commands.newConversation({ target: target() });

    expect(outcome).toMatchObject({ kind: "unknown", code: "CREATE_UNKNOWN" });
  });

  it("shares one create between two triggers of the same request", async () => {
    const state = world();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let asked = 0;
    const h = harness(state, {
      create: async () => {
        asked += 1;
        await gate;

        return {
          kind: "opened",
          target: { agentId: AGENT_A_ID, conversationId: "conv-9" },
        };
      },
    });

    const first = h.commands.newConversation({ target: target() });
    const second = h.commands.newConversation({ target: target() });

    release?.();

    const [one, two] = await Promise.all([first, second]);

    expect(asked).toBe(1);
    expect(one).toEqual(two);
  });

  it("refuses when no create seam is installed", async () => {
    const state = world();
    const h = harness(state, { create: false });

    const outcome = await h.commands.newConversation({ target: target() });

    expect(outcome).toMatchObject({ kind: "refused", code: "UNWIRED" });
    expect(state.calls).toHaveLength(0);
  });
});

describe("resume", () => {
  it("reads the chosen record back and opens the confirmed target", async () => {
    const state = world();
    const h = harness(state, {
      pick: () => ({ agentId: AGENT_A_ID, conversationId: "conv-2", title: "Second" }),
    });

    const outcome = await h.commands.resumeConversation({ target: target() });

    expect(outcome).toMatchObject({
      kind: "opened",
      command: "resume",
      target: {
        home: HOME,
        agentId: AGENT_A_ID,
        conversationId: "conv-2",
        generation: GENERATION,
      },
    });
    expect(state.calls.map((call) => call.capability)).toEqual(["conversation.get"]);
    expect(h.opens).toHaveLength(1);
  });

  it("only offers the trusted agent's addressable conversations", async () => {
    const state = world();
    let offered: readonly SessionResumeRow[] = [];
    const h = harness(state, {
      rows: [
        { agentId: AGENT_A_ID, conversationId: "conv-1", title: "Old title" },
        { agentId: AGENT_B_ID, conversationId: "conv-b", title: "Other agent" },
        { agentId: AGENT_A_ID, conversationId: "default", title: null },
      ],
      pick: (rows) => {
        offered = rows;

        return undefined;
      },
    });

    const outcome = await h.commands.resumeConversation({ target: target() });

    expect(outcome).toMatchObject({ kind: "handled", reason: "dismissed" });
    expect(offered.map((row) => row.conversationId)).toEqual(["conv-1"]);
  });

  it("reports a dismissed picker as a quiet ending", async () => {
    const state = world();
    const h = harness(state, { pick: () => undefined });

    const outcome = await h.commands.resumeConversation({ target: target() });

    expect(outcome).toMatchObject({ kind: "handled", reason: "dismissed" });
    expect(state.calls).toHaveLength(0);
    expect(h.opens).toHaveLength(0);
  });

  it("refuses to open a list when the agent has no conversation", async () => {
    const state = world();
    const h = harness(state, { rows: [], pick: () => undefined });

    const outcome = await h.commands.resumeConversation({ target: target() });

    expect(outcome).toMatchObject({ kind: "refused", code: "NO_TARGET" });
    expect(h.opens).toHaveLength(0);
  });

  it("refuses a row the engine no longer holds", async () => {
    const state = world();
    const h = harness(state, {
      rows: [{ agentId: AGENT_A_ID, conversationId: "gone", title: "Gone" }],
      pick: () => ({ agentId: AGENT_A_ID, conversationId: "gone", title: "Gone" }),
    });

    const outcome = await h.commands.resumeConversation({ target: target() });

    expect(outcome).toMatchObject({
      kind: "refused",
      code: "TARGET_MISSING",
      recovery: "refresh-list",
    });
    expect(h.opens).toHaveLength(0);
  });

  it("refuses a hidden conversation even when the row is still listed", async () => {
    const state = world({
      rows: [
        { id: "conv-1", agentId: AGENT_A_ID, summary: "Old title", hidden: true },
        { id: "conv-2", agentId: AGENT_A_ID, summary: "Second", hidden: false },
      ],
    });
    const h = harness(state, {
      pick: () => ({ agentId: AGENT_A_ID, conversationId: "conv-1", title: "Old title" }),
    });

    const outcome = await h.commands.resumeConversation({ target: target() });

    expect(outcome).toMatchObject({ kind: "refused", code: "TARGET_MISSING" });
    expect(h.opens).toHaveLength(0);
  });

  it("refuses a record another agent owns", async () => {
    const state = world({
      rows: [{ id: "conv-1", agentId: AGENT_B_ID, summary: "Other agent", hidden: false }],
    });
    const h = harness(state, {
      rows: [{ agentId: AGENT_A_ID, conversationId: "conv-1", title: "Other agent" }],
      pick: () => ({ agentId: AGENT_A_ID, conversationId: "conv-1", title: "Other agent" }),
    });

    const outcome = await h.commands.resumeConversation({ target: target() });

    expect(outcome).toMatchObject({ kind: "refused", code: "WRONG_AGENT" });
    expect(h.opens).toHaveLength(0);
  });

  it("refuses a target whose connection moved while the picker was open", async () => {
    const state = world();
    const h = harness(state, {
      pick: () => {
        state.generation += 1;

        return { agentId: AGENT_A_ID, conversationId: "conv-1", title: "Old title" };
      },
    });

    const outcome = await h.commands.resumeConversation({ target: target() });

    expect(outcome).toMatchObject({ kind: "refused", code: "STALE_GENERATION" });
    expect(h.opens).toHaveLength(0);
  });

  it("reports a missing list seam as unwired", async () => {
    const state = world();
    const h = harness(state, { resume: false });

    const outcome = await h.commands.resumeConversation({ target: target() });

    expect(outcome).toMatchObject({ kind: "refused", code: "UNWIRED" });
  });
});

describe("rename", () => {
  it("renames through the tree verb and proves the title by reading it back", async () => {
    const state = world();
    const h = harness(state);

    const outcome = await h.commands.renameConversation({
      target: target(),
      title: "Renamed",
    });

    expect(outcome).toMatchObject({
      kind: "renamed",
      command: "rename",
      title: "Renamed",
      stale: false,
      target: { conversationId: "conv-1", generation: GENERATION },
    });
    expect(state.calls.map((call) => call.capability)).toEqual([
      "conversation.update",
      "conversation.get",
    ]);
    expect(h.refreshes()).toBe(1);
  });

  it("passes an empty title to the verb and reports its refusal", async () => {
    const state = world();
    const h = harness(state);

    const outcome = await h.commands.renameConversation({ target: target(), title: "  " });

    expect(outcome).toMatchObject({ kind: "refused", code: "BAD_REQUEST", draft: "kept" });
    expect(state.calls).toHaveLength(0);
  });

  it("refuses a command that carries no title", async () => {
    const state = world();
    const h = harness(state);

    const outcome = await h.commands.renameConversation({ target: target() });

    expect(outcome).toMatchObject({ kind: "refused", code: "INVALID_ARGUMENT" });
    expect(state.calls).toHaveLength(0);
  });

  it("reports an engine refusal instead of claiming the rename landed", async () => {
    const state = world();
    const h = harness(state, {
      hooks: {
        answer: (call) =>
          call.capability === "conversation.update"
            ? refused("REJECTED", "the engine refused the update")
            : undefined,
      },
    });

    const outcome = await h.commands.renameConversation({
      target: target(),
      title: "Renamed",
    });

    expect(outcome).toMatchObject({
      kind: "refused",
      code: "ENGINE_REFUSED",
      recovery: "none",
    });
    expect(state.calls.map((call) => call.capability)).toEqual([
      "conversation.update",
      "conversation.get",
    ]);
  });
});

describe("fork", () => {
  it("forks through the tree verb and stamps the child it read back", async () => {
    const state = world();
    const h = harness(state);

    const outcome = await h.commands.forkConversation({ target: target() });

    expect(outcome).toMatchObject({
      kind: "forked",
      command: "fork",
      stale: false,
      target: {
        home: HOME,
        agentId: AGENT_A_ID,
        conversationId: "fork-1",
        generation: GENERATION,
      },
      parent: { conversationId: "conv-1" },
    });
    expect(state.calls.map((call) => call.capability)).toEqual([
      "conversation.fork",
      "conversation.get",
    ]);
    expect(h.refreshes()).toBe(1);
  });

  it("reports an engine refusal as a refusal", async () => {
    const state = world();
    const h = harness(state, {
      hooks: {
        answer: (call) =>
          call.capability === "conversation.fork"
            ? refused("REJECTED", "the engine refused the fork")
            : undefined,
      },
    });

    const outcome = await h.commands.forkConversation({ target: target() });

    expect(outcome).toMatchObject({ kind: "refused", code: "ENGINE_REFUSED" });
    expect(h.refreshes()).toBe(0);
  });
});

describe("follow-up on a fork", () => {
  it("forks and sends the follow-up into the branch's own scope", async () => {
    const state = world();
    const h = harness(state);

    const outcome = await h.commands.btw({ target: target(), prompt: "Why did it fail?" });

    expect(outcome).toMatchObject({
      kind: "sent",
      command: "btw",
      draft: "consumed",
      target: { conversationId: "fork-1" },
      parent: { conversationId: "conv-1" },
    });
    expect(state.calls.map((call) => call.capability)).toEqual([
      "conversation.fork",
      "conversation.get",
    ]);
    expect(h.sends).toHaveLength(1);
    expect(h.sends[0]?.target.conversationId).toBe("fork-1");
    expect(h.sends[0]?.target.generation).toBe(GENERATION);
    expect(h.sends[0]?.text).toBe("Why did it fail?");
    expect(h.refreshes()).toBe(1);
  });

  it("keeps the branch and the draft when the delivery fails", async () => {
    const state = world();
    const h = harness(state, {
      send: async () => ({ ok: false, code: "FAILED", detail: "the panel refused the send" }),
    });

    const outcome = await h.commands.btw({ target: target(), prompt: "Why?" });

    expect(outcome).toMatchObject({
      kind: "refused",
      code: "SEND_FAILED",
      draft: "kept",
      target: { conversationId: "fork-1" },
    });
    expect(state.rows.some((row) => row.id === "fork-1")).toBe(true);
    expect(h.refreshes()).toBe(1);
  });

  it("reports a delivery that may have landed as unknown and keeps the draft", async () => {
    const state = world();
    const h = harness(state, {
      send: async () => ({ ok: false, code: "UNKNOWN", detail: "the send went silent" }),
    });

    const outcome = await h.commands.btw({ target: target(), prompt: "Why?" });

    expect(outcome).toMatchObject({
      kind: "unknown",
      code: "SEND_UNKNOWN",
      draft: "kept",
      target: { conversationId: "fork-1" },
    });
  });

  it("reports a delivery accepted by another scope instead of claiming success", async () => {
    const state = world();
    const h = harness(state, {
      send: async (branch) => ({
        ok: true,
        conversationId: branch.conversationId.replace("fork", "other"),
      }),
    });

    const outcome = await h.commands.btw({ target: target(), prompt: "Why?" });

    expect(outcome).toMatchObject({
      kind: "unknown",
      code: "WRONG_SCOPE",
      target: { conversationId: "fork-1" },
    });
  });

  it("reports a disconnect while delivering as not connected with the branch kept", async () => {
    const state = world();
    const h = harness(state, {
      send: async () => ({ ok: false, code: "DISCONNECTED", detail: "the channel closed" }),
    });

    const outcome = await h.commands.btw({ target: target(), prompt: "Why?" });

    expect(outcome).toMatchObject({
      kind: "refused",
      code: "NOT_CONNECTED",
      recovery: "reconnect-then-read",
      target: { conversationId: "fork-1" },
    });
  });

  it("reports a branch whose connection moved as unknown and never sends", async () => {
    const state = world();
    const h = harness(state, {
      hooks: {
        afterGet: () => {
          state.generation += 1;
        },
      },
    });

    const outcome = await h.commands.btw({ target: target(), prompt: "Why?" });

    expect(outcome).toMatchObject({
      kind: "unknown",
      code: "STALE_GENERATION",
      target: { conversationId: "fork-1" },
    });
    expect(h.sends).toHaveLength(0);
  });

  it("refuses a command that carries no follow-up without forking", async () => {
    const state = world();
    const h = harness(state);

    const outcome = await h.commands.btw({ target: target(), prompt: "   " });

    expect(outcome).toMatchObject({ kind: "refused", code: "NO_PROMPT" });
    expect(state.calls).toHaveLength(0);
  });

  it("refuses a follow-up when no send path is installed, without forking", async () => {
    const state = world();
    const h = harness(state, { send: false });

    const outcome = await h.commands.btw({ target: target(), prompt: "Why?" });

    expect(outcome).toMatchObject({ kind: "refused", code: "UNWIRED" });
    expect(state.calls).toHaveLength(0);
  });
});
