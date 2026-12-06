/**
 * The desktop window's maintenance adapter over a fake preload bridge.
 *
 * These cases are about the four things the adapter can get wrong, each of which
 * the page cannot repair afterwards:
 *
 * - the request it builds: the pair, the home and the generation come from the
 *   binding, the claim is read at request time, and a recompile never carries
 *   arguments as prose;
 * - the effective path: a binding the window cannot name offers nothing, and a
 *   path outside the adapter's four is refused without reaching the route;
 * - the answer it reports: a completed receipt is the page's completed arm, a
 *   refusal keeps the route's sentence, and an unknown outcome stays unknown;
 * - the late answer: an answer that arrives after the window moved is dropped
 *   rather than written into the binding now on screen.
 *
 * The route is faked here; its own tests cover the gating. What is under test is
 * the translation between the page's three arms and the host's wire.
 */

import { describe, expect, it } from "vitest";

import type { ConversationCommandTransport } from "@haruyuki/ui";

import {
  MAINTENANCE_COMMAND_PATHS,
  buildMaintenanceCommandTransport,
  maintenanceCommandAvailability,
  maintenanceTargetOf,
  type MaintenanceCommandBinding,
  type MaintenanceCommandPorts,
  type MaintenanceCommandWireRequest,
} from "../workspace-maintenance-commands.js";

const HOME = "dh-0123456789abcdef";
const GENERATION = 3;

const BINDING: MaintenanceCommandBinding = {
  agentId: "agent-ada",
  conversationId: "conv-1",
  home: HOME,
  generation: GENERATION,
};

/** One request the fake route recorded. */
interface Asked {
  readonly request: MaintenanceCommandWireRequest;
}

/** The fake route and the readers the adapter calls. */
interface Bridge {
  readonly asked: Asked[];
  readonly ports: MaintenanceCommandPorts;
}

/**
 * Build a fake bridge.
 *
 * @param answer the route's answer, or a function of the request
 * @param overrides reader overrides for one case
 * @returns the recorder and the ports
 */
function bridgeOf(
  answer: unknown | ((request: MaintenanceCommandWireRequest) => Promise<unknown>) = {
    ok: true,
    outcome: { state: "completed", commandId: "doctor", output: "", settlement: "command-receipt" },
  },
  overrides: Partial<MaintenanceCommandPorts> = {},
): Bridge {
  const asked: Asked[] = [];

  return {
    asked,
    ports: {
      invoke: async (request) => {
        asked.push({ request });

        return typeof answer === "function" ? answer(request) : answer;
      },
      claim: () => "claim-1",
      currentAgentId: () => BINDING.agentId,
      currentConversationId: () => BINDING.conversationId,
      ...overrides,
    },
  };
}

/** @param bridge the fake bridge @param binding the captured binding */
function transportOf(
  bridge: Bridge,
  binding: MaintenanceCommandBinding = BINDING,
): ConversationCommandTransport {
  return buildMaintenanceCommandTransport({
    binding,
    ports: bridge.ports,
    scopeKey: "scope-1",
  });
}

/** One completed receipt for a slash command. */
function completedSlash(commandId: "doctor" | "reflect" | "init", output: string): unknown {
  return {
    ok: true,
    outcome: { state: "completed", commandId, output, settlement: "command-receipt" },
  };
}

/** One completed receipt for a recompile. */
function completedRecompile(result: string | null): unknown {
  return {
    ok: true,
    outcome: {
      state: "completed",
      commandId: "recompile",
      conversationId: BINDING.conversationId,
      result,
      settlement: "command-receipt",
    },
  };
}

describe("maintenanceTargetOf", () => {
  it("names the four facts the route compares", () => {
    expect(maintenanceTargetOf(BINDING)).toEqual({
      agentId: BINDING.agentId,
      conversationId: BINDING.conversationId,
      scope: { home: HOME, generation: GENERATION },
    });
  });

  it("refuses an incomplete binding instead of filling a field", () => {
    expect(maintenanceTargetOf({ ...BINDING, agentId: null })).toBeNull();
    expect(maintenanceTargetOf({ ...BINDING, conversationId: null })).toBeNull();
    expect(maintenanceTargetOf({ ...BINDING, home: null })).toBeNull();
    expect(maintenanceTargetOf({ ...BINDING, generation: 0 })).toBeNull();
    expect(maintenanceTargetOf({ ...BINDING, generation: null })).toBeNull();
  });
});

describe("maintenanceCommandAvailability", () => {
  it("offers every path it carries for a complete binding", () => {
    const advertised = maintenanceCommandAvailability(BINDING);

    expect([...advertised].sort()).toEqual([...MAINTENANCE_COMMAND_PATHS].sort());
  });

  it("offers nothing for an incomplete binding", () => {
    expect(maintenanceCommandAvailability({ ...BINDING, home: null }).size).toBe(0);
  });
});

describe("buildMaintenanceCommandTransport", () => {
  it("carries the host's binding key and every path it carries", () => {
    const transport = transportOf(bridgeOf());

    expect(transport.scopeKey).toBe("scope-1");

    for (const path of MAINTENANCE_COMMAND_PATHS) expect(transport.supports(path)).toBe(true);

    expect(transport.supports("help")).toBe(false);
  });

  it("offers nothing when the window cannot name its target", async () => {
    const bridge = bridgeOf();
    const transport = transportOf(bridge, { ...BINDING, generation: null });

    expect(transport.supports("doctor")).toBe(false);

    const reply = await transport.run("doctor", "");

    expect(reply).toEqual({ kind: "refused", reason: null });
    expect(bridge.asked).toHaveLength(0);
  });

  it("sends doctor with the binding's target, the claim and the reader's words", async () => {
    const bridge = bridgeOf(completedSlash("doctor", ""));
    const transport = transportOf(bridge);

    const reply = await transport.run("doctor", "why is it slow");

    expect(reply).toEqual({ kind: "completed", output: null });
    expect(bridge.asked).toEqual([
      {
        request: {
          verb: "runSlash",
          claim: "claim-1",
          target: {
            agentId: BINDING.agentId,
            conversationId: BINDING.conversationId,
            scope: { home: HOME, generation: GENERATION },
          },
          commandId: "doctor",
          args: "why is it slow",
        },
      },
    ]);
  });

  it("keeps doctor's empty output empty: its answer is the conversation's turn", async () => {
    const bridge = bridgeOf(completedSlash("doctor", ""));
    const reply = await transportOf(bridge).run("doctor", "");

    expect(reply).toEqual({ kind: "completed", output: null });
  });

  it("sends the memory init word under the engine's own command id", async () => {
    const bridge = bridgeOf(completedSlash("init", "Memory initialization completed"));
    const reply = await transportOf(bridge).run("memory init", "");

    // The tree's word is `/memory init`; the engine's id is `init`. The request
    // must carry the id, or the route's closed list refuses it as unreadable.
    expect(bridge.asked).toEqual([
      {
        request: {
          verb: "runSlash",
          claim: "claim-1",
          target: {
            agentId: BINDING.agentId,
            conversationId: BINDING.conversationId,
            scope: { home: HOME, generation: GENERATION },
          },
          commandId: "init",
          args: "",
        },
      },
    ]);
    expect(reply).toEqual({ kind: "completed", output: "Memory initialization completed" });
  });

  it("shows the engine's own refusal sentence for a declined init", async () => {
    const bridge = bridgeOf({
      ok: true,
      outcome: {
        state: "refused",
        code: "ENGINE_REFUSED",
        commandId: "init",
        sent: true,
        detail: "the engine answered this request with a refusal.",
        engineText: "memory initialization needs the memory filesystem",
      },
    });

    const reply = await transportOf(bridge).run("memory init", "");

    // The page draws this as a refusal and keeps the reader's line; the words are
    // the engine's, never a progress sentence this adapter composed.
    expect(reply).toEqual({
      kind: "refused",
      reason:
        "the engine answered this request with a refusal. memory initialization needs the memory filesystem",
    });
  });

  it("checks the declaration against the engine's id, not the tree's word", async () => {
    const bridge = bridgeOf(completedSlash("init", "Memory initialization completed"), {
      readDeclaration: () => ({ kind: "declared", commands: ["init"] }),
    });

    const reply = await transportOf(bridge).run("memory init", "");

    // A runtime that advertises `init` has advertised `/memory init`; reading the
    // declaration with the tree's word would refuse a command that is available.
    expect(reply).toEqual({ kind: "completed", output: "Memory initialization completed" });
    expect(bridge.asked).toHaveLength(1);
  });

  it("refuses an init the runtime does not advertise, without calling the route", async () => {
    const bridge = bridgeOf(completedSlash("init", ""), {
      readDeclaration: () => ({ kind: "declared", commands: ["doctor", "reflect"] }),
    });

    const reply = await transportOf(bridge).run("memory init", "");

    expect(reply).toEqual({
      kind: "refused",
      reason:
        "The runtime does not advertise /memory init for this agent right now, so it was not sent.",
    });
    expect(bridge.asked).toHaveLength(0);
  });

  it("carries reflect's text verbatim", async () => {
    const bridge = bridgeOf(completedSlash("reflect", "reflection refused: memory disabled"));
    const reply = await transportOf(bridge).run("reflect", "--instruction focus");

    expect(reply).toEqual({
      kind: "completed",
      output: "reflection refused: memory disabled",
    });
    expect(bridge.asked[0]?.request).toMatchObject({ verb: "runSlash", commandId: "reflect" });
  });

  it("maps a shared refusal to the page's refused arm with the route's sentence", async () => {
    const bridge = bridgeOf({
      ok: true,
      outcome: {
        state: "refused",
        code: "UNDECLARED",
        detail: "the runtime is not advertising this command.",
      },
    });

    const reply = await transportOf(bridge).run("reflect", "");

    expect(reply).toEqual({
      kind: "refused",
      reason: "the runtime is not advertising this command.",
    });
  });

  it("quotes the engine's own words beside the shared detail", async () => {
    const bridge = bridgeOf({
      ok: true,
      outcome: {
        state: "refused",
        code: "ENGINE_REFUSED",
        detail: "the engine answered this request with a refusal.",
        engineText: "doctor is unavailable",
      },
    });

    const reply = await transportOf(bridge).run("doctor", "");

    expect(reply).toEqual({
      kind: "refused",
      reason: "the engine answered this request with a refusal. doctor is unavailable",
    });
  });

  it("turns a route-level refusal into the page's refused arm", async () => {
    const bridge = bridgeOf({
      ok: false,
      code: "MAINTENANCE_COMMAND_UNCONFIRMED",
      detail: "the reader cancelled before the recompile was sent.",
      commandId: "recompile",
      sent: false,
    });

    const reply = await transportOf(bridge).run("recompile", "");

    expect(reply).toEqual({
      kind: "refused",
      reason: "the reader cancelled before the recompile was sent.",
    });
  });

  it("treats a route refusal that says it sent as unknown", async () => {
    const bridge = bridgeOf({
      ok: false,
      code: "STALE_TARGET",
      detail: "the pane claim ended before the command answered",
      commandId: "doctor",
      sent: true,
    });

    const reply = await transportOf(bridge).run("doctor", "");

    expect(reply).toEqual({ kind: "unknown" });
  });

  it("keeps an unknown shared outcome unknown", async () => {
    const bridge = bridgeOf({
      ok: true,
      outcome: { state: "unknown", code: "NO_RECEIPT", detail: "no answer", sent: true },
    });

    const reply = await transportOf(bridge).run("reflect", "");

    expect(reply).toEqual({ kind: "unknown" });
  });

  it("answers a thrown route as unknown", async () => {
    const bridge = bridgeOf(async () => {
      throw new Error("the bridge is closed");
    });

    const reply = await transportOf(bridge).run("doctor", "");

    expect(reply).toEqual({ kind: "unknown" });
  });

  it("refuses when the pane presents no claim", async () => {
    const bridge = bridgeOf(completedSlash("doctor", ""), { claim: () => null });
    const reply = await transportOf(bridge).run("doctor", "");

    expect(reply).toEqual({ kind: "refused", reason: null });
    expect(bridge.asked).toHaveLength(0);
  });

  it("answers an unreadable route answer as unknown", async () => {
    const bridge = bridgeOf("not an answer");

    expect(await transportOf(bridge).run("doctor", "")).toEqual({ kind: "unknown" });
  });

  it("answers an unreadable outcome as unknown", async () => {
    const bridge = bridgeOf({ ok: true, outcome: "completed" });

    expect(await transportOf(bridge).run("doctor", "")).toEqual({ kind: "unknown" });
  });

  it("answers an outcome in an unknown state as unknown", async () => {
    const bridge = bridgeOf({ ok: true, outcome: { state: "finished" } });

    expect(await transportOf(bridge).run("doctor", "")).toEqual({ kind: "unknown" });
  });

  it("drops an answer the window moved agent away from", async () => {
    const bridge = bridgeOf(completedSlash("doctor", ""), {
      currentAgentId: () => "agent-bo",
    });

    const reply = await transportOf(bridge).run("doctor", "");

    expect(reply).toEqual({ kind: "unknown" });
  });

  it("drops an answer the window moved conversation away from", async () => {
    const bridge = bridgeOf(completedSlash("doctor", ""), {
      currentConversationId: () => "conv-2",
    });

    const reply = await transportOf(bridge).run("doctor", "");

    expect(reply).toEqual({ kind: "unknown" });
  });

  it("sends no recompile when the reader typed arguments", async () => {
    const bridge = bridgeOf(completedRecompile(null));
    const reply = await transportOf(bridge).run("recompile", "now");

    expect(reply).toEqual({ kind: "refused", reason: null });
    expect(bridge.asked).toHaveLength(0);
  });

  it("asks the host to recompile and reports its result", async () => {
    const bridge = bridgeOf(completedRecompile("compiled"));
    const reply = await transportOf(bridge).run("recompile", "");

    expect(reply).toEqual({ kind: "completed", output: "compiled" });
    expect(bridge.asked).toEqual([
      {
        request: {
          verb: "recompile",
          claim: "claim-1",
          target: {
            agentId: BINDING.agentId,
            conversationId: BINDING.conversationId,
            scope: { home: HOME, generation: GENERATION },
          },
        },
      },
    ]);
  });

  it("carries an absent recompile result as no output", async () => {
    const bridge = bridgeOf(completedRecompile(null));
    const reply = await transportOf(bridge).run("recompile", "");

    expect(reply).toEqual({ kind: "completed", output: null });
  });

  it("refuses a path the adapter does not carry without calling the route", async () => {
    const bridge = bridgeOf();
    const reply = await transportOf(bridge).run("help", "");

    expect(reply).toEqual({ kind: "refused", reason: null });
    expect(bridge.asked).toHaveLength(0);
  });

  it("does not let a throwing log sink fail a command", async () => {
    const bridge = bridgeOf(completedSlash("doctor", ""), {
      log: () => {
        throw new Error("log is closed");
      },
    });

    const reply = await transportOf(bridge).run("doctor", "");

    expect(reply).toEqual({ kind: "completed", output: null });
  });
});
