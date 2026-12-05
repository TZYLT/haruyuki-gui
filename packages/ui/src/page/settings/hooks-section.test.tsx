// @vitest-environment jsdom
/**
 * The hooks section, driven through its real reducer.
 *
 * These cases pin what a reader sees and what the section sends:
 *
 * - a host with no verbs draws the unavailable state, and an empty layer draws
 *   the empty state;
 * - a changed layer saves only after the host's confirmation, and the request
 *   names the layer and what the save would change;
 * - a declined confirmation sends no save and leaves the draft untouched;
 * - a read-only layer draws the host's reason and no save control at all;
 * - the layer selector reads the layer it names.
 */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { HooksSection } from "./hooks-section.js";
import type { HooksActions, HooksLayerConfig } from "./hooks-state.js";

/** One stored layer with a command hook and a prompt hook. */
function storedLayer(): HooksLayerConfig {
  return {
    PreToolUse: [
      {
        matcher: "*",
        hooks: [{ type: "command", command: "echo old" }],
      },
    ],
    Stop: [{ hooks: [{ type: "prompt", prompt: "Summarize $ARGUMENTS", model: "fast" }] }],
  };
}

/** The host's verbs, with the spies kept beside them. */
function hostActions(config: HooksLayerConfig) {
  const readConfig = vi.fn().mockResolvedValue({ ok: true, value: config });
  const saveConfig = vi.fn().mockResolvedValue({ ok: true, value: config });
  const confirm = vi.fn().mockResolvedValue(true);
  const actions: HooksActions = { readConfig, saveConfig, confirm };

  return { actions, readConfig, saveConfig, confirm };
}

describe("HooksSection", () => {
  it("draws the unavailable state when the host supplies no verbs", () => {
    render(<HooksSection />);

    expect(screen.getByTestId("hooks-unavailable")).toBeTruthy();
    expect(screen.queryByTestId("hooks-save")).toBeNull();
  });

  it("draws the empty state for a layer the store answered with no hooks", async () => {
    const { actions } = hostActions({});
    render(<HooksSection actions={actions} />);

    expect(await screen.findByTestId("hooks-empty")).toBeTruthy();
    expect(screen.getByTestId("hooks-disabled")).toBeTruthy();
    expect((screen.getByTestId("hooks-save") as HTMLButtonElement).disabled).toBe(true);
  });

  it("saves a changed layer through the host's confirmation and shows the read back", async () => {
    const { actions, saveConfig, confirm } = hostActions(storedLayer());
    saveConfig.mockResolvedValue({
      ok: true,
      value: {
        PreToolUse: [
          {
            matcher: "*",
            hooks: [{ type: "command", command: "echo new" }],
          },
        ],
        Stop: [{ hooks: [{ type: "prompt", prompt: "Summarize $ARGUMENTS", model: "fast" }] }],
      },
    });
    render(<HooksSection actions={actions} />);

    const command = await screen.findByDisplayValue("echo old");
    const save = screen.getByTestId("hooks-save");
    expect((save as HTMLButtonElement).disabled).toBe(true);

    await userEvent.clear(command);
    await userEvent.type(command, "echo new");
    expect((save as HTMLButtonElement).disabled).toBe(false);
    await userEvent.click(save);

    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(confirm).toHaveBeenCalledWith({
      layer: "user",
      hooks: expect.objectContaining({
        PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: "echo new" }] }],
      }) as HooksLayerConfig,
      changes: { added: 1, removed: 1, disabledChanged: false },
    });
    await waitFor(() => expect(saveConfig).toHaveBeenCalledTimes(1));
    expect(saveConfig).toHaveBeenCalledWith(expect.objectContaining({ layer: "user" }));
    expect(await screen.findByTestId("hooks-saved")).toBeTruthy();
    expect((screen.getByTestId("hooks-save") as HTMLButtonElement).disabled).toBe(true);
  });

  it("sends no save and keeps the draft when the host declines the confirmation", async () => {
    const { actions, saveConfig, confirm } = hostActions(storedLayer());
    confirm.mockResolvedValue(false);
    render(<HooksSection actions={actions} />);

    const command = await screen.findByDisplayValue("echo old");
    await userEvent.clear(command);
    await userEvent.type(command, "echo kept");
    await userEvent.click(screen.getByTestId("hooks-save"));

    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(saveConfig).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue("echo kept")).toBeTruthy();
    expect(screen.queryByTestId("hooks-saved")).toBeNull();
    expect(screen.queryByTestId("hooks-save-failed")).toBeNull();
    expect(screen.getByTestId("hooks-unsaved")).toBeTruthy();
  });

  it("draws a read-only layer with the host's reason and no save control", async () => {
    const { actions, readConfig } = hostActions(storedLayer());
    render(
      <HooksSection
        actions={actions}
        layers={[{ layer: "user", readOnly: true, reason: "Managed by policy." }]}
      />,
    );

    expect(await screen.findByTestId("hooks-read-only")).toBeTruthy();
    expect(screen.getByText("Managed by policy.")).toBeTruthy();
    expect(screen.queryByTestId("hooks-save")).toBeNull();
    expect(screen.queryByTestId("hooks-disabled")).toBeNull();
    await waitFor(() => expect(readConfig).toHaveBeenCalledWith("user"));
  });

  it("reads the layer the selector names, including a local project layer", async () => {
    const { actions, readConfig } = hostActions({});
    render(<HooksSection actions={actions} />);

    expect(await screen.findByTestId("hooks-empty")).toBeTruthy();
    await userEvent.selectOptions(screen.getByTestId("hooks-layer"), "project-local");

    await waitFor(() => expect(readConfig).toHaveBeenCalledWith("project-local"));
    expect(await screen.findByTestId("hooks-empty")).toBeTruthy();
  });

  it("saves the layer-wide disabled switch as part of the layer", async () => {
    const { actions, saveConfig, confirm } = hostActions(storedLayer());
    render(<HooksSection actions={actions} />);

    expect(await screen.findByDisplayValue("echo old")).toBeTruthy();
    await userEvent.click(screen.getByTestId("hooks-disabled"));
    expect((screen.getByTestId("hooks-save") as HTMLButtonElement).disabled).toBe(false);
    await userEvent.click(screen.getByTestId("hooks-save"));

    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        hooks: expect.objectContaining({ disabled: true }) as HooksLayerConfig,
        changes: expect.objectContaining({ disabledChanged: true }) as unknown,
      }),
    );
    await waitFor(() => expect(saveConfig).toHaveBeenCalledTimes(1));
  });
});
