// @vitest-environment jsdom
/**
 * Agent model facts on the settings "Manage agents" route.
 *
 * ## What these cases are for
 *
 * Which model an agent runs is read here as a stored fact: the row labels the
 * handle so a reader can see what is configured and can tell it apart from a
 * control. The route does not offer a second place to change it. Model editing
 * belongs to the composer, where the reader is already choosing for the
 * conversation in front of them; two controls that write one engine fact can
 * disagree, and the one that writes last wins without either showing what
 * happened.
 *
 * The route itself stays reachable and drawn. These cases therefore assert both
 * directions from the rendered body: the labelled row is there, and no control in
 * it writes a model. A switch re-added to the row fails the absence assertions,
 * and a route that stopped drawing fails the presence ones.
 */

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";

import type { AgentRow, ModelEntry, SettingsMainActions } from "./contract.js";
import { SettingsBody } from "./settings-body.js";
import { actions, copy, ok, scope } from "./test-fixtures.js";

const LOCAL: ModelEntry = {
  handle: "ollama/qwen3.5:9b-q4_K_M",
  label: "Qwen 3.5 9B",
  description: null,
};

/** The label the row prints before the handle, so the fact reads as a fact. */
const READ_ONLY_LABEL = "Model (read only)";

/** The agents route of the grouped settings page. */
function renderAgents(actionSet: SettingsMainActions): ReturnType<typeof render> {
  return render(
    <LocaleProvider locale="en">
      <SettingsBody actions={actionSet} copy={copy} scope={scope} generation={1} view="agents" />
    </LocaleProvider>,
  );
}

/** One listed agent, plus the catalogue the body reads. */
function agentAt(model: string | null): SettingsMainActions {
  const readModels = vi.fn(async () => ok([LOCAL] as readonly ModelEntry[]));
  const readAgents = vi.fn(async () =>
    ok([{ id: "agent-1", name: "Haru", model }] as readonly AgentRow[]),
  );

  return actions({ readModels, readAgents });
}

describe("the settings agents route draws agent model facts", () => {
  it("lists the agent and labels the model it runs as read only", async () => {
    renderAgents(agentAt(LOCAL.handle));

    // The route body is drawn, and the row prints the engine's own handle under
    // a label that says the value is a fact rather than an editable field.
    expect(await screen.findByTestId("settings-main-agents")).toBeDefined();
    const drawn = await screen.findByTestId("settings-main-agent-model-agent-1");

    expect(drawn.textContent).toContain(READ_ONLY_LABEL);
    expect(drawn.textContent).toContain(LOCAL.handle);
  });

  it("offers no control that changes an agent's model", async () => {
    renderAgents(agentAt(LOCAL.handle));

    // The fact is still drawn...
    expect(await screen.findByTestId("settings-main-agents")).toBeDefined();
    const drawn = await screen.findByTestId("settings-main-agent-model-agent-1");

    expect(drawn.textContent).toContain(LOCAL.handle);

    // ...but nothing on the route offers to change it. Asserted by role and name
    // as well as by the test ids, so re-adding the switch fails even if it is
    // renamed.
    expect(screen.queryByTestId("settings-main-agent-model-select-agent-1")).toBeNull();
    expect(screen.queryByTestId("settings-main-agent-model-apply-agent-1")).toBeNull();
    expect(screen.queryByTestId("settings-main-agent-model-kept-agent-1")).toBeNull();
    expect(screen.queryByRole("button", { name: "Use this model" })).toBeNull();
    expect(screen.queryByLabelText(READ_ONLY_LABEL)).toBeNull();
    expect(screen.queryByRole("combobox", { name: READ_ONLY_LABEL })).toBeNull();
    // The label is followed by no form control at all.
    expect(drawn.querySelector("select, button, input, textarea")).toBeNull();
  });
});
