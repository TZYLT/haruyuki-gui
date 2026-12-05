/**
 * A desktop pane's recall command section.
 *
 * The cases pin the four things this adapter can get wrong on its own:
 *
 * - the paths it advertises: the four engine-backed words in both spellings the
 *   tree declares, and nothing the tree bars;
 * - the route it uses: the settings channel the page's own recall adapter
 *   already mounts, with the pane's confirmed scope, activation and claim;
 * - the order of a write: the request first, then a status read, because the
 *   engine's acknowledgement is not the resulting state;
 * - the words of a receipt: the engine's own reading, a refusal that keeps the
 *   reader's line, and an unknown answer that claims neither.
 */

import { describe, expect, it, vi } from "vitest";

import type { RecallAck, RecallBuildView, RecallReadResult, RecallStatusView } from "@haruyuki/ui";

import { SETTINGS_CHANNELS } from "../../shared/bridge.js";
import {
  RECALL_COMMAND_CATALOG,
  RECALL_COMMAND_PATHS,
  buildRecallCommandSection,
  recallStatusLine,
} from "../recall-commands.js";

const BINDING = {
  agentId: "agent-ada",
  conversationId: "conv-1",
  generation: 2,
} as const;

/** The pair every request is filed under. */
const SCOPE = { agentId: BINDING.agentId, conversationId: BINDING.conversationId } as const;

const SCOPE_TEXT = `${BINDING.agentId}/${BINDING.conversationId}`;

/** One build row, as the engine reports it. */
const BUILD: RecallBuildView = {
  phase: "completed",
  processedChunks: 40,
  totalChunks: 40,
  progress: 1,
  etaMs: null,
  failure: null,
};

/** One status, as the settings channel hands it to the page. */
const STATUS: RecallStatusView = {
  enabled: true,
  ready: true,
  backend: "builtin",
  model: "text-embedding-3-small",
  egress: false,
  calibration: null,
  device: null,
  space: {
    model: "text-embedding-3-small",
    dimensions: 1_536,
    chunks: 40,
    conversations: 3,
    memoryFiles: null,
    coverage: 0.75,
    builtAt: "2026-12-01T00:00:00.000Z",
  },
  build: BUILD,
  failure: null,
};

/** One read answer. */
const READ: RecallReadResult = { ok: true, status: STATUS };

/** One acknowledgement the engine accepted. */
const ACCEPTED: RecallAck = { ok: true };

/** One recorded settings-channel call. */
interface ChannelCall {
  readonly action: string;
  readonly request: Record<string, unknown>;
  readonly claim: unknown;
}

/**
 * Build a section over a fake bridge, with the answers in call order.
 *
 * @param answers the shapes the channel answers, one per call
 * @param options the claim the pane holds
 * @returns the section, the recorded calls and the fake invoke
 */
function sectionOf(answers: readonly unknown[], options: { readonly claim?: string | null } = {}) {
  const calls: ChannelCall[] = [];
  const invoke = vi.fn((channel: string, payload?: unknown) => {
    expect(channel).toBe(SETTINGS_CHANNELS.invoke);

    const envelope = payload as {
      readonly action: string;
      readonly request: Record<string, unknown>;
      readonly claim?: unknown;
    };

    calls.push({ action: envelope.action, request: envelope.request, claim: envelope.claim });

    const answer = answers[calls.length - 1];
    if (answer === undefined) throw new Error("the section sent an unexpected request");

    return Promise.resolve(answer);
  });

  const section = buildRecallCommandSection({
    bridge: { invoke },
    binding: BINDING,
    claim: () => (options.claim === undefined ? "claim-1" : options.claim),
  });

  if (section === undefined) throw new Error("the section was not built");

  if (section.run === undefined || section.supports === undefined) {
    throw new Error("the section cannot run a path");
  }

  return { section, calls, invoke, run: section.run, supports: section.supports };
}

describe("buildRecallCommandSection", () => {
  it("advertises the four engine-backed words in both spellings", () => {
    const { supports } = sectionOf([]);

    for (const path of Object.values(RECALL_COMMAND_PATHS)) {
      expect(supports(path), path).toBe(true);
    }

    for (const path of [
      "recall",
      "memory",
      "memory recall",
      "recall now",
      "recall config",
      "recall embedding",
      "memory recall embedding status",
    ]) {
      expect(supports(path), path).toBe(false);
    }
  });

  it("declares one typed action per offered path", () => {
    for (const path of Object.values(RECALL_COMMAND_PATHS)) {
      expect(RECALL_COMMAND_CATALOG.get(path)?.path, path).toBe(path);
    }

    expect(RECALL_COMMAND_CATALOG.actions).toHaveLength(Object.values(RECALL_COMMAND_PATHS).length);
  });

  it("contributes nothing without a bridge or a confirmed binding", () => {
    expect(
      buildRecallCommandSection({ bridge: null, binding: BINDING, claim: () => "claim-1" }),
    ).toBeUndefined();
    expect(
      buildRecallCommandSection({
        bridge: { invoke: () => Promise.resolve({}) },
        binding: null,
        claim: () => "claim-1",
      }),
    ).toBeUndefined();
  });

  it("sends no request without a verified claim", async () => {
    const { run, invoke } = sectionOf([], { claim: null });
    const result = await run("recall status", "");

    expect(result).toEqual({
      kind: "refused",
      reason: "this pane has no verified claim yet, so the recall request was not sent.",
    });
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("the status reading", () => {
  it("draws the engine's own reading, with the pane's scope and claim", async () => {
    const { run, calls } = sectionOf([READ]);
    const result = await run("recall status", "");

    expect(result.kind).toBe("completed");

    if (result.kind !== "completed") throw new Error("the read was not completed");

    expect(result.output).toContain(`recall status for ${SCOPE_TEXT}`);
    expect(result.output).toContain("vector recall is on");
    expect(result.output).toContain("ready for queries");
    expect(result.output).toContain("40 chunks from 3 conversations");
    expect(result.output).toContain("build: completed, 40/40 chunks");

    expect(calls).toHaveLength(1);
    expect(calls[0]?.action).toBe("recallRead");
    expect(calls[0]?.request).toEqual({ scope: SCOPE, generation: BINDING.generation });
    expect(calls[0]?.claim).toBe("claim-1");
  });

  it("says what the engine did not report instead of inventing a value", () => {
    const line = recallStatusLine({
      ...STATUS,
      enabled: false,
      ready: false,
      space: null,
      build: null,
      failure: "the last build could not read its checkpoint",
    });

    expect(line).toContain("vector recall is off");
    expect(line).toContain("not ready for queries");
    expect(line).toContain("index space: none reported");
    expect(line).toContain("build: none reported");
    expect(line).toContain("engine failure: the last build could not read its checkpoint");
  });

  it("refuses a read the route refused, and claims nothing for a lost answer", async () => {
    const refused = sectionOf([
      { ok: false, error: { code: "refused", message: "the engine declined the read" } },
    ]);
    expect(await refused.run("recall status", "")).toEqual({
      kind: "refused",
      reason: "the engine declined the read",
    });

    const lost = sectionOf([
      { ok: false, error: { code: "transport", message: "the bridge closed" } },
    ]);
    expect(await lost.run("recall status", "")).toEqual({ kind: "unknown" });
  });

  it("takes no arguments", async () => {
    const { run, invoke } = sectionOf([]);

    expect(await run("recall status", "now")).toEqual({
      kind: "refused",
      reason: "usage: /recall status",
    });
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("the switch", () => {
  it("writes the switch and then reads the status it cannot promise", async () => {
    const { run, calls } = sectionOf([ACCEPTED, READ]);
    const result = await run("recall on", "");

    expect(calls.map((call) => call.action)).toEqual(["recallSetEnabled", "recallRead"]);
    expect(calls[0]?.request).toEqual({
      scope: SCOPE,
      enabled: true,
      generation: BINDING.generation,
    });

    if (result.kind !== "completed") throw new Error("the switch was not completed");

    expect(result.output).toContain(`recall on for ${SCOPE_TEXT}`);
    expect(result.output).toContain("the engine accepted the switch");
    // The state sentence comes from the read, never from the acknowledgement.
    expect(result.output).toContain("vector recall is on");
  });

  it("reports the engine's own reason when no first build started", async () => {
    const { run } = sectionOf([
      { ok: true, started: false, reason: "the index has no model configured" },
      READ,
    ]);
    const result = await run("recall off", "");

    if (result.kind !== "completed") throw new Error("the switch was not completed");

    expect(result.output).toContain("no first build started: the index has no model configured");
  });

  it("never reports the switch as applied from the acknowledgement alone", async () => {
    const { run } = sectionOf([
      ACCEPTED,
      { ok: false, error: { code: "transport", message: "the bridge closed" } },
    ]);
    const result = await run("recall on", "");

    if (result.kind !== "completed") throw new Error("the switch was not completed");

    expect(result.output).toContain("the engine accepted the switch");
    expect(result.output).toContain("the status could not be read back");
    expect(result.output).not.toContain("vector recall is on");
  });

  it("keeps the reader's line when the engine refuses the switch", async () => {
    const { run, calls } = sectionOf([
      {
        ok: false,
        error: { code: "refused", message: "the vector index is administratively off" },
      },
    ]);
    const result = await run("recall off", "");

    expect(result).toEqual({
      kind: "refused",
      reason: "the vector index is administratively off",
    });
    expect(calls).toHaveLength(1);
  });
});

describe("the build", () => {
  it("asks for the build and only then reads what the engine reports", async () => {
    const { run, calls } = sectionOf([{ ok: true, started: true }, READ]);
    const result = await run("recall build", "");

    expect(calls.map((call) => call.action)).toEqual(["recallBuild", "recallRead"]);
    expect(calls[0]?.request).toEqual({
      scope: SCOPE,
      full: false,
      generation: BINDING.generation,
    });

    if (result.kind !== "completed") throw new Error("the build was not completed");

    expect(result.output).toContain(`recall build for ${SCOPE_TEXT}`);
    expect(result.output).toContain("the engine accepted the request and started a build");
    expect(result.output).toContain("build: completed, 40/40 chunks");
    // A receipt may state the phase the engine reported; it may not claim an
    // index that the engine has not reported.
    expect(result.output).not.toMatch(/index(ed)?\b.*ready/iu);
  });

  it("refuses a build the engine declined, with the engine's reason", async () => {
    const { run } = sectionOf([{ ok: true, started: false, reason: "another build is running" }]);

    expect(await run("recall build", "")).toEqual({
      kind: "refused",
      reason: "another build is running",
    });
  });

  it("stops a running build and reads the state the request is not", async () => {
    const { run, calls } = sectionOf([
      ACCEPTED,
      {
        ok: true,
        status: {
          ...STATUS,
          build: {
            phase: "running",
            processedChunks: 12,
            totalChunks: 40,
            progress: 0.3,
            etaMs: 1_000,
            failure: null,
          },
        },
      },
    ]);
    const result = await run("recall build", "--cancel");

    expect(calls.map((call) => call.action)).toEqual(["recallCancel", "recallRead"]);

    if (result.kind !== "completed") throw new Error("the cancel was not completed");

    expect(result.output).toContain("the engine accepted the cancel request");
    expect(result.output).toContain("the build is still running (12/40 chunks)");
  });

  it("reports the last build's phase when nothing is running any more", async () => {
    const { run } = sectionOf([
      ACCEPTED,
      { ok: true, status: { ...STATUS, build: { ...BUILD, phase: "cancelled" } } },
    ]);
    const result = await run("recall build", "--cancel");

    if (result.kind !== "completed") throw new Error("the cancel was not completed");

    expect(result.output).toContain("the last build is cancelled");
  });

  it("refuses a word the build does not take", async () => {
    const { run, invoke } = sectionOf([]);

    expect(await run("recall build", "--full")).toEqual({
      kind: "refused",
      reason: "usage: /recall build [--cancel]",
    });
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("the memory spelling", () => {
  it("runs the same four actions under the memory hub", async () => {
    const { run, calls } = sectionOf([READ]);

    const result = await run("memory recall status", "");

    expect(calls.map((call) => call.action)).toEqual(["recallRead"]);

    if (result.kind !== "completed") throw new Error("the read was not completed");

    expect(result.output).toContain(`recall status for ${SCOPE_TEXT}`);
  });
});
