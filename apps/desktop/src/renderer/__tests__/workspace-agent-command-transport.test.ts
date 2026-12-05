import { describe, expect, it } from "vitest";
import type { AgentRecord } from "@haruyuki/core";

import {
  AGENT_COMMAND_PERSONALITIES,
  agentCommandAvailability,
  buildAgentCommandTransport,
  runAgentCommand,
  type AgentChoice,
  type AgentCommandBinding,
  type AgentCommandPorts,
  type AgentCommandWireRequest,
  type AgentConfirmation,
  type AgentDirectoryReading,
  type AgentExtensionOutcome,
  type AgentExtensionPorts,
} from "../workspace-agent-command-transport.js";

const ADA: AgentRecord = { id: "agent-ada", name: "Ada", description: "writes tests" };
const BO: AgentRecord = { id: "agent-bo", name: "Bo", description: null };

const DIRECTORY: AgentDirectoryReading = {
  agents: [ADA, BO],
  pinnedIds: ["agent-ada"],
  droppedIds: [],
};

const RENAMED: AgentDirectoryReading = {
  agents: [{ ...ADA, name: "Ada L" }, BO],
  pinnedIds: ["agent-ada", "agent-bo"],
  droppedIds: [],
};

const BINDING: AgentCommandBinding = {
  agentId: "agent-ada",
  agentName: "Ada",
  home: "dh-0123456789abcdef",
  generation: 2,
};

const TARGET = {
  agentId: "agent-ada",
  home: "dh-0123456789abcdef",
  generation: 2,
} as const;

/** What one request answered. */
type Answer = (request: AgentCommandWireRequest) => unknown;

/** One harness: the recorded requests, questions and the window's ports. */
interface Harness {
  readonly requests: AgentCommandWireRequest[];
  readonly confirms: AgentConfirmation[];
  readonly choices: AgentChoice[];
  readonly directories: AgentDirectoryReading[];
  readonly events: string[];
  readonly ports: AgentCommandPorts;
  answer(next: Answer): void;
}

/** @param options what the test wants answered differently @returns the harness */
function harnessOf(
  options: {
    readonly claim?: string | null;
    readonly currentAgentId?: () => string | null;
    readonly confirm?: (request: AgentConfirmation) => Promise<boolean>;
    readonly choose?: (request: AgentChoice) => Promise<string | null>;
    readonly extensions?: AgentExtensionPorts;
  } = {},
): Harness {
  const requests: AgentCommandWireRequest[] = [];
  const confirms: AgentConfirmation[] = [];
  const choices: AgentChoice[] = [];
  const directories: AgentDirectoryReading[] = [];
  const events: string[] = [];

  let answer: Answer = (request) => {
    switch (request.verb) {
      case "read":
        return { ok: true, value: DIRECTORY };
      case "pinned":
        return { ok: true, value: { agents: [ADA], droppedIds: [] } };
      case "loadProfile":
      case "deleteProfile":
        return { ok: true, value: { agent: ADA, pinnedIds: ["agent-ada"] }, directory: DIRECTORY };
      default:
        return {
          ok: true,
          value: { agent: ADA, confirmation: "readback" },
          directory: RENAMED,
        };
    }
  };

  const ports: AgentCommandPorts = {
    invoke: async (request) => {
      events.push(request.verb);
      requests.push(request);
      return answer(request);
    },
    claim: () => (options.claim === undefined ? "claim-1" : options.claim),
    currentAgentId: options.currentAgentId ?? (() => BINDING.agentId),
    confirm: async (request) => {
      events.push("confirm");
      confirms.push(request);
      return options.confirm === undefined ? true : options.confirm(request);
    },
    choose: async (request) => {
      events.push("choose");
      choices.push(request);
      return options.choose === undefined ? "work" : options.choose(request);
    },
    ...(options.extensions === undefined ? {} : { extensions: options.extensions }),
    onDirectory: (reading) => {
      directories.push(reading);
    },
  };

  return {
    requests,
    confirms,
    choices,
    directories,
    events,
    ports,
    answer: (next) => {
      answer = next;
    },
  };
}

/** @param ports the harness @param binding one binding @returns the support set */
function availabilityOf(
  ports: AgentCommandPorts,
  binding: AgentCommandBinding = BINDING,
): readonly string[] {
  return [...agentCommandAvailability(ports, binding)].sort();
}

describe("agentCommandAvailability", () => {
  it("offers the directory reads and the profile family without a target", () => {
    expect(availabilityOf(harnessOf().ports, { ...BINDING, agentId: null, home: null })).toEqual([
      "agent list",
      "agent pinned",
      "agent profile",
    ]);
  });

  it("offers the agent-target verbs only when the binding names a scope", () => {
    expect(availabilityOf(harnessOf().ports, { ...BINDING, home: null })).toEqual([
      "agent list",
      "agent pinned",
      "agent profile",
    ]);
    expect(availabilityOf(harnessOf().ports)).toEqual([
      "agent describe",
      "agent list",
      "agent pin",
      "agent pinned",
      "agent profile",
      "agent rename",
      "agent unpin",
    ]);
  });

  it("advertises each extension path only when its native control is wired", () => {
    const extensions: AgentExtensionPorts = {
      applyPersonality: async () => ({ status: "applied" }),
      editSystemPrompt: async () => ({ status: "applied" }),
      editToolset: async () => ({ status: "applied" }),
    };

    expect(availabilityOf(harnessOf({ extensions }).ports)).toContain("agent personality");
    expect(availabilityOf(harnessOf({ extensions }).ports)).toContain("agent system");
    expect(availabilityOf(harnessOf({ extensions }).ports)).toContain("agent toolset");
    expect(availabilityOf(harnessOf().ports)).not.toContain("agent personality");
  });
});

describe("runAgentCommand: directory reads", () => {
  it("lists the agents by name", async () => {
    const harness = harnessOf();

    await expect(runAgentCommand("agent list", "", BINDING, harness.ports)).resolves.toEqual({
      kind: "completed",
      output: "Ada, Bo",
    });
    expect(harness.requests).toEqual([{ verb: "read", claim: "claim-1" }]);
  });

  it("reports an empty directory as a receipt with no names", async () => {
    const harness = harnessOf();
    harness.answer(() => ({ ok: true, value: { agents: [], pinnedIds: [], droppedIds: [] } }));

    await expect(runAgentCommand("agent list", "", BINDING, harness.ports)).resolves.toEqual({
      kind: "completed",
      output: null,
    });
  });

  it("lists the pinned set by name", async () => {
    const harness = harnessOf();

    await expect(runAgentCommand("agent pinned", "", BINDING, harness.ports)).resolves.toEqual({
      kind: "completed",
      output: "Ada",
    });
  });

  it("shows the engine's refusal sentence as the reason", async () => {
    const harness = harnessOf();
    harness.answer(() => ({
      ok: false,
      code: "UNREADABLE",
      detail: "the engine returned no agent listing.",
      sent: false,
    }));

    await expect(runAgentCommand("agent list", "", BINDING, harness.ports)).resolves.toEqual({
      kind: "refused",
      reason: "the engine returned no agent listing.",
    });
  });

  it("treats a route refusal as a refusal with its detail", async () => {
    const harness = harnessOf();
    harness.answer(() => ({
      ok: false,
      code: "AGENT_COMMAND_PANE_REFUSED",
      detail: "the pane claim is not current in this window",
    }));

    await expect(runAgentCommand("agent list", "", BINDING, harness.ports)).resolves.toEqual({
      kind: "refused",
      reason: "the pane claim is not current in this window",
    });
  });

  it("treats a thrown call as an answer nobody has", async () => {
    const harness = harnessOf();
    harness.answer(() => {
      throw new Error("the bridge is gone");
    });

    await expect(runAgentCommand("agent list", "", BINDING, harness.ports)).resolves.toEqual({
      kind: "unknown",
    });
  });

  it("treats an unreadable answer as an answer nobody has", async () => {
    const harness = harnessOf();
    harness.answer(() => ({ ok: true }));

    await expect(runAgentCommand("agent list", "", BINDING, harness.ports)).resolves.toEqual({
      kind: "unknown",
    });
  });

  it("refuses locally when the pane has no claim", async () => {
    const harness = harnessOf({ claim: null });

    await expect(runAgentCommand("agent list", "", BINDING, harness.ports)).resolves.toEqual({
      kind: "refused",
      reason: null,
    });
    expect(harness.requests).toEqual([]);
  });
});

describe("runAgentCommand: agent target verbs", () => {
  it("renames and sends the claim, target and trimmed name", async () => {
    const harness = harnessOf();

    await expect(
      runAgentCommand("agent rename", "  Ada Lovelace  ", BINDING, harness.ports),
    ).resolves.toEqual({ kind: "completed", output: null });
    expect(harness.requests).toEqual([
      { verb: "rename", claim: "claim-1", target: TARGET, name: "Ada Lovelace" },
    ]);
  });

  it("refuses a rename with no name before anything travels", async () => {
    const harness = harnessOf();

    await expect(runAgentCommand("agent rename", "   ", BINDING, harness.ports)).resolves.toEqual({
      kind: "refused",
      reason: null,
    });
    expect(harness.requests).toEqual([]);
  });

  it("describes the bound agent", async () => {
    const harness = harnessOf();

    await runAgentCommand("agent describe", "keeps the lights on", BINDING, harness.ports);

    expect(harness.requests).toEqual([
      { verb: "describe", claim: "claim-1", target: TARGET, description: "keeps the lights on" },
    ]);
  });

  it("pins without a label, and with one as the rename", async () => {
    const harness = harnessOf();

    await runAgentCommand("agent pin", "", BINDING, harness.ports);
    await runAgentCommand("agent pin", "  Favourite  ", BINDING, harness.ports);

    expect(harness.requests).toEqual([
      { verb: "pin", claim: "claim-1", target: TARGET, label: null },
      { verb: "pin", claim: "claim-1", target: TARGET, label: "Favourite" },
    ]);
  });

  it("unpins the bound agent", async () => {
    const harness = harnessOf();

    await runAgentCommand("agent unpin", "", BINDING, harness.ports);

    expect(harness.requests).toEqual([{ verb: "unpin", claim: "claim-1", target: TARGET }]);
  });

  it("refuses a target verb when the binding names no scope", async () => {
    const harness = harnessOf();

    await expect(
      runAgentCommand("agent rename", "Ada", { ...BINDING, generation: null }, harness.ports),
    ).resolves.toEqual({ kind: "refused", reason: null });
    expect(harness.requests).toEqual([]);
  });

  it("reports a write that lands after the window switched agents as unknown", async () => {
    const harness = harnessOf();
    let agent: string | null = BINDING.agentId;
    const ports = { ...harness.ports, currentAgentId: () => agent };

    const result = runAgentCommand("agent rename", "Ada", BINDING, ports);

    agent = "agent-bo";

    await expect(result).resolves.toEqual({ kind: "unknown" });
  });
});

describe("runAgentCommand: the engine's own refusal text", () => {
  /** @param extra the fields a wire refusal may carry @returns one refusal answer */
  function refusalWith(extra: Readonly<Record<string, unknown>>): unknown {
    return {
      ok: false,
      code: "REFUSED",
      detail: "the route refused the request",
      sent: false,
      ...extra,
    };
  }

  it("shows the engine's sentence instead of this side's detail", async () => {
    const harness = harnessOf();
    harness.answer(() => refusalWith({ engineText: "profile 'Work' names no agent of this home" }));

    await expect(runAgentCommand("agent list", "", BINDING, harness.ports)).resolves.toEqual({
      kind: "refused",
      reason: "profile 'Work' names no agent of this home",
    });
  });

  it("falls back to the detail when the engine gave no sentence", async () => {
    const harness = harnessOf();
    harness.answer(() => refusalWith({}));

    await expect(runAgentCommand("agent list", "", BINDING, harness.ports)).resolves.toEqual({
      kind: "refused",
      reason: "the route refused the request",
    });
  });

  it("falls back to the detail for a blank engine sentence", async () => {
    const harness = harnessOf();
    harness.answer(() => refusalWith({ engineText: "   " }));

    await expect(runAgentCommand("agent list", "", BINDING, harness.ports)).resolves.toEqual({
      kind: "refused",
      reason: "the route refused the request",
    });
  });

  it("keeps the refusal when the engine sentence is not a string", async () => {
    const harness = harnessOf();
    harness.answer(() => refusalWith({ engineText: { text: "no" } }));

    await expect(runAgentCommand("agent list", "", BINDING, harness.ports)).resolves.toEqual({
      kind: "refused",
      reason: "the route refused the request",
    });
  });

  it("carries the engine's sentence on a write refusal too", async () => {
    const harness = harnessOf();
    harness.answer(() => refusalWith({ engineText: "another agent already uses that name" }));

    await expect(runAgentCommand("agent rename", "Ada", BINDING, harness.ports)).resolves.toEqual({
      kind: "refused",
      reason: "another agent already uses that name",
    });
  });

  it("still treats a failure with no sentence as an answer nobody can read", async () => {
    const harness = harnessOf();
    harness.answer(() => ({ ok: false, code: "REFUSED" }));

    await expect(runAgentCommand("agent list", "", BINDING, harness.ports)).resolves.toEqual({
      kind: "unknown",
    });
  });
});

describe("runAgentCommand: saved profiles", () => {
  it("answers a bare profile command with its usage line", async () => {
    const harness = harnessOf();

    await expect(runAgentCommand("agent profile", "", BINDING, harness.ports)).resolves.toEqual({
      kind: "completed",
      output: "save <name> | load <name> | delete <name> | usage",
    });
    expect(harness.requests).toEqual([]);
  });

  it("confirms before saving a profile, naming the agent and the new name", async () => {
    const harness = harnessOf();

    await expect(
      runAgentCommand("agent profile", "save  Work Two  ", BINDING, harness.ports),
    ).resolves.toEqual({ kind: "completed", output: null });
    expect(harness.confirms).toEqual([
      { kind: "profile-save", agentId: "agent-ada", agentName: "Ada", name: "Work Two" },
    ]);
    expect(harness.events).toEqual(["confirm", "saveProfile"]);
    expect(harness.requests).toEqual([
      { verb: "saveProfile", claim: "claim-1", target: TARGET, name: "Work Two" },
    ]);
  });

  it("writes nothing when the reader cancels the save", async () => {
    const harness = harnessOf({ confirm: async () => false });

    await expect(
      runAgentCommand("agent profile", "save Work", BINDING, harness.ports),
    ).resolves.toEqual({ kind: "refused", reason: null });
    expect(harness.requests).toEqual([]);
  });

  it("refuses a save when the window has no confirmation surface", async () => {
    const harness = harnessOf();
    const ports: AgentCommandPorts = {
      invoke: harness.ports.invoke,
      claim: harness.ports.claim,
      currentAgentId: harness.ports.currentAgentId,
      ...(harness.ports.onDirectory === undefined
        ? {}
        : { onDirectory: harness.ports.onDirectory }),
    };

    await expect(runAgentCommand("agent profile", "save Work", BINDING, ports)).resolves.toEqual({
      kind: "refused",
      reason: null,
    });
    expect(harness.requests).toEqual([]);
  });

  it("loads a named profile and shows the located agent", async () => {
    const harness = harnessOf();

    await expect(
      runAgentCommand("agent profile", "load Work", BINDING, harness.ports),
    ).resolves.toEqual({ kind: "completed", output: "Ada" });
    expect(harness.requests).toEqual([{ verb: "loadProfile", claim: "claim-1", name: "Work" }]);
  });

  it("asks the reader to choose a profile when the line named none", async () => {
    const harness = harnessOf({ choose: async () => "work" });

    await expect(runAgentCommand("agent profile", "load", BINDING, harness.ports)).resolves.toEqual(
      { kind: "completed", output: "Ada" },
    );
    expect(harness.requests).toEqual([
      { verb: "pinned", claim: "claim-1" },
      { verb: "loadProfile", claim: "claim-1", name: "work" },
    ]);
  });

  it("carries the pinned rows to the picker", async () => {
    const harness = harnessOf();

    await runAgentCommand("agent profile", "delete", BINDING, harness.ports);

    expect(harness.choices).toEqual([{ kind: "profile", action: "delete", agents: [ADA] }]);
  });

  it("refuses a profile verb whose action is unknown", async () => {
    const harness = harnessOf();

    await expect(
      runAgentCommand("agent profile", "nuke Work", BINDING, harness.ports),
    ).resolves.toEqual({
      kind: "refused",
      reason: "save <name> | load <name> | delete <name> | usage",
    });
    expect(harness.requests).toEqual([]);
  });
});

describe("runAgentCommand: native extension controls", () => {
  /** @param outcome what the native control answers @returns its ports */
  function extensionsOf(
    outcome: AgentExtensionOutcome,
    seen: { personality?: [string, string]; system?: string; toolset?: string } = {},
  ): AgentExtensionPorts {
    return {
      applyPersonality: async (agentId, preset) => {
        seen.personality = [agentId, preset];
        return outcome;
      },
      editSystemPrompt: async (agentId) => {
        seen.system = agentId;
        return outcome;
      },
      editToolset: async (agentId) => {
        seen.toolset = agentId;
        return outcome;
      },
    };
  }

  it("asks for a preset, confirms it, then applies it through the native control", async () => {
    const seen: { personality?: [string, string] } = {};
    const harness = harnessOf({
      extensions: extensionsOf({ status: "applied" }, seen),
      choose: async () => "kawaii",
    });

    await expect(runAgentCommand("agent personality", "", BINDING, harness.ports)).resolves.toEqual(
      { kind: "completed", output: null },
    );
    expect(harness.choices).toEqual([
      { kind: "personality", presets: AGENT_COMMAND_PERSONALITIES },
    ]);
    expect(harness.confirms).toEqual([
      { kind: "personality", agentId: "agent-ada", preset: "kawaii" },
    ]);
    expect(seen.personality).toEqual(["agent-ada", "kawaii"]);
  });

  it("applies nothing when the reader cancels the personality switch", async () => {
    const seen: { personality?: [string, string] } = {};
    const harness = harnessOf({
      extensions: extensionsOf({ status: "applied" }, seen),
      choose: async () => "kawaii",
      confirm: async () => false,
    });

    await expect(runAgentCommand("agent personality", "", BINDING, harness.ports)).resolves.toEqual(
      { kind: "refused", reason: null },
    );
    expect(seen.personality).toBeUndefined();
  });

  it("refuses a preset outside the shared vocabulary", async () => {
    const seen: { personality?: [string, string] } = {};
    const harness = harnessOf({
      extensions: extensionsOf({ status: "applied" }, seen),
      choose: async () => "evil",
    });

    await expect(runAgentCommand("agent personality", "", BINDING, harness.ports)).resolves.toEqual(
      { kind: "refused", reason: null },
    );
    expect(seen.personality).toBeUndefined();
  });

  it("maps a native refusal to its own sentence", async () => {
    const harness = harnessOf({
      extensions: extensionsOf({ status: "refused", reason: "the agent is busy" }),
    });

    await expect(runAgentCommand("agent system", "", BINDING, harness.ports)).resolves.toEqual({
      kind: "refused",
      reason: "the agent is busy",
    });
    expect(harness.requests).toEqual([]);
  });

  it("delegates the system prompt and the toolset without naming a capability", async () => {
    const seen: { system?: string; toolset?: string } = {};
    const harness = harnessOf({ extensions: extensionsOf({ status: "applied" }, seen) });

    await runAgentCommand("agent system", "", BINDING, harness.ports);
    await runAgentCommand("agent toolset", "", BINDING, harness.ports);

    expect(seen).toEqual({ system: "agent-ada", toolset: "agent-ada" });
    expect(harness.requests).toEqual([]);
  });

  it("refuses an extension path when the native control is absent", async () => {
    const harness = harnessOf();

    await expect(runAgentCommand("agent system", "", BINDING, harness.ports)).resolves.toEqual({
      kind: "refused",
      reason: null,
    });
    expect(harness.requests).toEqual([]);
  });
});

describe("runAgentCommand: a loaded profile switches the window", () => {
  it("switches to the located agent and only then reports the load", async () => {
    const harness = harnessOf();
    const events: string[] = [];
    const ports: AgentCommandPorts = {
      ...harness.ports,
      activateAgent: async (agentId) => {
        events.push(`activate:${agentId}`);

        return true;
      },
    };

    await expect(runAgentCommand("agent profile", "load Work", BINDING, ports)).resolves.toEqual({
      kind: "completed",
      output: "Ada",
    });
    expect(events).toEqual(["activate:agent-ada"]);
    expect(harness.requests).toEqual([{ verb: "loadProfile", claim: "claim-1", name: "Work" }]);
  });

  it("switches to the profile the reader picked", async () => {
    const harness = harnessOf({ choose: async () => "work" });
    const activated: string[] = [];
    const ports: AgentCommandPorts = {
      ...harness.ports,
      activateAgent: async (agentId) => {
        activated.push(agentId);

        return true;
      },
    };

    await runAgentCommand("agent profile", "load", BINDING, ports);

    expect(activated).toEqual(["agent-ada"]);
  });

  it("does not report a load whose window switch did not land", async () => {
    const harness = harnessOf();
    const ports: AgentCommandPorts = { ...harness.ports, activateAgent: () => false };

    await expect(runAgentCommand("agent profile", "load Work", BINDING, ports)).resolves.toEqual({
      kind: "refused",
      reason: "the saved profile was located, but the window is still showing another agent.",
    });
  });

  it("treats a navigation that threw as an answer nobody has", async () => {
    const harness = harnessOf();
    const ports: AgentCommandPorts = {
      ...harness.ports,
      activateAgent: () => {
        throw new Error("the window is gone");
      },
    };

    await expect(runAgentCommand("agent profile", "load Work", BINDING, ports)).resolves.toEqual({
      kind: "unknown",
    });
  });

  it("does not switch a window that moved while the load travelled", async () => {
    const harness = harnessOf();
    let agent: string | null = BINDING.agentId;
    const activated: string[] = [];
    const ports: AgentCommandPorts = {
      ...harness.ports,
      currentAgentId: () => agent,
      activateAgent: async (agentId) => {
        activated.push(agentId);

        return true;
      },
    };
    harness.answer(() => {
      agent = "agent-bo";

      return { ok: true, value: { agent: ADA, pinnedIds: ["agent-ada"] }, directory: DIRECTORY };
    });

    await expect(runAgentCommand("agent profile", "load Work", BINDING, ports)).resolves.toEqual({
      kind: "unknown",
    });
    expect(activated).toEqual([]);
  });

  it("treats a located agent without an id as an answer nobody can use", async () => {
    const harness = harnessOf();
    harness.answer(() => ({
      ok: true,
      value: { agent: { name: "Ada", description: null }, pinnedIds: ["agent-ada"] },
      directory: DIRECTORY,
    }));

    await expect(
      runAgentCommand("agent profile", "load Work", BINDING, harness.ports),
    ).resolves.toEqual({ kind: "unknown" });
  });

  it("makes no switch claim when the window has no navigation", async () => {
    const harness = harnessOf();

    await expect(
      runAgentCommand("agent profile", "load Work", BINDING, harness.ports),
    ).resolves.toEqual({ kind: "completed", output: "Ada" });
  });
});

describe("buildAgentCommandTransport", () => {
  it("carries the host's binding key and advertises only runnable paths", () => {
    const harness = harnessOf();
    const transport = buildAgentCommandTransport({
      binding: BINDING,
      ports: harness.ports,
      scopeKey: "scope-1",
    });

    expect(transport.scopeKey).toBe("scope-1");
    expect(transport.supports("agent rename")).toBe(true);
    expect(transport.supports("agent personality")).toBe(false);
  });

  it("keeps the last directory a write answered with and tells the sink", async () => {
    const harness = harnessOf();
    const transport = buildAgentCommandTransport({
      binding: BINDING,
      ports: harness.ports,
      scopeKey: "scope-1",
    });

    await transport.run("agent rename", "Ada L");

    expect(harness.directories).toEqual([RENAMED]);
    expect(transport.directory()).toEqual(RENAMED);
  });

  it("runs a path through the shared three-arm result", async () => {
    const harness = harnessOf();
    const transport = buildAgentCommandTransport({
      binding: BINDING,
      ports: harness.ports,
      scopeKey: "scope-1",
    });

    await expect(transport.run("agent pinned", "")).resolves.toEqual({
      kind: "completed",
      output: "Ada",
    });
  });
});
