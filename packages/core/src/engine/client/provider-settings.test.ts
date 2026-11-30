/**
 * The first-run provider, model and binding actions.
 *
 * The rules these cases pin, one group each:
 *
 * - **The store, not a model call.** A connect or disconnect reply is decoded as
 *   a local-store mutation (`confirmed: "store"`); nothing in the answer claims a
 *   provider request happened, and no message is sent.
 * - **The catalogue is the authority.** Provider rows keep their secret field
 *   mask and connection state; model handles come from entries even when the
 *   engine's optional handle hint is empty; an unlisted model is refused instead
 *   of being composed from an id.
 * - **Explicit create, explicit bind.** Creation is a separate preset command
 *   with the handle the catalogue supplied. Binding requires an agent id, sends
 *   no creation fields, and refuses a reply that created an agent or bound a
 *   different runtime - the two ways a second agent would otherwise appear.
 * - **The credential never travels back.** Success answers, refusal answers,
 *   engine sentences and a throwing port are all checked for the submitted
 *   value, and the action object keeps no state after the call.
 *
 * The fixtures are synthetic: a made-up API key, a DeepSeek row shaped like the
 * isolated engine run, and model/agent rows that carry the fields the decoders
 * read. No real credential or session content is in this file.
 */

import type { CapabilityName } from "@haruyuki/protocol";
import { describe, expect, it } from "vitest";

import type { EngineClientErrorCode } from "./errors.js";
import type { CommandRequest, CommandResult } from "./types.js";
import {
  AGENT_PRESET_PERSONALITIES,
  FIRST_RUN_CONVERSATION_ID,
  FIRST_RUN_MODEL_ID,
  FIRST_RUN_PROVIDER_ID,
  LOCAL_PROVIDER_TARGET,
  agentsUsingModel,
  createProviderSettingsActions,
  decodeAgentList,
  decodeModelCatalog,
  decodeProviderCatalog,
  redactCredentialText,
  selectModel,
} from "./provider-settings.js";
import type {
  AgentPresetCoverage,
  AgentSummary,
  ModelSummary,
  ProviderCommandPort,
} from "./provider-settings.js";

/* ------------------------------------------------------------------------- */
/* Synthetic fixtures                                                        */
/* ------------------------------------------------------------------------- */

/** A credential that is obviously not real and does not have a key shape. */
const SYNTHETIC_KEY = "synthetic-provider-secret-do-not-use-0000";

/**
 * The token body the two credential-shape cases below are built from.
 *
 * Assembled from two obvious fake fragments rather than written as one literal,
 * so this file carries no contiguous key- or bearer-shaped string of its own
 * while the red action still sees the real shapes. The value is not a credential:
 * it is the alphabet's first ten letters followed by the ten digits.
 */
const SHAPE_BODY = `${"abcdefghij"}${String(9876543210)}`;

/** The DeepSeek row as the isolated engine run reported it. */
const DEEPSEEK_ROW = {
  id: "deepseek",
  display_name: "DeepSeek",
  provider_type: "deepseek",
  provider_name: "deepseek",
  provider_names: ["deepseek"],
  requires_api_key: true,
  is_oauth: false,
  fields: [{ key: "apiKey", label: "API key", secret: true, required: true }],
  auth_methods: undefined,
  connected: { is_connected: false },
  connected_providers: [],
};

/** A second row that already has a stored connection. */
const CONNECTED_ROW = {
  ...DEEPSEEK_ROW,
  id: "openai-compatible",
  display_name: "OpenAI Compatible",
  provider_type: "openai-compatible",
  provider_name: "openai-compatible",
  provider_names: ["openai-compatible"],
  fields: [
    { key: "apiKey", label: "API key", secret: true, required: false },
    { key: "baseUrl", label: "Base URL", secret: false, required: true },
  ],
  connected: { is_connected: true, provider_name: "openai-compatible" },
  connected_providers: [
    {
      is_connected: true,
      provider_name: "openai-compatible",
      provider_type: "openai-compatible",
      auth_type: "api",
      base_url: "http://127.0.0.1:1/v1",
    },
  ],
};

/** The model entry the isolated run's catalogue carried, with no handle hint. */
const FLASH_ENTRY = {
  id: FIRST_RUN_MODEL_ID,
  handle: "deepseek/deepseek-flash",
  label: "DeepSeek Flash",
  description: "",
  isDefault: true,
};

const EXISTING_AGENT = {
  id: "agent-existing-1",
  name: "Reusable Agent",
  model: "deepseek/deepseek-flash",
};

const OTHER_AGENT = {
  id: "agent-other-2",
  name: "Other Agent",
  model: "other/model",
};

/** The decoded-agent fixture the reuse helper is checked against. */
const AGENTS: readonly AgentSummary[] = [
  {
    id: EXISTING_AGENT.id,
    name: EXISTING_AGENT.name,
    model: EXISTING_AGENT.model,
  },
  {
    id: OTHER_AGENT.id,
    name: OTHER_AGENT.name,
    model: OTHER_AGENT.model,
  },
];

/* ------------------------------------------------------------------------- */
/* A recording command port                                                  */
/* ------------------------------------------------------------------------- */

/** A port that records every request and answers from one scripted function. */
interface RecordingPort extends ProviderCommandPort {
  readonly requests: CommandRequest[];
}

/** Build a port whose answer is decided per call. */
function recordingPort(
  answer: (request: CommandRequest, index: number) => CommandResult | Promise<CommandResult>,
): RecordingPort {
  const requests: CommandRequest[] = [];

  return {
    requests,
    async send(request: CommandRequest): Promise<CommandResult> {
      requests.push(request);
      return answer(request, requests.length - 1);
    },
  };
}

/** A successful answer carrying `data` as the payload. */
function reply(data: unknown): CommandResult {
  return { ok: true, data, raw: {} };
}

/** A refused command answer. */
function refused(code: EngineClientErrorCode, detail: string, engineText?: string): CommandResult {
  return engineText === undefined
    ? { ok: false, error: { code, detail } }
    : { ok: false, error: { code, detail, engineText } };
}

/** The only request a one-call action recorded. */
function onlyRequest(port: RecordingPort): CommandRequest {
  const [request] = port.requests;
  if (port.requests.length !== 1 || request === undefined) {
    throw new Error(`expected exactly one request, recorded ${String(port.requests.length)}`);
  }
  return request;
}

/** The request body as a keyed record. */
function bodyOf(request: CommandRequest): Record<string, unknown> {
  return request.body as Record<string, unknown>;
}

/** Every request capability a port recorded. */
function capabilitiesOf(port: RecordingPort): CapabilityName[] {
  return port.requests.map((request) => request.capability);
}

/* ------------------------------------------------------------------------- */
/* Provider catalogue decoding                                               */
/* ------------------------------------------------------------------------- */

describe("provider catalogue decoding", () => {
  it("keeps the DeepSeek row, its secret field and its unconnected state", () => {
    const decoded = decodeProviderCatalog(
      { target: "local", providers: [DEEPSEEK_ROW] },
      LOCAL_PROVIDER_TARGET,
    );

    expect(decoded.ok).toBe(true);
    if (!decoded.ok) {
      return;
    }

    expect(decoded.value.target).toBe("local");
    expect(decoded.value.connectedProviderIds).toEqual([]);
    expect(decoded.value.providers).toHaveLength(1);
    const provider = decoded.value.providers[0];
    expect(provider?.id).toBe(FIRST_RUN_PROVIDER_ID);
    expect(provider?.displayName).toBe("DeepSeek");
    expect(provider?.requiresApiKey).toBe(true);
    expect(provider?.fields).toEqual([
      { key: "apiKey", label: "API key", secret: true, required: true },
    ]);
  });

  it("reads a stored connection from the connected rows, not from the list itself", () => {
    const decoded = decodeProviderCatalog(
      { target: "local", providers: [DEEPSEEK_ROW, CONNECTED_ROW] },
      LOCAL_PROVIDER_TARGET,
    );

    expect(decoded.ok).toBe(true);
    if (!decoded.ok) {
      return;
    }

    expect(decoded.value.connectedProviderIds).toEqual(["openai-compatible"]);
    const connected = decoded.value.providers[1];
    expect(connected?.connected).toBe(true);
    expect(connected?.connectedNames).toEqual(["openai-compatible"]);
  });

  it("refuses a provider list this build cannot read instead of drawing it empty", () => {
    expect(decodeProviderCatalog({ providers: "none" }, LOCAL_PROVIDER_TARGET)).toEqual({
      ok: false,
      problem: "providers",
    });
    expect(
      decodeProviderCatalog({ providers: [{ display_name: "no id" }] }, LOCAL_PROVIDER_TARGET),
    ).toEqual({ ok: false, problem: "entry" });
  });

  it("refuses a reply for a different store than the one requested", () => {
    expect(decodeProviderCatalog({ target: "api", providers: [] }, LOCAL_PROVIDER_TARGET)).toEqual({
      ok: false,
      problem: "target",
    });
  });
});

/* ------------------------------------------------------------------------- */
/* Model and agent catalogues                                                */
/* ------------------------------------------------------------------------- */

describe("model catalogue decoding and selection", () => {
  it("carries entries even when the engine's optional handle hint is empty", () => {
    const decoded = decodeModelCatalog({ entries: [FLASH_ENTRY], available_handles: [] });

    expect(decoded.ok).toBe(true);
    if (!decoded.ok) {
      return;
    }

    expect(decoded.value.availableHandles).toEqual([]);
    expect(decoded.value.entries).toEqual([
      {
        id: "deepseek-flash",
        handle: "deepseek/deepseek-flash",
        label: "DeepSeek Flash",
        description: "",
        isDefault: true,
        isFeatured: false,
        // The entry states no `updateArgs.context_window`, so the decoded catalogue
        // says so rather than leaving the field absent: a caller filing context
        // denominators reads the same answer from the decoded entry as from the raw
        // payload.
        contextWindow: null,
      },
    ]);
  });

  it("refuses entries that are not a list, or an entry with no handle", () => {
    expect(decodeModelCatalog({ entries: {} })).toEqual({ ok: false, problem: "entries" });
    expect(decodeModelCatalog({ entries: [{ id: "no-handle" }] })).toEqual({
      ok: false,
      problem: "entry",
    });
  });

  it("selects by id and returns the handle exactly as the entry carries it", () => {
    const decoded = decodeModelCatalog({ entries: [FLASH_ENTRY] });
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) {
      return;
    }

    const selection = selectModel(decoded.value.entries, FIRST_RUN_MODEL_ID);
    expect(selection.ok).toBe(true);
    if (!selection.ok) {
      return;
    }
    expect(selection.model.handle).toBe("deepseek/deepseek-flash");
  });

  it("never composes a handle from a provider and a model name", () => {
    const opaque: ModelSummary = {
      id: "deepseek-flash",
      handle: "vendor/opaque-handle-7",
      label: "DeepSeek Flash",
      description: "",
      isDefault: false,
      isFeatured: false,
    };

    const selection = selectModel([opaque], "deepseek-flash");
    expect(selection.ok).toBe(true);
    if (!selection.ok) {
      return;
    }
    expect(selection.model.handle).toBe("vendor/opaque-handle-7");
    expect(selection.model.handle).not.toContain("deepseek/");
  });

  it("refuses an unlisted model and refuses an ambiguous one", () => {
    const first: ModelSummary = {
      id: "shared-id",
      handle: "vendor/first",
      label: "First",
      description: "",
      isDefault: false,
      isFeatured: false,
    };
    const second: ModelSummary = { ...first, handle: "vendor/second" };

    expect(selectModel([], FIRST_RUN_MODEL_ID)).toEqual({ ok: false, reason: "not-listed" });
    expect(selectModel([first], "")).toEqual({ ok: false, reason: "not-listed" });
    expect(selectModel([first, second], "shared-id")).toEqual({
      ok: false,
      reason: "ambiguous",
    });
  });
});

describe("agent list decoding and explicit reuse", () => {
  it("decodes the rows and keeps each model handle", () => {
    const decoded = decodeAgentList({ agents: [EXISTING_AGENT, OTHER_AGENT] });

    expect(decoded.ok).toBe(true);
    if (!decoded.ok) {
      return;
    }

    expect(decoded.value).toEqual(AGENTS);
  });

  it("refuses a partial list rather than letting a duplicate be created from it", () => {
    expect(decodeAgentList({ agents: [{ name: "no id" }] })).toEqual({
      ok: false,
      problem: "agents",
    });
  });

  it("lists the agents already using one model for reuse", () => {
    expect(agentsUsingModel(AGENTS, "deepseek/deepseek-flash")).toEqual([AGENTS[0]]);
    expect(agentsUsingModel(AGENTS, "vendor/none")).toEqual([]);
    expect(agentsUsingModel(AGENTS, "")).toEqual([]);
  });
});

/* ------------------------------------------------------------------------- */
/* The actions                                                               */
/* ------------------------------------------------------------------------- */

describe("provider read, connect and disconnect", () => {
  it("reads the local store through the registered capability", async () => {
    const port = recordingPort(() => reply({ target: "local", providers: [DEEPSEEK_ROW] }));
    const actions = createProviderSettingsActions(port);

    const result = await actions.listConnected();

    expect(result.ok).toBe(true);
    expect(port.requests).toEqual([
      { capability: "provider.listConnected", body: { target: "local" } },
    ]);
  });

  it("connects DeepSeek with the API key body and reports a store-only effect", async () => {
    const port = recordingPort(() =>
      reply({
        target: "local",
        providers: [{ ...DEEPSEEK_ROW, connected: { is_connected: true } }],
        models_may_have_changed: true,
      }),
    );
    const actions = createProviderSettingsActions(port);

    const result = await actions.connect({
      providerId: FIRST_RUN_PROVIDER_ID,
      apiKey: SYNTHETIC_KEY,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }

    expect(result.value.confirmed).toBe("store");
    expect(result.value.target).toBe("local");
    expect(result.value.modelsMayHaveChanged).toBe(true);
    expect(result.value.providers[0]?.connected).toBe(true);
    expect(JSON.stringify(result.value)).not.toContain(SYNTHETIC_KEY);

    const request = onlyRequest(port);
    expect(request.capability).toBe("provider.connect");
    expect(bodyOf(request)).toEqual({
      target: "local",
      provider_id: FIRST_RUN_PROVIDER_ID,
      fields: { apiKey: SYNTHETIC_KEY },
    });
    // An API-key row refuses a provider-name alias, so the body must not carry one.
    expect(Object.keys(bodyOf(request)).sort()).toEqual(["fields", "provider_id", "target"]);
    expect(JSON.stringify(actions)).not.toContain(SYNTHETIC_KEY);
  });

  it("passes a base URL only when the caller supplied one", async () => {
    const port = recordingPort(() =>
      reply({ target: "local", providers: [], models_may_have_changed: false }),
    );
    const actions = createProviderSettingsActions(port);

    await actions.connect({
      providerId: "openai-compatible",
      apiKey: SYNTHETIC_KEY,
      baseUrl: " http://127.0.0.1:1/v1 ",
    });

    expect(bodyOf(onlyRequest(port))["fields"]).toEqual({
      apiKey: SYNTHETIC_KEY,
      baseUrl: "http://127.0.0.1:1/v1",
    });
  });

  it("refuses an empty key without sending anything", async () => {
    const port = recordingPort(() => reply({}));
    const actions = createProviderSettingsActions(port);

    const result = await actions.connect({ providerId: "deepseek", apiKey: "   " });

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.error.reason).toBe("invalid-input");
    expect(port.requests).toEqual([]);
  });

  it("scrubs the key from a refused connect in both message fields", async () => {
    const port = recordingPort(() =>
      refused(
        "REJECTED",
        `Incorrect API key provided: ${SYNTHETIC_KEY}. Check your key.`,
        `Authorization: Bearer ${SYNTHETIC_KEY}`,
      ),
    );
    const actions = createProviderSettingsActions(port);

    const result = await actions.connect({ providerId: "deepseek", apiKey: SYNTHETIC_KEY });

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }

    expect(result.error.reason).toBe("command-failed");
    expect(result.error.clientCode).toBe("REJECTED");
    expect(result.error.message).toBe("Incorrect API key provided: [redacted]. Check your key.");
    expect(result.error.engineText).toBe("Authorization: Bearer [redacted]");
    expect(JSON.stringify(result.error)).not.toContain(SYNTHETIC_KEY);
  });

  it("drops a thrown port message instead of letting it carry the key", async () => {
    const port = recordingPort(() => {
      throw new Error(`the socket said ${SYNTHETIC_KEY}`);
    });
    const actions = createProviderSettingsActions(port);

    const result = await actions.connect({ providerId: "deepseek", apiKey: SYNTHETIC_KEY });

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.error.reason).toBe("command-failed");
    expect(result.error.message).not.toContain(SYNTHETIC_KEY);
    expect(JSON.stringify(result.error)).not.toContain("synthetic-provider-secret");
  });

  it("removes exactly the requested provider from the local store", async () => {
    const port = recordingPort(() =>
      reply({ target: "local", providers: [DEEPSEEK_ROW], models_may_have_changed: true }),
    );
    const actions = createProviderSettingsActions(port);

    await actions.disconnect({ providerId: FIRST_RUN_PROVIDER_ID });

    expect(port.requests).toEqual([
      {
        capability: "provider.disconnect",
        body: { target: "local", provider_id: FIRST_RUN_PROVIDER_ID },
      },
    ]);
  });
});

describe("model reads", () => {
  it("sends the registered model capability and decodes its entries", async () => {
    const port = recordingPort(() => reply({ entries: [FLASH_ENTRY], available_handles: [] }));
    const actions = createProviderSettingsActions(port);

    const result = await actions.listModels({ force: true });

    expect(result.ok).toBe(true);
    expect(port.requests).toEqual([{ capability: "model.list", body: { force: true } }]);
  });

  it("sends an empty body when the caller accepts the cached view", async () => {
    const port = recordingPort(() => reply({ entries: [FLASH_ENTRY] }));
    const actions = createProviderSettingsActions(port);

    await actions.listModels();

    expect(port.requests).toEqual([{ capability: "model.list", body: {} }]);
  });
});

describe("explicit agent creation and binding", () => {
  it("creates a preset agent with the catalogue's handle and nothing invented", async () => {
    const port = recordingPort(() =>
      reply({
        agent_id: "agent-created-1",
        name: "Preset Agent",
        model: "deepseek/deepseek-flash",
      }),
    );
    const actions = createProviderSettingsActions(port);

    const result = await actions.createAgentPreset({
      modelHandle: "deepseek/deepseek-flash",
      personality: "blank",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.agentId).toBe("agent-created-1");

    const request = onlyRequest(port);
    expect(request.capability).toBe("agent.createPreset");
    // Only the fields the contract declares: the preset names the agent.
    expect(bodyOf(request)).toEqual({ model: "deepseek/deepseek-flash", personality: "blank" });
  });

  it("sends the optional preset flags only when given", async () => {
    const port = recordingPort(() => reply({ agent_id: "agent-created-2" }));
    const actions = createProviderSettingsActions(port);

    await actions.createAgentPreset({
      modelHandle: "deepseek/deepseek-flash",
      personality: "memo",
      pinGlobal: true,
      tags: [" first-run "],
    });

    expect(bodyOf(onlyRequest(port))).toEqual({
      model: "deepseek/deepseek-flash",
      personality: "memo",
      pin_global: true,
      tags: ["first-run"],
    });
  });

  it("refuses a missing handle and an unknown personality without a request", async () => {
    const port = recordingPort(() => reply({}));
    const actions = createProviderSettingsActions(port);

    const noHandle = await actions.createAgentPreset({
      modelHandle: " ",
      personality: "blank",
    });
    const badPreset = await actions.createAgentPreset({
      modelHandle: "deepseek/deepseek-flash",
      personality: "not-a-preset" as never,
    });

    expect(noHandle.ok).toBe(false);
    expect(badPreset.ok).toBe(false);
    expect(port.requests).toEqual([]);
  });

  it("binds the created agent explicitly and hands the composer its runtime", async () => {
    const port = recordingPort(() =>
      reply({
        runtime: {
          agent_id: "agent-created-1",
          conversation_id: FIRST_RUN_CONVERSATION_ID,
        },
        created: { agent: false, conversation: false },
      }),
    );
    const actions = createProviderSettingsActions(port);

    const result = await actions.bindAgent({ agentId: "agent-created-1", mode: "standard" });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.runtime).toEqual({
      agent_id: "agent-created-1",
      conversation_id: "default",
    });
    expect(result.value.created).toEqual({ agent: false, conversation: false });

    const request = onlyRequest(port);
    expect(request.capability).toBe("conversation.switch");
    expect(request.runtime).toEqual({
      agent_id: "agent-created-1",
      conversation_id: "default",
    });
    // The explicit handoff for a newly created agent names the safe starting
    // tier. Scope lives in the send path's carrier, so the body must not repeat
    // it, and no creation body may be present.
    expect(Object.keys(bodyOf(request)).sort()).toEqual([
      "force_device_status",
      "mode",
      "recover_approvals",
      "wait_for_replay",
    ]);
    expect(bodyOf(request)["mode"]).toBe("standard");
  });

  it("binds a listed existing agent without creating anything", async () => {
    const port = recordingPort(() =>
      reply({
        runtime: { agent_id: "agent-existing-1", conversation_id: "conversation-9" },
        created: { agent: false, conversation: true },
      }),
    );
    const actions = createProviderSettingsActions(port);

    const result = await actions.bindAgent({
      agentId: "agent-existing-1",
      conversationId: "conversation-9",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.created).toEqual({ agent: false, conversation: true });
    expect(result.value.runtime.conversation_id).toBe("conversation-9");

    // An existing bind names no tier. The engine applies `mode` only when the
    // field is present, so omission is what preserves the tier the reader already
    // stored for this session across a reopen or reconnect.
    expect(Object.keys(bodyOf(onlyRequest(port))).sort()).toEqual([
      "force_device_status",
      "recover_approvals",
      "wait_for_replay",
    ]);
  });

  it("refuses a bind with no agent id before the engine can create one", async () => {
    const port = recordingPort(() => reply({}));
    const actions = createProviderSettingsActions(port);

    const result = await actions.bindAgent({ agentId: "  " });

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.error.reason).toBe("invalid-input");
    expect(port.requests).toEqual([]);
  });

  it("refuses a bind reply that reports an implicitly created agent", async () => {
    const port = recordingPort(() =>
      reply({
        runtime: { agent_id: "agent-created-by-engine", conversation_id: "default" },
        created: { agent: true, conversation: false },
      }),
    );
    const actions = createProviderSettingsActions(port);

    const result = await actions.bindAgent({ agentId: "agent-created-1" });

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.error.reason).toBe("implicit-creation");
  });

  it("refuses a bind reply that names a different agent", async () => {
    const port = recordingPort(() =>
      reply({
        runtime: { agent_id: "agent-somebody-else", conversation_id: "default" },
        created: { agent: false, conversation: false },
      }),
    );
    const actions = createProviderSettingsActions(port);

    const result = await actions.bindAgent({ agentId: "agent-created-1" });

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.error.reason).toBe("runtime-mismatch");
  });

  it("lists existing agents through the registered capability", async () => {
    const port = recordingPort(() => reply({ agents: [EXISTING_AGENT, OTHER_AGENT] }));
    const actions = createProviderSettingsActions(port);

    const result = await actions.listAgents();

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.map((agent) => agent.id)).toEqual(["agent-existing-1", "agent-other-2"]);
    expect(capabilitiesOf(port)).toEqual(["agent.list"]);
  });
});

/* ------------------------------------------------------------------------- */
/* Bounds and totality                                                       */
/* ------------------------------------------------------------------------- */

describe("failure containment", () => {
  it("answers a malformed store reply as a failure instead of rejecting", async () => {
    const port = recordingPort(() => reply({ providers: 7 }));
    const actions = createProviderSettingsActions(port);

    const result = await actions.listConnected();

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.error.reason).toBe("malformed-reply");
  });

  it("keeps every action total even when the port rejects", async () => {
    const port = recordingPort(async () => {
      throw new Error("no channel");
    });
    const actions = createProviderSettingsActions(port);

    await expect(actions.listAgents()).resolves.toMatchObject({
      ok: false,
      error: { reason: "command-failed" },
    });
    await expect(actions.listModels()).resolves.toMatchObject({
      ok: false,
      error: { reason: "command-failed" },
    });
  });

  it("keeps the preset personality list equal to the contract union", () => {
    const coverage: AgentPresetCoverage = true;
    expect(coverage).toBe(true);
    expect([...AGENT_PRESET_PERSONALITIES]).toEqual([
      "memo",
      "tutorial",
      "blank",
      "linus",
      "kawaii",
    ]);
  });

  it("redacts common credential shapes even without the submitted value", () => {
    expect(redactCredentialText(`token ${`sk-${SHAPE_BODY}`}`, undefined)).toBe("token [redacted]");
    expect(redactCredentialText(`header ${`Bearer ${SHAPE_BODY}`}`, undefined)).toBe(
      "header Bearer [redacted]",
    );
    expect(redactCredentialText("nothing to hide", undefined)).toBe("nothing to hide");
  });
});
