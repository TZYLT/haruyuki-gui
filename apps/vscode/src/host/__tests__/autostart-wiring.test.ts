/**
 * The autostart wiring's composition, over a fake editor and a fake context.
 *
 * The machine boundary is the shell's real one, so these cases stay on the path
 * that answers before any `schtasks` call exists: an unsupported platform is
 * decided from the injected platform alone. What they pin is that the editor
 * namespace is narrowed correctly, that the installed seam is the port the link
 * reads, and that a confirmation is not asked for an answer that needs no write.
 */

import { afterEach, describe, expect, it } from "vitest";

import { autostartActions, setAutostartActions } from "../autostart-actions.js";
import { installVSCodeAutostart, type VSCodeAutostartHost } from "../autostart-wiring.js";

/** The host record every case starts from, with the editor falsified. */
function hostOf(overrides: Partial<VSCodeAutostartHost> = {}): VSCodeAutostartHost & {
  readonly asked: unknown[];
} {
  const asked: unknown[] = [];

  return {
    context: {
      globalStorageUri: { fsPath: "C:\\Users\\ada\\AppData\\Roaming\\Code\\globalStorage" },
    },
    controller: { loadedHomePath: async () => "C:\\engine\\home" },
    editor: {
      window: {
        showWarningMessage: async (message: string) => {
          asked.push(message);

          return "Continue";
        },
      },
      workspace: {
        getConfiguration: () => ({
          get: <T>(_section: string, defaultValue: T): T => defaultValue,
          update: async () => undefined,
        }),
      },
    },
    asked,
    ...overrides,
  };
}

afterEach(() => {
  setAutostartActions(null);
});

describe("the VS Code autostart wiring", () => {
  it("installs the port the settings link reads", async () => {
    const host = hostOf({ platform: "linux" });

    const installed = installVSCodeAutostart(host);

    expect(autostartActions()).toBe(installed);

    const reading = await installed.readAutostartState();

    expect(reading.supported).toBe(false);
    expect(reading.reason).toContain("only implemented on Windows");
    // The unsupported answer is decided before any machine call, so no
    // confirmation was asked for and no command was run.
    expect(host.asked).toHaveLength(0);
  });

  it("replaces the previously installed port rather than serving two", async () => {
    const first = installVSCodeAutostart(hostOf({ platform: "linux" }));
    const second = installVSCodeAutostart(hostOf({ platform: "linux" }));

    expect(second).not.toBe(first);
    expect(autostartActions()).toBe(second);
  });
});
