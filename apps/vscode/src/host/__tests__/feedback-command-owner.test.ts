/**
 * The feedback owner the activation registers: its editor binding and nothing else.
 *
 * Two facts belong to this module rather than the dispatcher: which editor command
 * shows a folder, and which versions the report states. Both are editor values, so
 * the editor is mocked here and the report's own decisions are pinned beside it in
 * `feedback-command-dispatch.test.ts`.
 */

import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CommandReply } from "@haruyuki/core";

const executeCommand = vi.fn<(command: string, target: unknown) => Promise<unknown>>(() =>
  Promise.resolve(undefined),
);

vi.mock("vscode", () => ({
  version: "1.144.0",
  env: { language: "zh-cn" },
  Uri: {
    file: (absolutePath: string) => ({ fsPath: absolutePath }),
  },
  commands: {
    executeCommand: (command: string, target: unknown) => executeCommand(command, target),
  },
}));

const { FEEDBACK_COMMAND_PATH } = await import("../feedback-command-dispatch.js");
const { createFeedbackCommandOwner } = await import("../feedback-command-owner.js");

const HOME = "dh-0123456789abcdef";
const GENERATION = 4;

const SCOPE = {
  agentId: "agent-ada",
  conversationId: "conv-1",
  origin: { homeId: HOME, connectionGeneration: String(GENERATION) },
};

/** A source that answers the live connection and no engine command. */
const SOURCE = {
  connection: () => ({ home: HOME, generation: GENERATION, phase: "connected" }),
  invoke: async (): Promise<CommandReply> => ({
    ok: false,
    code: "REJECTED",
    detail: "this fake answers no engine command",
  }),
};

let root = "";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "haruyuki-feedback-owner-"));
  executeCommand.mockClear();
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** The owner over one temporary storage root. */
function ownerOf(): ReturnType<typeof createFeedbackCommandOwner> {
  return createFeedbackCommandOwner({
    source: SOURCE,
    context: {
      globalStorageUri: { fsPath: root },
    } as unknown as Parameters<typeof createFeedbackCommandOwner>[0]["context"],
  });
}

describe("the feedback owner", () => {
  it("names the owner id the action table's row declares", () => {
    expect(ownerOf().owner).toBe("feedback");
  });

  it("hands the dispatcher the editor's versions and language", async () => {
    const reply = await ownerOf().current().run(SCOPE, FEEDBACK_COMMAND_PATH, "");

    expect(reply.ok).toBe(true);

    const entries = await readdir(join(root, "feedback"));

    expect(entries).toHaveLength(1);

    const text = await readFile(join(root, "feedback", entries[0] ?? ""), "utf8");

    expect(text).toContain("app: 1.0.1-preview (VS Code 1.144.0)");
    expect(text).toContain("locale zh-cn");
  });

  it("reveals the host's folder through the editor's own command", async () => {
    const reply = await ownerOf().current().run(SCOPE, FEEDBACK_COMMAND_PATH, "open");

    expect(reply.ok).toBe(true);
    expect(executeCommand).toHaveBeenCalledTimes(1);

    const [command, target] = executeCommand.mock.calls[0] ?? [];

    expect(command).toBe("revealFileInOS");
    expect((target as { fsPath?: unknown }).fsPath).toBe(join(root, "feedback"));
  });
});
