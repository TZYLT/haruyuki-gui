/**
 * The conflict command: what a confirmed takeover and each refusal do.
 *
 * The cursor and the flow are recording ports here, so each case asserts the
 * command's whole effect: which home it asked about, whether the panel was
 * opened, and which refusal reaches the reader and which stays silent.
 */

import { describe, expect, it } from "vitest";

import type { HomeTakeoverResult } from "../controller-contract.js";
import type { ShellLog } from "../log.js";
import type { HomeTakeoverTranslate, HomeTakeoverKey } from "../takeover-home.js";
import {
  createTakeOverHomeCommand,
  type HomeTakeoverCommandDeps,
} from "../home-takeover-command.js";

/** What one run recorded. */
interface Harness {
  readonly run: () => Promise<void>;
  readonly asked: string[];
  readonly notified: string[];
  readonly opened: string[];
  readonly events: { readonly code: string; readonly fields?: Record<string, unknown> }[];
}

/**
 * Build the command over a queued cursor answer.
 *
 * @param outcome what the cursor answers
 * @param overrides replace any other port
 * @returns the handler and everything it recorded
 */
function harness(
  outcome: HomeTakeoverResult | Error,
  overrides: Partial<HomeTakeoverCommandDeps> = {},
): Harness {
  const asked: string[] = [];
  const notified: string[] = [];
  const opened: string[] = [];
  const events: { code: string; fields?: Record<string, unknown> }[] = [];

  const log: ShellLog = {
    write: () => undefined,
    event: (code, fields) => {
      events.push(fields === undefined ? { code } : { code, fields });
    },
    failure: (code) => {
      // The error itself is the diagnostic sink's business; a case reads the code.
      events.push({ code });
    },
    show: () => undefined,
    droppedLines: 0,
  };

  const run = createTakeOverHomeCommand({
    loadedHome: async () => "/engine/home",
    takeOver: async (home) => {
      asked.push(home);

      if (outcome instanceof Error) throw outcome;

      return outcome;
    },
    openPanel: () => opened.push("panel"),
    openSettingsPage: () => opened.push("settings"),
    notify: (message) => notified.push(message),
    log,
    ...overrides,
  });

  return { run, asked, notified, opened, events };
}

describe("the conflict command", () => {
  it("asks about the home the next start would read and opens the panel it connected", async () => {
    const test = harness({
      kind: "started",
      home: "/engine/home",
      enginePid: 4300,
      staleRecovery: false,
    });

    await test.run();

    expect(test.asked).toEqual(["/engine/home"]);
    expect(test.opened).toEqual(["panel"]);
    expect(test.notified).toEqual([]);
    expect(test.events).toEqual([
      {
        code: "HOST_HOME_TAKEOVER_STARTED",
        fields: { enginePid: 4300, staleRecovery: false },
      },
    ]);
  });

  it("opens the settings page when the reader asked for another directory", async () => {
    const test = harness({ kind: "kept", reason: "choose-directory", home: "/engine/home" });

    await test.run();

    expect(test.opened).toEqual(["settings"]);
    expect(test.notified).toEqual([]);
  });

  it("says nothing when the question was cancelled or the shell is closing", async () => {
    for (const reason of ["cancelled", "closed"] as const) {
      const test = harness({ kind: "kept", reason, home: "/engine/home" });

      await test.run();

      expect(test.notified).toEqual([]);
      expect(test.opened).toEqual([]);
      expect(test.events).toEqual([{ code: "HOST_HOME_TAKEOVER_KEPT", fields: { reason } }]);
    }
  });

  it("tells the reader the directory was already free", async () => {
    const test = harness({ kind: "kept", reason: "no-holder", home: "/engine/home" });

    await test.run();

    expect(test.notified).toEqual(["No other Haruyuki is using this engine directory."]);
    expect(test.opened).toEqual([]);
  });

  it("names each refusal the reader can act on", async () => {
    const cases: readonly { readonly result: HomeTakeoverResult; readonly sentence: string }[] = [
      {
        result: { kind: "kept", reason: "not-configured", home: "/engine/home" },
        sentence: "This build cannot take over another window's engine directory.",
      },
      {
        result: { kind: "kept", reason: "not-current", home: "/engine/home" },
        sentence:
          "That directory is not the home this window would use. Choose it as the home first.",
      },
      {
        result: { kind: "kept", reason: "busy", home: "/engine/home" },
        sentence: "Another home change is still running. Try again when it finishes.",
      },
      {
        result: {
          kind: "kept",
          reason: "refused",
          home: "/engine/home",
          detail: "the evidence does not prove that process is the engine",
        },
        sentence: "the evidence does not prove that process is the engine",
      },
      {
        result: { kind: "kept", reason: "kill-failed", home: "/engine/home" },
        sentence: "The engine process could not be stopped.",
      },
    ];

    for (const { result, sentence } of cases) {
      const test = harness(result);

      await test.run();

      expect(test.notified).toEqual([sentence]);
    }
  });

  it("reports a cursor that threw instead of leaving a command with no answer", async () => {
    const test = harness(new Error("the home cursor is closed"));

    await test.run();

    expect(test.notified).toEqual(["The engine directory could not be taken over."]);
    expect(test.events.map((event) => event.code)).toContain("HOST_HOME_TAKEOVER_COMMAND_FAILED");
  });

  it("shows the flow's resolved sentence for a refusal that carries one", async () => {
    const test = harness({
      kind: "kept",
      reason: "refused",
      home: "/engine/home",
      detail: "现有证据无法确认那个进程的身份，因此没有停止它的引擎。",
      code: "identity-not-proven",
    });

    await test.run();

    expect(test.notified).toEqual(["现有证据无法确认那个进程的身份，因此没有停止它的引擎。"]);
  });

  it("names a failed stop with the catalogue's sentence and keeps the child's reason in the log", async () => {
    const test = harness({
      kind: "kept",
      reason: "start-failed",
      home: "/engine/home",
      detail: "the child exited before it reported ready",
    });

    await test.run();

    expect(test.notified).toEqual([
      "The directory was taken over, but the engine did not start again.",
    ]);
    expect(test.events).toEqual([
      {
        code: "HOST_HOME_TAKEOVER_KEPT",
        fields: { reason: "start-failed", detail: "the child exited before it reported ready" },
      },
    ]);
  });

  it("resolves its own refusal sentences through the injected translator", async () => {
    const overrides: Partial<Record<HomeTakeoverKey, string>> = {
      "error.runtimeHomeTakeOverRefused": "无法接管这个引擎目录。",
      "error.runtimeHomeTakeOverKillFailed": "无法停止该引擎进程。",
      "error.runtimeHomeTakeOverStartFailed": "目录已接管，但引擎未能重新启动。",
    };
    const translate: HomeTakeoverTranslate = (key) => overrides[key];

    const threw = harness(new Error("the home cursor is closed"), { translate });
    const killed = harness(
      { kind: "kept", reason: "kill-failed", home: "/engine/home" },
      { translate },
    );
    const notStarted = harness(
      { kind: "kept", reason: "start-failed", home: "/engine/home" },
      { translate },
    );

    await threw.run();
    await killed.run();
    await notStarted.run();

    expect(threw.notified).toEqual(["无法接管这个引擎目录。"]);
    expect(killed.notified).toEqual(["无法停止该引擎进程。"]);
    expect(notStarted.notified).toEqual(["目录已接管，但引擎未能重新启动。"]);
    // The command's own answers have no catalogue key, so they stay English.
    const free = harness(
      { kind: "kept", reason: "no-holder", home: "/engine/home" },
      { translate },
    );

    await free.run();

    expect(free.notified).toEqual(["No other Haruyuki is using this engine directory."]);
  });
});
