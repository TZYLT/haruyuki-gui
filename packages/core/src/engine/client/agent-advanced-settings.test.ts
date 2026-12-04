/**
 * The shared agent-advanced settings verbs.
 *
 * The cases below pin what the module exists for:
 *
 * - **no value survives a read** - the engine's plaintext pair is decoded to a
 *   key name, and the value appears nowhere in the answer's shape, its keys or
 *   its JSON;
 * - **no engine text is repeated** - a refusal carries a sentence this module
 *   wrote, so a submitted value or a wire payload cannot reach a surface through
 *   an error string;
 * - **a save is checked against its own reply** - an apply that omits a stored
 *   key, or a switch reply that reports another state, is a mismatch and not an
 *   accepted write;
 * - **experiments are device-wide** - the two switch verbs carry no runtime and
 *   the write answer is the whole refreshed switchboard, which is what the check
 *   above compares;
 * - **names, not wire ids** - the four capability names are the module's whole
 *   vocabulary, and no wire spelling appears in it.
 *
 * The fixtures are hand-built to the contract's shapes. Every value used is
 * synthetic; nothing here reaches a real engine or a real home.
 */

import { describe, expect, it } from "vitest";

import {
  ADVANCED_MAX_BATCH_KEYS,
  AGENT_ADVANCED_CAPABILITIES,
  EXPERIMENT_MISMATCH_SENTENCE,
  EXPERIMENT_READ_FAILED_SENTENCE,
  EXPERIMENT_SAVE_FAILED_SENTENCE,
  SECRET_MISMATCH_SENTENCE,
  SECRET_READ_FAILED_SENTENCE,
  SECRET_SAVE_FAILED_SENTENCE,
  createAgentAdvancedSettings,
} from "./agent-advanced-settings.js";
import type { AgentSecretBatch } from "./agent-advanced-settings.js";
import type { CommandRequest, CommandResult } from "./types.js";

/* ------------------------------------------------------------------------- */
/* Fixtures                                                                  */
/* ------------------------------------------------------------------------- */

/** The synthetic value a read answer carries; it must never be echoed. */
const SENTINEL = "sk-synthetic-value-must-not-travel";

/** The agent every fixture belongs to. */
const AGENT = "agent-a";

/** One recorded request, kept so a case can assert what was sent. */
function recorder(answer: CommandResult) {
  const sent: CommandRequest[] = [];

  return {
    sent,
    ports: {
      send: async (request: CommandRequest): Promise<CommandResult> => {
        sent.push(request);
        return answer;
      },
    },
  };
}

/** A list answer in the engine's plaintext-pair shape. */
function listAnswer(
  entries: readonly { readonly key: string; readonly value: string }[],
): CommandResult {
  return { ok: true, data: { success: true, secrets: entries }, raw: { secrets: entries } };
}

/** One apply answer in the engine's names-only shape. */
function appliedAnswer(names: readonly string[]): CommandResult {
  return { ok: true, data: { success: true, names }, raw: { names } };
}

/** One switch answer row. */
function experimentRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "ui_v2",
    label: "Interface v2",
    description: "The redesigned conversation surface.",
    enabled: false,
    source: "default",
    override: null,
    ...overrides,
  };
}

/** A switchboard answer carrying the given rows. */
function experimentsAnswer(rows: readonly Record<string, unknown>[]): CommandResult {
  return { ok: true, data: { success: true, experiments: rows }, raw: { experiments: rows } };
}

/** A failed operation: the engine's flag is false and the list is empty. */
function failedAnswer(emptyField: "secrets" | "names" | "experiments"): CommandResult {
  return {
    ok: true,
    data: { success: false, [emptyField]: [] },
    raw: { success: false },
  };
}

/** One batch the page would send. */
function batchOf(overrides: Partial<AgentSecretBatch> = {}): AgentSecretBatch {
  return { agentId: AGENT, set: { OPENAI_API_KEY: SENTINEL }, unset: [], ...overrides };
}

/* ------------------------------------------------------------------------- */
/* Secrets                                                                   */
/* ------------------------------------------------------------------------- */

describe("readSecretNames", () => {
  it("sends the capability name with the agent id and answers key names only", async () => {
    const { sent, ports } = recorder(
      listAnswer([
        { key: "ZETA", value: SENTINEL },
        { key: "ALPHA", value: "another-synthetic-value" },
      ]),
    );
    const actions = createAgentAdvancedSettings(ports);

    const result = await actions.readSecretNames(AGENT);

    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({ capability: "agent.secretList", body: { agent_id: AGENT } });
    expect(result).toEqual({ ok: true, value: [{ key: "ALPHA" }, { key: "ZETA" }] });
  });

  it("carries no value field, key or serialized text in the answer", async () => {
    const { ports } = recorder(
      listAnswer([
        { key: "ALPHA", value: SENTINEL },
        { key: "BETA", value: `${SENTINEL}-copy` },
      ]),
    );
    const actions = createAgentAdvancedSettings(ports);

    const result = await actions.readSecretNames(AGENT);
    const serialized = JSON.stringify(result);
    const rows = JSON.stringify(result.ok ? result.value : []);

    expect(result.ok).toBe(true);
    expect(serialized).not.toContain(SENTINEL);
    expect(rows).not.toContain("value");
    expect(result.ok && result.value.every((row) => Object.keys(row).join() === "key")).toBe(true);
  });

  it("refuses a malformed entry instead of returning a shortened list", async () => {
    const { ports } = recorder({ ok: true, data: { secrets: [{ key: "" }] }, raw: {} });
    const actions = createAgentAdvancedSettings(ports);

    const result = await actions.readSecretNames(AGENT);

    expect(result).toEqual({
      ok: false,
      failure: { code: "read-failed", detail: SECRET_READ_FAILED_SENTENCE },
    });
  });

  it("refuses an answer that is not a list", async () => {
    const { ports } = recorder({ ok: true, data: { secrets: "nope" }, raw: {} });
    const actions = createAgentAdvancedSettings(ports);

    expect(await actions.readSecretNames(AGENT)).toEqual({
      ok: false,
      failure: { code: "read-failed", detail: SECRET_READ_FAILED_SENTENCE },
    });
  });

  it("reads the success flag first: a refused operation is not an empty list", async () => {
    const { ports } = recorder(failedAnswer("secrets"));
    const actions = createAgentAdvancedSettings(ports);

    expect(await actions.readSecretNames(AGENT)).toEqual({
      ok: false,
      failure: { code: "read-failed", detail: SECRET_READ_FAILED_SENTENCE },
    });
  });

  it("refuses a blank agent id without sending", async () => {
    const { sent, ports } = recorder(listAnswer([]));
    const actions = createAgentAdvancedSettings(ports);

    const result = await actions.readSecretNames("  ");

    expect(sent).toHaveLength(0);
    expect(result).toEqual({
      ok: false,
      failure: { code: "read-failed", detail: SECRET_READ_FAILED_SENTENCE },
    });
  });
});

describe("applySecrets", () => {
  it("sends the batch once and answers the reply's key names", async () => {
    const { sent, ports } = recorder(appliedAnswer(["ALPHA"]));
    const actions = createAgentAdvancedSettings(ports);

    const result = await actions.applySecrets({
      agentId: AGENT,
      set: { ALPHA: SENTINEL },
      unset: ["OLD"],
    });

    expect(sent).toEqual([
      {
        capability: "agent.secretApply",
        body: { agent_id: AGENT, set: { ALPHA: SENTINEL }, unset: ["OLD"] },
      },
    ]);
    expect(result).toEqual({ ok: true, value: ["ALPHA"] });
  });

  it("reports a mismatch when the reply omits a key the batch stored", async () => {
    const { ports } = recorder(appliedAnswer([]));
    const actions = createAgentAdvancedSettings(ports);

    const result = await actions.applySecrets(batchOf());

    expect(result).toEqual({
      ok: false,
      failure: { code: "mismatch", detail: SECRET_MISMATCH_SENTENCE },
    });
  });

  it("reports a mismatch when a key the batch removed is still stored", async () => {
    const { ports } = recorder(appliedAnswer(["OLD"]));
    const actions = createAgentAdvancedSettings(ports);

    const result = await actions.applySecrets(batchOf({ set: {}, unset: ["OLD"] }));

    expect(result).toEqual({
      ok: false,
      failure: { code: "mismatch", detail: SECRET_MISMATCH_SENTENCE },
    });
  });

  it("reads the success flag: a refused apply is a save failure, not an empty success", async () => {
    const { ports } = recorder(failedAnswer("names"));
    const actions = createAgentAdvancedSettings(ports);

    expect(await actions.applySecrets(batchOf())).toEqual({
      ok: false,
      failure: { code: "save-failed", detail: SECRET_SAVE_FAILED_SENTENCE },
    });
  });

  it("refuses an empty batch without sending", async () => {
    const { sent, ports } = recorder(appliedAnswer([]));
    const actions = createAgentAdvancedSettings(ports);

    const result = await actions.applySecrets(batchOf({ set: {}, unset: [] }));

    expect(sent).toHaveLength(0);
    expect(result).toEqual({
      ok: false,
      failure: { code: "save-failed", detail: SECRET_SAVE_FAILED_SENTENCE },
    });
  });

  it("refuses an oversized batch without sending", async () => {
    const { sent, ports } = recorder(appliedAnswer([]));
    const actions = createAgentAdvancedSettings(ports);
    const set: Record<string, string> = {};

    for (let index = 0; index <= ADVANCED_MAX_BATCH_KEYS; index += 1) {
      set[`KEY_${index}`] = "x";
    }

    const result = await actions.applySecrets(batchOf({ set, unset: [] }));

    expect(sent).toHaveLength(0);
    expect(result.ok).toBe(false);
  });

  it("refuses a prototype key rather than recording it as a field", async () => {
    const { sent, ports } = recorder(appliedAnswer([]));
    const actions = createAgentAdvancedSettings(ports);

    const result = await actions.applySecrets(batchOf({ set: { __proto__: "x" }, unset: [] }));

    expect(sent).toHaveLength(0);
    expect(result.ok).toBe(false);
  });
});

/* ------------------------------------------------------------------------- */
/* Experiments                                                               */
/* ------------------------------------------------------------------------- */

describe("readExperiments", () => {
  it("sends the device-wide read with no runtime and no body fields", async () => {
    const { sent, ports } = recorder(experimentsAnswer([experimentRow()]));
    const actions = createAgentAdvancedSettings(ports);

    const result = await actions.readExperiments();

    expect(sent).toEqual([{ capability: "settings.getExperiments", body: {} }]);
    expect(result).toEqual({
      ok: true,
      value: [
        {
          id: "ui_v2",
          label: "Interface v2",
          description: "The redesigned conversation surface.",
          envVar: null,
          enabled: false,
          source: "default",
        },
      ],
    });
  });

  it("keeps the environment variable name and source the engine reported", async () => {
    const { ports } = recorder(
      experimentsAnswer([
        experimentRow({
          id: "diffs",
          label: "Diffs",
          envVar: "HARUYUKI_DIFFS",
          enabled: true,
          source: "env",
        }),
      ]),
    );
    const actions = createAgentAdvancedSettings(ports);

    const result = await actions.readExperiments();

    expect(result.ok && result.value[0]).toEqual({
      id: "diffs",
      label: "Diffs",
      description: "The redesigned conversation surface.",
      envVar: "HARUYUKI_DIFFS",
      enabled: true,
      source: "env",
    });
  });

  it("refuses a malformed row instead of drawing a partial switchboard", async () => {
    const { ports } = recorder(experimentsAnswer([experimentRow({ source: "somewhere" })]));
    const actions = createAgentAdvancedSettings(ports);

    expect(await actions.readExperiments()).toEqual({
      ok: false,
      failure: { code: "read-failed", detail: EXPERIMENT_READ_FAILED_SENTENCE },
    });
  });

  it("reads the success flag: a refused read is not an empty switchboard", async () => {
    const { ports } = recorder(failedAnswer("experiments"));
    const actions = createAgentAdvancedSettings(ports);

    expect(await actions.readExperiments()).toEqual({
      ok: false,
      failure: { code: "read-failed", detail: EXPERIMENT_READ_FAILED_SENTENCE },
    });
  });
});

describe("setExperiment", () => {
  it("sends the switch and answers the whole refreshed switchboard", async () => {
    const rows = [
      experimentRow({ enabled: true, source: "override" }),
      experimentRow({ id: "diffs" }),
    ];
    const { sent, ports } = recorder(experimentsAnswer(rows));
    const actions = createAgentAdvancedSettings(ports);

    const result = await actions.setExperiment({ id: "ui_v2", enabled: true });

    expect(sent).toEqual([
      { capability: "settings.setExperiment", body: { experiment_id: "ui_v2", enabled: true } },
    ]);
    expect(result.ok && result.value.map((row) => row.id)).toEqual(["ui_v2", "diffs"]);
  });

  it("reports a mismatch when the reply still shows the old state", async () => {
    const { ports } = recorder(experimentsAnswer([experimentRow({ enabled: false })]));
    const actions = createAgentAdvancedSettings(ports);

    const result = await actions.setExperiment({ id: "ui_v2", enabled: true });

    expect(result).toEqual({
      ok: false,
      failure: { code: "mismatch", detail: EXPERIMENT_MISMATCH_SENTENCE },
    });
  });

  it("reports a mismatch when the reply omits the switch", async () => {
    const { ports } = recorder(experimentsAnswer([experimentRow({ id: "diffs" })]));
    const actions = createAgentAdvancedSettings(ports);

    expect(await actions.setExperiment({ id: "ui_v2", enabled: true })).toEqual({
      ok: false,
      failure: { code: "mismatch", detail: EXPERIMENT_MISMATCH_SENTENCE },
    });
  });

  it("reads the success flag: a refused write is a save failure", async () => {
    const { ports } = recorder(failedAnswer("experiments"));
    const actions = createAgentAdvancedSettings(ports);

    expect(await actions.setExperiment({ id: "ui_v2", enabled: true })).toEqual({
      ok: false,
      failure: { code: "save-failed", detail: EXPERIMENT_SAVE_FAILED_SENTENCE },
    });
  });

  it("refuses a blank id without sending", async () => {
    const { sent, ports } = recorder(experimentsAnswer([]));
    const actions = createAgentAdvancedSettings(ports);

    const result = await actions.setExperiment({ id: "", enabled: true });

    expect(sent).toHaveLength(0);
    expect(result).toEqual({
      ok: false,
      failure: { code: "save-failed", detail: EXPERIMENT_SAVE_FAILED_SENTENCE },
    });
  });
});

/* ------------------------------------------------------------------------- */
/* Failure sentences and vocabulary                                          */
/* ------------------------------------------------------------------------- */

describe("failure sentences", () => {
  it("never repeats the engine's own text", async () => {
    const { ports } = recorder({
      ok: false,
      error: {
        code: "REJECTED",
        detail: `request refused while writing ${SENTINEL}`,
        engineText: `bad value ${SENTINEL}`,
      },
    });
    const actions = createAgentAdvancedSettings(ports);

    const read = await actions.readSecretNames(AGENT);
    const write = await actions.applySecrets(batchOf());

    expect(JSON.stringify(read)).not.toContain(SENTINEL);
    expect(JSON.stringify(write)).not.toContain(SENTINEL);
    expect(read).toEqual({
      ok: false,
      failure: { code: "REJECTED", detail: SECRET_READ_FAILED_SENTENCE },
    });
    expect(write).toEqual({
      ok: false,
      failure: { code: "REJECTED", detail: SECRET_SAVE_FAILED_SENTENCE },
    });
  });
});

describe("capability vocabulary", () => {
  it("names exactly the four capabilities and no wire id", () => {
    expect([...AGENT_ADVANCED_CAPABILITIES]).toEqual([
      "agent.secretList",
      "agent.secretApply",
      "settings.getExperiments",
      "settings.setExperiment",
    ]);
    expect(AGENT_ADVANCED_CAPABILITIES.some((name) => name.includes("_"))).toBe(false);
  });
});
