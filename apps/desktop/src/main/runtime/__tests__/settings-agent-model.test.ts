/**
 * The agent model switch's desktop projections.
 *
 * These cases live apart from the settings-actions suite because the file-size
 * gate counts lines, not concerns: the action table's suite is at its ceiling and
 * this verb is one self-contained pair -- the engine patch, then the read that
 * gives the page a value to draw. The shared scaffolding is imported, not copied.
 */

import { describe, expect, it } from "vitest";

import { actionsFor, answered } from "./settings-actions-fixtures.js";

describe("changing a listed agent's model", () => {
  it("answers with the record's re-read, not the handle it was asked for", async () => {
    // A create-time handle is not a life sentence: this verb is how an existing
    // agent's model moves. The answer is the row the page draws, read back after
    // the patch, so the two can never disagree.
    const { actions, rig } = actionsFor((call) =>
      call.capability === "agent.update"
        ? { ok: true, completion: "accepted" }
        : answered({
            agents: [{ id: "agent-1", name: "Haru", model: "ollama/qwen3.5:9b-q4_K_M" }],
          }),
    );

    const result = await actions.writeAgentModel({
      agentId: "agent-1",
      modelHandle: "deepseek/deepseek-flash",
    });

    expect(rig.calls.map((call) => call.capability)).toEqual(["agent.update", "agent.list"]);
    expect(rig.calls[0]?.body).toEqual({
      agent_id: "agent-1",
      body: { model: "deepseek/deepseek-flash" },
    });
    expect(result).toEqual({
      ok: true,
      value: { agentId: "agent-1", model: "ollama/qwen3.5:9b-q4_K_M" },
    });
  });

  it("hands the engine's own words to the page when the patch is refused", async () => {
    const { actions } = actionsFor(() => ({
      ok: false,
      code: "REJECTED",
      detail: "the engine refused request req-1: unknown model",
      engineText: "unknown model",
    }));

    const result = await actions.writeAgentModel({ agentId: "agent-1", modelHandle: "nope/nope" });

    expect(result).toMatchObject({
      ok: false,
      failure: { phase: "save", detail: "unknown model" },
    });
  });

  it("refuses a patch with no model before it reaches the engine", async () => {
    const { actions, rig } = actionsFor(() => answered({}));

    const result = await actions.writeAgentModel({ agentId: "agent-1", modelHandle: "   " });

    expect(result).toMatchObject({ ok: false, failure: { phase: "save" } });
    expect(rig.calls).toHaveLength(0);
  });

  it("reports an unconfirmed effect when the patch was sent and the re-read failed", async () => {
    // The change may well be in force; saying "not saved" would be a claim this
    // layer cannot support, so the failure names the phase that is actually unknown.
    const { actions } = actionsFor((call) =>
      call.capability === "agent.update"
        ? { ok: true, completion: "accepted" }
        : { ok: false, code: "COMMAND_BAD_PAYLOAD", detail: "the agent list could not be read" },
    );

    const result = await actions.writeAgentModel({ agentId: "agent-1", modelHandle: "x/y" });

    expect(result).toMatchObject({ ok: false, failure: { phase: "effect" } });
  });
});
