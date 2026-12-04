/**
 * The agent command dispatcher over fake owners and a fake child.
 *
 * These cases are about the four things a dispatcher can get wrong, each of
 * which a page cannot repair afterwards:
 *
 * - the target it stamps: a page names a pair, never a home, so the home and the
 *   generation must come from the live connection at the moment of the run;
 * - the arguments it accepts: a missing name, a blank prompt or an unknown
 *   profile verb is refused before any collaborator is reached;
 * - the native acts it may not invent: a profile save or a personality rewrite
 *   without the host's confirmation does not run, and a missing picker is
 *   answered rather than replaced with a default;
 * - the failure it publishes: every shared failure code becomes one of the
 *   panel's closed reply branches, and a thrown collaborator still answers.
 *
 * The owner and the child are fakes on purpose. The real verbs are covered by
 * their own tests; what is under test here is the wiring between them.
 */

import { describe, expect, it } from "vitest";

import { AGENT_PERSONALITY_PRESETS } from "@haruyuki/core";
import type {
  AgentCommandFailure,
  AgentCommandResult,
  AgentCommandTarget,
  AgentPinOptions,
  AgentPersonalityPreset,
  AgentPinSuccess,
  AgentProfileSuccess,
  AgentRecord,
  AgentUnpinSuccess,
  AgentWriteSuccess,
  CommandCall,
  CommandReply,
  PinnedAgentReading,
  SessionSettingsReading,
  SessionToolsetWriteRequest,
} from "@haruyuki/core";
import type { SubagentEntity } from "@haruyuki/protocol";

import { agentCommandOfPath, createAgentCommandDispatch } from "../agent-command-dispatch.js";
import type {
  AgentCommandConfirmation,
  AgentCommandDispatch,
  AgentCommandDispatchDeps,
  AgentPresetPicker,
} from "../agent-command-dispatch.js";
import type { HostAgentCommandOwner } from "../agent-command-owner.js";

const HOME = "C:/engine/home";
const GENERATION = 4;

const ADA: AgentRecord = { id: "agent-ada", name: "Ada", description: "writes tests" };
const BO: AgentRecord = { id: "agent-bo", name: "Bo", description: null };

const WRITE: AgentWriteSuccess = { agent: ADA, confirmation: "answered" };
const PIN_SUCCESS: AgentPinSuccess = {
  ...WRITE,
  pinnedIds: [ADA.id],
  renamed: false,
  alreadyPinned: false,
};
const UNPIN_SUCCESS: AgentUnpinSuccess = { pinnedIds: [] };
const PROFILE_SUCCESS: AgentProfileSuccess = { agent: ADA, pinnedIds: [ADA.id] };
const PINNED_READING: PinnedAgentReading = { agents: [ADA], droppedIds: ["agent-gone"] };

const SUBAGENT: SubagentEntity = {
  subagentId: "sub-1",
  parentAgentId: null,
  conversationId: null,
  type: null,
  description: null,
  status: "running",
  totalTokens: 12,
  durationMs: 340,
  error: null,
};

const TOOLSET_READING: SessionSettingsReading = {
  scope: { agentId: ADA.id, conversationId: "conv-1" },
  generation: GENERATION,
  permissionMode: null,
  permissionModeLock: "unlocked",
  rules: { state: "none" },
  cwd: null,
  cwdRevision: null,
  toolsets: { state: "listed", choices: [{ id: "codex", label: "Codex" }] },
  toolsetPreference: "codex",
};

/** @param data the answered payload @returns one answered reply */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** @param engineText the engine's own words @returns one refused reply */
function refused(engineText: string): CommandReply {
  return { ok: false, code: "REJECTED", detail: "the engine refused", engineText };
}

/** @param code the failure branch @returns one shared failure */
function failure(code: AgentCommandFailure["code"] = "REFUSED"): AgentCommandFailure {
  return { ok: false, code, detail: "the shared verb refused", sent: true };
}

/** One owner verb a test may force to fail or to throw. */
type OwnerVerb =
  | "read"
  | "pinned"
  | "rename"
  | "describe"
  | "pin"
  | "unpin"
  | "saveProfile"
  | "loadProfile"
  | "deleteProfile";

/** One call the fake owner recorded. */
interface OwnerCall {
  readonly verb: OwnerVerb;
  readonly detail?: unknown;
}

/**
 * A fake owner that records every verb and answers the shared success values.
 *
 * @returns the owner, its call log, and the two ways a case can spoil a verb
 */
function createOwner(): {
  readonly owner: HostAgentCommandOwner;
  readonly calls: OwnerCall[];
  readonly fail: (verb: OwnerVerb, at: AgentCommandFailure) => void;
  readonly raise: (verb: OwnerVerb) => void;
} {
  const calls: OwnerCall[] = [];
  const failures = new Map<OwnerVerb, AgentCommandFailure>();
  const throwing = new Set<OwnerVerb>();

  function record(verb: OwnerVerb, detail?: unknown): void {
    calls.push(detail === undefined ? { verb } : { verb, detail });

    if (throwing.has(verb)) throw new Error(`${verb} threw`);
  }

  return {
    calls,
    fail: (verb, at) => {
      failures.set(verb, at);
    },
    raise: (verb) => {
      throwing.add(verb);
    },
    owner: {
      async read(): Promise<AgentCommandResult<readonly AgentRecord[]>> {
        record("read");

        return failures.get("read") ?? { ok: true, value: [ADA, BO] };
      },
      async pinned(): Promise<AgentCommandResult<PinnedAgentReading>> {
        record("pinned");

        return failures.get("pinned") ?? { ok: true, value: PINNED_READING };
      },
      async rename(
        target: AgentCommandTarget,
        name: string,
      ): Promise<AgentCommandResult<AgentWriteSuccess>> {
        record("rename", { target, name });

        return failures.get("rename") ?? { ok: true, value: WRITE };
      },
      async describe(
        target: AgentCommandTarget,
        description: string,
      ): Promise<AgentCommandResult<AgentWriteSuccess>> {
        record("describe", { target, description });

        return failures.get("describe") ?? { ok: true, value: WRITE };
      },
      async pin(
        target: AgentCommandTarget,
        options?: AgentPinOptions,
      ): Promise<AgentCommandResult<AgentPinSuccess>> {
        record("pin", { target, options });

        return failures.get("pin") ?? { ok: true, value: PIN_SUCCESS };
      },
      async unpin(target: AgentCommandTarget): Promise<AgentCommandResult<AgentUnpinSuccess>> {
        record("unpin", { target });

        return failures.get("unpin") ?? { ok: true, value: UNPIN_SUCCESS };
      },
      async saveProfile(
        target: AgentCommandTarget,
        name: string,
      ): Promise<AgentCommandResult<AgentPinSuccess>> {
        record("saveProfile", { target, name });

        return failures.get("saveProfile") ?? { ok: true, value: PIN_SUCCESS };
      },
      async loadProfile(name: string): Promise<AgentCommandResult<AgentProfileSuccess>> {
        record("loadProfile", { name });

        return failures.get("loadProfile") ?? { ok: true, value: PROFILE_SUCCESS };
      },
      async deleteProfile(name: string): Promise<AgentCommandResult<AgentProfileSuccess>> {
        record("deleteProfile", { name });

        return failures.get("deleteProfile") ?? { ok: true, value: PROFILE_SUCCESS };
      },
    },
  };
}

/** Options one rig may enable. */
interface RigOptions {
  /** `false` makes the connection getter throw before every verb. */
  readonly connected?: boolean;
  /** Whether the host supplies a native confirm; the queue answers it. */
  readonly nativeConfirm?: boolean;
  /** The answers the native confirm queue returns, in order. */
  readonly confirmAnswers?: boolean[];
  /** Whether the host supplies a native preset picker. */
  readonly nativePick?: boolean;
  /** The answers the native preset picker returns, in order. */
  readonly presetPicks?: (AgentPersonalityPreset | undefined)[];
  /** Whether the host supplies a native settings focus. */
  readonly nativeFocus?: boolean;
  /** Whether the host supplies the session settings toolset writer. */
  readonly toolsetWriter?: boolean;
  /** The table the host publishes for subagent runs, when it publishes one. */
  readonly subagentTable?: readonly SubagentEntity[] | null;
}

/** One dispatcher and everything a case can observe about it. */
interface Rig {
  readonly dispatch: AgentCommandDispatch;
  readonly owner: ReturnType<typeof createOwner>;
  readonly sourceCalls: { readonly home: string; readonly call: CommandCall }[];
  readonly confirmations: AgentCommandConfirmation[];
  readonly picks: (readonly AgentPersonalityPreset[])[];
  readonly focuses: string[];
  readonly toolsetWrites: SessionToolsetWriteRequest[];
  readonly subagentReads: string[];
  readonly refreshes: () => number;
  readonly setAnswer: (capability: string, answer: (call: CommandCall) => CommandReply) => void;
  readonly takeOffline: () => void;
}

/**
 * Build one dispatcher over the fakes.
 *
 * @param options which native ports the host supplies
 * @returns the dispatcher and its recorders
 */
function createRig(options: RigOptions = {}): Rig {
  const owner = createOwner();
  const sourceCalls: { readonly home: string; readonly call: CommandCall }[] = [];
  const confirmations: AgentCommandConfirmation[] = [];
  const picks: (readonly AgentPersonalityPreset[])[] = [];
  const focuses: string[] = [];
  const toolsetWrites: SessionToolsetWriteRequest[] = [];
  const subagentReads: string[] = [];
  let refreshes = 0;
  let online = options.connected ?? true;

  const answers = new Map<string, (call: CommandCall) => CommandReply>([
    [
      "agent.personalityApply",
      () => answered({ success: true, changed: true, applied: true, requires_recompile: true }),
    ],
    ["agent.update", () => answered({})],
    ["agent.get", () => answered({ agent: { id: ADA.id, system: "prompt" } })],
  ]);

  const confirmAnswers = [...(options.confirmAnswers ?? [])];
  const presetPicks = [...(options.presetPicks ?? [])];

  const deps: AgentCommandDispatchDeps = {
    owner: owner.owner,
    source: {
      connection: () => {
        if (!online) throw new Error("no connection");

        return { home: HOME, generation: GENERATION, phase: "connected" };
      },
      async invoke(home, call) {
        sourceCalls.push({ home, call });

        const answer = answers.get(call.capability);

        return answer === undefined
          ? refused(`unexpected capability ${call.capability}`)
          : answer(call);
      },
    },
    refresh: () => {
      refreshes += 1;
    },
    ...(options.nativeConfirm === true
      ? {
          confirm: async (request: AgentCommandConfirmation): Promise<boolean> => {
            confirmations.push(request);

            return confirmAnswers.shift() ?? false;
          },
        }
      : {}),
    ...(options.nativePick === true
      ? {
          pickPreset: (async (
            presets: readonly AgentPersonalityPreset[],
          ): Promise<AgentPersonalityPreset | undefined> => {
            picks.push(presets);

            return presetPicks.shift();
          }) satisfies AgentPresetPicker,
        }
      : {}),
    ...(options.nativeFocus === true
      ? {
          focus: (section: "toolset"): void => {
            focuses.push(section);
          },
        }
      : {}),
    ...(options.toolsetWriter === true
      ? {
          writeToolset: async (
            request: SessionToolsetWriteRequest,
          ): Promise<{ readonly ok: true; readonly value: SessionSettingsReading }> => {
            toolsetWrites.push(request);

            return { ok: true, value: TOOLSET_READING };
          },
        }
      : {}),
    ...(options.subagentTable === undefined
      ? {}
      : {
          subagents: (conversationId: string): readonly SubagentEntity[] | null => {
            subagentReads.push(conversationId);

            return options.subagentTable ?? null;
          },
        }),
  };

  return {
    dispatch: createAgentCommandDispatch(deps),
    owner,
    sourceCalls,
    confirmations,
    picks,
    focuses,
    toolsetWrites,
    subagentReads,
    refreshes: () => refreshes,
    setAnswer: (capability, answer) => {
      answers.set(capability, answer);
    },
    takeOffline: () => {
      online = false;
    },
  };
}

/** The pair the panel channel verified, as the page's own binding. */
const SCOPE = { agentId: ADA.id, conversationId: "conv-1" };

describe("agentCommandOfPath", () => {
  it("maps every carried verb and no other path", () => {
    expect(agentCommandOfPath("agent list")).toBe("list");
    expect(agentCommandOfPath("agent profile")).toBe("profile");
    expect(agentCommandOfPath("agent subagents")).toBe("subagents");
    expect(agentCommandOfPath("session rename")).toBeNull();
    expect(agentCommandOfPath("agent")).toBeNull();
  });
});

describe("createAgentCommandDispatch", () => {
  it("answers an unknown path without reaching the owner", async () => {
    const rig = createRig();

    expect(rig.dispatch.handles("agent list")).toBe(true);
    expect(rig.dispatch.handles("session rename")).toBe(false);

    const reply = await rig.dispatch.run(SCOPE, "session rename", "");

    expect(reply).toMatchObject({ ok: false, code: "COMMAND_UNKNOWN_CAPABILITY" });
    expect(rig.owner.calls).toEqual([]);
  });

  it("lists agents through the owner", async () => {
    const rig = createRig();

    const reply = await rig.dispatch.run(SCOPE, "agent list", "");

    expect(reply).toEqual(answered({ agents: [ADA, BO] }));
    expect(rig.owner.calls).toEqual([{ verb: "read" }]);
  });

  it("refuses arguments the listing does not take", async () => {
    const rig = createRig();

    const reply = await rig.dispatch.run(SCOPE, "agent list", "Ada");

    expect(reply).toMatchObject({ ok: false, code: "COMMAND_BAD_PAYLOAD" });
    expect(rig.owner.calls).toEqual([]);
  });

  it("reads the pinned set and the ids the home did not resolve", async () => {
    const rig = createRig();

    const reply = await rig.dispatch.run(SCOPE, "agent pinned", "");

    expect(reply).toEqual(answered({ agents: [ADA], droppedIds: ["agent-gone"] }));
  });

  it("renames the checked agent under the live connection", async () => {
    const rig = createRig();

    const reply = await rig.dispatch.run(SCOPE, "agent rename", "Ada Two");

    expect(reply).toEqual(answered(WRITE));
    expect(rig.owner.calls).toEqual([
      {
        verb: "rename",
        detail: {
          target: { agentId: ADA.id, scope: { home: HOME, generation: GENERATION } },
          name: "Ada Two",
        },
      },
    ]);
  });

  it("keeps the free text of a description with its spaces", async () => {
    const rig = createRig();

    await rig.dispatch.run(SCOPE, "agent describe", "  writes tests and docs  ");

    expect(rig.owner.calls).toEqual([
      {
        verb: "describe",
        detail: {
          target: { agentId: ADA.id, scope: { home: HOME, generation: GENERATION } },
          description: "writes tests and docs",
        },
      },
    ]);
  });

  it("refuses a blank rename before the owner is reached", async () => {
    const rig = createRig();

    const reply = await rig.dispatch.run(SCOPE, "agent rename", "   ");

    expect(reply).toMatchObject({ ok: false, code: "COMMAND_BAD_PAYLOAD" });
    expect(rig.owner.calls).toEqual([]);
  });

  it("pins with the optional label and without it", async () => {
    const rig = createRig();

    await rig.dispatch.run(SCOPE, "agent pin", "Ada Prime");
    await rig.dispatch.run(SCOPE, "agent pin", "");

    expect(rig.owner.calls).toEqual([
      {
        verb: "pin",
        detail: {
          target: { agentId: ADA.id, scope: { home: HOME, generation: GENERATION } },
          options: { label: "Ada Prime" },
        },
      },
      {
        verb: "pin",
        detail: {
          target: { agentId: ADA.id, scope: { home: HOME, generation: GENERATION } },
          options: {},
        },
      },
    ]);
  });

  it("unpins the checked agent and refuses stray arguments", async () => {
    const rig = createRig();

    const settled = await rig.dispatch.run(SCOPE, "agent unpin", "");
    const refusedReply = await rig.dispatch.run(SCOPE, "agent unpin", "Ada");

    expect(settled).toEqual(answered(UNPIN_SUCCESS));
    expect(refusedReply).toMatchObject({ ok: false, code: "COMMAND_BAD_PAYLOAD" });
    expect(rig.owner.calls.map((call) => call.verb)).toEqual(["unpin"]);
  });

  it("does not start a profile save without native confirmation", async () => {
    const rig = createRig();

    const reply = await rig.dispatch.run(SCOPE, "agent profile", "save Ada Prime");

    expect(reply).toMatchObject({ ok: false, code: "COMMAND_CAPABILITY_UNAVAILABLE" });
    expect(rig.owner.calls).toEqual([]);
  });

  it("does not start a profile save the reader cancels", async () => {
    const rig = createRig({ nativeConfirm: true, confirmAnswers: [false] });

    const reply = await rig.dispatch.run(SCOPE, "agent profile", "save Ada Prime");

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
    expect(rig.confirmations).toEqual([
      { kind: "profile-save", agentId: ADA.id, name: "Ada Prime" },
    ]);
    expect(rig.owner.calls).toEqual([]);
  });

  it("saves a profile after the reader confirms", async () => {
    const rig = createRig({ nativeConfirm: true, confirmAnswers: [true] });

    const reply = await rig.dispatch.run(SCOPE, "agent profile", "save Ada Prime");

    expect(reply).toEqual(answered(PIN_SUCCESS));
    expect(rig.owner.calls).toEqual([
      {
        verb: "saveProfile",
        detail: {
          target: { agentId: ADA.id, scope: { home: HOME, generation: GENERATION } },
          name: "Ada Prime",
        },
      },
    ]);
  });

  it("loads and deletes profiles by a name with spaces", async () => {
    const rig = createRig();

    await rig.dispatch.run(SCOPE, "agent profile", "load  Everyday Agent ");
    await rig.dispatch.run(SCOPE, "agent profile", "delete Everyday Agent");

    expect(rig.owner.calls).toEqual([
      { verb: "loadProfile", detail: { name: "Everyday Agent" } },
      { verb: "deleteProfile", detail: { name: "Everyday Agent" } },
    ]);
  });

  it("answers the profile usage without writing anything", async () => {
    const rig = createRig();

    const reply = await rig.dispatch.run(SCOPE, "agent profile", "");

    expect(reply).toEqual(answered({ verbs: ["save <name>", "load <name>", "delete <name>"] }));
    expect(rig.owner.calls).toEqual([]);
  });

  it("refuses an unknown profile verb and a missing name", async () => {
    const rig = createRig();

    const unknown = await rig.dispatch.run(SCOPE, "agent profile", "rename Ada");
    const missing = await rig.dispatch.run(SCOPE, "agent profile", "save");

    expect(unknown).toMatchObject({ ok: false, code: "COMMAND_BAD_PAYLOAD" });
    expect(missing).toMatchObject({ ok: false, code: "COMMAND_BAD_PAYLOAD" });
    expect(rig.owner.calls).toEqual([]);
  });

  it("applies a personality preset after native confirmation and refreshes settings", async () => {
    const rig = createRig({ nativeConfirm: true, confirmAnswers: [true] });

    const reply = await rig.dispatch.run(SCOPE, "agent personality", "kawaii");

    expect(reply).toEqual(
      answered({ agentId: ADA.id, changed: true, applied: true, requiresRecompile: true }),
    );
    expect(rig.confirmations).toEqual([{ kind: "personality", agentId: ADA.id, preset: "kawaii" }]);
    expect(rig.sourceCalls).toEqual([
      {
        home: HOME,
        call: {
          capability: "agent.personalityApply",
          body: { agent_id: ADA.id, personality: "kawaii" },
        },
      },
    ]);
    expect(rig.refreshes()).toBe(1);
  });

  it("does not apply a personality without confirmation or after a cancel", async () => {
    const unconfirmed = createRig();
    const cancelled = createRig({ nativeConfirm: true, confirmAnswers: [false] });

    const first = await unconfirmed.dispatch.run(SCOPE, "agent personality", "kawaii");
    const second = await cancelled.dispatch.run(SCOPE, "agent personality", "kawaii");

    expect(first).toMatchObject({ ok: false, code: "COMMAND_CAPABILITY_UNAVAILABLE" });
    expect(second).toMatchObject({ ok: false, code: "REJECTED" });
    expect(unconfirmed.sourceCalls).toEqual([]);
    expect(cancelled.sourceCalls).toEqual([]);
  });

  it("asks the native picker when no preset was named", async () => {
    const rig = createRig({
      nativeConfirm: true,
      confirmAnswers: [true],
      nativePick: true,
      presetPicks: ["linus"],
    });

    const reply = await rig.dispatch.run(SCOPE, "agent personality", "");

    expect(reply).toEqual(
      answered({ agentId: ADA.id, changed: true, applied: true, requiresRecompile: true }),
    );
    expect(rig.picks).toEqual([AGENT_PERSONALITY_PRESETS]);
    expect(rig.confirmations).toEqual([{ kind: "personality", agentId: ADA.id, preset: "linus" }]);
  });

  it("refuses a cancelled pick and a missing picker", async () => {
    const cancelled = createRig({
      nativeConfirm: true,
      nativePick: true,
      presetPicks: [undefined],
    });
    const missing = createRig({ nativeConfirm: true, confirmAnswers: [true] });

    const first = await cancelled.dispatch.run(SCOPE, "agent personality", "");
    const second = await missing.dispatch.run(SCOPE, "agent personality", "");

    expect(first).toMatchObject({ ok: false, code: "REJECTED" });
    expect(second).toMatchObject({ ok: false, code: "COMMAND_BAD_PAYLOAD" });
    expect(cancelled.sourceCalls).toEqual([]);
    expect(missing.sourceCalls).toEqual([]);
  });

  it("refuses a preset the engine does not offer before confirming", async () => {
    const rig = createRig({ nativeConfirm: true, confirmAnswers: [true] });

    const reply = await rig.dispatch.run(SCOPE, "agent personality", "grumpy");

    expect(reply).toMatchObject({ ok: false, code: "COMMAND_BAD_PAYLOAD" });
    expect(rig.confirmations).toEqual([]);
  });

  it("writes a system prompt verbatim and reads the record back", async () => {
    const rig = createRig();
    const prompt = "  Be brief.\n\nCite files.  ";

    rig.setAnswer("agent.update", () => answered({}));
    rig.setAnswer("agent.get", () => answered({ agent: { id: ADA.id, system: prompt } }));

    const reply = await rig.dispatch.run(SCOPE, "agent system", prompt);

    expect(reply).toEqual(
      answered({
        agentId: ADA.id,
        system: prompt,
        requiresRecompile: true,
        confirmation: "answered",
      }),
    );
    expect(rig.sourceCalls[0]?.call).toEqual({
      capability: "agent.update",
      body: { agent_id: ADA.id, body: { system: prompt } },
    });
    expect(rig.refreshes()).toBe(1);
  });

  it("refuses a blank system prompt without calling the child", async () => {
    const rig = createRig();

    const reply = await rig.dispatch.run(SCOPE, "agent system", "   ");

    expect(reply).toMatchObject({ ok: false, code: "COMMAND_BAD_PAYLOAD" });
    expect(rig.sourceCalls).toEqual([]);
  });

  it("hands the toolset writer the checked pair and refreshes settings", async () => {
    const rig = createRig({ toolsetWriter: true });

    const reply = await rig.dispatch.run(SCOPE, "agent toolset", "codex");

    expect(reply).toEqual(
      answered({
        agentId: ADA.id,
        conversationId: "conv-1",
        preference: "codex",
        toolsets: { state: "listed", choices: [{ id: "codex", label: "Codex" }] },
      }),
    );
    expect(rig.toolsetWrites).toEqual([
      {
        scope: { agentId: ADA.id, conversationId: "conv-1" },
        generation: GENERATION,
        preference: "codex",
      },
    ]);
    expect(rig.refreshes()).toBe(1);
  });

  it("focuses the existing settings control when no toolset was named", async () => {
    const focused = createRig({ nativeFocus: true });
    const missing = createRig();

    const first = await focused.dispatch.run(SCOPE, "agent toolset", "");
    const second = await missing.dispatch.run(SCOPE, "agent toolset", "");

    expect(first).toEqual(answered({ focused: "toolset" }));
    expect(focused.focuses).toEqual(["toolset"]);
    expect(focused.toolsetWrites).toEqual([]);
    expect(second).toMatchObject({ ok: false, code: "COMMAND_BAD_PAYLOAD" });
  });

  it("reports a missing toolset writer as unavailable after a named choice", async () => {
    const rig = createRig();

    const reply = await rig.dispatch.run(SCOPE, "agent toolset", "codex");

    expect(reply).toMatchObject({ ok: false, code: "COMMAND_CAPABILITY_UNAVAILABLE" });
    expect(rig.toolsetWrites).toEqual([]);
  });

  it("reads the published subagent runs of the checked conversation", async () => {
    const rig = createRig({ subagentTable: [SUBAGENT] });

    const reply = await rig.dispatch.run(SCOPE, "agent subagents", "");

    expect(reply).toEqual(answered({ conversationId: "conv-1", runs: [SUBAGENT] }));
    expect(rig.subagentReads).toEqual(["conv-1"]);
  });

  it("reports an unpublished subagent table as unavailable", async () => {
    const rig = createRig({ subagentTable: null });

    const reply = await rig.dispatch.run(SCOPE, "agent subagents", "");

    expect(reply).toMatchObject({ ok: false, code: "COMMAND_CAPABILITY_UNAVAILABLE" });
  });

  it("refuses before the owner when the connection cannot be named", async () => {
    const rig = createRig({ connected: false });

    const reply = await rig.dispatch.run(SCOPE, "agent rename", "Ada Two");

    expect(reply).toMatchObject({ ok: false, code: "NOT_CONNECTED" });
    expect(rig.owner.calls).toEqual([]);
  });

  it("answers a thrown owner verb instead of leaving the page waiting", async () => {
    const rig = createRig();

    rig.owner.raise("rename");

    const reply = await rig.dispatch.run(SCOPE, "agent rename", "Ada Two");

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
  });

  it("maps each shared failure code onto the closed reply vocabulary", async () => {
    const stale = createRig();
    const unconfirmed = createRig();
    const unavailableExtension = createRig({ nativeConfirm: true, confirmAnswers: [true] });

    stale.owner.fail("rename", { ...failure("STALE_TARGET") });
    unconfirmed.owner.fail("read", { ...failure("UNCONFIRMED") });
    unavailableExtension.setAnswer("agent.personalityApply", () => ({
      ok: false,
      code: "COMMAND_CAPABILITY_UNAVAILABLE",
      detail: "this runtime does not offer the personality capability",
    }));

    const staleReply = await stale.dispatch.run(SCOPE, "agent rename", "Ada Two");
    const unconfirmedReply = await unconfirmed.dispatch.run(SCOPE, "agent list", "");
    const extensionReply = await unavailableExtension.dispatch.run(
      SCOPE,
      "agent personality",
      "kawaii",
    );

    expect(staleReply).toMatchObject({ ok: false, code: "REJECTED" });
    expect(unconfirmedReply).toMatchObject({ ok: false, code: "TIMEOUT" });
    expect(extensionReply).toMatchObject({ ok: false, code: "COMMAND_CAPABILITY_UNAVAILABLE" });
  });

  it("adds the partial-save sentence when a rename landed and the pin did not", async () => {
    const rig = createRig({ nativeConfirm: true, confirmAnswers: [true] });

    rig.owner.fail("saveProfile", {
      ok: false,
      code: "REFUSED",
      detail: "the pin did not land",
      sent: true,
      renamedTo: "Ada Prime",
    });

    const reply = await rig.dispatch.run(SCOPE, "agent profile", "save Ada Prime");

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });

    if (reply.ok) throw new Error("expected a refusal");

    expect(reply.detail ?? "").toContain("rename half already took effect");
  });
});
