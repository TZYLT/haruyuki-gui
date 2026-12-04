/**
 * The window's maintenance section over a fake preload bridge.
 *
 * These cases are about the three things the section can get wrong before a
 * request ever reaches the main process:
 *
 * - the route it names: the request goes to the shared maintenance channel with
 *   the pane's own binding, and the claim is read when the reader presses rather
 *   than when the pane was built;
 * - the declaration it honours: a slash command the runtime has not stated, or
 *   stated an unreadable list for, is refused with a visible sentence and
 *   nothing is sent;
 * - the answer it reports: a receipt stays a receipt, a refusal keeps the route's
 *   sentence, and an outcome nobody can attribute stays unknown so the page does
 *   not invite a retry.
 *
 * The route is faked here; its own tests cover the gating on the main side. What
 * is under test is the translation between the page's three arms and the wire.
 */

import { describe, expect, it } from "vitest";

import { MAINTENANCE_COMMAND_CHANNEL } from "../../shared/channels/maintenance-command.js";
import {
  buildWindowMaintenanceCommandTransport,
  type MaintenanceCommandBridge,
} from "../workspace-maintenance-command-wiring.js";
import type {
  MaintenanceCommandDeclaration,
  MaintenanceCommandWireRequest,
} from "../workspace-maintenance-commands.js";

const HOME = "dh-0123456789abcdef";
const GENERATION = 3;

const AGENT = "agent-ada";
const CONVERSATION = "conv-1";

/** One request the fake route recorded. */
interface Recorded {
  readonly channel: string;
  readonly request: MaintenanceCommandWireRequest;
}

/** The fake route plus the transport built over it. */
interface Harness {
  readonly recorded: Recorded[];
  readonly transport: ReturnType<typeof buildWindowMaintenanceCommandTransport>;
}

/**
 * Build the section over a fake bridge.
 *
 * @param options the answer, the declaration and the claim reader
 * @returns the recorder and the transport
 */
function harnessOf(options: {
  readonly answer?: unknown | ((request: MaintenanceCommandWireRequest) => Promise<unknown>);
  readonly declaration?: MaintenanceCommandDeclaration;
  readonly claim?: () => string | null;
  readonly currentAgentId?: () => string | null;
}): Harness {
  const recorded: Recorded[] = [];

  const bridge: MaintenanceCommandBridge = {
    async invoke(channel, payload) {
      const request = payload as MaintenanceCommandWireRequest;

      recorded.push({ channel, request });

      if (options.answer === undefined) {
        return { ok: true, outcome: { state: "completed", commandId: "doctor", output: "" } };
      }

      return typeof options.answer === "function" ? options.answer(request) : options.answer;
    },
  };

  return {
    recorded,
    transport: buildWindowMaintenanceCommandTransport({
      bridge,
      agentId: AGENT,
      conversationId: CONVERSATION,
      home: HOME,
      generation: GENERATION,
      claim: options.claim ?? (() => "claim-1"),
      currentAgentId: options.currentAgentId ?? (() => AGENT),
      currentConversationId: () => CONVERSATION,
      readDeclaration: () =>
        options.declaration ?? { kind: "declared", commands: ["doctor", "reflect"] },
      scopeKey: "pane-key",
    }),
  };
}

/** A completed receipt as the route carries it. */
function completed(output: string): unknown {
  return {
    ok: true,
    outcome: { state: "completed", commandId: "doctor", output, settlement: "command-receipt" },
  };
}

describe("buildWindowMaintenanceCommandTransport", () => {
  it("sends the request on the shared maintenance channel with the pane's binding", async () => {
    const { recorded, transport } = harnessOf({ answer: completed("the engine said so") });

    const result = await transport.run("doctor", "why is it slow");

    expect(result).toEqual({ kind: "completed", output: "the engine said so" });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.channel).toBe(MAINTENANCE_COMMAND_CHANNEL);
    expect(recorded[0]?.request).toEqual({
      verb: "runSlash",
      claim: "claim-1",
      target: {
        agentId: AGENT,
        conversationId: CONVERSATION,
        scope: { home: HOME, generation: GENERATION },
      },
      commandId: "doctor",
      args: "why is it slow",
    });
  });

  it("reads the claim when the command runs, not when the pane was built", async () => {
    let claim = "claim-1";

    const { recorded, transport } = harnessOf({ claim: () => claim });

    await transport.run("doctor", "");

    claim = "claim-2";

    await transport.run("reflect", "");

    expect(recorded.map((row) => row.request.claim)).toEqual(["claim-1", "claim-2"]);
  });

  it("advertises the three maintenance paths for a complete binding", () => {
    const { transport } = harnessOf({});

    expect(transport.supports("doctor")).toBe(true);
    expect(transport.supports("reflect")).toBe(true);
    expect(transport.supports("recompile")).toBe(true);
    expect(transport.supports("compact")).toBe(false);
  });

  it("refuses an unstated declaration with a visible sentence and sends nothing", async () => {
    const { recorded, transport } = harnessOf({ declaration: { kind: "unstated" } });

    const result = await transport.run("doctor", "");

    expect(result).toEqual({
      kind: "refused",
      reason:
        "The runtime has not stated which commands it supports for this agent yet, so /doctor was not sent.",
    });
    expect(recorded).toHaveLength(0);
  });

  it("refuses an unreadable declaration and sends nothing", async () => {
    const { recorded, transport } = harnessOf({ declaration: { kind: "unreadable" } });

    const result = await transport.run("reflect", "");

    expect(result).toEqual({
      kind: "refused",
      reason:
        "The runtime's command list could not be read for this agent, so /reflect was not sent.",
    });
    expect(recorded).toHaveLength(0);
  });

  it("refuses an id the runtime does not advertise and sends nothing", async () => {
    const { recorded, transport } = harnessOf({
      declaration: { kind: "declared", commands: ["doctor"] },
    });

    const result = await transport.run("reflect", "");

    expect(result).toEqual({
      kind: "refused",
      reason:
        "The runtime does not advertise /reflect for this agent right now, so it was not sent.",
    });
    expect(recorded).toHaveLength(0);
  });

  it("does not gate a recompile on the slash-command declaration", async () => {
    const { recorded, transport } = harnessOf({
      declaration: { kind: "unstated" },
      answer: {
        ok: true,
        outcome: { state: "completed", commandId: "recompile", result: null },
      },
    });

    const result = await transport.run("recompile", "");

    expect(result).toEqual({ kind: "completed", output: null });
    expect(recorded[0]?.request).toMatchObject({ verb: "recompile", claim: "claim-1" });
  });

  it("keeps a route refusal's own sentence", async () => {
    const { transport } = harnessOf({
      answer: {
        ok: false,
        code: "UNDECLARED",
        detail: "the runtime is not advertising this command for the target right now.",
        sent: false,
      },
    });

    const result = await transport.run("doctor", "");

    expect(result).toEqual({
      kind: "refused",
      reason: "the runtime is not advertising this command for the target right now.",
    });
  });

  it("turns a refusal that may have been sent into unknown", async () => {
    const { transport } = harnessOf({
      answer: {
        ok: false,
        code: "STALE_TARGET",
        detail: "the pane claim ended before the command answered",
        sent: true,
      },
    });

    const result = await transport.run("reflect", "");

    expect(result).toEqual({ kind: "unknown" });
  });

  it("keeps an unknown outcome unknown and never retries it", async () => {
    const { recorded, transport } = harnessOf({
      answer: { ok: true, outcome: { state: "unknown", sent: true } },
    });

    const result = await transport.run("doctor", "");

    expect(result).toEqual({ kind: "unknown" });
    expect(recorded).toHaveLength(1);
  });

  it("reports an answer that arrived after the pane moved as unknown", async () => {
    let current: string | null = AGENT;

    const { transport } = harnessOf({
      answer: async () => {
        current = "agent-grace";

        return completed("");
      },
      currentAgentId: () => current,
    });

    const result = await transport.run("doctor", "");

    expect(result).toEqual({ kind: "unknown" });
  });
});
