/**
 * Tests for the settings body's stored half: the provider catalogue (including
 * reconnecting after a disconnect), the model and agent sections with their
 * composer hand-off, and the resync that a home or connection change forces.
 */

// @vitest-environment jsdom

import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";

import type {
  AgentCreateReply,
  AgentRow,
  ModelEntry,
  ProviderRow,
  SettingsMainActions,
  Settled,
} from "./contract.js";
import { SettingsBody } from "./settings-body.js";
import { actions, copy, ok, provider, renderBody, scope } from "./test-fixtures.js";

describe("the provider section after a disconnect", () => {
  const second: ProviderRow = {
    id: "openai-compatible",
    displayName: "OpenAI compatible",
    fields: [
      { key: "apiKey", secret: true, required: false },
      { key: "baseUrl", secret: false, required: true },
    ],
    configured: false,
    verification: "unchecked",
  };

  const disconnected: ProviderRow = { ...provider, configured: false };

  it("names every provider, including one that is not configured", async () => {
    renderBody(actions({ readProviders: vi.fn(async () => ok([provider, second])) }));

    expect(await screen.findByText("DeepSeek")).toBeDefined();
    // The name is what tells two identical credential forms apart.
    expect(await screen.findByTestId("settings-main-connect-form-openai-compatible")).toBeDefined();
    expect(screen.getByText("OpenAI compatible")).toBeDefined();
  });

  it("connects an unconfigured provider with the typed values", async () => {
    const user = userEvent.setup();
    const actionSet = actions({ readProviders: vi.fn(async () => ok([second])) });
    renderBody(actionSet);

    await user.type(await screen.findByLabelText("Base URL"), "https://example.invalid");
    await user.click(screen.getByRole("button", { name: "Connect" }));

    await waitFor(() => {
      expect(actionSet.connectProvider).toHaveBeenCalledWith({
        providerId: "openai-compatible",
        fields: { baseUrl: "https://example.invalid" },
      });
    });
  });

  it("will not send a connect while a required field is empty", async () => {
    const user = userEvent.setup();
    const actionSet = actions({ readProviders: vi.fn(async () => ok([second])) });
    renderBody(actionSet);

    await screen.findByLabelText("Base URL");
    await user.click(screen.getByRole("button", { name: "Connect" }));

    expect(actionSet.connectProvider).not.toHaveBeenCalled();
  });

  it("offers the connect form again once a provider was disconnected", async () => {
    const user = userEvent.setup();
    const readProviders = vi
      .fn()
      .mockResolvedValueOnce(ok([provider] as readonly ProviderRow[]))
      .mockResolvedValue(ok([disconnected] as readonly ProviderRow[]));
    const actionSet = actions({
      readProviders,
      disconnectProvider: vi.fn(async () => ok([disconnected] as readonly ProviderRow[])),
    });
    renderBody(actionSet);

    // Before the disconnect the row is a stored connection, not a form.
    expect(await screen.findByTestId("settings-main-provider-deepseek")).toBeDefined();
    expect(screen.queryByTestId("settings-main-connect-form-deepseek")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Disconnect" }));
    await user.click(screen.getByRole("button", { name: "Disconnect now" }));

    // The re-read says nothing is stored, so the same row becomes a usable form.
    const form = await screen.findByTestId("settings-main-connect-form-deepseek");

    expect(form).toBeDefined();
    expect(screen.queryByTestId("settings-main-provider-deepseek")).toBeNull();

    await user.type(screen.getByLabelText("API key"), "typed-key");
    await user.click(screen.getByRole("button", { name: "Connect" }));

    await waitFor(() => {
      expect(actionSet.connectProvider).toHaveBeenCalledWith({
        providerId: "deepseek",
        fields: { apiKey: "typed-key" },
      });
    });
  });
});

describe("a provider re-read that answered after a write", () => {
  it("paints the read, as the body has always done", async () => {
    const user = userEvent.setup();
    const disconnected: ProviderRow = { ...provider, configured: false };
    let settleWrite: ((value: Settled<readonly ProviderRow[]>) => void) | null = null;
    let settleReread: ((value: Settled<readonly ProviderRow[]>) => void) | null = null;

    const readProviders = vi
      .fn()
      .mockResolvedValueOnce(ok([provider] as readonly ProviderRow[]))
      .mockImplementationOnce(
        () =>
          new Promise<Settled<readonly ProviderRow[]>>((resolve) => {
            settleReread = resolve;
          }),
      );
    const actionSet = actions({
      readProviders,
      disconnectProvider: vi.fn(
        () =>
          new Promise<Settled<readonly ProviderRow[]>>((resolve) => {
            settleWrite = resolve;
          }),
      ),
    });

    const { rerender } = renderBody(actionSet);

    expect(await screen.findByTestId("settings-main-provider-deepseek-state")).toBeDefined();

    await user.click(screen.getByRole("button", { name: "Disconnect" }));
    await user.click(screen.getByRole("button", { name: "Disconnect now" }));

    // A new connection generation re-reads while that write is still travelling.
    rerender(
      <LocaleProvider locale="en">
        <SettingsBody actions={actionSet} copy={copy} scope={scope} generation={2} />
      </LocaleProvider>,
    );

    // The write lands first, then the re-read for the new generation answers.
    await act(async () => {
      settleWrite?.(ok([disconnected] as readonly ProviderRow[]));
    });
    await act(async () => {
      settleReread?.(ok([provider] as readonly ProviderRow[]));
    });

    // The default presentation drops no provider answer for having a write in
    // front of it: the stored row is what the newest read said.
    expect(await screen.findByTestId("settings-main-provider-deepseek-state")).toBeDefined();
    expect(screen.queryByTestId("settings-main-connect-form-deepseek")).toBeNull();
  });
});

describe("the model catalogue after a connection changes", () => {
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

  it("re-reads the models after a connect, without re-reading the agents", async () => {
    const user = userEvent.setup();
    const readModels = vi
      .fn()
      .mockResolvedValueOnce(ok([] as readonly ModelEntry[]))
      .mockResolvedValue(ok([listed] as readonly ModelEntry[]));
    const readAgents = vi.fn(async () => ok([] as readonly AgentRow[]));
    const readProviders = vi.fn(async () => ok([compatible] as readonly ProviderRow[]));

    renderBody(actions({ readProviders, readModels, readAgents }));

    await screen.findByTestId("settings-main-models");
    expect(screen.queryByRole("radio", { name: /Mock Echo/ })).toBeNull();

    await user.type(await screen.findByLabelText("Base URL"), "https://example.invalid");
    await user.click(screen.getByRole("button", { name: "Connect" }));

    expect(await screen.findByRole("radio", { name: /Mock Echo/ })).toBeDefined();
    expect(readModels).toHaveBeenCalledTimes(2);
    // A connection does not change which agents exist, and re-reading them would
    // drop the reader's selection.
    expect(readAgents).toHaveBeenCalledTimes(1);
  });

  it("re-reads the models after a disconnect", async () => {
    const user = userEvent.setup();
    const readModels = vi
      .fn()
      .mockResolvedValueOnce(ok([listed] as readonly ModelEntry[]))
      .mockResolvedValue(ok([] as readonly ModelEntry[]));

    renderBody(
      actions({
        readProviders: vi.fn(async () => ok([provider] as readonly ProviderRow[])),
        readModels,
        disconnectProvider: vi.fn(async () => ({
          ok: true as const,
          value: [{ ...provider, configured: false }] as readonly ProviderRow[],
        })),
      }),
    );

    expect(await screen.findByRole("radio", { name: /Mock Echo/ })).toBeDefined();

    await user.click(screen.getByRole("button", { name: "Disconnect" }));
    await user.click(screen.getByRole("button", { name: "Disconnect now" }));

    await waitFor(() => {
      expect(readModels).toHaveBeenCalledTimes(2);
    });

    // The models were listed through the connection that is gone.
    await waitFor(() => {
      expect(screen.queryByRole("radio", { name: /Mock Echo/ })).toBeNull();
    });
  });

  it("drops a model answer that a newer read replaced", async () => {
    const user = userEvent.setup();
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

    renderBody(
      actions({
        readProviders: vi.fn(async () => ok([compatible] as readonly ProviderRow[])),
        readModels,
      }),
    );

    await user.type(await screen.findByLabelText("Base URL"), "https://example.invalid");
    await user.click(screen.getByRole("button", { name: "Connect" }));

    expect(await screen.findByRole("radio", { name: /Mock Echo/ })).toBeDefined();

    await act(async () => {
      resolveMount?.(ok([] as readonly ModelEntry[]));
    });

    expect(screen.getByRole("radio", { name: /Mock Echo/ })).toBeDefined();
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
      .mockResolvedValue(
        ok([
          {
            handle: "openai-compatible/mock-echo-1",
            label: "Mock Echo",
            description: null,
          },
        ] as readonly ModelEntry[]),
      );
    const readAgents = vi.fn(async () => ok([] as readonly AgentRow[]));

    renderBody(
      actions({
        readProviders: vi.fn(async () => ok([provider] as readonly ProviderRow[])),
        readModels,
        readAgents,
      }),
    );

    expect(await screen.findByText("Could not read")).toBeDefined();

    await user.click(screen.getByRole("button", { name: "Try again" }));

    // The retry control must not hand its click event to the generation parameter:
    // if it did, the answer would be dropped as a stale generation and the section
    // would stay in "loading".
    expect(await screen.findByRole("radio", { name: /Mock Echo/ })).toBeDefined();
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
    renderBody(actionSet);

    await screen.findByRole("radio", { name: /One/ });
    await user.click(screen.getByRole("radio", { name: /Two/ }));
    await user.click(screen.getByRole("button", { name: "Open conversation" }));

    expect(actionSet.openComposer).toHaveBeenCalledWith({ agentId: "agent-b" });
  });

  it("creates from a preset and the chosen model, then opens the composer with the reply's id", async () => {
    const user = userEvent.setup();
    const created: AgentCreateReply = { agentId: "agent-local-new", name: "Memo" };
    const actionSet = actions({
      readModels: vi.fn(async () =>
        ok([{ handle: "openai-compatible/mock-echo-1", label: "Mock Echo", description: null }]),
      ),
      createAgent: vi.fn(async () => ok(created)),
    });
    renderBody(actionSet);

    await user.click(await screen.findByRole("radio", { name: /Mock Echo/ }));
    await user.click(screen.getByRole("radio", { name: /Memo/ }));
    await user.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => {
      expect(actionSet.createAgent).toHaveBeenCalledWith({
        personality: "memo",
        modelHandle: "openai-compatible/mock-echo-1",
      });
    });

    await user.click(await screen.findByRole("button", { name: "Open conversation" }));

    expect(actionSet.openComposer).toHaveBeenCalledWith({ agentId: "agent-local-new" });
  });

  it("never sends a turn from the settings body", async () => {
    const actionSet = actions();
    renderBody(actionSet);

    await screen.findByTestId("settings-main-agents");

    // The injected surface has no send verb at all; the assertion states it so a
    // later addition has to change this test on purpose.
    expect(Object.keys(actionSet)).not.toContain("send");
  });
});

describe("reloading the stored sections", () => {
  it("re-reads providers, models and agents when the generation changes", async () => {
    const readProviders = vi.fn(async () => ok([provider] as readonly ProviderRow[]));
    const readModels = vi.fn(async () => ok([] as readonly ModelEntry[]));
    const readAgents = vi.fn(async () => ok([] as readonly AgentRow[]));
    const actionSet = actions({ readProviders, readModels, readAgents });

    const { rerender } = renderBody(actionSet);

    await waitFor(() => {
      expect(readProviders).toHaveBeenCalledTimes(1);
    });

    rerender(
      <LocaleProvider locale="en">
        <SettingsBody actions={actionSet} copy={copy} scope={scope} generation={2} />
      </LocaleProvider>,
    );

    await waitFor(() => {
      expect(readProviders).toHaveBeenCalledTimes(2);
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
    const { rerender } = renderBody(actionSet);

    rerender(
      <LocaleProvider locale="en">
        <SettingsBody actions={actionSet} copy={copy} scope={scope} generation={2} />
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
