/**
 * The settings surface's device-wide reads while the command channel dials.
 *
 * A host publishes its command channel before the socket finishes dialling, so
 * the settings page's first read after a host begins can overtake the dial and be
 * refused with the bare pre-send detail. These cases pin both halves of the
 * answer: that refusal is asked again within the same short budget the bind's
 * switch uses, and every other answer - a timeout, an explicit engine refusal, a
 * close that may have carried the read, and a read stamped for a connection this
 * process no longer serves - is returned once and terminates the read.
 *
 * The first group drives the real command dispatcher over a channel double, so
 * the refusal reaches the settings action through the production command path
 * rather than a shape this file assembled for it. The last case pins the budget:
 * six attempts, not seven.
 */

import { describe, expect, it } from "vitest";

import { CONTROL_AGENT_ID, createCommandDispatcher } from "@haruyuki/core";
import type { CommandReply, CommandRequest, CommandResult } from "@haruyuki/core";

import { UNSENT_BIND_ATTEMPTS } from "../settings-readiness.js";
import { actionsFor, answered, PROVIDERS } from "./settings-actions-fixtures.js";

/** The channel's wording for a request refused before a frame was written. */
const PRE_SEND_DETAIL = "engine has not become ready";

/** The same refusal as it reaches the settings action's command port. */
const PRE_SEND_REPLY: CommandReply = { ok: false, code: "NOT_CONNECTED", detail: PRE_SEND_DETAIL };

/** The same refusal as the channel itself answers. */
const PRE_SEND_RESULT: CommandResult = {
  ok: false,
  error: { code: "NOT_CONNECTED", detail: PRE_SEND_DETAIL },
};

/** The empty answers a fresh home gives to the three device-wide reads. */
function emptyAnswer(capability: string): unknown {
  if (capability === "agent.list") return { agents: [] };
  if (capability === "provider.listConnected") return { target: "local", providers: [] };
  if (capability === "model.list") return { entries: [] };

  return {};
}

/**
 * A control channel that refuses its first frame and answers afterwards.
 *
 * The channel is published before its socket opens, which is the startup shape:
 * the first frame of a read is refused with the pre-send detail while the dial is
 * still running, and by the retry's pause the socket is open. Refusing exactly one
 * frame rather than waiting on a timer keeps the case deterministic.
 */
function diallingChannel(): {
  readonly channel: { send: (request: CommandRequest) => Promise<CommandResult> };
  readonly sent: CommandRequest[];
} {
  const sent: CommandRequest[] = [];
  let refusals = 1;

  return {
    sent,
    channel: {
      send: async (request) => {
        sent.push(request);

        if (refusals > 0) {
          refusals -= 1;

          return PRE_SEND_RESULT;
        }

        return { ok: true, data: emptyAnswer(request.capability), raw: undefined };
      },
    },
  };
}

describe("the first reads while the command channel dials", () => {
  it("answers the roster read once the dial finishes", async () => {
    const { channel, sent } = diallingChannel();
    const dispatcher = createCommandDispatcher({
      getChannel: (agentId) => (agentId === CONTROL_AGENT_ID ? channel : undefined),
    });
    const { actions } = actionsFor((call) => dispatcher.invoke(call));

    const result = await actions.readAgents();

    // A fresh home has no agent: an empty roster is the engine's answer, not a
    // failure the page should draw as "could not load agents".
    expect(result).toEqual({ ok: true, value: [] });
    expect(sent.map((request) => request.capability)).toEqual(["agent.list", "agent.list"]);
  });

  it("answers the provider read once the dial finishes", async () => {
    let refused = false;
    const { actions, rig } = actionsFor(() => {
      if (refused) return PROVIDERS;

      refused = true;

      return PRE_SEND_REPLY;
    });

    const result = await actions.readProviders();

    expect(result.ok).toBe(true);
    expect(rig.calls).toHaveLength(2);
    if (!result.ok) return;

    expect(result.value.map((row) => row.id)).toEqual(["deepseek"]);
  });

  it("answers the model read once the dial finishes", async () => {
    const bodies: unknown[] = [];
    const { actions, rig } = actionsFor((call) => {
      bodies.push(call.body);

      return bodies.length === 1
        ? PRE_SEND_REPLY
        : answered({ entries: [{ handle: "deepseek/deepseek-flash", label: "Flash" }] });
    });

    const result = await actions.readModels();

    expect(result.ok).toBe(true);
    expect(rig.calls).toHaveLength(2);
    // The retry is the same request, not a changed one.
    expect(bodies).toEqual([{ force: true }, { force: true }]);
    if (!result.ok) return;

    expect(result.value.map((entry) => entry.handle)).toEqual(["deepseek/deepseek-flash"]);
  });
});

describe("the read retry's one refusal", () => {
  it("returns a close that may have carried the read without asking again", async () => {
    const { actions, rig } = actionsFor(() => ({
      ok: false,
      code: "NOT_CONNECTED",
      detail: "the channel closed while the request was in flight",
    }));

    const result = await actions.readAgents();

    expect(result.ok).toBe(false);
    expect(rig.calls).toHaveLength(1);
  });

  it("returns a timeout without asking again", async () => {
    const { actions, rig } = actionsFor(() => ({
      ok: false,
      code: "TIMEOUT",
      detail: "the engine did not answer in time",
    }));

    const result = await actions.readAgents();

    expect(result.ok).toBe(false);
    expect(rig.calls).toHaveLength(1);
  });

  it("returns an explicit engine refusal without asking again", async () => {
    const { actions, rig } = actionsFor(() => ({
      ok: false,
      code: "REJECTED",
      detail: "the engine does not list agents",
    }));

    const result = await actions.readAgents();

    expect(result.ok).toBe(false);
    expect(rig.calls).toHaveLength(1);
  });

  it("stops when the connection is replaced while the read waits", async () => {
    // A rebind during the pause means the read now belongs to another
    // connection; it must not be asked again under the old read's authority.
    let generation = 7;
    const { actions, rig } = actionsFor(
      () => {
        generation = 8;

        return PRE_SEND_REPLY;
      },
      { generation: () => generation },
    );

    const result = await actions.readAgents();

    expect(result.ok).toBe(false);
    expect(rig.calls).toHaveLength(1);
  });

  it("gives up after the budget the bind's switch uses", async () => {
    const { actions, rig } = actionsFor(() => PRE_SEND_REPLY);

    const result = await actions.readAgents();

    expect(result.ok).toBe(false);
    expect(rig.calls).toHaveLength(UNSENT_BIND_ATTEMPTS);
    if (result.ok) return;

    // The refusal that survived the budget is the channel's own wording, so the
    // page can still say why the read never reached the engine.
    expect(result.failure.detail).toBe(PRE_SEND_DETAIL);
  });
});
