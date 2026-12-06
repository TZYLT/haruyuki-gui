/**
 * Tests for the settings body's stored routes: the model and agent route, and
 * the resync that a home or connection change forces on every stored route.
 *
 * The provider route has its own file (`provider-section.test.tsx`); this one
 * keeps the model/agent flow and the generation rules, because splitting them
 * keeps both readable and under the size limit.
 */

// @vitest-environment jsdom

import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";

import type {
  AgentCreateReply,
  AgentRow,
  ModelEntry,
  ProviderRow,
  Settled,
  SettingsMainActions,
} from "./contract.js";
import { SettingsBody } from "./settings-body.js";
import { actions, copy, ok, provider, renderBody, scope } from "./test-fixtures.js";

const compatible: ProviderRow = {
  id: "openai-compatible",
  displayName: "OpenAI compatible",
  fields: [{ key: "baseUrl", secret: false, required: true }],
  configured: false,
  verification: "unchecked",
};

const listed: ModelEntry = {
  handle: "openai-compatible/mock-echo-1",
  label: "Mock Echo",
  description: null,
};

/** The agents route, as the grouped settings page mounts it. */
function renderAgents(actionSet: SettingsMainActions, generation = 1): ReturnType<typeof render> {
  return render(
    <LocaleProvider locale="en">
      <SettingsBody
        actions={actionSet}
        copy={copy}
        scope={scope}
        generation={generation}
        view="agents"
      />
    </LocaleProvider>,
  );
}

/** The agents route, rerendered at a new connection generation. */
function agentsAt(actionSet: SettingsMainActions, generation: number): ReactElement {
  return (
    <LocaleProvider locale="en">
      <SettingsBody
        actions={actionSet}
        copy={copy}
        scope={scope}
        generation={generation}
        view="agents"
      />
    </LocaleProvider>
  );
}

describe("the model catalogue after a connection changes", () => {
  it("reads the models and agents when the agents route mounts", async () => {
    const readModels = vi.fn(async () => ok([listed] as readonly ModelEntry[]));
    const readAgents = vi.fn(async () => ok([] as readonly AgentRow[]));

    renderAgents(actions({ readModels, readAgents }));

    expect(await screen.findByLabelText("Initial model")).toBeDefined();
    expect(readModels).toHaveBeenCalledTimes(1);
    expect(readAgents).toHaveBeenCalledTimes(1);
  });

  it("draws the model a listed agent is configured with", async () => {
    const readModels = vi.fn(async () => ok([listed] as readonly ModelEntry[]));
    const readAgents = vi.fn(async () =>
      ok([
        { id: "agent-1", name: "Haru", model: "ollama/qwen3.5:9b-q4_K_M" },
      ] as readonly AgentRow[]),
    );

    renderAgents(actions({ readModels, readAgents }));

    // A stored provider connection does not change an existing agent's model.
    // This row is where a reader can see that the listed agent still runs the
    // local handle they chose earlier, instead of learning it from a failed
    // turn whose error names a model they thought they had replaced. The label
    // marks the handle as a read-only fact: this route does not change it.
    const drawn = await screen.findByTestId("settings-main-agent-model-agent-1");

    expect(drawn.textContent).toContain("Model (read only)");
    expect(drawn.textContent).toContain("ollama/qwen3.5:9b-q4_K_M");
  });

  it("draws no model line for an agent the engine reported without one", async () => {
    const readModels = vi.fn(async () => ok([listed] as readonly ModelEntry[]));
    const readAgents = vi.fn(async () =>
      ok([{ id: "agent-2", name: "Haru", model: null }] as readonly AgentRow[]),
    );

    renderAgents(actions({ readModels, readAgents }));

    expect(await screen.findByLabelText("Haru")).toBeDefined();
    expect(screen.queryByTestId("settings-main-agent-model-agent-2")).toBeNull();
  });

  it("drops a model answer that a newer read replaced", async () => {
    let resolveMount: ((value: Settled<readonly ModelEntry[]>) => void) | null = null;

    const readModels = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Settled<readonly ModelEntry[]>>((resolve) => {
            resolveMount = resolve;
          }),
      )
      .mockResolvedValue(ok([listed] as readonly ModelEntry[]));

    const actionSet = actions({ readModels });
    const { rerender } = renderAgents(actionSet);

    rerender(agentsAt(actionSet, 2));

    // The newer read answers first and offers its catalogue.
    expect(await screen.findByLabelText("Initial model")).toBeDefined();

    await act(async () => {
      resolveMount?.(ok([] as readonly ModelEntry[]));
    });

    // The answer for the generation the route left is dropped: the newer
    // catalogue is still the one on screen.
    expect(screen.getByRole("option", { name: "Mock Echo" })).toBeDefined();
  });
});

describe("retrying the model catalogue", () => {
  it("paints what the retry read returns", async () => {
    const user = userEvent.setup();
    const readModels = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false as const,
        failure: { phase: "read" as const, detail: null },
      })
      .mockResolvedValue(ok([listed] as readonly ModelEntry[]));
    const readAgents = vi.fn(async () => ok([] as readonly AgentRow[]));

    renderAgents(actions({ readModels, readAgents }));

    expect(await screen.findByText("Could not read")).toBeDefined();

    await user.click(screen.getByRole("button", { name: "Try again" }));

    // The retry control must not hand its click event to the generation parameter:
    // if it did, the answer would be dropped as a stale generation and the section
    // would stay in "loading".
    expect(await screen.findByLabelText("Initial model")).toBeDefined();
    expect(readModels).toHaveBeenCalledTimes(2);
    // A model retry re-reads the catalogue and nothing else: the agents were not part
    // of the failure, and re-reading them would discard the reader's selection.
    expect(readAgents).toHaveBeenCalledTimes(1);
  });
});

describe("the agent section", () => {
  const agentA: AgentRow = { id: "agent-a", name: "One" };
  const agentB: AgentRow = { id: "agent-b", name: "Two" };

  it("selects an existing agent and hands it to the ordinary composer", async () => {
    const user = userEvent.setup();
    const actionSet = actions({
      readAgents: vi.fn(async () => ok([agentA, agentB] as readonly AgentRow[])),
    });
    renderAgents(actionSet);

    await screen.findByRole("radio", { name: /One/ });
    await user.click(screen.getByRole("radio", { name: /Two/ }));
    await user.click(screen.getByRole("button", { name: "Open conversation" }));

    expect(actionSet.openComposer).toHaveBeenCalledWith({ agentId: "agent-b" });
  });

  it("creates from a preset and the chosen model, then opens the composer with the reply's id", async () => {
    const user = userEvent.setup();
    const created: AgentCreateReply = { agentId: "agent-local-new", name: "Memo" };
    const actionSet = actions({
      readModels: vi.fn(async () => ok([listed] as readonly ModelEntry[])),
      createAgent: vi.fn(async () => ok(created)),
    });
    renderAgents(actionSet);

    // The creation controls live behind a disclosure so the route stays scannable.
    await user.click(await screen.findByText("Create", { selector: "summary" }));

    const model = await screen.findByLabelText("Initial model");
    await user.selectOptions(model, listed.handle);
    await user.click(screen.getByRole("radio", { name: /Memo/ }));
    await user.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => {
      expect(actionSet.createAgent).toHaveBeenCalledWith({
        personality: "memo",
        modelHandle: listed.handle,
      });
    });

    await user.click(await screen.findByRole("button", { name: "Open conversation" }));

    expect(actionSet.openComposer).toHaveBeenCalledWith({ agentId: "agent-local-new" });
  });

  it("never sends a turn from the settings body", async () => {
    const actionSet = actions();
    renderAgents(actionSet);

    await screen.findByTestId("settings-main-agents");

    // The injected surface has no send verb at all; the assertion states it so a
    // later addition has to change this test on purpose.
    expect(Object.keys(actionSet)).not.toContain("send");
  });
});

describe("reloading the stored routes", () => {
  it("re-reads providers when the generation changes on the provider route", async () => {
    const readProviders = vi.fn(async () => ok([provider] as readonly ProviderRow[]));
    const actionSet = actions({ readProviders });

    const { rerender } = renderBody(actionSet, { view: "providers" });

    await waitFor(() => {
      expect(readProviders).toHaveBeenCalledTimes(1);
    });

    rerender(
      <LocaleProvider locale="en">
        <SettingsBody
          actions={actionSet}
          copy={copy}
          scope={scope}
          generation={2}
          view="providers"
        />
      </LocaleProvider>,
    );

    await waitFor(() => {
      expect(readProviders).toHaveBeenCalledTimes(2);
    });
  });

  it("re-reads models and agents when the generation changes on the agents route", async () => {
    const readModels = vi.fn(async () => ok([] as readonly ModelEntry[]));
    const readAgents = vi.fn(async () => ok([] as readonly AgentRow[]));
    const actionSet = actions({ readModels, readAgents });

    const { rerender } = renderAgents(actionSet);

    await waitFor(() => {
      expect(readModels).toHaveBeenCalledTimes(1);
      expect(readAgents).toHaveBeenCalledTimes(1);
    });

    rerender(agentsAt(actionSet, 2));

    await waitFor(() => {
      expect(readModels).toHaveBeenCalledTimes(2);
      expect(readAgents).toHaveBeenCalledTimes(2);
    });
  });

  it("drops a provider answer that belongs to the previous generation", async () => {
    let resolveOld: ((value: Settled<readonly ProviderRow[]>) => void) | null = null;

    const readProviders = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Settled<readonly ProviderRow[]>>((resolve) => {
            resolveOld = resolve;
          }),
      )
      .mockResolvedValue(ok([provider] as readonly ProviderRow[]));

    const actionSet = actions({ readProviders });
    const { rerender } = renderBody(actionSet, { view: "providers" });

    rerender(
      <LocaleProvider locale="en">
        <SettingsBody
          actions={actionSet}
          copy={copy}
          scope={scope}
          generation={2}
          view="providers"
        />
      </LocaleProvider>,
    );

    // The second generation answers first and paints a stored connection.
    expect(await screen.findByTestId("settings-main-provider-deepseek")).toBeDefined();

    // Now the first generation's answer arrives. It names no provider at all; if it
    // painted, the row would vanish under the reader.
    await act(async () => {
      resolveOld?.(ok([] as readonly ProviderRow[]));
    });

    expect(screen.getByTestId("settings-main-provider-deepseek")).toBeDefined();
  });
});
