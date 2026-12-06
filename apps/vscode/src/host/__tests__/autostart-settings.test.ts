/**
 * The autostart switch's wire and the settings link's dispatch.
 *
 * Three things this file pins, all without a Task Scheduler:
 *
 * - the two action names are part of the settings family, so a page can reach
 *   them and the host's closed list accepts them;
 * - the parameters and the answer are shape-checked on both sides, so a
 *   malformed payload or a malformed reading becomes a refusal rather than a
 *   switch drawn from `undefined`;
 * - the link answers the verbs from the installed port, including before a child
 *   exists, and says "not available" when this build has no port.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import type { HomeDiscovery } from "@haruyuki/core/engine";
import type { AutostartActions } from "@haruyuki/ui";

import {
  AUTOSTART_UNAVAILABLE_SENTENCE,
  autostartActions,
  isAutostartSettingsAction,
  runAutostartSettingsAction,
  setAutostartActions,
} from "../autostart-actions.js";
import type { PanelLink } from "../panel.js";
import type { ShellLog } from "../log.js";
import { createSettingsLink, type SettingsPanelDeps } from "../settings-panel.js";
import {
  AUTOSTART_SETTINGS_ACTION_NAMES,
  readAutostartReading,
  readAutostartSetParams,
} from "../../shared/autostart.js";
import { SETTINGS_ACTION_NAMES } from "../../shared/settings-panel.js";

const logLines: string[] = [];

const log: ShellLog = {
  write: (line: string) => logLines.push(line),
  event: (code: string) => logLines.push(code),
  failure: (code: string) => logLines.push(code),
  show: () => undefined,
  droppedLines: 0,
};

/** One reading the page would draw. */
const READING = { enabled: true, home: "C:\\engine\\home", supported: true } as const;

/** A webview double that records every answer the link posts. */
function panelDouble(): {
  readonly posted: unknown[];
  readonly concrete: Parameters<PanelLink["receive"]>[0] & {
    readonly webview: { postMessage(message: unknown): void };
  };
} {
  const posted: unknown[] = [];

  return {
    posted,
    concrete: {
      webview: {
        postMessage(message: unknown): void {
          posted.push(message);
        },
      },
    } as never,
  };
}

/** A settings panel's dependency record over one autostart port. */
function depsWith(autostart?: AutostartActions): SettingsPanelDeps {
  const discovery: HomeDiscovery = {
    current: { path: "C:\\engine\\home", status: "ready" },
    standard: null,
    picked: null,
  };

  return {
    actions: {
      inspectHomes: async () => discovery,
      selectHome: async () => ({ kind: "adopted", home: discovery.current.path }),
    },
    ...(autostart === undefined ? {} : { autostart }),
    log,
  };
}

/** One autostart port whose calls the test can inspect. */
function portOf(reading = READING): {
  readonly actions: AutostartActions;
  readonly read: ReturnType<typeof vi.fn>;
  readonly set: ReturnType<typeof vi.fn>;
} {
  const read = vi.fn(async () => reading);
  const set = vi.fn(async (enabled: boolean) => ({ ...reading, enabled }));

  return {
    actions: { readAutostartState: read, setAutostart: set } as AutostartActions,
    read,
    set,
  };
}

/** Wait for the link's promise chain to settle one answer. */
async function until(done: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (done()) return;

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 1);
    });
  }
}

afterEach(() => {
  setAutostartActions(null);
});

describe("the autostart wire", () => {
  it("names two actions inside the settings family", () => {
    expect([...AUTOSTART_SETTINGS_ACTION_NAMES]).toEqual(["readAutostartState", "setAutostart"]);

    for (const name of AUTOSTART_SETTINGS_ACTION_NAMES) {
      expect(SETTINGS_ACTION_NAMES).toContain(name);
    }
  });

  it("reads the write parameters only as a boolean", () => {
    expect(readAutostartSetParams({ enabled: true })).toEqual({ enabled: true });
    expect(readAutostartSetParams({ enabled: false })).toEqual({ enabled: false });
    expect(readAutostartSetParams({})).toBeNull();
    expect(readAutostartSetParams({ enabled: "yes" })).toBeNull();
    expect(readAutostartSetParams(null)).toBeNull();
    expect(readAutostartSetParams([])).toBeNull();
  });

  it("reads an answer only in the shape the shared section draws", () => {
    expect(readAutostartReading(READING)).toEqual(READING);
    expect(readAutostartReading({ enabled: false, home: "", supported: false })).toEqual({
      enabled: false,
      home: "",
      supported: false,
    });
    expect(
      readAutostartReading({ enabled: false, home: "", supported: true, reason: "why" }),
    ).toEqual({ enabled: false, home: "", supported: true, reason: "why" });
    expect(readAutostartReading({ enabled: "on", home: "", supported: true })).toBeNull();
    expect(readAutostartReading({ enabled: false, home: 3, supported: true })).toBeNull();
    expect(readAutostartReading({ enabled: false, home: "", supported: "yes" })).toBeNull();
    expect(readAutostartReading(null)).toBeNull();
  });

  it("carries the machine's own state instead of flattening it into the switch answer", () => {
    // A failed query and a missing task both answer `enabled: false`; this field
    // is the only thing that keeps them apart once the reading crosses the wire.
    expect(
      readAutostartReading({
        enabled: false,
        home: "C:\\engine\\home",
        supported: true,
        state: "unknown",
        reason: "the query failed",
      }),
    ).toEqual({
      enabled: false,
      home: "C:\\engine\\home",
      supported: true,
      state: "unknown",
      reason: "the query failed",
    });

    for (const state of ["registered", "absent", "stale", "unknown"] as const) {
      expect(
        readAutostartReading({ enabled: false, home: "C:\\engine\\home", supported: true, state })
          ?.state,
      ).toBe(state);
    }
  });

  it("refuses a state word this page does not draw", () => {
    expect(
      readAutostartReading({
        enabled: false,
        home: "",
        supported: true,
        state: "probably-absent",
      }),
    ).toBeNull();
    expect(
      readAutostartReading({ enabled: false, home: "", supported: true, state: 3 }),
    ).toBeNull();
  });

  it("classifies only its own action names", () => {
    expect(isAutostartSettingsAction("readAutostartState")).toBe(true);
    expect(isAutostartSettingsAction("setAutostart")).toBe(true);
    expect(isAutostartSettingsAction("readProviders")).toBe(false);
    expect(isAutostartSettingsAction(undefined)).toBe(false);
  });

  it("dispatches a read and a validated write to the port", async () => {
    const port = portOf();

    expect(await runAutostartSettingsAction(port.actions, "readAutostartState", null)).toEqual(
      READING,
    );
    expect(port.read).toHaveBeenCalledTimes(1);

    expect(
      await runAutostartSettingsAction(port.actions, "setAutostart", { enabled: false }),
    ).toEqual({ ...READING, enabled: false });
    expect(port.set).toHaveBeenCalledWith(false);

    await expect(
      runAutostartSettingsAction(port.actions, "setAutostart", { enabled: "yes" }),
    ).rejects.toThrow(TypeError);
    expect(port.set).toHaveBeenCalledTimes(1);
  });

  it("reads the installed port at call time and forgets it on clear", () => {
    expect(autostartActions()).toBeNull();

    const port = portOf();
    setAutostartActions(port.actions);
    expect(autostartActions()).toBe(port.actions);

    setAutostartActions(null);
    expect(autostartActions()).toBeNull();
  });
});

describe("the settings link's autostart dispatch", () => {
  it("answers a read from the injected port before any child exists", async () => {
    const panel = panelDouble();
    const port = portOf();
    const link = createSettingsLink(depsWith(port.actions), panel.concrete);

    link.receive({
      kind: "settings.action",
      requestId: "a-1",
      action: "readAutostartState",
      params: null,
    });
    await until(() => panel.posted.length === 1);

    expect(panel.posted[0]).toEqual({
      kind: "settings.action.result",
      requestId: "a-1",
      value: READING,
    });
    expect(port.read).toHaveBeenCalledTimes(1);
    link.dispose();
  });

  it("asks the port for the one state the page requested", async () => {
    const panel = panelDouble();
    const port = portOf();
    const link = createSettingsLink(depsWith(port.actions), panel.concrete);

    link.receive({
      kind: "settings.action",
      requestId: "a-2",
      action: "setAutostart",
      params: { enabled: false },
    });
    await until(() => panel.posted.length === 1);

    expect(port.set).toHaveBeenCalledWith(false);
    expect(panel.posted[0]).toMatchObject({ kind: "settings.action.result", requestId: "a-2" });
    link.dispose();
  });

  it("refuses a write whose parameters are not a boolean, without asking the port", async () => {
    const panel = panelDouble();
    const port = portOf();
    const link = createSettingsLink(depsWith(port.actions), panel.concrete);

    link.receive({
      kind: "settings.action",
      requestId: "a-3",
      action: "setAutostart",
      params: { enabled: "on" },
    });
    await until(() => panel.posted.length === 1);

    expect(port.set).not.toHaveBeenCalled();
    expect(panel.posted[0]).toMatchObject({ kind: "settings.action.failed", requestId: "a-3" });
    link.dispose();
  });

  it("answers 'not available' when this build has no port", async () => {
    const panel = panelDouble();
    const link = createSettingsLink(depsWith(), panel.concrete);

    link.receive({
      kind: "settings.action",
      requestId: "a-4",
      action: "readAutostartState",
      params: null,
    });
    await until(() => panel.posted.length === 1);

    expect(panel.posted[0]).toEqual({
      kind: "settings.action.failed",
      requestId: "a-4",
      message: AUTOSTART_UNAVAILABLE_SENTENCE,
    });
    link.dispose();
  });
});
