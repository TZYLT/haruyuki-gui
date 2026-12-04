/**
 * Tests for the child's mod command route.
 *
 * What this suite pins
 *   The route is the composition between the pipe family and the shared actions,
 *   so each case checks the two facts the host acts on: which reading the pipe
 *   receives, and whether a run reached the channel at all. The channel itself is
 *   a stub: its decisions are the shared actions' and are tested beside them.
 */

import type { ModCommandChannel, ModCommandOutcome, ModCommandReadout } from "@haruyuki/core";
import { describe, expect, it } from "vitest";

import type { ModCommandInvoke } from "../mod-command-messages.js";
import { answerModCommand } from "../mod-command-route.js";

const TARGET = { agentId: "agent-mod", conversationId: "conv-mod" };
const DECLARATION = { id: "lab-out", description: "output", usage: "[text]" };

function channelOf(options: {
  reading?: ModCommandReadout;
  outcome?: ModCommandOutcome;
  onRun?: (target: unknown, expected: unknown, args: string | undefined) => void;
}): ModCommandChannel {
  return {
    connection: 3,
    read: () => options.reading ?? { kind: "none" },
    run: async (target, expected, args) => {
      options.onRun?.(target, expected, args);

      return (
        options.outcome ?? {
          state: "unknown",
          code: "NO_RECEIPT",
          detail: "no answer",
          commandId: DECLARATION.id,
          sent: true,
        }
      );
    },
    pending: () => null,
    withdraw: () => false,
  };
}

describe("answerModCommand", () => {
  it("refuses when no engine lifetime holds a route", async () => {
    const invoke: ModCommandInvoke = {
      kind: "mod.command.invoke",
      callId: "c1",
      op: "read",
      target: TARGET,
    };

    const answer = await answerModCommand(null, invoke);

    expect(answer).toEqual({ ok: false, op: "read", reason: "no engine is running in this child" });
  });

  it("maps the channel's 'none' to the pipe's 'unstated'", async () => {
    const invoke: ModCommandInvoke = {
      kind: "mod.command.invoke",
      callId: "c2",
      op: "read",
      target: TARGET,
    };

    const answer = await answerModCommand(channelOf({ reading: { kind: "none" } }), invoke);

    expect(answer).toEqual({ ok: true, op: "read", reading: { kind: "unstated" } });
  });

  it("passes a snapshot through unchanged", async () => {
    const snapshot = {
      target: TARGET,
      connection: 3,
      commands: [{ id: "lab-out", description: "output", usage: null }],
      blocked: [],
      repeated: [],
    };
    const invoke: ModCommandInvoke = {
      kind: "mod.command.invoke",
      callId: "c3",
      op: "read",
      target: TARGET,
    };

    const answer = await answerModCommand(
      channelOf({ reading: { kind: "snapshot", snapshot } }),
      invoke,
    );

    expect(answer).toEqual({ ok: true, op: "read", reading: { kind: "snapshot", snapshot } });
  });

  it("forwards the exact target, generation, declaration and arguments of a run", async () => {
    let seen: unknown[] = [];
    const outcome: ModCommandOutcome = {
      state: "completed",
      requestId: "req-1",
      commandId: "lab-out",
      output: "lab-out:alpha",
      settlement: "receipt",
      declaration: "unchanged",
    };
    const invoke: ModCommandInvoke = {
      kind: "mod.command.invoke",
      callId: "c4",
      op: "run",
      target: TARGET,
      connection: 3,
      declaration: DECLARATION,
      args: "alpha",
    };

    const answer = await answerModCommand(
      channelOf({
        outcome,
        onRun: (target, expected, args) => {
          seen = [target, expected, args];
        },
      }),
      invoke,
    );

    expect(seen).toEqual([{ ...TARGET, connection: 3 }, DECLARATION, "alpha"]);
    expect(answer).toEqual({ ok: true, op: "run", outcome });
  });

  it("keeps an unknown outcome unknown", async () => {
    const outcome: ModCommandOutcome = {
      state: "unknown",
      code: "RECONNECTED",
      detail: "the link moved",
      commandId: "lab-out",
      sent: true,
    };
    const invoke: ModCommandInvoke = {
      kind: "mod.command.invoke",
      callId: "c5",
      op: "run",
      target: TARGET,
      connection: 3,
      declaration: DECLARATION,
      args: "",
    };

    const answer = await answerModCommand(channelOf({ outcome }), invoke);

    expect(answer).toEqual({ ok: true, op: "run", outcome });
  });
});
