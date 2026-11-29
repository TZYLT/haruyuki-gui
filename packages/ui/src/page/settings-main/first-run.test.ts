/**
 * Tests for the first-run state machine.
 *
 * The properties that matter here are the ones a screenshot cannot show: that a
 * step is entered only when its own read says the thing is missing, that a model
 * handle is never invented, and that the channel the composer is handed is the
 * agent this body created rather than one a runtime start would have made
 * implicitly.
 */

import { describe, expect, it, vi } from "vitest";

import type {
  AgentCreateReply,
  AgentRow,
  ModelEntry,
  ProviderRow,
  SettingsMainActions,
} from "./contract.js";
import {
  beginAgentCreate,
  beginAgentsRead,
  beginModelsRead,
  beginProvidersRead,
  canContinue,
  chooseAgent,
  chooseModel,
  configuredProvider,
  continueAgentId,
  continueToComposer,
  credentialsComplete,
  engineDefaultModel,
  initialFirstRunState,
  planAgentCreate,
  choosePersonality,
  settleAgentCreate,
  settleAgents,
  settleModels,
  settleProviders,
  stepOf,
} from "./first-run.js";

const deepseek: ProviderRow = {
  id: "deepseek",
  displayName: "DeepSeek",
  fields: [{ key: "apiKey", secret: true, required: true }],
  configured: false,
  verification: "unchecked",
};

const configured: ProviderRow = { ...deepseek, configured: true, verification: "unchecked" };

const echoModel: ModelEntry = {
  handle: "openai-compatible/mock-echo-1",
  label: "Mock Echo",
  description: null,
};

function withProviders(rows: readonly ProviderRow[]) {
  return settleProviders(beginProvidersRead(initialFirstRunState()), { ok: true, value: rows });
}

describe("the step follows the reads, not a cursor", () => {
  it("stays on the provider step until the provider read answers", () => {
    expect(stepOf(initialFirstRunState())).toBe("provider");
    expect(stepOf(beginProvidersRead(initialFirstRunState()))).toBe("provider");
  });

  it("offers the provider step when the catalogue has no configured row", () => {
    const state = withProviders([deepseek]);

    expect(stepOf(state)).toBe("provider");
    expect(configuredProvider([deepseek])).toBeNull();
  });

  it("moves to the model step once a connection is stored, without reconnecting it", () => {
    const state = withProviders([configured]);

    expect(stepOf(state)).toBe("model");
    expect(configuredProvider([configured])?.id).toBe("deepseek");
  });

  it("does not advance on a failed provider read", () => {
    const state = settleProviders(withProviders([configured]), {
      ok: false,
      failure: { phase: "read", detail: null },
    });

    expect(stepOf(state)).toBe("provider");
  });

  it("stays on the model step when the engine lists no models", () => {
    const state = settleModels(withProviders([configured]), { ok: true, value: [] });

    expect(stepOf(state)).toBe("model");
  });
});

describe("model choice", () => {
  it("preselects only the one handle the engine itself marked default", () => {
    expect(engineDefaultModel([echoModel])).toBeNull();
    expect(engineDefaultModel([{ ...echoModel, isDefault: true }])).toBe(
      "openai-compatible/mock-echo-1",
    );
    expect(
      engineDefaultModel([
        { ...echoModel, isDefault: true },
        { ...echoModel, handle: "other", isDefault: true },
      ]),
    ).toBeNull();
  });

  it("refuses a handle the catalogue does not offer", () => {
    const state = settleModels(withProviders([configured]), { ok: true, value: [echoModel] });
    const after = chooseModel(state, "deepseek-flash");

    expect(after.chosenModel).toBeNull();
  });

  it("accepts a handle from the engine's explicit entries", () => {
    const state = settleModels(withProviders([configured]), { ok: true, value: [echoModel] });

    expect(chooseModel(state, "openai-compatible/mock-echo-1").chosenModel).toBe(
      "openai-compatible/mock-echo-1",
    );
  });

  it("drops a chosen handle that a re-read no longer offers", () => {
    const listed = settleModels(withProviders([configured]), { ok: true, value: [echoModel] });
    const chosen = chooseModel(listed, "openai-compatible/mock-echo-1");
    const reRead = settleModels(chosen, { ok: true, value: [{ ...echoModel, handle: "another" }] });

    expect(reRead.chosenModel).toBeNull();
  });
});

describe("agents", () => {
  const agentA: AgentRow = { id: "agent-a", name: "One" };
  const agentB: AgentRow = { id: "agent-b", name: "Two" };

  it("continues with the only existing agent without asking", () => {
    const state = settleAgents(withProviders([configured]), { ok: true, value: [agentA] });

    expect(continueAgentId(state)).toBe("agent-a");
    expect(canContinue(state)).toBe(true);
  });

  it("does not pick between several agents", () => {
    const state = settleAgents(withProviders([configured]), {
      ok: true,
      value: [agentA, agentB],
    });

    expect(continueAgentId(state)).toBeNull();
    expect(canContinue(state)).toBe(false);
  });

  it("uses the picked agent once one is chosen", () => {
    const listed = settleAgents(withProviders([configured]), {
      ok: true,
      value: [agentA, agentB],
    });

    expect(continueAgentId(chooseAgent(listed, "agent-b"))).toBe("agent-b");
  });

  it("drops a pick the re-read no longer contains", () => {
    const listed = settleAgents(withProviders([configured]), {
      ok: true,
      value: [agentA, agentB],
    });
    const picked = chooseAgent(listed, "agent-b");
    const reRead = settleAgents(picked, { ok: true, value: [agentA] });

    expect(reRead.chosenAgentId).toBeNull();
  });
});

describe("an explicit create hands the composer its own agent", () => {
  const created: AgentCreateReply = { agentId: "agent-local-abc", name: "Memo" };

  it("refuses to build a create without a preset or a model", () => {
    const state = settleModels(withProviders([configured]), { ok: true, value: [echoModel] });

    expect(planAgentCreate(state)).toEqual({ ok: false, reason: "no-personality" });
    expect(planAgentCreate(choosePersonality(state, "memo"))).toEqual({
      ok: false,
      reason: "no-model",
    });
  });

  it("maps the preset and the model onto the contract's two parameters", () => {
    const state = settleModels(withProviders([configured]), { ok: true, value: [echoModel] });
    const chosen = choosePersonality(chooseModel(state, echoModel.handle), "blank");

    expect(planAgentCreate(chosen)).toEqual({
      ok: true,
      request: { personality: "blank", modelHandle: echoModel.handle },
    });
  });

  it("refuses a preset that is not in the contract's closed set", () => {
    const state = choosePersonality(initialFirstRunState(), "invented" as never);

    expect(state.chosenPersonality).toBeNull();
  });

  it("does not start a create that cannot be built", () => {
    expect(beginAgentCreate(initialFirstRunState()).creating).toBe(false);
  });

  it("binds the id from the reply rather than starting a runtime", () => {
    const state = settleAgentCreate(beginAgentCreate(initialFirstRunState()), {
      ok: true,
      value: created,
    });

    expect(state.createdAgent?.agentId).toBe("agent-local-abc");
    expect(state.creating).toBe(false);
    expect(state.agents.state).toBe("idle");
  });

  it("reports a reply without an id as unconfirmed instead of faking a binding", () => {
    const state = settleAgentCreate(beginAgentCreate(initialFirstRunState()), {
      ok: true,
      value: { agentId: null, name: null },
    });

    expect(state.createdAgent).toBeNull();
    expect(state.createFailure?.phase).toBe("effect");
  });

  it("hands that id to the composer and never sends a turn", () => {
    const state = settleAgentCreate(beginAgentCreate(initialFirstRunState()), {
      ok: true,
      value: created,
    });
    const openComposer = vi.fn();
    const actions = { openComposer } as unknown as SettingsMainActions;
    const agentId = continueAgentId(state);

    expect(agentId).toBe("agent-local-abc");

    if (agentId !== null) continueToComposer(actions, agentId);

    expect(openComposer).toHaveBeenCalledWith({ agentId: "agent-local-abc" });
    expect(openComposer).toHaveBeenCalledTimes(1);
  });

  it("keeps a failure beside the form instead of losing the typed name", () => {
    const state = settleAgentCreate(beginAgentCreate(initialFirstRunState()), {
      ok: false,
      failure: { phase: "save", detail: "name taken" },
    });

    expect(state.createFailure?.phase).toBe("save");
    expect(state.createdAgent).toBeNull();
    expect(state.creating).toBe(false);
  });
});

describe("credential completeness", () => {
  it("accepts a provider whose required secret is typed", () => {
    expect(credentialsComplete(deepseek, { apiKey: "typed" })).toBe(true);
  });

  it("refuses a blank required secret", () => {
    expect(credentialsComplete(deepseek, { apiKey: "   " })).toBe(false);
    expect(credentialsComplete(deepseek, {})).toBe(false);
  });

  it("does not demand a field the engine marked optional", () => {
    const row: ProviderRow = {
      ...deepseek,
      fields: [
        { key: "apiKey", secret: true, required: false },
        { key: "baseUrl", secret: false, required: true },
      ],
    };

    expect(credentialsComplete(row, { baseUrl: "https://example.invalid" })).toBe(true);
    expect(credentialsComplete(row, {})).toBe(false);
  });
});

describe("reads are single-flight", () => {
  it("does not start a second read of the same section while one travels", () => {
    const once = beginAgentsRead(withProviders([configured]));
    const twice = beginAgentsRead(once);

    expect(twice).toBe(once);
    expect(beginModelsRead(withProviders([configured])).models.state).toBe("loading");
  });
});
