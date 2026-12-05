/**
 * The maintenance surfaces a desktop pane contributes to its command slot.
 *
 * These cases pin the four things this adapter can get wrong, each of which the
 * main process cannot repair afterwards:
 *
 * - the paths it advertises: exactly the two the domain declares, so a typo never
 *   reaches a route that would refuse it;
 * - the request it builds: the pane's own binding, the claim read at press time,
 *   and a stop that names one process id rather than a remembered row;
 * - the receipt it draws: an empty list is stated as an empty list, an unknown
 *   stop is never retold as stopped, and a refusal keeps the route's own words;
 * - the records it opens: only through the window's navigation, and only when the
 *   settings page is bound to the agent this pane shows.
 */

import { describe, expect, it, vi } from "vitest";

import {
  MAINTENANCE_RECORDS_PATHS,
  backgroundProcessesReceipt,
  backgroundStopReceipt,
  buildMaintenanceRecordsSection,
  maintenanceRecordsRefusalText,
} from "../maintenance-records-commands.js";
import { MAINTENANCE_RECORDS_CHANNEL } from "../../shared/channels/maintenance-records.js";

const BINDING = {
  agentId: "agent-ada",
  conversationId: "conv-1",
  home: "dh-0123456789abcdef",
  generation: 2,
} as const;

/** One monitor row, the shape a receipt case starts from. */
const MONITOR_ROW = {
  processId: "monitor-1",
  status: "running",
  startedAtMs: 1_700_000_000_000,
  ending: {
    kind: "monitor" as const,
    description: "watch the build",
    source: "command",
    persistent: true,
  },
};

/**
 * The section over a fake bridge.
 *
 * @param reply whatever the route answers
 * @param options the claim, the selection and the navigation
 * @returns the section and the fake bridge
 */
function sectionOf(
  reply: unknown,
  options: {
    readonly claim?: string | null;
    readonly selection?: string | null;
    readonly navigate?: (() => boolean) | null;
  } = {},
) {
  const invoke = vi.fn(() => Promise.resolve(reply));
  const section = buildMaintenanceRecordsSection({
    bridge: { invoke },
    binding: BINDING,
    claim: () => (options.claim === undefined ? "claim-1" : options.claim),
    ...(options.navigate === null ? {} : { navigate: options.navigate ?? (() => true) }),
    settingsSelection: () => ({
      agentId: options.selection === undefined ? BINDING.agentId : options.selection,
    }),
  });

  if (section === undefined) throw new Error("the section was not built");

  return { section, invoke };
}

describe("buildMaintenanceRecordsSection", () => {
  it("advertises exactly the two declared paths", () => {
    const { section } = sectionOf({ ok: false, code: "unknown", detail: "x" });

    expect(section.supports?.(MAINTENANCE_RECORDS_PATHS.bg)).toBe(true);
    expect(section.supports?.(MAINTENANCE_RECORDS_PATHS.sessions)).toBe(true);
    expect(section.supports?.("maintenance feedback")).toBe(false);
    expect(section.supports?.("maintenance workflows")).toBe(false);
    expect(section.supports?.("doctor")).toBe(false);
  });

  it("contributes nothing without a bridge or a confirmed binding", () => {
    expect(
      buildMaintenanceRecordsSection({ bridge: null, binding: BINDING, claim: () => "claim-1" }),
    ).toBeUndefined();
    expect(
      buildMaintenanceRecordsSection({
        bridge: { invoke: () => Promise.resolve({}) },
        binding: null,
        claim: () => "claim-1",
      }),
    ).toBeUndefined();
  });

  it("sends the pane's own binding and the claim read at press time", async () => {
    const invoke = vi.fn(() =>
      Promise.resolve({
        ok: true,
        verb: "bgList",
        reading: { state: "read", generation: 2, rows: [] },
      }),
    );
    let claim = "claim-1";
    const built = buildMaintenanceRecordsSection({
      bridge: { invoke },
      binding: BINDING,
      claim: () => claim,
    });

    if (built?.run === undefined) throw new Error("the section was not built");

    await built.run(MAINTENANCE_RECORDS_PATHS.bg, "");
    claim = "claim-2";
    await built.run(MAINTENANCE_RECORDS_PATHS.bg, "");

    expect(invoke).toHaveBeenNthCalledWith(1, MAINTENANCE_RECORDS_CHANNEL, {
      verb: "bgList",
      claim: "claim-1",
      target: {
        agentId: BINDING.agentId,
        conversationId: BINDING.conversationId,
        scope: { home: BINDING.home, generation: BINDING.generation },
      },
    });
    expect(invoke).toHaveBeenNthCalledWith(
      2,
      MAINTENANCE_RECORDS_CHANNEL,
      expect.objectContaining({ claim: "claim-2" }),
    );
  });

  it("refuses a reading from a connection this pane is no longer on", async () => {
    const { section } = sectionOf({
      ok: true,
      verb: "bgList",
      reading: { state: "read", generation: BINDING.generation + 1, rows: [] },
    });

    expect(await section.run?.(MAINTENANCE_RECORDS_PATHS.bg, "")).toMatchObject({
      kind: "refused",
      reason:
        "the connection moved while the processes were being read. Run /maintenance bg again once this pane is bound to the live connection.",
    });
  });

  it("draws the list as one receipt line per process", async () => {
    const { section } = sectionOf({
      ok: true,
      verb: "bgList",
      reading: { state: "read", generation: 2, rows: [MONITOR_ROW] },
    });

    const result = await section.run?.(MAINTENANCE_RECORDS_PATHS.bg, "");

    expect(result).toEqual({
      kind: "completed",
      output:
        "maintenance bg: 1 background process for agent-ada/conv-1\n" +
        "- monitor-1 [monitor] running, since 2023-11-14T22:13:20.000Z: watch the build (source command, persistent)\n" +
        "Stop one with: /maintenance bg stop <process id>",
    });
  });

  it("states an empty list as an empty list", async () => {
    const { section } = sectionOf({
      ok: true,
      verb: "bgList",
      reading: { state: "read", generation: 2, rows: [] },
    });

    await expect(section.run?.(MAINTENANCE_RECORDS_PATHS.bg, "")).resolves.toEqual({
      kind: "completed",
      output: "maintenance bg: no background processes are running for agent-ada/conv-1",
    });
  });

  it("sends a stop that names one process id", async () => {
    const { section, invoke } = sectionOf({
      ok: true,
      verb: "bgStop",
      stop: { state: "stopped", processId: "monitor-1" },
    });

    await expect(
      section.run?.(MAINTENANCE_RECORDS_PATHS.bg, " stop   monitor-1 "),
    ).resolves.toEqual({
      kind: "completed",
      output: "stopped background process monitor-1 for agent-ada/conv-1",
    });
    expect(invoke).toHaveBeenCalledWith(
      MAINTENANCE_RECORDS_CHANNEL,
      expect.objectContaining({ verb: "bgStop", processId: "monitor-1" }),
    );
  });

  it("refuses a background command it cannot read", async () => {
    const { section, invoke } = sectionOf({});

    expect(await section.run?.(MAINTENANCE_RECORDS_PATHS.bg, "stop")).toEqual({
      kind: "refused",
      reason: "usage: /maintenance bg | /maintenance bg stop <process id>",
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("sends nothing when the pane holds no verified claim", async () => {
    const { section, invoke } = sectionOf({}, { claim: null });

    expect(await section.run?.(MAINTENANCE_RECORDS_PATHS.bg, "")).toMatchObject({
      kind: "refused",
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("keeps the route's refusal words and offers the list for an unknown answer", async () => {
    const unknown = maintenanceRecordsRefusalText({
      ok: false,
      code: "unknown",
      detail: "the engine did not replay a status for agent-ada/conv-1",
      verb: "bgList",
      sent: true,
      engineText: null,
      problem: null,
    });

    expect(unknown).toBe(
      "the engine did not replay a status for agent-ada/conv-1\n" +
        "Run /maintenance bg to read the processes that are still running.",
    );

    const { section } = sectionOf({
      ok: false,
      code: "unknown",
      detail: "the engine did not replay a status for agent-ada/conv-1",
      verb: "bgList",
      sent: true,
      engineText: null,
      problem: null,
    });

    await expect(section.run?.(MAINTENANCE_RECORDS_PATHS.bg, "")).resolves.toEqual({
      kind: "refused",
      reason: unknown,
    });
  });

  it("keeps the engine's own refusal sentence beside the route's", () => {
    expect(
      maintenanceRecordsRefusalText({
        ok: false,
        code: "refused",
        detail: "the stop was refused",
        verb: "bgStop",
        sent: true,
        engineText: "Monitor not found",
        problem: null,
      }),
    ).toBe("the stop was refused\nThe engine said: Monitor not found");
  });

  it("refuses a route answer this window cannot read", async () => {
    const { section } = sectionOf("not an answer");

    expect(await section.run?.(MAINTENANCE_RECORDS_PATHS.bg, "")).toMatchObject({
      kind: "refused",
      reason: "the maintenance route answered with something this window cannot read",
    });
  });
});

describe("background receipts", () => {
  it("reports a not-stopped answer without calling it stopped", () => {
    expect(
      backgroundStopReceipt(
        { state: "not-stopped", processId: "monitor-1", engineText: "Monitor not found" },
        "agent-ada",
        "conv-1",
      ),
    ).toContain("the engine did not stop background process monitor-1");
  });

  it("reports an unknown stop as unknown and names the readback", () => {
    expect(
      backgroundStopReceipt({ state: "unknown", processId: "monitor-1" }, "agent-ada", "conv-1"),
    ).toBe(
      "the stop of background process monitor-1 is unknown: its answer did not arrive, so it may or may not have been applied. Run /maintenance bg to read the processes that are still running.",
    );
  });

  it("does not draw a workflow's unreported progress as zero", () => {
    expect(
      backgroundProcessesReceipt(
        {
          state: "read",
          generation: 2,
          rows: [
            {
              processId: "workflow-1",
              status: "running",
              startedAtMs: null,
              ending: { kind: "workflow", description: "release audit", progress: null },
            },
          ],
        },
        "agent-ada",
        "conv-1",
      ),
    ).toContain("- workflow-1 [workflow] running: release audit");
  });
});

describe("the hidden records entry", () => {
  it("opens the settings page's records for this pane's agent", async () => {
    const navigate = vi.fn(() => true);
    const { section } = sectionOf({}, { navigate });

    await expect(section.run?.(MAINTENANCE_RECORDS_PATHS.sessions, "")).resolves.toEqual({
      kind: "completed",
      output: "opened the read-only hidden records for agent-ada in the settings page",
    });
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it("refuses when this window has no navigation", async () => {
    const { section } = sectionOf({}, { navigate: null });

    expect(await section.run?.(MAINTENANCE_RECORDS_PATHS.sessions, "")).toMatchObject({
      kind: "refused",
      reason: "this window cannot open the settings page, so the hidden records were not opened",
    });
  });

  it("never opens another agent's records under this pane", async () => {
    const navigate = vi.fn(() => true);
    const { section } = sectionOf({}, { navigate, selection: "agent-bob" });

    expect(await section.run?.(MAINTENANCE_RECORDS_PATHS.sessions, "")).toMatchObject({
      kind: "refused",
    });
    expect(navigate).not.toHaveBeenCalled();
  });

  it("reports a page that did not open instead of claiming one", async () => {
    const { section } = sectionOf({}, { navigate: () => false });

    expect(await section.run?.(MAINTENANCE_RECORDS_PATHS.sessions, "")).toMatchObject({
      kind: "refused",
      reason: "the settings page did not open at its hidden records",
    });
  });

  it("refuses arguments the records entry does not take", async () => {
    const { section } = sectionOf({}, { navigate: () => true });

    expect(await section.run?.(MAINTENANCE_RECORDS_PATHS.sessions, "agent-bob")).toEqual({
      kind: "refused",
      reason: "usage: /maintenance sessions",
    });
  });
});
