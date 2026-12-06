/**
 * The VS Code host's two memory-store words, over a fake connection.
 *
 * The cases pin what this dispatcher decides on its own:
 *
 * - the two paths it carries, and that no other path crosses it;
 * - the capability each word reaches, the agent the body names and the runtime
 *   pair the envelope carries;
 * - that the five changing verbs ask the page's own question first, and that a
 *   dismissed question sends nothing;
 * - that a reset reads its plan before the question and hands that same plan back;
 * - that a refusal keeps the reader's line and a lost answer is neither;
 * - that "off" is printed from the disable answer and no listing is read for it.
 *
 * The reset cases use a fake backup store, so the copy and read-back ordering they
 * pin does not depend on one machine's disk. The real store is the page link's
 * own case.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply, CommandRequest } from "@haruyuki/core";

import type { PanelCommandScope } from "../../shared/panel-command-messages.js";
import type { AgentCommandSource } from "../agent-command-owner.js";
import type { MemoryResetBackupHost } from "../memory-backup-store.js";
import {
  MEMORY_COMMAND_ACTION_PATHS,
  createMemoryCommandDispatch,
} from "../memory-command-store.js";

/** The connected engine these cases run against. */
const HOME = "dh-0123456789abcdef";
const GENERATION = 3;

/** The panel's confirmed pair. */
const SCOPE: PanelCommandScope = {
  agentId: "agent-a",
  conversationId: "conv-1",
  origin: { homeId: HOME, connectionGeneration: String(GENERATION) },
};

/** The receipt scope every word is filed under. */
const SCOPE_TEXT = `${SCOPE.agentId}/${SCOPE.conversationId}`;

/** The connected engine. */
const CONNECTED = { home: HOME, generation: GENERATION, phase: "connected" } as const;

/** One recorded call. */
interface Sent {
  readonly home: string;
  readonly call: CommandCall;
}

/** The plan fixture a reset confirmation carries. */
const PLAN = {
  agentId: SCOPE.agentId,
  repoPresent: true,
  files: 2,
  storeEnabled: true,
  backupRoot: "/storage/memory-backups",
};

/** The listing answer a plan read asks for. */
const LIST_ANSWER = {
  success: true,
  entries: [],
  done: true,
  total: 2,
  memfs_enabled: true,
  memfs_initialized: true,
};

/** The remote status answer a plan read asks for. */
const REMOTE_ANSWER = {
  success: true,
  configured: true,
  url: "https://example.com/m.git",
  push_log: "",
  repo_present: true,
};

/** One sync answer naming the tree a reset copies. */
const SYNC_ANSWER = {
  success: true,
  memory_directory: "/storage/memory",
  repo_present: true,
  initialized: false,
  head: "0123456",
  branch: "main",
  dirty_files: 0,
  commits: 1,
  problems: [],
};

/** The default answer per capability. */
const ANSWERS: Record<string, Record<string, unknown>> = {
  "memory.enable": { success: true, memory_directory: "/storage/memory" },
  "memory.disable": {
    success: true,
    memory_directory: "/storage/memory",
    files_kept: 3,
    git_history_kept: true,
    commits_kept: 7,
    unavailable: [{ feature: "reflection", reason: "the store is off" }],
  },
  "memory.sync": SYNC_ANSWER,
  "memory.remoteStatus": REMOTE_ANSWER,
  "memory.remoteSet": { success: true, url: "https://example.com/m.git" },
  "memory.remoteUnset": { success: true, cleared: true, previous_url: "https://example.com/m.git" },
  "memory.remotePush": {
    success: true,
    push: {
      ok: false,
      branch: "main",
      url: "https://example.com/m.git",
      output: " ! [rejected] main",
    },
  },
  "memory.list": LIST_ANSWER,
  "memory.reset": {
    success: true,
    memory_directory: null,
    backup_path: null,
    backed_up: true,
    files_removed: 2,
    initialized: true,
  },
};

/** A successful memory answer carrying an envelope. */
function envelope(record: Record<string, unknown>): CommandReply {
  return { ok: true, completion: "answered", data: record };
}

/** A fake backup store that copies and verifies. */
function backupOf(root: string): MemoryResetBackupHost {
  return {
    root,
    now: () => new Date("2026-12-05T21:44:56.123Z"),
    store: {
      copy: async () => ({ ok: true, value: { filesCopied: 2, gitCopied: true } }),
      verify: async () => ({ ok: true, value: { readable: true, filesRead: 2, problem: null } }),
    } as MemoryResetBackupHost["store"],
  };
}

/** One harness: the dispatcher, its recorded calls and the questions it asked. */
function harness(options: {
  readonly answered?: boolean;
  readonly connection?: typeof CONNECTED | { home: string; generation: number; phase: string };
  readonly answers?: Record<string, CommandReply | undefined>;
  readonly confirm?: (question: string) => Promise<boolean>;
  readonly backup?: MemoryResetBackupHost | null;
}) {
  const sent: Sent[] = [];
  const questions: string[] = [];

  const source: AgentCommandSource = {
    connection: () => options.connection ?? CONNECTED,
    invoke: (home, call) => {
      sent.push({ home, call });

      const answer = options.answers?.[call.capability];

      if (answer !== undefined) return Promise.resolve(answer);

      const payload = ANSWERS[call.capability];

      return Promise.resolve(
        payload === undefined
          ? { ok: false, code: "REJECTED", detail: "unexpected" }
          : envelope(payload),
      );
    },
  };

  const dispatcher = createMemoryCommandDispatch({
    source,
    confirm: (question) => {
      questions.push(question);

      return options.confirm === undefined ? Promise.resolve(true) : options.confirm(question);
    },
    ...(options.backup === null
      ? {}
      : { backup: options.backup ?? backupOf("/storage/memory-backups") }),
    log: vi.fn(),
  });

  return { dispatcher, sent, questions };
}

/** @param reply the dispatcher's answer @returns its receipt text */
function outputOf(reply: CommandReply): string {
  if (!reply.ok || reply.completion !== "answered") throw new Error("expected an answered reply");

  const data = reply.data as { readonly output?: unknown };

  if (typeof data.output !== "string") throw new Error("the reply carried no output");

  return data.output;
}

/** @param sent the recorded calls @returns their capability names, in order */
function capabilitiesOf(sent: readonly Sent[]): readonly unknown[] {
  return sent.map((entry) => entry.call.capability);
}

describe("the paths this dispatcher carries", () => {
  it("carries the two store paths and nothing else", () => {
    const { dispatcher } = harness({});

    for (const path of MEMORY_COMMAND_ACTION_PATHS) {
      expect(dispatcher.handles(path), path).toBe(true);
    }

    for (const path of ["memory", "memory init", "memory recall", "recall status"]) {
      expect(dispatcher.handles(path), path).toBe(false);
    }
  });

  it("is not asked for a path it does not carry", async () => {
    const { dispatcher, sent } = harness({});

    const reply = await dispatcher.run(SCOPE, MEMORY_COMMAND_ACTION_PATHS[0] ?? "", "");

    expect(reply).toEqual({
      ok: false,
      code: "REJECTED",
      detail: expect.stringContaining("usage"),
    });
    expect(sent).toEqual([]);
  });
});

describe("each word reaches its own capability", () => {
  it("enable and sync send one command with the agent and the runtime pair", async () => {
    for (const [args, capability] of [
      ["enable", "memory.enable"],
      ["sync", "memory.sync"],
    ] as const) {
      const { dispatcher, sent } = harness({});

      const reply = await dispatcher.run(SCOPE, "memory memfs", args);

      expect(capabilitiesOf(sent)).toEqual([capability]);
      expect(sent[0]?.home).toBe(HOME);
      expect(sent[0]?.call.body).toEqual({ agent_id: SCOPE.agentId });
      expect(sent[0]?.call.runtime).toEqual({
        agent_id: SCOPE.agentId,
        conversation_id: SCOPE.conversationId,
      });
      expect(outputOf(reply)).toContain(`${args} for ${SCOPE_TEXT}`);
    }
  });

  it("remote status sends the one read", async () => {
    const { dispatcher, sent } = harness({});

    const reply = await dispatcher.run(SCOPE, "memory remote", "status");

    expect(capabilitiesOf(sent)).toEqual(["memory.remoteStatus"]);
    expect(outputOf(reply)).toContain("remote: https://example.com/m.git");
  });

  it("disable asks the page's question, then sends the write", async () => {
    const { dispatcher, sent, questions } = harness({});

    const reply = await dispatcher.run(SCOPE, "memory memfs", "disable");

    expect(questions).toHaveLength(1);
    expect(questions[0]).toContain("Disable the memory store for this agent?");
    expect(capabilitiesOf(sent)).toEqual(["memory.disable"]);
    expect(outputOf(reply)).toContain("the memory store is off");
  });

  it("remote set asks with the URL and sends it", async () => {
    const { dispatcher, sent, questions } = harness({});

    await dispatcher.run(SCOPE, "memory remote", "set https://example.com/m.git");

    expect(questions[0]).toContain("Target: https://example.com/m.git");
    expect(capabilitiesOf(sent)).toEqual(["memory.remoteSet"]);
    expect(sent[0]?.call.body).toEqual({
      agent_id: SCOPE.agentId,
      url: "https://example.com/m.git",
    });
  });

  it("remote unset and push read the stored target, ask with it, then write", async () => {
    for (const [args, capability] of [
      ["unset", "memory.remoteUnset"],
      ["push", "memory.remotePush"],
    ] as const) {
      const { dispatcher, sent, questions } = harness({});

      const reply = await dispatcher.run(SCOPE, "memory remote", args);

      expect(capabilitiesOf(sent), args).toEqual(["memory.remoteStatus", capability]);
      expect(questions[0], args).toContain("Target: https://example.com/m.git");
      expect(reply.ok, args).toBe(true);
    }

    const push = harness({});

    expect(outputOf(await push.dispatcher.run(SCOPE, "memory remote", "push"))).toContain(
      " ! [rejected] main",
    );
  });
});

describe("a write asks before it sends", () => {
  it("sends nothing when the question is dismissed", async () => {
    for (const word of ["disable", "set https://example.com/m.git", "unset", "push"] as const) {
      const { dispatcher, sent, questions } = harness({
        confirm: () => Promise.resolve(false),
      });

      const path = word === "disable" ? "memory memfs" : "memory remote";
      const reply = await dispatcher.run(SCOPE, path, word);

      expect(questions, word).toHaveLength(1);
      // The target read a remote word makes is a read; no write follows a no.
      expect(
        capabilitiesOf(sent).filter((capability) => !String(capability).endsWith("remoteStatus")),
        word,
      ).toEqual([]);
      expect(outputOf(reply)).toContain("nothing was sent");
    }
  });

  it("treats a modal that could not be shown as no answer, not as a yes", async () => {
    const { dispatcher, sent } = harness({ confirm: () => Promise.reject(new Error("no window")) });

    const reply = await dispatcher.run(SCOPE, "memory memfs", "disable");

    expect(sent).toEqual([]);
    expect(outputOf(reply)).toContain("nothing was sent");
  });
});

describe("a reset", () => {
  it("reads its plan, asks with it, and hands that plan back", async () => {
    const { dispatcher, sent, questions } = harness({});

    const reply = await dispatcher.run(SCOPE, "memory memfs", "reset");

    // Reads first (no write), then the reset after the copy and read-back.
    expect(capabilitiesOf(sent)).toEqual([
      "memory.list",
      "memory.remoteStatus",
      "memory.remoteStatus",
      "memory.sync",
      "memory.reset",
    ]);
    expect(questions[0]).toContain("/storage/memory-backups");
    // The receipt names the host's verified copy, not a guess.
    expect(outputOf(reply)).toContain("backup: /storage/memory-backups/agent-a/");
  });

  it("sends no reset when the question is dismissed", async () => {
    const { dispatcher, sent } = harness({ confirm: () => Promise.resolve(false) });

    const reply = await dispatcher.run(SCOPE, "memory memfs", "reset");

    expect(capabilitiesOf(sent)).toEqual(["memory.list", "memory.remoteStatus"]);
    expect(outputOf(reply)).toContain("nothing was sent");
  });

  it("refuses a reset this build mounts no backup location for", async () => {
    const { dispatcher, sent } = harness({ backup: null, confirm: () => Promise.resolve(true) });

    const reply = await dispatcher.run(SCOPE, "memory memfs", "reset");

    expect(sent).toEqual([]);
    expect(reply).toEqual({
      ok: false,
      code: "REJECTED",
      detail: expect.stringContaining("backup location"),
    });
  });
});

describe("refusals and lost answers", () => {
  it("prints the engine's own sentence and keeps the line", async () => {
    const { dispatcher } = harness({
      answers: {
        "memory.enable": envelope({ success: false, error: "engine: policy refuses the store" }),
      },
    });

    expect(await dispatcher.run(SCOPE, "memory memfs", "enable")).toEqual({
      ok: false,
      code: "REJECTED",
      detail: "engine: policy refuses the store",
    });
  });

  it("answers a lost request as unknown, never as nothing happened", async () => {
    const { dispatcher } = harness({
      answers: { "memory.enable": { ok: false, code: "TIMEOUT", detail: "no answer" } },
    });

    expect(await dispatcher.run(SCOPE, "memory memfs", "enable")).toEqual({
      ok: false,
      code: "TIMEOUT",
      detail: expect.stringContaining("no answer"),
    });
  });

  it("refuses to send while the engine is not connected", async () => {
    const { dispatcher, sent } = harness({
      connection: { home: "", generation: 0, phase: "disconnected" },
    });

    expect(await dispatcher.run(SCOPE, "memory memfs", "enable")).toEqual({
      ok: false,
      code: "REJECTED",
      detail: expect.stringContaining("not connected"),
    });
    expect(sent).toEqual([]);
  });

  it("refuses a remote write when nothing is stored", async () => {
    const { dispatcher, sent, questions } = harness({
      answers: {
        "memory.remoteStatus": envelope({
          success: true,
          configured: false,
          url: null,
          push_log: "",
          repo_present: true,
        }),
      },
    });

    const reply = await dispatcher.run(SCOPE, "memory remote", "push");

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
    expect(capabilitiesOf(sent)).toEqual(["memory.remoteStatus"]);
    expect(questions).toEqual([]);
  });
});

describe("the honest off state", () => {
  it("reads no listing for a disable, and prints off from the answer", async () => {
    const { dispatcher, sent } = harness({});

    const receipt = outputOf(await dispatcher.run(SCOPE, "memory memfs", "disable"));

    // A listing still reports the kept `.git` as initialized after a disable, so
    // the state may not come from one; the wire below never asks for it.
    expect(capabilitiesOf(sent)).toEqual(["memory.disable"]);
    expect(receipt).toContain("the memory store is off, as this disable answer reported.");
    expect(receipt).toContain("files kept: 3");
  });
});
