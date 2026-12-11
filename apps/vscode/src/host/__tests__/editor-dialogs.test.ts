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
  askHomeTakeover,
  confirmAgentCommand,
  confirmHomeTakeover,
  confirmMaintenanceRecompile,
  confirmMaintenanceStop,
  createCatalogueTakeoverTranslate,
  pickAgentPreset,
} = await import("../editor-dialogs.js");
const { maintenanceRecompileQuestion, maintenanceStopQuestion } =
  await import("../maintenance-command-wiring.js");
const { takeoverConfirmationOf, takeoverPromptOf } = await import("../takeover-home.js");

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

describe("the home-conflict question", () => {
  /** A holder claim with a child engine, the way the lock reports one. */
  const claimed = {
    pid: 1200,
    hostPid: 1200,
    enginePid: 4300,
    shell: "desktop" as const,
    startedAt: Date.UTC(2026, 0, 2),
    heartbeatAt: Date.UTC(2026, 0, 2) + 10,
    alive: false,
    stale: true,
    legacy: false,
  };

  it("maps the takeover answer, and asks with the facts and the impact", async () => {
    const prompt = takeoverPromptOf({
      home: "/engine/home",
      present: true,
      holder: claimed,
      stale: true,
    });

    expect(prompt).not.toBeNull();
    host.warning.mockResolvedValueOnce("Take over");

    await expect(askHomeTakeover(prompt!)).resolves.toBe("take-over");
    expect(host.warning).toHaveBeenCalledWith(
      "This engine directory is in use",
      { modal: true, detail: prompt!.detail },
      "Take over",
      "Choose another directory",
      "Cancel",
    );
    expect(prompt!.detail).toContain("Host process: 1200");
    expect(prompt!.detail).toContain("disconnects the other Haruyuki");
  });

  it("withholds the takeover answer when no engine may be stopped", async () => {
    // The engine pid is omitted rather than set to `undefined`: the claim's
    // shape forbids an explicit undefined, which is the same rule a reader of
    // the record follows.
    const prompt = takeoverPromptOf({
      home: "/engine/home",
      present: true,
      holder: {
        pid: claimed.pid,
        hostPid: claimed.hostPid,
        shell: claimed.shell,
        startedAt: claimed.startedAt,
        heartbeatAt: claimed.heartbeatAt,
        alive: claimed.alive,
        stale: claimed.stale,
        legacy: claimed.legacy,
      },
      stale: true,
    });

    expect(prompt?.takeOverEnabled).toBe(false);
    host.warning.mockResolvedValueOnce("Choose another directory");

    await expect(askHomeTakeover(prompt!)).resolves.toBe("choose-directory");
    expect(host.warning).toHaveBeenCalledWith(
      "This engine directory is in use",
      { modal: true, detail: prompt!.detail },
      "Choose another directory",
      "Cancel",
    );
  });

  it("treats a dismissal as a cancel", async () => {
    const prompt = takeoverPromptOf({
      home: "/engine/home",
      present: true,
      holder: claimed,
      stale: true,
    });

    host.warning.mockResolvedValueOnce(undefined);

    await expect(askHomeTakeover(prompt!)).resolves.toBe("cancel");
  });

  it("answers true only for the accept label of the second question", async () => {
    const confirmation = takeoverConfirmationOf(4300);

    host.warning.mockResolvedValueOnce("Stop the engine and take over");
    await expect(confirmHomeTakeover(confirmation)).resolves.toBe(true);
    expect(host.warning).toHaveBeenCalledWith(
      "Stop the other engine and take over?",
      { modal: true, detail: confirmation.detail },
      "Stop the engine and take over",
      "Cancel",
    );
    expect(confirmation.detail).toContain("4300");

    host.warning.mockResolvedValueOnce("Cancel");
    await expect(confirmHomeTakeover(confirmation)).resolves.toBe(false);

    host.warning.mockResolvedValueOnce(undefined);
    await expect(confirmHomeTakeover(confirmation)).resolves.toBe(false);
  });
});

describe("the takeover copy seam", () => {
  it("prefers the locale's sentence and falls back to English per key", () => {
    const translate = createCatalogueTakeoverTranslate({
      locale: { "host.takeover.title": "这个引擎目录正在被使用" },
      fallback: {
        "host.takeover.title": "This engine directory is in use",
        "error.runtimeHomeReconnect": "Reconnect",
      },
    });

    expect(translate("host.takeover.title")).toBe("这个引擎目录正在被使用");
    expect(translate("error.runtimeHomeReconnect")).toBe("Reconnect");
  });

  it("answers undefined for a key neither table carries, so the module default wins", () => {
    const translate = createCatalogueTakeoverTranslate({ locale: {}, fallback: {} });

    expect(translate("host.takeover.stale.detail")).toBeUndefined();
  });
});
