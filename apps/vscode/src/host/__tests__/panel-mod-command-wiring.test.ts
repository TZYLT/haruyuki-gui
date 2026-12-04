/**
 * Tests for the host's mod command composition.
 *
 * What this suite pins
 *   Two seams that decide whether a page's click becomes a pipe ask: the tracker
 *   answers every ask exactly once (a reply, a timeout, or the pipe closing), and
 *   the wiring refuses a name the command surface owns before the child is asked.
 *   The panel dispatcher's own gates are tested beside it; these cases only check
 *   what this shell adds.
 */

import type { ModCommandOutcome } from "@haruyuki/core";
import { describe, expect, it, vi } from "vitest";

import type { CoreHost } from "../core-host.js";
import { createModCommandTracker } from "../core-host-mod-commands.js";
import type { ModCommandAsk } from "../core-host-mod-commands.js";
import {
  createCoreModCommandAsk,
  createPanelModCommandWiring,
} from "../panel-mod-command-wiring.js";
import type { ModCommandReply } from "../../core/mod-command-messages.js";

const TARGET = { agentId: "agent-mod", conversationId: "conv-mod" };
const DECLARATION = { id: "lab-out", description: "output", usage: null };

function readAsk(callId: string): ModCommandAsk {
  return { callId, op: "read", target: TARGET };
}

function runAsk(callId: string): ModCommandAsk {
  return {
    callId,
    op: "run",
    target: TARGET,
    connection: 2,
    declaration: DECLARATION,
    args: "",
  };
}

function replyOf(ask: ModCommandAsk): ModCommandReply {
  if (ask.op === "read") {
    return {
      kind: "mod.command.reply",
      callId: ask.callId,
      op: "read",
      ok: true,
      reading: { kind: "unstated" },
    };
  }

  return {
    kind: "mod.command.reply",
    callId: ask.callId,
    op: "run",
    ok: true,
    outcome: {
      state: "completed",
      requestId: "req-1",
      commandId: "lab-out",
      output: "ok",
      settlement: "receipt",
      declaration: "unchanged",
    },
  };
}

describe("createModCommandTracker", () => {
  it("settles one ask with its addressed reply", async () => {
    const sent: ModCommandAsk[] = [];
    const tracker = createModCommandTracker({
      send: (message) => {
        sent.push(message as ModCommandAsk);

        return true;
      },
      runTimeoutMs: 5_000,
    });

    const settled = tracker.ask(readAsk("c1"));

    expect(tracker.settle(replyOf(readAsk("c1")))).toBe(true);
    await expect(settled).resolves.toMatchObject({ callId: "c1", ok: true });
    expect(sent).toHaveLength(1);
  });

  it("refuses a reply whose operation differs from the ask's", async () => {
    const tracker = createModCommandTracker({ send: () => true, runTimeoutMs: 5_000 });
    const settled = tracker.ask(readAsk("c2"));

    expect(tracker.settle(replyOf(runAsk("c2")))).toBe(false);

    tracker.fail("the pipe closed");
    await expect(settled).resolves.toMatchObject({ reason: "the pipe closed" });
  });

  it("answers a read that outlives its budget instead of waiting", async () => {
    vi.useFakeTimers();

    try {
      const tracker = createModCommandTracker({ send: () => true, runTimeoutMs: 5_000 });
      const settled = tracker.ask(readAsk("c3"));

      await vi.advanceTimersByTimeAsync(10_000);

      await expect(settled).resolves.toMatchObject({
        callId: "c3",
        ok: false,
        reason: "no mod command reply within 10000 ms",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("settles every ask when the pipe closes", async () => {
    const tracker = createModCommandTracker({ send: () => true, runTimeoutMs: 5_000 });
    const first = tracker.ask(readAsk("c4"));
    const second = tracker.ask(runAsk("c5"));

    tracker.fail("the core child exited");

    await expect(first).resolves.toMatchObject({ ok: false, callId: "c4" });
    await expect(second).resolves.toMatchObject({ ok: false, callId: "c5" });
  });

  it("refuses without sending when the child pipe cannot take the ask", async () => {
    const tracker = createModCommandTracker({ send: () => false, runTimeoutMs: 5_000 });

    await expect(tracker.ask(readAsk("c6"))).resolves.toMatchObject({
      ok: false,
      reason: "the core child pipe is closed",
    });
  });
});

describe("createCoreModCommandAsk", () => {
  it("answers a refusal when the host has no transport", async () => {
    const ask = createCoreModCommandAsk({} as Pick<CoreHost, "modCommand">);

    await expect(ask(readAsk("c7"))).resolves.toMatchObject({
      ok: false,
      reason: "this build has no mod command transport to the core child",
    });
  });
});

describe("createPanelModCommandWiring", () => {
  function snapshotOf(commandIds: readonly string[]) {
    return {
      target: TARGET,
      connection: 2,
      commands: commandIds.map((id) => ({ id, description: id, usage: null })),
      blocked: [],
      repeated: [],
    };
  }

  it("refuses a reserved name without asking the child to run it", async () => {
    const asks: ModCommandAsk[] = [];
    const wiring = createPanelModCommandWiring(
      async (ask) => {
        asks.push(ask);

        return {
          kind: "mod.command.reply",
          callId: ask.callId,
          op: "read",
          ok: true,
          reading: { kind: "snapshot", snapshot: snapshotOf(["rename", "lab-out"]) },
        } as ModCommandReply;
      },
      () => undefined,
    );

    const reply = await wiring.dispatch.run(TARGET, "mod.rename", "");

    expect(reply.ok).toBe(false);
    expect(asks.map((ask) => ask.op)).toEqual(["read"]);
  });

  it("answers a declared command from the child's completed outcome", async () => {
    const wiring = createPanelModCommandWiring(
      async (ask) => {
        if (ask.op === "read") {
          return {
            kind: "mod.command.reply",
            callId: ask.callId,
            op: "read",
            ok: true,
            reading: { kind: "snapshot", snapshot: snapshotOf(["lab-out"]) },
          };
        }

        const outcome: ModCommandOutcome = {
          state: "completed",
          requestId: "req-1",
          commandId: "lab-out",
          output: "lab-out:alpha",
          settlement: "receipt",
          declaration: "unchanged",
        };

        return { kind: "mod.command.reply", callId: ask.callId, op: "run", ok: true, outcome };
      },
      () => undefined,
    );

    const reply = await wiring.dispatch.run(TARGET, "mod.lab-out", "alpha");

    expect(reply).toMatchObject({ ok: true, completion: "answered" });
  });

  it("keeps a pipe that went silent unknown rather than refused", async () => {
    const wiring = createPanelModCommandWiring(
      async (ask) => {
        if (ask.op === "read") {
          return {
            kind: "mod.command.reply",
            callId: ask.callId,
            op: "read",
            ok: true,
            reading: { kind: "snapshot", snapshot: snapshotOf(["lab-out"]) },
          };
        }

        return {
          kind: "mod.command.reply",
          callId: ask.callId,
          op: "run",
          ok: false,
          reason: "no mod command reply within 60000 ms",
        };
      },
      () => undefined,
    );

    const reply = await wiring.dispatch.run(TARGET, "mod.lab-out", "alpha");

    expect(reply.ok).toBe(false);
    expect(reply.ok ? "" : reply.code).toBe("TIMEOUT");
  });

  it("keeps a non-mod path with the base chain", async () => {
    const base = {
      run: vi.fn(async () => ({ ok: true as const, completion: "answered" as const, data: null })),
    };
    const wiring = createPanelModCommandWiring(
      async (ask) =>
        ({
          kind: "mod.command.reply",
          callId: ask.callId,
          op: "read",
          ok: false,
          reason: "unused",
        }) as ModCommandReply,
      () => undefined,
    );

    const joined = wiring.join(base);

    await joined.run(TARGET, "reload", "");

    expect(wiring.dispatch.handles("reload")).toBe(false);
    expect(base.run).toHaveBeenCalledWith(TARGET, "reload", "");
  });
});
