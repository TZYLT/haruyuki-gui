/**
 * The conversation write verbs: rename, fork and delete.
 *
 * The action entry points are the real ones; only the engine is synthetic. Each
 * case drives the module with a scripted answer per capability and asserts the
 * commands that actually went out (name, body, scope, order), because the body
 * and the read back are what prove an effect -- not the reply's positivity.
 *
 * The delete cases cover the states a user can be left in: proof of absence, a
 * hide that could not be finished, an answer lost in a disconnect, a scope that
 * moved while the user was confirming, and a target another agent owns.
 *
 * One case crosses the host-to-child seam: every call is narrowed by the real
 * `narrowCommandCall` before the scripted engine answers, so the payload this
 * module builds is also the payload the child would accept.
 *
 * The row-menu cases press the commands the extension registers, with the real
 * verbs, and assert what the user sees; the creation cases prove a stamped pair
 * is accepted by these verbs at once.
 */

import { conversationTreeEditor } from "./support/conversation-tree-editor.js";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { narrowCommandCall } from "../../core/ipc.js";
import { COMMAND_FORK_CONVERSATION, COMMAND_RENAME_CONVERSATION } from "../../shared/channels.js";
import type { ConversationTreeRow } from "../conversation-tree.js";
import {
  BUILT_IN_CONVERSATION_ID,
  DELETE_CONVERSATION,
  FORK_CONVERSATION,
  READ_AGENT,
  READ_CONVERSATION,
  UPDATE_CONVERSATION,
  type ConversationActionRuntime,
  type ScopedConversationTarget,
} from "../workspace-conversation-action-io.js";
import {
  conversationTarget,
  createConversationActions,
  createdTarget,
  type ConversationActions,
} from "../workspace-conversation-actions.js";
import type { WorkspaceConversationNavigation } from "../workspace-conversation-navigation.js";
import { createWorkspaceConversationPins } from "../workspace-conversation-pins.js";
import { createConversationTreeCommands } from "../workspace-conversation-tree-commands.js";

/** The editor double the row-menu cases drive. */
const editor = conversationTreeEditor();

/** The home and generation every target in this suite was listed under. */
const HOME = "/homes/current";
const GENERATION = 3;

/** One scripted answer, with how many times that capability was asked before. */
type Answer = (call: CommandCall, count: number) => CommandReply;

/** A scripted engine plus the calls it received. */
interface Harness {
  readonly actions: ConversationActions;
  readonly runtime: ConversationActionRuntime;
  readonly connection: { home: string; generation: number; phase: string };
  readonly calls: CommandCall[];
  readonly homes: readonly string[];
  /** The capability sequence, in order. */
  sequence(): string[];
  /** The calls for one capability, in order. */
  callsFor(capability: string): readonly CommandCall[];
}

/** An answered reply carrying one payload. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** An engine refusal; the sentence is what a surface shows. */
function refused(engineText?: string): CommandReply {
  return engineText === undefined
    ? { ok: false, code: "REJECTED" }
    : { ok: false, code: "REJECTED", engineText };
}

/** A failed reply with one client code. */
function failed(code: "TIMEOUT" | "NOT_CONNECTED" | "COMMAND_CHANNEL_UNAVAILABLE"): CommandReply {
  return { ok: false, code };
}

/** One conversation record, as the retrieve and update answers carry it. */
function record(overrides: Record<string, unknown> = {}): CommandReply {
  return answered({
    conversation: {
      id: "conv-1",
      agent_id: "agent-1",
      hidden: false,
      summary: "Old title",
      ...overrides,
    },
  });
}

/** One stamped target; the defaults are the row every scenario starts from. */
function target(
  overrides: {
    readonly agentId?: string;
    readonly conversationId?: string;
    readonly home?: string;
    readonly generation?: number;
  } = {},
): ScopedConversationTarget {
  return {
    agentId: overrides.agentId ?? "agent-1",
    conversationId: overrides.conversationId ?? "conv-1",
    scope: {
      home: overrides.home ?? HOME,
      generation: overrides.generation ?? GENERATION,
    },
  };
}

/**
 * Build the real verbs over a scripted engine.
 *
 * @param answers one answer per capability, or a refusal when a name is absent
 * @returns the verbs and what the engine was asked
 */
function harness(answers: Record<string, Answer>): Harness {
  const calls: CommandCall[] = [];
  const homes: string[] = [];
  const counts = new Map<string, number>();
  const connection = { home: HOME, generation: GENERATION, phase: "connected" };

  const runtime: ConversationActionRuntime = {
    connection: () => connection,
    async invoke(home, call) {
      calls.push(call);
      homes.push(home);

      const count = counts.get(call.capability) ?? 0;
      counts.set(call.capability, count + 1);

      const answer = answers[call.capability];

      return answer === undefined
        ? { ok: false, code: "COMMAND_UNKNOWN_CAPABILITY" }
        : answer(call, count);
    },
  };

  return {
    actions: createConversationActions({ runtime }),
    runtime,
    connection,
    calls,
    homes,
    sequence: () => calls.map((call) => call.capability),
    callsFor: (capability) => calls.filter((call) => call.capability === capability),
  };
}

/** The body of the first call to one capability. */
function bodyOf(harness: Harness, capability: string, index = 0): Record<string, unknown> {
  return harness.callsFor(capability)[index]?.body ?? {};
}

/** The bare conversation id one call named. */
function idOf(harness: Harness, capability: string, index = 0): unknown {
  return bodyOf(harness, capability, index)["conversation_id"];
}

describe("conversation rename", () => {
  it("sends the update and proves it with a read back", async () => {
    const h = harness({
      [UPDATE_CONVERSATION]: () => answered({}),
      [READ_CONVERSATION]: () => record({ summary: "New title" }),
    });

    const result = await h.actions.rename(target(), "New title");

    expect(result).toMatchObject({ ok: true, code: "RENAMED", title: "New title", stale: false });
    expect(h.sequence()).toEqual([UPDATE_CONVERSATION, READ_CONVERSATION]);
    expect(bodyOf(h, UPDATE_CONVERSATION)).toEqual({
      conversation_id: "conv-1",
      body: { summary: "New title" },
    });
    expect(h.calls[0]?.runtime).toBeUndefined();
    expect(h.homes).toEqual([HOME, HOME]);
  });

  it("writes nothing for a row from another connection generation", async () => {
    const h = harness({});

    const result = await h.actions.rename(target({ generation: GENERATION - 1 }), "New title");

    expect(result).toMatchObject({ ok: false, code: "TARGET_STALE" });
    expect(h.calls).toEqual([]);
  });

  it("keeps the engine's refusal and does not claim success", async () => {
    const h = harness({
      [UPDATE_CONVERSATION]: () => refused("title is not allowed"),
      [READ_CONVERSATION]: () => record({ summary: "Old title" }),
    });

    const result = await h.actions.rename(target(), "New title");

    expect(result).toMatchObject({
      ok: false,
      code: "ENGINE_REFUSED",
      engineText: "title is not allowed",
    });
  });

  it("reads back a write whose answer was lost and reports it renamed", async () => {
    const h = harness({
      [UPDATE_CONVERSATION]: () => failed("TIMEOUT"),
      [READ_CONVERSATION]: () => record({ summary: "New title" }),
    });

    const result = await h.actions.rename(target(), "New title");

    expect(result).toMatchObject({ ok: true, code: "RENAMED" });
  });

  it("marks the success stale when the connection moved during the write", async () => {
    const h = harness({
      [UPDATE_CONVERSATION]: () => {
        h.connection.generation += 1;

        return answered({});
      },
      [READ_CONVERSATION]: () => record({ summary: "New title" }),
    });

    const result = await h.actions.rename(target(), "New title");

    expect(result).toMatchObject({ ok: true, code: "RENAMED", stale: true });
  });
});

describe("conversation fork", () => {
  it("forks and reads the child back under the same scope", async () => {
    const h = harness({
      [FORK_CONVERSATION]: () => answered({ conversation: { id: "conv-child" } }),
      [READ_CONVERSATION]: () =>
        answered({ conversation: { id: "conv-child", agent_id: "agent-1" } }),
    });

    const result = await h.actions.fork(target());

    expect(result).toMatchObject({
      ok: true,
      code: "FORKED",
      conversation: {
        agentId: "agent-1",
        conversationId: "conv-child",
        scope: { home: HOME, generation: GENERATION },
      },
    });
    expect(h.sequence()).toEqual([FORK_CONVERSATION, READ_CONVERSATION]);
    expect(bodyOf(h, FORK_CONVERSATION)).toEqual({ conversation_id: "conv-1" });
  });

  it("explains the built-in conversation limit instead of a generic refusal", async () => {
    const h = harness({
      [READ_AGENT]: () => answered({ agent: { id: "agent-1" } }),
      [FORK_CONVERSATION]: () => refused("cannot fork the default conversation"),
    });

    const result = await h.actions.fork(target({ conversationId: BUILT_IN_CONVERSATION_ID }));

    expect(result).toMatchObject({
      ok: false,
      code: "DEFAULT_CONVERSATION",
      engineText: "cannot fork the default conversation",
    });
    expect(h.sequence()).toEqual([READ_AGENT, FORK_CONVERSATION]);
    expect(bodyOf(h, FORK_CONVERSATION)).toEqual({
      conversation_id: BUILT_IN_CONVERSATION_ID,
      body: { agent_id: "agent-1" },
    });
  });

  it("refuses a child the engine says belongs to another agent", async () => {
    const h = harness({
      [FORK_CONVERSATION]: () => answered({ conversation: { id: "conv-child" } }),
      [READ_CONVERSATION]: () =>
        answered({ conversation: { id: "conv-child", agent_id: "agent-2" } }),
    });

    const result = await h.actions.fork(target());

    expect(result).toMatchObject({ ok: false, code: "WRONG_AGENT" });
  });
});

describe("conversation delete", () => {
  /** The happy answer script: visible, then hidden, then gone. */
  function happyDelete(): Record<string, Answer> {
    return {
      [READ_CONVERSATION]: (_call, count) =>
        count === 0
          ? record()
          : count === 1
            ? record({ hidden: true })
            : refused("no such conversation"),
      [UPDATE_CONVERSATION]: () => answered({}),
      [DELETE_CONVERSATION]: () => answered({}),
    };
  }

  /** Prepare one consent against the given script. */
  async function prepared(
    h: Harness,
  ): Promise<Awaited<ReturnType<ConversationActions["prepareDelete"]>>> {
    return h.actions.prepareDelete(target());
  }

  it("reads before writing, then hides, reads, deletes and reads absence", async () => {
    const h = harness(happyDelete());
    const preparation = await prepared(h);

    expect(preparation.ok).toBe(true);
    expect(h.sequence()).toEqual([READ_CONVERSATION]);

    // The consent exists, but nothing was written while preparing it.
    expect(h.callsFor(UPDATE_CONVERSATION)).toEqual([]);

    if (!preparation.ok) return;

    const result = await h.actions.remove(preparation.consent);

    expect(result).toMatchObject({ ok: true, code: "DELETED", proof: "readback" });
    expect(h.sequence()).toEqual([
      READ_CONVERSATION,
      UPDATE_CONVERSATION,
      READ_CONVERSATION,
      DELETE_CONVERSATION,
      READ_CONVERSATION,
    ]);
    expect(bodyOf(h, UPDATE_CONVERSATION)).toEqual({
      conversation_id: "conv-1",
      body: { hidden: true },
    });
    expect(bodyOf(h, DELETE_CONVERSATION)).toEqual({ conversation_id: "conv-1" });
  });

  it("writes nothing when the confirmation outlived the connection", async () => {
    const h = harness(happyDelete());
    const preparation = await prepared(h);

    if (!preparation.ok) return;

    h.connection.generation += 1;

    const result = await h.actions.remove(preparation.consent);

    expect(result).toMatchObject({ ok: false, code: "TARGET_STALE" });
    expect(h.callsFor(UPDATE_CONVERSATION)).toEqual([]);
  });

  it("stops at hidden, then retries the delete on the real target", async () => {
    const h = harness({
      [READ_CONVERSATION]: (_call, count) =>
        count === 0 ? record() : count < 4 ? record({ hidden: true }) : refused("gone"),
      [UPDATE_CONVERSATION]: () => answered({}),
      [DELETE_CONVERSATION]: () => refused("cannot delete right now"),
    });
    const preparation = await prepared(h);

    if (!preparation.ok) return;

    const stopped = await h.actions.remove(preparation.consent);

    expect(stopped).toMatchObject({
      ok: false,
      code: "HIDDEN_NOT_DELETED",
      recovery: { action: "retry-delete" },
    });

    const plan = await h.actions.recover(preparation.consent);

    expect(plan).toMatchObject({ state: "hidden", canRetry: true, canRestore: true });
    expect(plan.target).toEqual(preparation.consent.target);

    // The second delete attempt must not run the hide again.
    h.calls.length = 0;

    const retried = await plan.retry();

    expect(retried).toMatchObject({ ok: true, code: "DELETED" });
    expect(h.sequence()).toEqual([DELETE_CONVERSATION, READ_CONVERSATION]);
    expect(idOf(h, DELETE_CONVERSATION)).toBe("conv-1");
  });

  it("restores a proved hide when the user changes their mind", async () => {
    const h = harness({
      [READ_CONVERSATION]: (_call, count) =>
        count === 0 ? record() : count < 4 ? record({ hidden: true }) : record({ hidden: false }),
      [UPDATE_CONVERSATION]: () => answered({}),
      [DELETE_CONVERSATION]: () => refused("cannot delete right now"),
    });
    const preparation = await prepared(h);

    if (!preparation.ok) return;

    await h.actions.remove(preparation.consent);

    const plan = await h.actions.recover(preparation.consent);

    expect(plan.canRestore).toBe(true);

    h.calls.length = 0;

    const restored = await plan.restore();

    expect(restored).toMatchObject({ ok: true, code: "RESTORED" });
    expect(h.sequence()).toEqual([UPDATE_CONVERSATION, READ_CONVERSATION]);
    expect(bodyOf(h, UPDATE_CONVERSATION)).toEqual({
      conversation_id: "conv-1",
      body: { hidden: false },
    });
  });

  it("reports a target that vanished while the user was confirming", async () => {
    const h = harness({
      [READ_CONVERSATION]: (_call, count) => (count === 0 ? record() : refused("gone")),
      [UPDATE_CONVERSATION]: () => answered({}),
    });
    const preparation = await prepared(h);

    if (!preparation.ok) return;

    const result = await h.actions.remove(preparation.consent);

    expect(result).toMatchObject({ ok: true, code: "ALREADY_GONE", proof: "readback" });
    expect(h.callsFor(DELETE_CONVERSATION)).toEqual([]);
  });

  it("proves an ambiguous delete by reading the absence", async () => {
    const h = harness({
      [READ_CONVERSATION]: (_call, count) =>
        count === 0 ? record() : count === 1 ? record({ hidden: true }) : refused("gone"),
      [UPDATE_CONVERSATION]: () => answered({}),
      [DELETE_CONVERSATION]: () => failed("TIMEOUT"),
    });
    const preparation = await prepared(h);

    if (!preparation.ok) return;

    const result = await h.actions.remove(preparation.consent);

    expect(result).toMatchObject({ ok: true, code: "DELETED", proof: "readback" });
  });

  it("reports the channel loss when the hide and its read both go unanswered", async () => {
    const h = harness({
      [READ_CONVERSATION]: (_call, count) => (count === 0 ? record() : failed("NOT_CONNECTED")),
      [UPDATE_CONVERSATION]: () => failed("NOT_CONNECTED"),
    });
    const preparation = await prepared(h);

    if (!preparation.ok) return;

    const result = await h.actions.remove(preparation.consent);

    expect(result).toMatchObject({
      ok: false,
      code: "DISCONNECTED",
      recovery: { action: "reconnect-then-read" },
    });
    expect(h.callsFor(DELETE_CONVERSATION)).toEqual([]);
  });

  it("reports an unknown outcome when the delete answer and the read are lost", async () => {
    const h = harness({
      [READ_CONVERSATION]: (_call, count) =>
        count === 0 ? record() : count === 1 ? record({ hidden: true }) : failed("NOT_CONNECTED"),
      [UPDATE_CONVERSATION]: () => answered({}),
      [DELETE_CONVERSATION]: () => failed("TIMEOUT"),
    });
    const preparation = await prepared(h);

    if (!preparation.ok) return;

    const result = await h.actions.remove(preparation.consent);

    expect(result).toMatchObject({ ok: false, code: "DISCONNECTED" });

    const plan = await h.actions.recover(preparation.consent);

    expect(plan).toMatchObject({ state: "unknown", canRetry: true, canRestore: false });
  });

  it("explains the built-in conversation limit instead of deleting it", async () => {
    const h = harness({
      [READ_AGENT]: () => answered({ agent: { id: "agent-1" } }),
      [UPDATE_CONVERSATION]: () =>
        answered({
          conversation: { id: BUILT_IN_CONVERSATION_ID, agent_id: "agent-1", hidden: false },
        }),
    });
    const preparation = await h.actions.prepareDelete(
      target({ conversationId: BUILT_IN_CONVERSATION_ID }),
    );

    expect(preparation.ok).toBe(true);
    expect(h.sequence()).toEqual([READ_AGENT]);

    if (!preparation.ok) return;

    const result = await h.actions.remove(preparation.consent);

    expect(result).toMatchObject({ ok: false, code: "DEFAULT_CONVERSATION" });
    expect(h.callsFor(DELETE_CONVERSATION)).toEqual([]);
  });

  it("refuses a record owned by another agent before any write", async () => {
    const h = harness({
      [READ_CONVERSATION]: () => answered({ conversation: { id: "conv-1", agent_id: "agent-2" } }),
    });

    const preparation = await prepared(h);

    expect(preparation).toMatchObject({ ok: false, code: "WRONG_AGENT" });
    expect(h.callsFor(UPDATE_CONVERSATION)).toEqual([]);
  });

  it("keeps a deleted target terminal", async () => {
    const h = harness(happyDelete());
    const preparation = await prepared(h);

    if (!preparation.ok) return;

    await h.actions.remove(preparation.consent);

    const callsAfterDelete = h.calls.length;

    expect(await h.actions.rename(target(), "Another title")).toMatchObject({
      ok: false,
      code: "ALREADY_DELETED",
    });
    expect(await h.actions.fork(target())).toMatchObject({ ok: false, code: "ALREADY_DELETED" });
    expect(await h.actions.prepareDelete(target())).toMatchObject({
      ok: false,
      code: "ALREADY_DELETED",
    });
    expect(await h.actions.remove(preparation.consent)).toMatchObject({
      ok: false,
      code: "ALREADY_DELETED",
    });
    expect(h.calls.length).toBe(callsAfterDelete);
  });

  it("runs one sequence for two identical submissions", async () => {
    const h = harness(happyDelete());
    const preparation = await prepared(h);

    if (!preparation.ok) return;

    h.calls.length = 0;

    const [first, second] = await Promise.all([
      h.actions.remove(preparation.consent),
      h.actions.remove(preparation.consent),
    ]);

    expect(first).toMatchObject({ ok: true, code: "DELETED" });
    expect(second).toMatchObject({ ok: true, code: "DELETED" });
    expect(h.sequence()).toEqual([
      UPDATE_CONVERSATION,
      READ_CONVERSATION,
      DELETE_CONVERSATION,
      READ_CONVERSATION,
    ]);
  });

  it("refuses a different verb while one runs", async () => {
    const h = harness(happyDelete());
    const preparation = await prepared(h);

    if (!preparation.ok) return;

    h.calls.length = 0;

    const deletion = h.actions.remove(preparation.consent);
    const rename = await h.actions.rename(target(), "New title");

    expect(rename).toMatchObject({ ok: false, code: "BUSY" });
    expect(await deletion).toMatchObject({ ok: true, code: "DELETED" });
  });

  it("abandons a recovery plan whose scope moved", async () => {
    const h = harness({
      [READ_CONVERSATION]: (_call, count) => (count === 0 ? record() : record({ hidden: true })),
      [UPDATE_CONVERSATION]: () => answered({}),
      [DELETE_CONVERSATION]: () => refused("cannot delete right now"),
    });
    const preparation = await prepared(h);

    if (!preparation.ok) return;

    await h.actions.remove(preparation.consent);

    h.connection.generation += 1;

    const plan = await h.actions.recover(preparation.consent);

    expect(plan).toMatchObject({ state: "stale", canRetry: false, canRestore: false });

    h.calls.length = 0;

    expect(await plan.retry()).toMatchObject({ ok: false, code: "TARGET_STALE" });
    expect(h.calls).toEqual([]);
  });
});

describe("the host-to-child seam", () => {
  it("sends a call the child's own narrowing accepts", async () => {
    const narrowed: CommandCall[] = [];
    const answers: Record<string, Answer> = {
      [UPDATE_CONVERSATION]: () => answered({}),
      [READ_CONVERSATION]: () => record({ summary: "New title" }),
    };
    const runtime: ConversationActionRuntime = {
      connection: () => ({ home: HOME, generation: GENERATION, phase: "connected" }),
      async invoke(_home, call) {
        const reading = narrowCommandCall(call);

        if (!reading.ok) return { ok: false, code: "COMMAND_BAD_PAYLOAD" };

        narrowed.push(reading.message);

        const answer = answers[reading.message.capability];

        return answer === undefined
          ? { ok: false, code: "COMMAND_UNKNOWN_CAPABILITY" }
          : answer(reading.message, 0);
      },
    };
    const actions = createConversationActions({ runtime });
    const result = await actions.rename(
      createdTarget(runtime, { agentId: "agent-1", conversationId: "conv-1" }),
      "New title",
    );

    expect(result).toMatchObject({ ok: true, code: "RENAMED" });
    expect(narrowed.map((call) => call.capability)).toEqual([
      UPDATE_CONVERSATION,
      READ_CONVERSATION,
    ]);
    expect(narrowed[0]?.body).toEqual({
      conversation_id: "conv-1",
      body: { summary: "New title" },
    });
    expect(narrowed[0]?.runtime).toBeUndefined();
  });
});

describe("conversation targets", () => {
  it("writes nothing for a row read in another engine home", async () => {
    const h = harness({});

    expect(await h.actions.rename(target({ home: "/homes/other" }), "New title")).toMatchObject({
      ok: false,
      code: "TARGET_STALE",
    });
    expect(await h.actions.fork(target({ home: "/homes/other" }))).toMatchObject({
      ok: false,
      code: "TARGET_STALE",
    });
    expect(h.calls).toEqual([]);
  });

  it("refuses a reference with no id before asking the engine", async () => {
    const h = harness({});

    expect(await h.actions.rename(target({ conversationId: "" }), "New title")).toMatchObject({
      ok: false,
      code: "BAD_REQUEST",
    });
    expect(await h.actions.fork(target({ agentId: "" }))).toMatchObject({
      ok: false,
      code: "BAD_REQUEST",
    });
    expect(h.calls).toEqual([]);
  });

  it("asks no verb while the child is not connected", async () => {
    const h = harness({});

    h.connection.phase = "disconnected";

    expect(await h.actions.rename(target(), "New title")).toMatchObject({
      ok: false,
      code: "DISCONNECTED",
      recovery: { action: "reconnect-then-read" },
    });
    expect(await h.actions.fork(target())).toMatchObject({ ok: false, code: "DISCONNECTED" });
    expect(h.calls).toEqual([]);
  });
});

describe("conversation rename read back", () => {
  it("refuses a record read back under another agent", async () => {
    const h = harness({
      [UPDATE_CONVERSATION]: () => answered({}),
      [READ_CONVERSATION]: () =>
        answered({ conversation: { id: "conv-1", agent_id: "agent-2", summary: "New title" } }),
    });

    const result = await h.actions.rename(target(), "New title");

    expect(result).toMatchObject({ ok: false, code: "WRONG_AGENT" });
    expect(h.sequence()).toEqual([UPDATE_CONVERSATION, READ_CONVERSATION]);
  });

  it("reports an unproven rename when the title did not move", async () => {
    const h = harness({
      [UPDATE_CONVERSATION]: () => answered({}),
      [READ_CONVERSATION]: () => record({ summary: "Old title" }),
    });

    const result = await h.actions.rename(target(), "New title");

    expect(result).toMatchObject({ ok: false, code: "UNKNOWN", recovery: { action: "retry" } });
  });
});

describe("one write per conversation", () => {
  it("shares one rename between two identical submissions", async () => {
    const h = harness({
      [UPDATE_CONVERSATION]: () => answered({}),
      [READ_CONVERSATION]: () => record({ summary: "Same title" }),
    });

    const [first, second] = await Promise.all([
      h.actions.rename(target(), "Same title"),
      h.actions.rename(target(), "Same title"),
    ]);

    expect(first).toMatchObject({ ok: true, code: "RENAMED" });
    expect(second).toMatchObject({ ok: true, code: "RENAMED" });
    expect(h.sequence()).toEqual([UPDATE_CONVERSATION, READ_CONVERSATION]);
  });

  it("refuses a second rename with another title while one runs", async () => {
    const h = harness({
      [UPDATE_CONVERSATION]: () => answered({}),
      [READ_CONVERSATION]: () => record({ summary: "First title" }),
    });

    const first = h.actions.rename(target(), "First title");
    const second = await h.actions.rename(target(), "Second title");

    expect(second).toMatchObject({ ok: false, code: "BUSY", recovery: { action: "retry" } });
    expect(await first).toMatchObject({ ok: true, code: "RENAMED" });
    expect(h.sequence()).toEqual([UPDATE_CONVERSATION, READ_CONVERSATION]);
  });
});

describe("the built-in conversation rename", () => {
  it("reads the agent, then proves the title from the update answer", async () => {
    const h = harness({
      [READ_AGENT]: () => answered({ agent: { id: "agent-1" } }),
      [UPDATE_CONVERSATION]: () =>
        answered({
          conversation: {
            id: BUILT_IN_CONVERSATION_ID,
            agent_id: "agent-1",
            summary: "Agent chat",
          },
        }),
    });

    const result = await h.actions.rename(
      target({ conversationId: BUILT_IN_CONVERSATION_ID }),
      "Agent chat",
    );

    expect(result).toMatchObject({ ok: true, code: "RENAMED", title: "Agent chat", stale: false });
    expect(h.sequence()).toEqual([READ_AGENT, UPDATE_CONVERSATION]);
    expect(bodyOf(h, UPDATE_CONVERSATION)).toEqual({
      conversation_id: BUILT_IN_CONVERSATION_ID,
      body: { summary: "Agent chat" },
    });
  });

  it("refuses an agent read that names another agent", async () => {
    const h = harness({ [READ_AGENT]: () => answered({ agent: { id: "agent-2" } }) });

    const result = await h.actions.rename(
      target({ conversationId: BUILT_IN_CONVERSATION_ID }),
      "Agent chat",
    );

    expect(result).toMatchObject({ ok: false, code: "WRONG_AGENT" });
    expect(h.callsFor(UPDATE_CONVERSATION)).toEqual([]);
  });

  it("explains the engine's refusal instead of a generic error", async () => {
    const h = harness({
      [READ_AGENT]: () => answered({ agent: { id: "agent-1" } }),
      [UPDATE_CONVERSATION]: () => refused("the primary conversation has no editable title"),
    });

    const result = await h.actions.rename(
      target({ conversationId: BUILT_IN_CONVERSATION_ID }),
      "Agent chat",
    );

    expect(result).toMatchObject({
      ok: false,
      code: "DEFAULT_CONVERSATION",
      engineText: "the primary conversation has no editable title",
    });
  });
});

describe("the creation contract", () => {
  it("stamps the connection that answered the create, not the one a click started under", async () => {
    const h = harness({
      [UPDATE_CONVERSATION]: () => answered({}),
      [READ_CONVERSATION]: () => record({ id: "conv-new", summary: "First title" }),
    });
    const before = conversationTarget(h.connection, {
      agentId: "agent-1",
      conversationId: "conv-new",
    });

    // The child restarted while the create answer travelled: the id belongs to
    // the connection that answered it, not the one the click started under.
    h.connection.generation += 1;

    const created = createdTarget(h.runtime, { agentId: "agent-1", conversationId: "conv-new" });

    expect(created.scope).toEqual({ home: HOME, generation: GENERATION + 1 });
    expect(await h.actions.rename(before, "First title")).toMatchObject({
      ok: false,
      code: "TARGET_STALE",
    });
    expect(h.calls).toEqual([]);

    const renamed = await h.actions.rename(created, "First title");

    expect(renamed).toMatchObject({ ok: true, code: "RENAMED", stale: false, target: created });
    expect(bodyOf(h, UPDATE_CONVERSATION)).toEqual({
      conversation_id: "conv-new",
      body: { summary: "First title" },
    });
  });

  it("forks a conversation the create answer named", async () => {
    const h = harness({
      [FORK_CONVERSATION]: () => answered({ conversation: { id: "conv-child" } }),
      [READ_CONVERSATION]: () =>
        answered({ conversation: { id: "conv-child", agent_id: "agent-1" } }),
    });
    const created = createdTarget(h.runtime, { agentId: "agent-1", conversationId: "conv-new" });

    const result = await h.actions.fork(created);

    expect(result).toMatchObject({
      ok: true,
      code: "FORKED",
      parent: created,
      conversation: { agentId: "agent-1", conversationId: "conv-child", scope: created.scope },
    });
    expect(bodyOf(h, FORK_CONVERSATION)).toEqual({ conversation_id: "conv-new" });
  });
});

describe("the row menu entry", () => {
  /** The row every case in this block acts on, as the real tree would draw it. */
  const row: ConversationTreeRow = {
    scope: { home: HOME, agentId: "agent-1" },
    agentId: "agent-1",
    conversationId: "conv-1",
    generation: GENERATION,
    title: "Old title",
    pinned: false,
    legacy: false,
  };
  const opened: { dispose(): void }[] = [];

  beforeEach(() => {
    editor.reset();
  });

  afterEach(() => {
    for (const disposable of opened) disposable.dispose();

    opened.length = 0;
  });

  /**
   * Build the registered row-menu commands over the scripted engine.
   *
   * @param h the verbs under test
   * @returns what the tree was told to draw, and how often the list was re-read
   */
  function menu(h: Harness): { applied: string[]; refreshes: () => number } {
    const applied: string[] = [];
    let refreshes = 0;
    const commands = createConversationTreeCommands({
      tree: {
        rowOf: (argument) => (argument === row ? row : null),
        applyTitle: (_row, title) => {
          applied.push(title);
        },
      },
      pins: createWorkspaceConversationPins({
        storage: { load: () => undefined, save: () => undefined },
      }),
      actions: h.actions,
      navigation: {
        state: () => ({ generation: GENERATION }),
        refresh: async () => {
          refreshes += 1;

          return { kind: "exhausted" as const };
        },
      } as unknown as WorkspaceConversationNavigation,
      connection: () => h.runtime.connection(),
      locale: "en",
    });

    opened.push(...commands);

    return { applied, refreshes: () => refreshes };
  }

  /** Press one registered command as the row menu would. */
  async function press(commandId: string): Promise<void> {
    const handler = editor.handlers.get(commandId);

    expect(handler).toBeDefined();

    await handler?.(row);
  }

  it("draws the title the rename read back", async () => {
    const h = harness({
      [UPDATE_CONVERSATION]: () => answered({}),
      [READ_CONVERSATION]: () => record({ summary: "Renamed" }),
    });
    const { applied } = menu(h);

    editor.input = "Renamed";

    await press(COMMAND_RENAME_CONVERSATION);

    expect(applied).toEqual(["Renamed"]);
    expect(editor.errors).toEqual([]);
    expect(bodyOf(h, UPDATE_CONVERSATION)).toEqual({
      conversation_id: "conv-1",
      body: { summary: "Renamed" },
    });
  });

  it("keeps the row and offers a retry when the title could not be proved", async () => {
    const h = harness({
      [UPDATE_CONVERSATION]: () => answered({}),
      [READ_CONVERSATION]: () => record({ summary: "Old title" }),
    });
    const { applied } = menu(h);

    editor.input = "Renamed";

    await press(COMMAND_RENAME_CONVERSATION);

    expect(applied).toEqual([]);
    expect(editor.errors).toHaveLength(1);
    expect(editor.errors[0]?.items).toHaveLength(1);
    expect(h.sequence()).toEqual([UPDATE_CONVERSATION, READ_CONVERSATION]);
  });

  it("re-reads the list after a fork", async () => {
    const h = harness({
      [FORK_CONVERSATION]: () => answered({ conversation: { id: "conv-child" } }),
      [READ_CONVERSATION]: () =>
        answered({ conversation: { id: "conv-child", agent_id: "agent-1" } }),
    });
    const { applied, refreshes } = menu(h);

    await press(COMMAND_FORK_CONVERSATION);

    expect(applied).toEqual([]);
    expect(refreshes()).toBe(1);
    expect(h.sequence()).toEqual([FORK_CONVERSATION, READ_CONVERSATION]);
  });
});
