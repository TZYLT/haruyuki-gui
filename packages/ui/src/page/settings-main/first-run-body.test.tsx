/**
 * Focused tests for the first-run body.
 *
 * What these protect is the part a reader could get hurt by: the secret field is
 * a password box that is never pre-filled and never survives the section that
 * owns it, a failed connect keeps the typed value while a successful one clears
 * it, and the continue control opens the ordinary composer with the agent this
 * body created rather than sending anything itself.
 */

// @vitest-environment jsdom

import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";

import type {
  AgentCreateReply,
  AllowAllNoticeState,
  AgentRow,
  ModelEntry,
  ProviderRow,
  SettingsFailurePhase,
  SettingsMainActions,
  SettingsMainCopy,
  Settled,
} from "./contract.js";
import { FirstRunBody } from "./first-run-body.js";

const copy: SettingsMainCopy = {
  firstRunTitle: "Set up",
  providerTitle: "Provider",
  modelTitle: "Model",
  agentTitle: "Agent",
  sessionTitle: "Session",
  providerHint: "Connect one provider.",
  credentialsTitle: "Credentials",
  secretFieldLabel: "API key",
  baseUrlFieldLabel: "Base URL",
  connect: "Connect",
  connecting: "Connecting",
  disconnect: "Disconnect",
  disconnecting: "Disconnecting",
  disconnectWarning: "This removes the stored credentials.",
  disconnectConfirm: "Disconnect now",
  cancel: "Keep",
  configuredStored: "Stored",
  verifiedLive: "Checked",
  verificationFailed: "Check failed",
  verificationUnchecked: "Not checked",
  providersEmpty: "No providers listed",
  modelsEmpty: "No models listed",
  agentsEmpty: "No agents yet",
  agentModelLabel: "Model this agent runs",
  agentModelApply: "Use this model",
  agentModelApplying: "Applying",
  chosen: "chosen",
  personalityLabel: "Preset",
  personalityLabels: {
    memo: "Memo",
    tutorial: "Tutorial",
    blank: "Blank",
    linus: "Linus",
    kawaii: "Kawaii",
  },
  createAgent: "Create",
  creatingAgent: "Creating",
  useAgent: "Continue with this agent",
  openConversation: "Open conversation",
  readFailed: "Could not read",
  saveFailed: "Could not save",
  effectUnconfirmed: "Sent, not confirmed",
  applyKept: "The engine kept the previous value",
  retry: "Try again",
  permissionModeLabel: "Permission mode",
  permissionModeUnknown: "Not reported",
  permissionReadOnly: "This view does not change the level.",
  permissionScopeNote: "A terminal session's own switch applies to that session only.",
  allowAllTitle: "Everything is allowed for this agent",
  allowAllBody: "This session answers every tool request without asking.",
  allowAllOnce: "Shown once per agent",
  allowAllDismiss: "Got it",
  allowAllDismissing: "Closing",
  allowAllDismissFailed: "The acknowledgement was not recorded",
  rulesLabel: "Rules",
  rulesNone: "No rules",
  rulesUnreadable: "Rules unreadable",
  cwdLabel: "Working directory",
  cwdApply: "Use this directory",
  cwdApplying: "Applying",
  toolsetLabel: "Toolset",
  toolsetApply: "Use this toolset",
  toolsetApplying: "Applying",
  toolsetAbsent: "No toolset catalogue",
  toolsetUnreadable: "Toolset catalogue unreadable",
  scopeLabel: "Session",
  staleDiscarded: "A late answer was dropped",
};

const deepseek: ProviderRow = {
  id: "deepseek",
  displayName: "DeepSeek",
  fields: [{ key: "apiKey", secret: true, required: true }],
  configured: false,
  verification: "unchecked",
};

const model: ModelEntry = {
  handle: "openai-compatible/mock-echo-1",
  label: "Mock Echo",
  description: null,
};

const created: AgentCreateReply = { agentId: "agent-local-abc", name: "Memo" };

/** A settled success, spelled once so every stub is the same shape. */
const ok = <T,>(value: T): Settled<T> => ({ ok: true, value });

/** A settled failure with the phase under test. */
const failed = <T,>(phase: SettingsFailurePhase, detail: string | null): Settled<T> => ({
  ok: false,
  failure: { phase, detail },
});

function baseActions(overrides: Partial<SettingsMainActions> = {}): SettingsMainActions {
  return {
    readProviders: vi.fn(async () => ok([deepseek] as readonly ProviderRow[])),
    connectProvider: vi.fn(async () =>
      ok([{ ...deepseek, configured: true }] as readonly ProviderRow[]),
    ),
    disconnectProvider: vi.fn(async () => ok([deepseek] as readonly ProviderRow[])),
    readModels: vi.fn(async () => ok([model] as readonly ModelEntry[])),
    readAgents: vi.fn(async () => ok([] as readonly AgentRow[])),
    readAllowAllNotice: vi.fn(async () => ok<AllowAllNoticeState>("dismissed")),
    dismissAllowAllNotice: vi.fn(async () => ok<AllowAllNoticeState>("dismissed")),
    createAgent: vi.fn(async () => ok(created)),
    readSession: vi.fn(async () => {
      throw new Error("not used by the first-run body");
    }),
    writeCwd: vi.fn(async () => {
      throw new Error("not used by the first-run body");
    }),
    writeToolset: vi.fn(async () => {
      throw new Error("not used by the first-run body");
    }),
    writePermissionMode: vi.fn(async () => {
      throw new Error("not used by the first-run body");
    }),
    openComposer: vi.fn(),
    ...overrides,
  };
}

function renderBody(actions: SettingsMainActions, presentation?: "forms" | "compact") {
  return render(
    <LocaleProvider locale="en">
      <FirstRunBody
        actions={actions}
        copy={copy}
        {...(presentation === undefined ? {} : { providerPresentation: presentation })}
      />
    </LocaleProvider>,
  );
}

describe("the provider step", () => {
  it("puts the secret in a password box that starts empty and is never pre-filled", async () => {
    renderBody(baseActions());

    const field = await screen.findByLabelText("API key");

    expect(field).toHaveProperty("type", "password");
    expect(field).toHaveProperty("value", "");
  });

  it("sends the typed values on the one connect action", async () => {
    const user = userEvent.setup();
    const actions = baseActions();
    renderBody(actions);

    await user.type(await screen.findByLabelText("API key"), "typed-key");
    await user.click(screen.getByRole("button", { name: "Connect" }));

    await waitFor(() => {
      expect(actions.connectProvider).toHaveBeenCalledWith({
        providerId: "deepseek",
        fields: { apiKey: "typed-key" },
      });
    });
  });

  it("clears the secret after a successful connect", async () => {
    const user = userEvent.setup();
    renderBody(baseActions());

    await user.type(await screen.findByLabelText("API key"), "typed-key");
    await user.click(screen.getByRole("button", { name: "Connect" }));

    await waitFor(() => {
      expect(screen.getByText("Stored")).toBeDefined();
    });
  });

  it("keeps the typed value after a refused connect, and says what failed", async () => {
    const user = userEvent.setup();
    const actions = baseActions({
      connectProvider: vi.fn(async () => failed<readonly ProviderRow[]>("save", "refused")),
    });
    renderBody(actions);

    await user.type(await screen.findByLabelText("API key"), "typed-key");
    await user.click(screen.getByRole("button", { name: "Connect" }));

    expect(await screen.findByRole("alert")).toBeDefined();
    // The phase sentence says the write was refused; the reason is the only
    // part that says why, and a measured refusal carried one all along.
    expect(screen.getByTestId("settings-main-failure-detail").textContent).toBe(
      "The engine reported: refused",
    );
    expect(screen.getByLabelText("API key")).toHaveProperty("value", "typed-key");
  });

  it("does not offer a connect form for a provider that is already configured", async () => {
    renderBody(
      baseActions({
        readProviders: vi.fn(async () =>
          ok([{ ...deepseek, configured: true }] as readonly ProviderRow[]),
        ),
      }),
    );

    expect(await screen.findByText("Stored")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
  });

  it("asks before disconnecting, and says what it would change", async () => {
    const user = userEvent.setup();
    renderBody(
      baseActions({
        readProviders: vi.fn(async () =>
          ok([{ ...deepseek, configured: true }] as readonly ProviderRow[]),
        ),
      }),
    );

    await user.click(await screen.findByRole("button", { name: "Disconnect" }));

    expect(screen.getByText("This removes the stored credentials.")).toBeDefined();

    await user.click(screen.getByRole("button", { name: "Keep" }));

    expect(screen.queryByText("This removes the stored credentials.")).toBeNull();
  });
});

describe("telling several connect forms apart", () => {
  const compatible: ProviderRow = {
    id: "openai-compatible",
    displayName: "OpenAI compatible",
    fields: [{ key: "baseUrl", secret: false, required: true }],
    configured: false,
    verification: "unchecked",
  };

  function twoUnconfigured(): SettingsMainActions {
    return baseActions({
      readProviders: vi.fn(async () => ok([deepseek, compatible] as readonly ProviderRow[])),
    });
  }

  it("names each form with its provider, so two identical field sets are distinguishable", async () => {
    renderBody(twoUnconfigured());

    // The measured first-run drew several identical "API key" boxes with a Connect
    // button each. The name is what makes the difference visible.
    expect(await screen.findByRole("form", { name: "DeepSeek" })).toBeDefined();
    expect(screen.getByRole("form", { name: "OpenAI compatible" })).toBeDefined();
  });

  it("keeps each provider's field inside its own form", async () => {
    renderBody(twoUnconfigured());

    const deepseekForm = await screen.findByTestId("settings-main-connect-form-deepseek");
    const compatibleForm = screen.getByTestId("settings-main-connect-form-openai-compatible");

    const apiKey = within(deepseekForm).getByLabelText("API key");
    const baseUrl = within(compatibleForm).getByLabelText("Base URL");

    expect(deepseekForm.contains(apiKey)).toBe(true);
    expect(compatibleForm.contains(apiKey)).toBe(false);
    expect(compatibleForm.contains(baseUrl)).toBe(true);
    expect(deepseekForm.contains(baseUrl)).toBe(false);

    // The ids are per-form instance ids, so two forms -- or the same form in two
    // settings panes -- can never make one label name the other provider's box.
    expect(apiKey.id).not.toBe(baseUrl.id);
  });

  it("labels each field by the engine's own key inside that provider's form", async () => {
    renderBody(twoUnconfigured());

    const deepseekForm = await screen.findByTestId("settings-main-connect-form-deepseek");
    const compatibleForm = screen.getByTestId("settings-main-connect-form-openai-compatible");

    expect(within(deepseekForm).getByLabelText("API key")).toBeDefined();
    expect(within(compatibleForm).getByLabelText("Base URL")).toBeDefined();
    expect(within(compatibleForm).queryByLabelText("API key")).toBeNull();
  });
});

describe("the model step", () => {
  it("offers the engine's explicit handles and chooses one", async () => {
    const user = userEvent.setup();
    renderBody(
      baseActions({
        readProviders: vi.fn(async () =>
          ok([{ ...deepseek, configured: true }] as readonly ProviderRow[]),
        ),
      }),
    );

    const option = await screen.findByRole("radio", { name: /Mock Echo/ });
    await user.click(option);

    expect(screen.getByRole("radio", { name: /Mock Echo/ })).toHaveProperty("checked", true);
  });

  it("shows the handle beside the label so two similar models are distinguishable", async () => {
    renderBody(
      baseActions({
        readProviders: vi.fn(async () =>
          ok([{ ...deepseek, configured: true }] as readonly ProviderRow[]),
        ),
      }),
    );

    expect(await screen.findByText("openai-compatible/mock-echo-1")).toBeDefined();
  });
});

describe("refreshing the catalogue after a connection changes", () => {
  const configuredDeepseek: ProviderRow = { ...deepseek, configured: true };

  const compatible: ProviderRow = {
    id: "openai-compatible",
    displayName: "OpenAI compatible",
    fields: [{ key: "baseUrl", secret: false, required: true }],
    configured: false,
    verification: "unchecked",
  };

  it("re-reads the models once a provider is connected", async () => {
    const user = userEvent.setup();
    // The engine answers "nothing listed" before the key exists and the real
    // catalogue after it does -- exactly the measured flow where a saved wrong key
    // left the model list empty.
    const readModels = vi
      .fn()
      .mockResolvedValueOnce(ok([] as readonly ModelEntry[]))
      .mockResolvedValue(ok([model] as readonly ModelEntry[]));

    renderBody(baseActions({ readModels }));

    await user.type(await screen.findByLabelText("API key"), "typed-key");
    await user.click(screen.getByRole("button", { name: "Connect" }));

    expect(await screen.findByRole("radio", { name: /Mock Echo/ })).toBeDefined();
    expect(readModels).toHaveBeenCalledTimes(2);
  });

  it("re-reads the models after a disconnect and a corrected key", async () => {
    const user = userEvent.setup();
    const readModels = vi
      .fn()
      // Mount: the stored (wrong) key lists nothing.
      .mockResolvedValueOnce(ok([] as readonly ModelEntry[]))
      // After the disconnect the catalogue is asked again and still lists nothing.
      .mockResolvedValueOnce(ok([] as readonly ModelEntry[]))
      // After the corrected key it lists the real model.
      .mockResolvedValue(ok([model] as readonly ModelEntry[]));

    // The flow starts from a stored (wrong) key, so the mount read says configured.
    const readProviders = vi
      .fn()
      .mockResolvedValueOnce(ok([{ ...deepseek, configured: true }] as readonly ProviderRow[]))
      .mockResolvedValue(ok([deepseek] as readonly ProviderRow[]));

    renderBody(baseActions({ readModels, readProviders }));

    // The reported dead end: a stored connection whose key lists nothing, so the
    // panel says so and offers no way out of it.
    expect(await screen.findByText("No models listed")).toBeDefined();

    // The stored connection is drawn first; take it away.
    await user.click(await screen.findByRole("button", { name: "Disconnect" }));
    await user.click(screen.getByRole("button", { name: "Disconnect now" }));

    // The same row is now a form, and the corrected key is typed into it.
    await user.type(await screen.findByLabelText("API key"), "correct-key");
    await user.click(screen.getByRole("button", { name: "Connect" }));

    // The empty state is gone and the catalogue is the corrected connection's.
    expect(await screen.findByRole("radio", { name: /Mock Echo/ })).toBeDefined();
    expect(screen.queryByText("No models listed")).toBeNull();
    expect(readModels).toHaveBeenCalledTimes(3);
  });

  it("drops a model answer that a newer read has already replaced", async () => {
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
      .mockResolvedValue(ok([model] as readonly ModelEntry[]));

    renderBody(baseActions({ readModels }));

    await user.type(await screen.findByLabelText("API key"), "typed-key");
    await user.click(screen.getByRole("button", { name: "Connect" }));

    expect(await screen.findByRole("radio", { name: /Mock Echo/ })).toBeDefined();

    // The mount-time answer lands last, and it is about the connection that no
    // longer exists. If it painted, the list would empty again.
    await act(async () => {
      resolveMount?.(ok([] as readonly ModelEntry[]));
    });

    expect(screen.getByRole("radio", { name: /Mock Echo/ })).toBeDefined();
  });

  it("keeps the chosen model when a refresh still offers it", async () => {
    const user = userEvent.setup();
    const readModels = vi.fn(async () => ok([model] as readonly ModelEntry[]));
    const base = baseActions({
      readProviders: vi.fn(async () =>
        ok([configuredDeepseek, compatible] as readonly ProviderRow[]),
      ),
      readModels,
    });

    renderBody(base);

    const option = await screen.findByRole("radio", { name: /Mock Echo/ });
    await user.click(option);

    // A second provider is connected, which re-reads the catalogue.
    await user.type(await screen.findByLabelText("Base URL"), "https://example.invalid");
    await user.click(screen.getByRole("button", { name: "Connect" }));

    await waitFor(() => {
      expect(readModels).toHaveBeenCalledTimes(2);
    });

    // The model is still offered, so the reader's choice must survive the refresh.
    expect(screen.getByRole("radio", { name: /Mock Echo/ })).toHaveProperty("checked", true);
  });
});

describe("retrying the model catalogue", () => {
  it("paints the catalogue the retry read returns", async () => {
    const user = userEvent.setup();
    const readModels = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false as const,
        failure: { phase: "read" as const, detail: null },
      })
      .mockResolvedValue(ok([model] as readonly ModelEntry[]));

    const readAgents = vi.fn(async () => ok([] as readonly AgentRow[]));

    renderBody(
      baseActions({
        readProviders: vi.fn(async () =>
          ok([{ ...deepseek, configured: true }] as readonly ProviderRow[]),
        ),
        readModels,
        readAgents,
      }),
    );

    // The failed read is stated, then the retry is the only way forward.
    expect(await screen.findByText("Could not read")).toBeDefined();

    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByRole("radio", { name: /Mock Echo/ })).toBeDefined();
    expect(readModels).toHaveBeenCalledTimes(2);
    // The retry re-reads the catalogue and nothing else.
    expect(readAgents).toHaveBeenCalledTimes(1);
  });
});

describe("the agent step", () => {
  it("creates explicitly and hands that id to the ordinary composer", async () => {
    const user = userEvent.setup();
    const actions = baseActions({
      readProviders: vi.fn(async () =>
        ok([{ ...deepseek, configured: true }] as readonly ProviderRow[]),
      ),
    });
    renderBody(actions);

    await user.click(await screen.findByRole("radio", { name: /Mock Echo/ }));
    await user.click(screen.getByRole("radio", { name: /Memo/ }));
    await user.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => {
      expect(actions.createAgent).toHaveBeenCalledWith({
        personality: "memo",
        modelHandle: model.handle,
      });
    });

    await user.click(await screen.findByRole("button", { name: "Open conversation" }));

    expect(actions.openComposer).toHaveBeenCalledWith({ agentId: "agent-local-abc" });
  });

  it("quotes the engine's reason when the create is refused", async () => {
    // The acceptance failure: a create the engine refused (its memory repo's
    // commit could not run a git hook) drew only "the engine refused the
    // change", so the reader had nothing to act on. Red when the phase sentence
    // is rendered without the reason the reply carried.
    const user = userEvent.setup();
    const reason =
      "Command failed: git commit -m chore: initialize local memory\n" +
      "env: failed to run command '.git/hooks/pre-commit': Permission denied";
    const actions = baseActions({
      readProviders: vi.fn(async () =>
        ok([{ ...deepseek, configured: true }] as readonly ProviderRow[]),
      ),
      createAgent: vi.fn(async () => failed<AgentCreateReply>("save", reason)),
    });
    renderBody(actions);

    await user.click(await screen.findByRole("radio", { name: /Mock Echo/ }));
    await user.click(screen.getByRole("radio", { name: /Memo/ }));
    await user.click(screen.getByRole("button", { name: "Create" }));

    expect(await screen.findByText("Could not save")).toBeDefined();
    expect(screen.getByTestId("settings-main-failure-detail").textContent).toBe(
      `The engine reported: ${reason}`,
    );
  });

  it("draws no reason line when the refusal carried none", async () => {
    // An empty quotation row is worse than none: the phase sentence alone is the
    // honest answer when the host sent no reason.
    const user = userEvent.setup();
    const actions = baseActions({
      readProviders: vi.fn(async () =>
        ok([{ ...deepseek, configured: true }] as readonly ProviderRow[]),
      ),
      createAgent: vi.fn(async () => failed<AgentCreateReply>("save", null)),
    });
    renderBody(actions);

    await user.click(await screen.findByRole("radio", { name: /Mock Echo/ }));
    await user.click(screen.getByRole("radio", { name: /Memo/ }));
    await user.click(screen.getByRole("button", { name: "Create" }));

    expect(await screen.findByText("Could not save")).toBeDefined();
    expect(screen.queryByTestId("settings-main-failure-detail")).toBeNull();
  });

  it("does not claim the conversation started", async () => {
    const actions = baseActions({
      readProviders: vi.fn(async () =>
        ok([{ ...deepseek, configured: true }] as readonly ProviderRow[]),
      ),
    });
    renderBody(actions);

    expect(screen.queryByText(/started|connected/i)).toBeNull();
  });
});

describe("the compact provider step", () => {
  const compatible: ProviderRow = {
    id: "openai-compatible",
    displayName: "OpenAI compatible",
    fields: [{ key: "baseUrl", secret: false, required: true }],
    configured: false,
    verification: "unchecked",
  };

  function twoUnconfigured(): SettingsMainActions {
    return baseActions({
      readProviders: vi.fn(async () => ok([deepseek, compatible] as readonly ProviderRow[])),
    });
  }

  it("draws one collapsed row per provider and no credential form", async () => {
    renderBody(twoUnconfigured(), "compact");

    // The desktop's first run draws the same compact list as its settings page:
    // one disclosure row per connectable provider, and no form until it is opened.
    const deepseekToggle = await screen.findByRole("button", { name: "DeepSeek: Connect" });

    expect(deepseekToggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("button", { name: "OpenAI compatible: Connect" })).toBeDefined();
    expect(screen.queryByTestId("settings-main-connect-form-deepseek")).toBeNull();
    expect(screen.queryByTestId("settings-main-connect-form-openai-compatible")).toBeNull();
  });

  it("keeps one form open at a time", async () => {
    const user = userEvent.setup();
    renderBody(twoUnconfigured(), "compact");

    await user.click(await screen.findByRole("button", { name: "DeepSeek: Connect" }));

    expect(screen.getByTestId("settings-main-connect-form-deepseek")).toBeDefined();

    await user.click(screen.getByRole("button", { name: "OpenAI compatible: Connect" }));

    expect(screen.queryByTestId("settings-main-connect-form-deepseek")).toBeNull();
    expect(screen.getByTestId("settings-main-connect-form-openai-compatible")).toBeDefined();
    expect(
      screen.getByRole("button", { name: "DeepSeek: Connect" }).getAttribute("aria-expanded"),
    ).toBe("false");
  });

  it("keeps the secret in a password box that starts empty and clears after success", async () => {
    const user = userEvent.setup();
    const actions = baseActions({
      readModels: vi
        .fn()
        .mockResolvedValueOnce(ok([] as readonly ModelEntry[]))
        .mockResolvedValue(ok([model] as readonly ModelEntry[])),
    });
    renderBody(actions, "compact");

    await user.click(await screen.findByRole("button", { name: "DeepSeek: Connect" }));

    const field = screen.getByLabelText("API key");

    expect(field).toHaveProperty("type", "password");
    expect(field).toHaveProperty("value", "");

    await user.type(field, "typed-key");
    await user.click(screen.getByRole("button", { name: "Connect" }));

    // The row closes through the stored connection the host returned, and the
    // catalogue is read again for the connection that now exists.
    expect(await screen.findByText("Stored")).toBeDefined();
    expect(screen.queryByTestId("settings-main-connect-form-deepseek")).toBeNull();
    await waitFor(() => {
      expect(actions.readModels).toHaveBeenCalledTimes(2);
    });
  });

  it("keeps another row open when a write it did not start from finishes", async () => {
    const user = userEvent.setup();
    let settleConnect: ((value: Settled<readonly ProviderRow[]>) => void) | null = null;
    const actions = baseActions({
      readProviders: vi.fn(async () => ok([deepseek, compatible] as readonly ProviderRow[])),
      connectProvider: vi.fn(
        () =>
          new Promise<Settled<readonly ProviderRow[]>>((resolve) => {
            settleConnect = resolve;
          }),
      ),
    });
    renderBody(actions, "compact");

    await user.click(await screen.findByRole("button", { name: "DeepSeek: Connect" }));
    await user.type(screen.getByLabelText("API key"), "typed-key");
    await user.click(screen.getByRole("button", { name: "Connect" }));

    // Move to the other row while the first write is still travelling.
    await user.click(screen.getByRole("button", { name: "OpenAI compatible: Connect" }));

    await act(async () => {
      settleConnect?.(
        ok([{ ...deepseek, configured: true }, compatible] as readonly ProviderRow[]),
      );
    });

    // The finished write closes only the row it started from; the row the reader
    // moved to keeps its form and its contract.
    expect(screen.getByTestId("settings-main-connect-form-openai-compatible")).toBeDefined();
    expect(
      screen.getByRole("button", { name: "OpenAI compatible: Keep" }).getAttribute("aria-expanded"),
    ).toBe("true");
  });
});
