/**
 * Tests for the panel's mod command route.
 *
 * What this suite is pinning
 *   The route is a gate in front of a child that owns the real decisions, so
 *   each case asserts the two things a reader acts on: what the page was told
 *   and whether the child was asked at all. A case that only checked the reply
 *   would stay green if the route asked the child about a name the runtime does
 *   not declare, or handed it a declaration the page never drew.
 *
 *   The report side is deliberately asserted in the closed reply vocabulary the
 *   page branches on: an old engine must be a capability refusal with a readable
 *   reason (not a wait, not a success), a connection that moved must never be
 *   `ok: true`, and a correlated answer must stay `answered` even when the
 *   declaration it authorized was withdrawn while it ran.
 */

import { describe, expect, it } from "vitest";

import type { CommandReply, ModCatalogSnapshot, ModCommandOutcome } from "@haruyuki/core";

import type { PanelCommandScope } from "../../shared/panel-command-messages.js";
import {
  MOD_COMMAND_REPLY_CODES,
  createPanelModCommandDispatch,
  isModCommandPath,
  modCommandPath,
  readModCommandId,
} from "../panel-mod-command-dispatch.js";
import type {
  PanelModCommandDispatchDeps,
  PanelModCommandReadout,
  PanelModCommandRunRequest,
  PanelModCommandSource,
} from "../panel-mod-command-dispatch.js";

const AGENT = "agent-mod";
const CONVERSATION = "conv-mod";
const GENERATION = 7;

/** One declared command, as the catalog's snapshot holds it. */
type DeclaredCommand = ModCatalogSnapshot["commands"][number];

/** The verified pair a panel link would hand the dispatcher. */
const SCOPE: PanelCommandScope = { agentId: AGENT, conversationId: CONVERSATION };

/** One declared command. */
function commandOf(id = "deploy", description = `Runs ${id}`): DeclaredCommand {
  return Object.freeze({ id, description, usage: null });
}

/** One frozen snapshot for the default pair. */
function snapshotOf(
  options: {
    readonly commands?: readonly DeclaredCommand[];
    readonly blocked?: readonly { id: string; description: string; usage: string | null }[];
    readonly repeated?: readonly string[];
    readonly connection?: number;
    readonly agentId?: string;
    readonly conversationId?: string;
  } = {},
): ModCatalogSnapshot {
  return Object.freeze({
    target: Object.freeze({
      agentId: options.agentId ?? AGENT,
      conversationId: options.conversationId ?? CONVERSATION,
    }),
    connection: options.connection ?? GENERATION,
    commands: Object.freeze(options.commands ?? [commandOf()]),
    blocked: Object.freeze(
      (options.blocked ?? []).map((command) =>
        Object.freeze({ ...command, reason: "reserved-name" as const }),
      ),
    ),
    repeated: Object.freeze([...(options.repeated ?? [])]),
  });
}

/** A source that records what it was asked and answers from one script. */
function sourceOf(
  options: {
    readonly reading?:
      PanelModCommandReadout | ((scope: PanelCommandScope) => PanelModCommandReadout);
    readonly outcome?: ModCommandOutcome | (() => Promise<ModCommandOutcome>);
  } = {},
): {
  readonly source: PanelModCommandSource;
  readonly reads: PanelCommandScope[];
  readonly runs: PanelModCommandRunRequest[];
} {
  const reads: PanelCommandScope[] = [];
  const runs: PanelModCommandRunRequest[] = [];
  const reading = options.reading ?? { kind: "snapshot", snapshot: snapshotOf() };
  const outcome = options.outcome ?? completed();

  return {
    reads,
    runs,
    source: {
      read(scope) {
        reads.push(scope);

        return typeof reading === "function" ? reading(scope) : reading;
      },
      async run(request) {
        runs.push(request);

        return typeof outcome === "function" ? outcome() : outcome;
      },
    },
  };
}

/** One correlated success. */
function completed(
  options: {
    readonly declaration?: "unchanged" | "withdrawn";
    readonly output?: string;
    readonly commandId?: string;
  } = {},
): ModCommandOutcome {
  return {
    state: "completed",
    requestId: "req-1",
    commandId: options.commandId ?? "deploy",
    output: options.output ?? "deployed",
    settlement: "receipt",
    declaration: options.declaration ?? "unchanged",
  };
}

/** One refusal from the shared actions. */
function refusedOutcome(
  code: "RECEIPTS_UNAVAILABLE" | "ENGINE_REFUSED" | "UNDECLARED",
  engineText?: string,
): ModCommandOutcome {
  return {
    state: "refused",
    code,
    detail: `the shared actions refused with ${code}`,
    commandId: "deploy",
    sent: code === "ENGINE_REFUSED",
    ...(engineText === undefined ? {} : { engineText }),
  };
}

/** One unknown outcome from the shared actions. */
function unknownOutcome(code: "RECONNECTED" | "NO_RECEIPT" | "UNATTRIBUTED"): ModCommandOutcome {
  return {
    state: "unknown",
    code,
    detail: `the shared actions could not settle ${code}`,
    commandId: "deploy",
    requestId: "req-1",
    sent: true,
  };
}

/** The dispatcher over one fake source. */
function dispatcherOf(
  options: Parameters<typeof sourceOf>[0] = {},
  extra: Pick<PanelModCommandDispatchDeps, "log"> = {},
): {
  readonly dispatch: ReturnType<typeof createPanelModCommandDispatch>;
  readonly source: ReturnType<typeof sourceOf>;
} {
  const source = sourceOf(options);
  const deps: PanelModCommandDispatchDeps = { source: source.source, ...extra };

  return { dispatch: createPanelModCommandDispatch(deps), source };
}

/** @param reply one reply @returns whether it is the failure arm */
function failed(reply: CommandReply): reply is Extract<CommandReply, { ok: false }> {
  return !reply.ok;
}

describe("the path grammar", () => {
  it("names and reads only mod command paths", () => {
    expect(modCommandPath("deploy")).toBe("mod.deploy");
    expect(readModCommandId("mod.deploy")).toBe("deploy");
    expect(readModCommandId("mod.deploy-staging")).toBe("deploy-staging");
    expect(isModCommandPath("mod.deploy")).toBe(true);
  });

  it("refuses everything else, including ids the engine could not have declared", () => {
    for (const path of [
      "deploy",
      "mod.",
      "mod.Deploy",
      "mod.deploy.now",
      "mod.deploy/now",
      "mod..deploy",
      "agent rename",
      "reload",
      `mod.${"a".repeat(101)}`,
    ]) {
      expect(readModCommandId(path)).toBeNull();
      expect(isModCommandPath(path)).toBe(false);
    }
  });

  it("leaves other paths to the next dispatcher in the chain", () => {
    const { dispatch } = dispatcherOf();

    expect(dispatch.handles("mod.deploy")).toBe(true);
    expect(dispatch.handles("agent rename")).toBe(false);
    expect(dispatch.handles("compact.select-topic")).toBe(false);
  });
});

describe("the gate in front of the child", () => {
  it("refuses a bad path without reading or running", async () => {
    const { dispatch, source } = dispatcherOf();
    const reply = await dispatch.run(SCOPE, "deploy", "");

    expect(failed(reply) ? reply.code : "").toBe("COMMAND_BAD_PAYLOAD");
    expect(source.reads).toHaveLength(0);
    expect(source.runs).toHaveLength(0);
  });

  it("refuses too much argument text without reading or running", async () => {
    const { dispatch, source } = dispatcherOf();
    const reply = await dispatch.run(SCOPE, "mod.deploy", "x".repeat(5000));

    expect(failed(reply) ? reply.code : "").toBe("COMMAND_BAD_PAYLOAD");
    expect(source.reads).toHaveLength(0);
    expect(source.runs).toHaveLength(0);
  });

  it("refuses when the runtime has stated nothing yet", async () => {
    const { dispatch, source } = dispatcherOf({ reading: { kind: "unstated" } });
    const reply = await dispatch.run(SCOPE, "mod.deploy", "");

    expect(failed(reply) ? reply.code : "").toBe("REJECTED");
    expect(failed(reply) ? reply.detail : "").toContain("has not stated");
    expect(source.runs).toHaveLength(0);
  });

  it("refuses when the reading could not be read, and says so", async () => {
    const { dispatch, source } = dispatcherOf({ reading: { kind: "unreadable" } });
    const reply = await dispatch.run(SCOPE, "mod.deploy", "");

    expect(failed(reply) ? reply.code : "").toBe("COMMAND_CHANNEL_UNAVAILABLE");
    expect(failed(reply) ? reply.detail : "").toContain("could not be read");
    expect(source.runs).toHaveLength(0);
  });

  it("refuses a reading that names another conversation", async () => {
    const { dispatch, source } = dispatcherOf({
      reading: { kind: "snapshot", snapshot: snapshotOf({ conversationId: "conv-other" }) },
    });
    const reply = await dispatch.run(SCOPE, "mod.deploy", "");

    expect(failed(reply) ? reply.code : "").toBe("MALFORMED_RESPONSE");
    expect(source.runs).toHaveLength(0);
  });

  it("refuses a name the command surface owns", async () => {
    const { dispatch, source } = dispatcherOf({
      reading: {
        kind: "snapshot",
        snapshot: snapshotOf({
          commands: [],
          blocked: [{ id: "deploy", description: "Runs deploy", usage: null }],
        }),
      },
    });
    const reply = await dispatch.run(SCOPE, "mod.deploy", "");

    expect(failed(reply) ? reply.code : "").toBe("REJECTED");
    expect(failed(reply) ? reply.detail : "").toContain("owns this name");
    expect(source.runs).toHaveLength(0);
  });

  it("refuses a command the runtime declared twice", async () => {
    const { dispatch, source } = dispatcherOf({
      reading: { kind: "snapshot", snapshot: snapshotOf({ repeated: ["deploy"] }) },
    });
    const reply = await dispatch.run(SCOPE, "mod.deploy", "");

    expect(failed(reply) ? reply.code : "").toBe("REJECTED");
    expect(failed(reply) ? reply.detail : "").toContain("more than once");
    expect(source.runs).toHaveLength(0);
  });

  it("refuses a command the runtime is not declaring right now", async () => {
    const { dispatch, source } = dispatcherOf({
      reading: { kind: "snapshot", snapshot: snapshotOf({ commands: [commandOf("other")] }) },
    });
    const reply = await dispatch.run(SCOPE, "mod.deploy", "");

    expect(failed(reply) ? reply.code : "").toBe("REJECTED");
    expect(source.runs).toHaveLength(0);
  });

  it("refuses a reading that failed to arrive without throwing", async () => {
    const source: PanelModCommandSource = {
      read() {
        throw new Error("the child is gone");
      },
      async run() {
        return completed();
      },
    };
    const dispatch = createPanelModCommandDispatch({ source });
    const reply = await dispatch.run(SCOPE, "mod.deploy", "");

    expect(failed(reply) ? reply.code : "").toBe("COMMAND_CHANNEL_UNAVAILABLE");
  });
});

describe("the exact run", () => {
  it("hands the child the connection and declaration it just read", async () => {
    const { dispatch, source } = dispatcherOf({
      reading: {
        kind: "snapshot",
        snapshot: snapshotOf({ connection: 9, commands: [commandOf("deploy", "Runs deploy")] }),
      },
    });
    const reply = await dispatch.run(SCOPE, "mod.deploy", " staging ");

    expect(source.reads).toEqual([SCOPE]);
    expect(source.runs).toHaveLength(1);
    expect(source.runs[0]).toEqual({
      target: { agentId: AGENT, conversationId: CONVERSATION, connection: 9 },
      expected: { id: "deploy", description: "Runs deploy", usage: null },
      args: " staging ",
    });

    expect(reply.ok).toBe(true);
    expect(reply.ok ? reply.completion : "").toBe("answered");
    expect(reply.ok && reply.completion === "answered" ? reply.data : null).toEqual({
      commandId: "deploy",
      requestId: "req-1",
      output: "deployed",
      settlement: "receipt",
      declaration: "unchanged",
    });
  });

  it("keeps an answered receipt answered when the declaration was withdrawn mid-run", async () => {
    const { dispatch } = dispatcherOf({ outcome: completed({ declaration: "withdrawn" }) });
    const reply = await dispatch.run(SCOPE, "mod.deploy", "");

    expect(reply.ok).toBe(true);
    expect(reply.ok && reply.completion === "answered" ? reply.data : null).toMatchObject({
      declaration: "withdrawn",
    });
  });

  it("accepts a synchronous reading from a host that holds a mirror", async () => {
    const { dispatch, source } = dispatcherOf({
      reading: { kind: "snapshot", snapshot: snapshotOf() },
    });
    const reply = await dispatch.run(SCOPE, "mod.deploy", "");

    expect(reply.ok).toBe(true);
    expect(source.runs).toHaveLength(1);
  });
});

describe("the page's own declaration", () => {
  it("runs what the page drew when it still matches", async () => {
    const drawn = { id: "deploy", description: "Runs deploy", usage: null };
    const { dispatch, source } = dispatcherOf({
      reading: {
        kind: "snapshot",
        snapshot: snapshotOf({ commands: [commandOf("deploy", "Runs deploy")] }),
      },
    });
    const reply = await dispatch.runDeclared(SCOPE, drawn, "");

    expect(reply.ok).toBe(true);
    expect(source.runs[0]?.expected).toEqual(drawn);
  });

  it("refuses before sending when the drawn declaration no longer matches", async () => {
    const { dispatch, source } = dispatcherOf({
      reading: {
        kind: "snapshot",
        snapshot: snapshotOf({ commands: [commandOf("deploy", "New text")] }),
      },
    });
    const reply = await dispatch.runDeclared(
      SCOPE,
      { id: "deploy", description: "Old text", usage: null },
      "",
    );

    expect(failed(reply) ? reply.code : "").toBe("REJECTED");
    expect(failed(reply) ? reply.detail : "").toContain("declaration changed");
    expect(source.runs).toHaveLength(0);
  });

  it("refuses a drawn id that is not a mod command id", async () => {
    const { dispatch, source } = dispatcherOf();
    const reply = await dispatch.runDeclared(
      SCOPE,
      { id: "Deploy", description: "Runs deploy", usage: null },
      "",
    );

    expect(failed(reply) ? reply.code : "").toBe("COMMAND_BAD_PAYLOAD");
    expect(source.runs).toHaveLength(0);
  });
});

describe("the unsettled outcomes", () => {
  it("answers an engine without the receipts capability as unavailable, with a reason", async () => {
    const { dispatch } = dispatcherOf({ outcome: refusedOutcome("RECEIPTS_UNAVAILABLE") });
    const reply = await dispatch.run(SCOPE, "mod.deploy", "");

    expect(failed(reply) ? reply.code : "").toBe("COMMAND_CAPABILITY_UNAVAILABLE");
    expect(failed(reply) ? reply.detail : "").toContain("RECEIPTS_UNAVAILABLE");
    expect(reply.ok).toBe(false);
  });

  it("never reports a connection that moved as a completed command", async () => {
    const { dispatch } = dispatcherOf({ outcome: unknownOutcome("RECONNECTED") });
    const reply = await dispatch.run(SCOPE, "mod.deploy", "");

    expect(reply.ok).toBe(false);
    expect(failed(reply) ? reply.code : "").toBe("NOT_CONNECTED");
  });

  it("answers a missing receipt as a timeout and an unreadable answer as malformed", async () => {
    const missing = dispatcherOf({ outcome: unknownOutcome("NO_RECEIPT") });
    const unattributed = dispatcherOf({ outcome: unknownOutcome("UNATTRIBUTED") });

    const first = await missing.dispatch.run(SCOPE, "mod.deploy", "");
    const second = await unattributed.dispatch.run(SCOPE, "mod.deploy", "");

    expect(failed(first) ? first.code : "").toBe("TIMEOUT");
    expect(failed(second) ? second.code : "").toBe("MALFORMED_RESPONSE");
    expect(first.ok).toBe(false);
    expect(second.ok).toBe(false);
  });

  it("carries the engine's own words beside the refusal", async () => {
    const { dispatch } = dispatcherOf({
      outcome: refusedOutcome("ENGINE_REFUSED", "busy: another run owns the conversation"),
    });
    const reply = await dispatch.run(SCOPE, "mod.deploy", "");

    expect(failed(reply) ? reply.engineText : null).toBe("busy: another run owns the conversation");
  });

  it("answers a throwing port as unknown rather than as a completion", async () => {
    const { dispatch } = dispatcherOf({
      outcome: () => Promise.reject(new Error("the route broke")),
    });
    const reply = await dispatch.run(SCOPE, "mod.deploy", "");

    expect(reply.ok).toBe(false);
    expect(failed(reply) ? reply.code : "").toBe("TIMEOUT");
  });
});

describe("the published code table", () => {
  it("maps every shared failure to a closed reply code", () => {
    for (const [shared, reply] of Object.entries(MOD_COMMAND_REPLY_CODES)) {
      expect(shared).not.toBe("");
      expect(typeof reply).toBe("string");
      expect(reply).not.toBe("");
    }
  });
});
