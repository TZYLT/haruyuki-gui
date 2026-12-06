/**
 * The agent model switch on a listed agent row.
 *
 * ## What these cases are for
 *
 * A row that drew a model handle and no way to change it was the whole finding:
 * a reader could see which model an agent ran and had to create a new agent to
 * put a different one in force. The switch closes that, and the cases below pin
 * the three rules that make it honest rather than merely present:
 *
 * - the drawn value is the engine's re-read after the write, never the pick, so
 *   a normalized handle arrives in the engine's own spelling;
 * - a refusal keeps the previous handle on screen and quotes the host's reason;
 * - nothing is preselected. A row whose agent names no model starts on the
 *   placeholder and its apply button is disabled until the reader picks, because
 *   the first entry of a catalogue is not a choice this page may make.
 */

// @vitest-environment jsdom

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";

import type { AgentModelReading, AgentRow, ModelEntry, SettingsMainActions } from "./contract.js";
import { SettingsBody } from "./settings-body.js";
import { actions, copy, failed, ok, scope } from "./test-fixtures.js";

const LOCAL: ModelEntry = {
  handle: "ollama/qwen3.5:9b-q4_K_M",
  label: "Qwen 3.5 9B",
  description: null,
};

const HOSTED: ModelEntry = {
  handle: "deepseek/deepseek-flash",
  label: "DeepSeek Flash",
  description: null,
};

const THIRD: ModelEntry = {
  handle: "deepseek/deepseek-pro",
  label: "DeepSeek Pro",
  description: null,
};

/** The agents route of the grouped settings page. */
function renderAgents(actionSet: SettingsMainActions): ReturnType<typeof render> {
  return render(
    <LocaleProvider locale="en">
      <SettingsBody actions={actionSet} copy={copy} scope={scope} generation={1} view="agents" />
    </LocaleProvider>,
  );
}

/** One listed agent, plus the catalogue both entries came from. */
function agentAt(model: string | null): SettingsMainActions {
  const readModels = vi.fn(async () => ok([LOCAL, HOSTED, THIRD] as readonly ModelEntry[]));
  const readAgents = vi.fn(async () =>
    ok([{ id: "agent-1", name: "Haru", model }] as readonly AgentRow[]),
  );

  return actions({ readModels, readAgents });
}

describe("changing a listed agent's model", () => {
  it("writes the picked handle and draws the engine's re-read, not the pick", async () => {
    // The engine answered with a handle that is neither the one the row had nor
    // the one the reader picked. The row must draw this answer, because it is
    // what a later turn and a later read report.
    const writeAgentModel = vi.fn(async (): Promise<ReturnType<typeof ok<AgentModelReading>>> =>
      ok({ agentId: "agent-1", model: THIRD.handle }),
    );

    renderAgents({ ...agentAt(LOCAL.handle), writeAgentModel });

    const select = (await screen.findByTestId(
      "settings-main-agent-model-select-agent-1",
    )) as HTMLSelectElement;
    await userEvent.selectOptions(select, HOSTED.handle);
    await userEvent.click(screen.getByTestId("settings-main-agent-model-apply-agent-1"));

    await waitFor(() =>
      expect(writeAgentModel).toHaveBeenCalledWith({
        agentId: "agent-1",
        modelHandle: HOSTED.handle,
      }),
    );

    // The handle the engine named, not the one the reader picked.
    await waitFor(() =>
      expect(screen.getByTestId("settings-main-agent-model-agent-1").textContent).toBe(
        THIRD.handle,
      ),
    );
    expect(select.value).toBe(THIRD.handle);
  });

  it("draws a handle the catalogue does not list, and asks for a choice instead", async () => {
    // A normalized handle is the engine's own spelling of what is in force. It is
    // drawn, and the select refuses to pretend the previous option is still
    // selected: an unmatched value would have left the old one on screen.
    const normalized = `${LOCAL.handle}-normalized`;
    const writeAgentModel = vi.fn(async () =>
      ok<AgentModelReading>({ agentId: "agent-1", model: normalized }),
    );

    renderAgents({ ...agentAt(LOCAL.handle), writeAgentModel });

    const select = (await screen.findByTestId(
      "settings-main-agent-model-select-agent-1",
    )) as HTMLSelectElement;
    await userEvent.selectOptions(select, HOSTED.handle);
    await userEvent.click(screen.getByTestId("settings-main-agent-model-apply-agent-1"));

    await waitFor(() =>
      expect(screen.getByTestId("settings-main-agent-model-agent-1").textContent).toBe(normalized),
    );
    expect(select.value).toBe("");
  });

  it("keeps the previous handle and quotes the host's own words when the write is refused", async () => {
    const detail = "the engine refused request req-7: model not available";
    const writeAgentModel = vi.fn(async () => failed<AgentModelReading>("save", detail));

    renderAgents({ ...agentAt(LOCAL.handle), writeAgentModel });

    const select = await screen.findByTestId("settings-main-agent-model-select-agent-1");
    await userEvent.selectOptions(select, HOSTED.handle);
    await userEvent.click(screen.getByTestId("settings-main-agent-model-apply-agent-1"));

    // The refusal is announced in the page's own sentence…
    expect(await screen.findByText(copy.saveFailed)).toBeDefined();
    // …and the reason under it is the host's, quoted rather than translated.
    await waitFor(() =>
      expect(screen.getByTestId("settings-main-failure-detail").textContent).toContain(detail),
    );
    // The previous handle is still what the row draws.
    expect(screen.getByTestId("settings-main-agent-model-agent-1").textContent).toBe(LOCAL.handle);
    expect((select as HTMLSelectElement).value).toBe(LOCAL.handle);
  });

  it("says so when the engine answered but kept the previous value", async () => {
    const writeAgentModel = vi.fn(async () =>
      ok<AgentModelReading>({ agentId: "agent-1", model: LOCAL.handle }),
    );

    renderAgents({ ...agentAt(LOCAL.handle), writeAgentModel });

    const select = await screen.findByTestId("settings-main-agent-model-select-agent-1");
    await userEvent.selectOptions(select, HOSTED.handle);
    await userEvent.click(screen.getByTestId("settings-main-agent-model-apply-agent-1"));

    expect(await screen.findByTestId("settings-main-agent-model-kept-agent-1")).toBeDefined();
    expect(screen.getByTestId("settings-main-agent-model-agent-1").textContent).toBe(LOCAL.handle);
  });

  it("preselects nothing and writes nothing until the reader picks a model", async () => {
    const writeAgentModel = vi.fn(async () =>
      ok<AgentModelReading>({ agentId: "agent-1", model: LOCAL.handle }),
    );

    renderAgents({ ...agentAt(null), writeAgentModel });

    const select = (await screen.findByTestId(
      "settings-main-agent-model-select-agent-1",
    )) as HTMLSelectElement;
    const apply = screen.getByTestId("settings-main-agent-model-apply-agent-1");

    // The agent names no model, and the catalogue's own order is not a choice.
    expect(select.value).toBe("");
    expect((apply as HTMLButtonElement).disabled).toBe(true);

    await userEvent.selectOptions(select, LOCAL.handle);

    expect(select.value).toBe(LOCAL.handle);
    expect((apply as HTMLButtonElement).disabled).toBe(false);
    expect(writeAgentModel).not.toHaveBeenCalled();
  });

  it("draws no switch when the engine listed no model to choose", async () => {
    const readModels = vi.fn(async () => ok([] as readonly ModelEntry[]));
    const readAgents = vi.fn(async () =>
      ok([{ id: "agent-1", name: "Haru", model: LOCAL.handle }] as readonly AgentRow[]),
    );
    const writeAgentModel = vi.fn(async () =>
      ok<AgentModelReading>({ agentId: "agent-1", model: LOCAL.handle }),
    );

    renderAgents(actions({ readModels, readAgents, writeAgentModel }));

    expect(await screen.findByTestId("settings-main-agent-model-agent-1")).toBeDefined();
    expect(screen.queryByTestId("settings-main-agent-model-select-agent-1")).toBeNull();
  });

  it("draws no switch when the host offers no write verb", async () => {
    // A host that has not wired the verb keeps the read-only row: the control is
    // not drawn at all, rather than drawn with a click that goes nowhere.
    renderAgents(agentAt(LOCAL.handle));

    expect(await screen.findByTestId("settings-main-agent-model-agent-1")).toBeDefined();
    expect(screen.queryByTestId("settings-main-agent-model-select-agent-1")).toBeNull();
  });
});
