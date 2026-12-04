/**
 * The workspace's mod command surface: what it draws, and how it reads an answer.
 *
 * The reading is a projection of one selector, so these cases pin the two rules
 * that keep it honest: a frame for another instance, another selector, another
 * target or an older revision is ignored, and a broken value is not a withdrawal
 * -- the last good reading stands. On the run side they pin the three answers a
 * page must tell apart: a receipt, a definite refusal with a reason a surface can
 * explain, and an unknown outcome the page must not re-send. Nothing here decides
 * whether a command may run; that is the main process's answer, and these cases
 * check that it is translated rather than re-decided.
 */

import { describe, expect, it } from "vitest";

import type { ModCommandDeclaration } from "@haruyuki/core";

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import {
  canRunModCommand,
  createWorkspaceModCommands,
  reasonForModCommandCode,
  type ModCommandView,
} from "../workspace-mod-commands.js";

/** The instance and target these cases watch. */
const INSTANCE = "window-1";
const AGENT = "agent-a";
const CONVERSATION = "conv-1";
const TOKEN = "claim-token";
const RUN_CHANNEL = "bridge:control.mod-command.run";

/** The declaration the runtime stated, and the page drew. */
const DECLARED: ModCommandDeclaration = {
  id: "deploy",
  description: "deploy the app",
  usage: "<env>",
};

/** One selector answer for the watched target, as the core states it. */
function snapshot(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    target: { agentId: AGENT, conversationId: CONVERSATION },
    connection: 4,
    commands: [{ ...DECLARED }],
    blocked: [],
    repeated: [],
    ...overrides,
  };
}

/** One `session.view` frame, as the core sends it. */
function viewFrame(
  value: unknown,
  options: {
    readonly revision?: number;
    readonly selector?: string;
    readonly instanceId?: string;
  } = {},
): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: "session.view",
    body: {
      instanceId: options.instanceId ?? INSTANCE,
      selector: options.selector ?? "view.modCommands",
      revision: options.revision ?? 1,
      value,
    },
  });
}

/** One call the surface made on the bridge. */
interface Call {
  readonly channel: string;
  readonly payload: unknown;
}

/** One harness: the recorded bridge calls and the surface over them. */
function harness(answer?: (payload: unknown) => Promise<unknown>): {
  readonly surface: ReturnType<typeof createWorkspaceModCommands>;
  readonly calls: Call[];
  readonly frames: () => Record<string, unknown>[];
} {
  const calls: Call[] = [];

  const surface = createWorkspaceModCommands({
    invoke: async (channel, payload) => {
      calls.push({ channel, payload });

      if (channel === RUN_CHANNEL) {
        return answer === undefined ? { ok: false, code: "UNKNOWN" } : answer(payload);
      }

      return undefined;
    },
    instanceId: INSTANCE,
    runChannel: RUN_CHANNEL,
  });

  return {
    surface,
    calls,
    frames: () =>
      calls
        .filter((call) => call.channel === BRIDGE_CHANNEL_NAMES.frameSubmit)
        .map((call) => JSON.parse(String(call.payload)) as Record<string, unknown>),
  };
}

/** Watch the standard target. */
function watching(): ReturnType<typeof harness> {
  const built = harness();

  built.surface.watch({ agentId: AGENT, conversationId: CONVERSATION });

  return built;
}

describe("the mod command projection's frames", () => {
  it("subscribes the selector for the watched pair and unsubscribes on a change", () => {
    const { surface, frames } = harness();

    surface.watch({ agentId: AGENT, conversationId: CONVERSATION });

    const [subscribe] = frames();

    expect(subscribe).toMatchObject({
      t: "session.subscribe",
      body: {
        instanceId: INSTANCE,
        selector: "view.modCommands",
        params: { agentId: AGENT, conversationId: CONVERSATION },
      },
    });

    surface.watch({ agentId: "agent-b", conversationId: "conv-2" });

    const [unsubscribe, resubscribe] = frames().slice(1);

    expect(unsubscribe).toMatchObject({
      t: "session.unsubscribe",
      body: { selector: "view.modCommands" },
    });
    expect(resubscribe).toMatchObject({
      t: "session.subscribe",
      body: { params: { agentId: "agent-b", conversationId: "conv-2" } },
    });

    surface.unwatch();
    surface.unwatch();

    expect(frames().filter((frame) => frame["t"] === "session.unsubscribe")).toHaveLength(2);
  });

  it("does not resubscribe the pair already being watched", () => {
    const built = watching();

    built.surface.watch({ agentId: AGENT, conversationId: CONVERSATION });

    expect(built.frames()).toHaveLength(1);
  });
});

describe("the mod command projection's value", () => {
  it("projects a stated snapshot, keeping owned names apart from the candidates", () => {
    const built = watching();

    built.surface.receive(
      viewFrame(
        snapshot({
          blocked: [{ id: "help", description: "the application owns this name", usage: null }],
          repeated: ["deploy"],
        }),
      ),
    );

    const view = built.surface.view();

    expect(view.phase).toBe("declared");
    expect(view.connection).toBe(4);
    expect(view.commands).toEqual([DECLARED]);
    expect(view.blocked).toEqual([
      {
        id: "help",
        description: "the application owns this name",
        usage: null,
        reason: "reserved-name",
      },
    ]);
    expect(view.repeated).toEqual(["deploy"]);
  });

  it("tells a withdrawal from a runtime that never stated anything", () => {
    const built = watching();

    expect(built.surface.view().phase).toBe("unstated");

    built.surface.receive(viewFrame(snapshot()));
    built.surface.receive(viewFrame(null, { revision: 2 }));

    expect(built.surface.view().phase).toBe("withdrawn");
    expect(built.surface.view().commands).toEqual([]);

    const fresh = watching();

    fresh.surface.receive(viewFrame(null));

    expect(fresh.surface.view().phase).toBe("unstated");
  });

  it("ignores a frame for another instance, selector or target", () => {
    const built = watching();

    built.surface.receive(viewFrame(snapshot(), { instanceId: "window-2" }));
    built.surface.receive(viewFrame(snapshot(), { selector: "view.pendingApprovals" }));
    built.surface.receive(
      viewFrame(snapshot({ target: { agentId: AGENT, conversationId: "conv-other" } })),
    );
    built.surface.receive(JSON.stringify({ t: "session.view", body: null }));

    expect(built.surface.view().phase).toBe("unstated");
  });

  it("does not apply a revision older than one already applied", () => {
    const built = watching();

    built.surface.receive(
      viewFrame(
        snapshot({ commands: [{ ...DECLARED }, { id: "other", description: "x", usage: null }] }),
        {
          revision: 5,
        },
      ),
    );
    built.surface.receive(viewFrame(snapshot(), { revision: 4 }));

    expect(built.surface.view().commands).toHaveLength(2);
  });

  it("treats a broken value as unreadable rather than as zero declarations", () => {
    const first = watching();

    first.surface.receive(viewFrame({ connection: 4, commands: "nope" }));

    expect(first.surface.view().phase).toBe("unreadable");

    const built = watching();

    built.surface.receive(viewFrame(snapshot()));
    built.surface.receive(viewFrame({ connection: 4, commands: [{ id: 7 }] }, { revision: 2 }));

    expect(built.surface.view().phase).toBe("declared");
    expect(built.surface.view().commands).toEqual([DECLARED]);
  });

  it("drops the projection on a connection boundary without closing the subscription", () => {
    const built = watching();

    built.surface.receive(viewFrame(snapshot()));

    expect(built.surface.view().phase).toBe("declared");

    built.surface.clear();

    expect(built.surface.view().phase).toBe("unstated");
    expect(built.surface.view().commands).toEqual([]);

    // The subscription is still open: the next frame refills the view, and the
    // revision counter started over rather than refusing the new reading.
    built.surface.receive(viewFrame(snapshot({ connection: 5 }), { revision: 1 }));

    expect(built.surface.view().phase).toBe("declared");
    expect(built.surface.view().connection).toBe(5);
  });

  it("notifies subscribers only when the projection actually moved", () => {
    const built = watching();
    let changes = 0;

    built.surface.subscribe(() => {
      changes += 1;
    });

    built.surface.receive(viewFrame(snapshot()));
    built.surface.receive(viewFrame(snapshot()));

    expect(changes).toBe(1);
  });

  it("offers only a current declaration", () => {
    const built = watching();

    const before = built.surface.view();

    expect(canRunModCommand(before, "deploy")).toBe(false);

    built.surface.receive(viewFrame(snapshot()));

    const after: ModCommandView = built.surface.view();

    expect(canRunModCommand(after, "deploy")).toBe(true);
    expect(canRunModCommand(after, "help")).toBe(false);
    expect(canRunModCommand({ ...after, phase: "withdrawn" }, "deploy")).toBe(false);
  });
});

describe("the mod command run entry", () => {
  it("sends the exact declaration and reports a receipt", async () => {
    const built = harness(async () => ({
      ok: true,
      claim: "held",
      outcome: {
        state: "completed",
        requestId: "req-1",
        commandId: "deploy",
        output: "deployed",
        settlement: "receipt",
        declaration: "unchanged",
      },
    }));

    built.surface.watch({ agentId: AGENT, conversationId: CONVERSATION });
    built.surface.receive(viewFrame(snapshot()));

    const result = await built.surface.run(
      { agentId: AGENT, conversationId: CONVERSATION, token: TOKEN },
      DECLARED,
      " prod ",
    );

    expect(result).toEqual({
      state: "completed",
      commandId: "deploy",
      requestId: "req-1",
      output: "deployed",
      settlement: "receipt",
      declaration: "unchanged",
    });

    const run = built.calls.find((call) => call.channel === RUN_CHANNEL);

    expect(run?.payload).toEqual({
      token: TOKEN,
      agentId: AGENT,
      conversationId: CONVERSATION,
      connection: 4,
      declaration: DECLARED,
      args: "prod",
    });
  });

  it("keeps the input when the engine is too old to answer request ids", async () => {
    const built = harness(async () => ({
      ok: true,
      claim: "held",
      outcome: {
        state: "refused",
        code: "RECEIPTS_UNAVAILABLE",
        detail: "the engine build does not answer mod command requests.",
        commandId: "deploy",
        sent: false,
      },
    }));

    built.surface.watch({ agentId: AGENT, conversationId: CONVERSATION });
    built.surface.receive(viewFrame(snapshot()));

    const result = await built.surface.run(
      { agentId: AGENT, conversationId: CONVERSATION, token: TOKEN },
      DECLARED,
    );

    expect(result).toMatchObject({
      state: "refused",
      code: "RECEIPTS_UNAVAILABLE",
      reason: "engine-too-old",
      keepInput: true,
    });
  });

  it("does not call an unattributed answer a success", async () => {
    const built = harness(async () => ({
      ok: true,
      claim: "held",
      outcome: {
        state: "unknown",
        code: "NO_RECEIPT",
        detail: "the request was sent but no answer arrived.",
        commandId: "deploy",
        sent: true,
      },
    }));

    built.surface.watch({ agentId: AGENT, conversationId: CONVERSATION });
    built.surface.receive(viewFrame(snapshot()));

    const result = await built.surface.run(
      { agentId: AGENT, conversationId: CONVERSATION, token: TOKEN },
      DECLARED,
    );

    expect(result).toMatchObject({
      state: "unknown",
      code: "NO_RECEIPT",
      reason: "outcome-unknown",
      keepInput: true,
    });
  });

  it("reports a declaration that went away while the request was out", async () => {
    const built = harness(async () => ({
      ok: true,
      claim: "held",
      outcome: {
        state: "completed",
        requestId: "req-2",
        commandId: "deploy",
        output: "deployed",
        settlement: "receipt",
        declaration: "unchanged",
      },
    }));

    built.surface.watch({ agentId: AGENT, conversationId: CONVERSATION });
    built.surface.receive(viewFrame(snapshot()));

    const pending = built.surface.run(
      { agentId: AGENT, conversationId: CONVERSATION, token: TOKEN },
      DECLARED,
    );

    // The runtime withdrew the declaration while the answer was on its way.
    built.surface.receive(viewFrame(null, { revision: 2 }));

    const result = await pending;

    expect(result.state).toBe("completed");
    if (result.state !== "completed") return;
    expect(result.declaration).toBe("withdrawn");
  });

  it("refuses locally when the page holds no claim, without a round trip", async () => {
    const built = watching();

    built.surface.receive(viewFrame(snapshot()));

    const result = await built.surface.run(
      { agentId: AGENT, conversationId: CONVERSATION, token: "  " },
      DECLARED,
    );

    expect(result).toMatchObject({ state: "refused", code: "NOT_CLAIMED", reason: "not-claimed" });
    expect(built.calls.filter((call) => call.channel === RUN_CHANNEL)).toHaveLength(0);
  });

  it("refuses locally when the window holds no current declaration", async () => {
    const built = watching();

    const result = await built.surface.run(
      { agentId: AGENT, conversationId: CONVERSATION, token: TOKEN },
      DECLARED,
    );

    expect(result).toMatchObject({ state: "refused", code: "UNDECLARED", reason: "not-declared" });
  });

  it("reads this route's own refusal codes", async () => {
    const built = harness(async () => ({
      ok: false,
      code: "NOT_CLAIMED",
      detail: "this sender holds no claim on that conversation.",
    }));

    built.surface.watch({ agentId: AGENT, conversationId: CONVERSATION });
    built.surface.receive(viewFrame(snapshot()));

    const result = await built.surface.run(
      { agentId: AGENT, conversationId: CONVERSATION, token: TOKEN },
      DECLARED,
    );

    expect(result).toMatchObject({ state: "refused", code: "NOT_CLAIMED", reason: "not-claimed" });
  });

  it("reports an unreadable answer as unknown, never as a receipt", async () => {
    const built = harness(async () => ({ ok: true }));

    built.surface.watch({ agentId: AGENT, conversationId: CONVERSATION });
    built.surface.receive(viewFrame(snapshot()));

    const result = await built.surface.run(
      { agentId: AGENT, conversationId: CONVERSATION, token: TOKEN },
      DECLARED,
    );

    expect(result).toMatchObject({
      state: "unknown",
      code: "UNREADABLE_REPLY",
      reason: "outcome-unknown",
    });
  });

  it("reports a bridge that threw as an unknown outcome", async () => {
    const calls: Call[] = [];

    const surface = createWorkspaceModCommands({
      invoke: async (channel, payload) => {
        calls.push({ channel, payload });

        if (channel === RUN_CHANNEL) throw new Error("ipc closed");

        return undefined;
      },
      instanceId: INSTANCE,
      runChannel: RUN_CHANNEL,
    });

    surface.watch({ agentId: AGENT, conversationId: CONVERSATION });
    surface.receive(viewFrame(snapshot()));

    const result = await surface.run(
      { agentId: AGENT, conversationId: CONVERSATION, token: TOKEN },
      DECLARED,
    );

    expect(result).toMatchObject({ state: "unknown", code: "SEND_THREW", keepInput: true });
    expect(calls.filter((call) => call.channel === RUN_CHANNEL)).toHaveLength(1);
  });

  it("reports a busy target with its own reason", async () => {
    const built = harness(async () => ({
      ok: true,
      claim: "held",
      outcome: {
        state: "refused",
        code: "BUSY",
        commandId: "deploy",
        sent: false,
        detail: "another mod command is already in flight.",
      },
    }));

    built.surface.watch({ agentId: AGENT, conversationId: CONVERSATION });
    built.surface.receive(viewFrame(snapshot()));

    const result = await built.surface.run(
      { agentId: AGENT, conversationId: CONVERSATION, token: TOKEN },
      DECLARED,
    );

    expect(result).toMatchObject({ state: "refused", code: "BUSY", reason: "busy" });
  });

  it("maps one code to one reason, and an unknown code to a refusal", () => {
    expect(reasonForModCommandCode("RECEIPTS_UNAVAILABLE")).toBe("engine-too-old");
    expect(reasonForModCommandCode("STALE_CONNECTION")).toBe("connection-moved");
    expect(reasonForModCommandCode("RECONNECTED")).toBe("connection-moved");
    expect(reasonForModCommandCode("DECLARATION_CHANGED")).toBe("declaration-gone");
    expect(reasonForModCommandCode("BLOCKED_NAME")).toBe("name-reserved");
    expect(reasonForModCommandCode("ENGINE_REFUSED")).toBe("runtime-refused");
    expect(reasonForModCommandCode("SOMETHING_NEW")).toBe("refused");
  });
});
