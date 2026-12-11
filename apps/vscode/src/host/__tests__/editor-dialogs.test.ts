/**
 * The modal questions this shell owns.
 *
 * The editor API is mocked because each function under test is exactly the
 * adapter that calls it. The cases pin the contract the dispatchers rely on:
 * only the affirmative button answers `true`, a dismissal is a cancel, and the
 * sentence and labels come from the module that owns them so the button and the
 * question cannot drift apart.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({ warning: vi.fn(), pick: vi.fn() }));

vi.mock("vscode", () => ({
  window: {
    showWarningMessage: host.warning,
    showQuickPick: host.pick,
  },
}));

const {
  confirmAgentCommand,
  confirmMaintenanceRecompile,
  confirmMaintenanceStop,
  pickAgentPreset,
} = await import("../editor-dialogs.js");
const { maintenanceRecompileQuestion, maintenanceStopQuestion } =
  await import("../maintenance-command-wiring.js");

beforeEach(() => {
  host.warning.mockReset();
  host.pick.mockReset();
});

describe("confirming an agent write", () => {
  it("answers true only for the Apply label on a profile save", async () => {
    host.warning.mockResolvedValueOnce("Apply");

    await expect(
      confirmAgentCommand({ kind: "profile-save", agentId: "agent-a", name: "Reviewer" }),
    ).resolves.toBe(true);
    expect(host.warning).toHaveBeenCalledWith(
      "Save this agent as a profile?",
      { modal: true, detail: 'The agent will be renamed to "Reviewer" and pinned.' },
      "Apply",
    );
  });

  it("treats a dismissal and any other label as a refusal", async () => {
    host.warning.mockResolvedValueOnce(undefined);
    host.warning.mockResolvedValueOnce("Discard");

    await expect(
      confirmAgentCommand({ kind: "personality", agentId: "agent-a", preset: "memo" }),
    ).resolves.toBe(false);
    await expect(
      confirmAgentCommand({ kind: "personality", agentId: "agent-a", preset: "memo" }),
    ).resolves.toBe(false);
  });

  it("names the preset a personality rewrite would apply", async () => {
    host.warning.mockResolvedValueOnce("Apply");

    await confirmAgentCommand({ kind: "personality", agentId: "agent-a", preset: "linus" });

    expect(host.warning).toHaveBeenCalledWith(
      "Rewrite this agent's personality?",
      {
        modal: true,
        detail: 'The agent\'s memory repository will be rewritten with the "linus" preset.',
      },
      "Apply",
    );
  });
});

describe("confirming a maintenance run", () => {
  it("uses the recompile module's own sentence and label", async () => {
    const request = {
      kind: "recompile" as const,
      agentId: "agent-a",
      conversationId: "conversation-a",
      home: "home-a",
      generation: 3,
    };
    const question = maintenanceRecompileQuestion(request);

    host.warning.mockResolvedValueOnce(question.accept);

    await expect(confirmMaintenanceRecompile(request)).resolves.toBe(true);
    expect(host.warning).toHaveBeenCalledWith(
      question.message,
      { modal: true, detail: question.detail },
      question.accept,
    );
  });

  it("treats a dismissed recompile as a cancel", async () => {
    host.warning.mockResolvedValueOnce(undefined);

    await expect(
      confirmMaintenanceRecompile({
        kind: "recompile",
        agentId: "agent-a",
        conversationId: "conversation-a",
        home: "home-a",
        generation: 3,
      }),
    ).resolves.toBe(false);
  });

  it("uses the stop module's own sentence and label", async () => {
    const request = {
      agentId: "agent-a",
      conversationId: "conversation-a",
      processId: "process-7",
      ending: { kind: "shell-command" as const, command: "pnpm dev", exitCode: null },
    };
    const question = maintenanceStopQuestion(request);

    host.warning.mockResolvedValueOnce(question.accept);

    await expect(confirmMaintenanceStop(request)).resolves.toBe(true);
    expect(host.warning).toHaveBeenCalledWith(
      question.message,
      { modal: true, detail: question.detail },
      question.accept,
    );
  });

  it("treats a dismissed stop as a cancel", async () => {
    host.warning.mockResolvedValueOnce(undefined);

    await expect(
      confirmMaintenanceStop({
        agentId: "agent-a",
        conversationId: "conversation-a",
        processId: "process-7",
        ending: {
          kind: "monitor",
          description: "the dev server",
          source: "command",
          persistent: true,
        },
      }),
    ).resolves.toBe(false);
  });
});

describe("picking an agent preset", () => {
  it("sends back the preset the engine names, not its label", async () => {
    host.pick.mockResolvedValueOnce({ label: "memo", preset: "memo" });

    await expect(pickAgentPreset(["blank", "memo"])).resolves.toBe("memo");
    expect(host.pick).toHaveBeenCalledWith(
      [
        { label: "blank", preset: "blank" },
        { label: "memo", preset: "memo" },
      ],
      { placeHolder: "Choose an agent personality preset" },
    );
  });

  it("answers nothing when the picker is dismissed", async () => {
    host.pick.mockResolvedValueOnce(undefined);

    await expect(pickAgentPreset(["blank", "memo"])).resolves.toBeUndefined();
  });
});
