// @vitest-environment jsdom
/**
 * The first-run surface, as a shell mounts it.
 *
 * The one behaviour this file protects is the hand-off: finishing setup binds an
 * agent and opens the ordinary conversation composer, and the surface itself
 * never sends a turn, never draws a composer, and never creates an agent the
 * reader did not ask for. The guide's steps are the delivered body's own
 * concern; what a shell wiring can break is who receives the agent id.
 */

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import type {
  AgentRow,
  AllowAllNoticeState,
  ModelEntry,
  ProviderRow,
  SessionReading,
  SessionReadRequest,
  SettingsMainActions,
  Settled,
} from "../settings-main/index.js";

import type { SettingsPageInjection } from "./contract.js";
import { SettingsFirstRunSurface } from "./first-run-surface.js";
import { SettingsPageProvider } from "./provider.js";

const provider: ProviderRow = {
  id: "deepseek",
  displayName: "DeepSeek",
  fields: [{ key: "apiKey", secret: true, required: true }],
  configured: true,
  verification: "unchecked",
};

const model: ModelEntry = {
  handle: "openai-compatible/mock-echo-1",
  label: "Mock Echo",
  description: null,
  isDefault: true,
};

const existing: AgentRow = { id: "agent-existing", name: "Memo" };

const ok = <T,>(value: T): Settled<T> => ({ ok: true, value });

/**
 * The settings verbs the guide calls, with a configured provider behind them.
 *
 * @param overrides verbs to replace
 * @returns the actions
 */
function mainActions(overrides: Partial<SettingsMainActions> = {}): SettingsMainActions {
  return {
    readProviders: vi.fn(async () => ok([provider] as readonly ProviderRow[])),
    connectProvider: vi.fn(async () => ok([provider] as readonly ProviderRow[])),
    disconnectProvider: vi.fn(async () => ok([provider] as readonly ProviderRow[])),
    readModels: vi.fn(async () => ok([model] as readonly ModelEntry[])),
    readAgents: vi.fn(async () => ok([existing] as readonly AgentRow[])),
    createAgent: vi.fn(async () => ok({ agentId: "agent-created", name: "Memo" })),
    readAllowAllNotice: vi.fn(async () => ok<AllowAllNoticeState>("dismissed")),
    dismissAllowAllNotice: vi.fn(async () => ok<AllowAllNoticeState>("dismissed")),
    readSession: vi.fn(async (request: SessionReadRequest) => {
      const reading: SessionReading = {
        scope: request.scope,
        generation: request.generation,
        permissionMode: "standard",
        permissionModeLock: "locked",
        rules: { state: "none" },
        cwd: null,
        cwdRevision: null,
        toolsets: { state: "absent" },
        toolsetPreference: null,
      };

      return ok(reading);
    }),
    writeCwd: vi.fn(async () => {
      throw new Error("not used by the first-run surface");
    }),
    writeToolset: vi.fn(async () => {
      throw new Error("not used by the first-run surface");
    }),
    writePermissionMode: vi.fn(async () => {
      throw new Error("not used by the first-run surface");
    }),
    openComposer: vi.fn(),
    ...overrides,
  };
}

function surface(
  main: SettingsMainActions,
  presentation?: "forms" | "compact",
  extra: Partial<SettingsPageInjection> = {},
): ReactElement {
  return (
    <LocaleProvider locale="en">
      <SettingsPageProvider
        value={{
          actions: { main },
          scope: { agentId: "agent-a", conversationId: "conversation-1" },
          generation: 2,
          ...(presentation === undefined ? {} : { firstRunProviderPresentation: presentation }),
          ...extra,
        }}
      >
        <SettingsFirstRunSurface />
      </SettingsPageProvider>
    </LocaleProvider>
  );
}

describe("the first-run surface", () => {
  it("hands an existing agent to the ordinary composer without sending a turn", async () => {
    const user = userEvent.setup();
    const main = mainActions();

    render(surface(main));

    // One agent and an engine-nominated default model put the guide on its
    // continue screen without the reader having to re-pick what already exists.
    const ready = await screen.findByTestId("settings-main-step-ready");
    await user.click(within(ready).getByRole("button", { name: "Open the conversation" }));

    expect(main.openComposer).toHaveBeenCalledWith({ agentId: "agent-existing" });
    expect(main.createAgent).not.toHaveBeenCalled();

    // The hand-off is the whole transfer: no composer and no send control exist
    // in this surface, so a first message cannot be composed here.
    expect(screen.queryByTestId("composer-input")).toBeNull();
    expect(screen.queryByTestId("composer-send")).toBeNull();
  });

  it("creates only when the reader asks, and hands that id to the composer", async () => {
    const user = userEvent.setup();
    const main = mainActions({ readAgents: vi.fn(async () => ok([] as readonly AgentRow[])) });

    render(surface(main));

    await user.click(await screen.findByRole("radio", { name: /Memo/ }));
    await user.click(screen.getByRole("button", { name: "Create agent" }));

    await screen.findByTestId("settings-main-step-ready");
    await user.click(screen.getByRole("button", { name: "Open the conversation" }));

    expect(main.createAgent).toHaveBeenCalledWith({
      personality: "memo",
      modelHandle: model.handle,
    });
    expect(main.openComposer).toHaveBeenCalledWith({ agentId: "agent-created" });
  });

  it("does not draw a composer while setup is still incomplete", async () => {
    const main = mainActions({
      readProviders: vi.fn(async () =>
        ok([{ ...provider, configured: false }] as readonly ProviderRow[]),
      ),
    });

    render(surface(main));

    expect(await screen.findByLabelText("API key")).toBeTruthy();
    expect(screen.queryByTestId("composer-input")).toBeNull();
    expect(screen.queryByTestId("composer-send")).toBeNull();
  });

  it("draws the compact rows the injection asks for", async () => {
    const user = userEvent.setup();
    const main = mainActions({
      readProviders: vi.fn(async () =>
        ok([{ ...provider, configured: false }] as readonly ProviderRow[]),
      ),
    });

    render(surface(main, "compact"));

    // The injected presentation belongs to the shell, and the surface passes it
    // through: an unconfigured provider is one disclosure row, not an open form.
    const toggle = await screen.findByRole("button", { name: "DeepSeek: Connect" });

    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("settings-main-connect-form-deepseek")).toBeNull();

    await user.click(toggle);

    expect(screen.getByTestId("settings-main-connect-form-deepseek")).toBeDefined();
  });

  it("keeps the default forms when the injection names no presentation", async () => {
    const main = mainActions({
      readProviders: vi.fn(async () =>
        ok([{ ...provider, configured: false }] as readonly ProviderRow[]),
      ),
    });

    render(surface(main));

    // A shell that has not opted in gets the surface it has always had: the form
    // is open from the first render and there is no disclosure control to open.
    expect(await screen.findByLabelText("API key")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "DeepSeek: Connect" })).toBeNull();
  });

  it("draws the host's engine-home controls inside the guide", () => {
    render(
      surface(mainActions(), undefined, {
        firstRunEngineHomeSection: <button type="button">Choose another engine home</button>,
      }),
    );

    // The controls belong to the guide itself, not to a strip drawn beside it:
    // the surface is the only thing a shell mounts on its first-run route, so a
    // slot that escaped `settings-first-run` would not be visible at all.
    const guide = screen.getByTestId("settings-first-run");
    const slot = within(guide).getByTestId("settings-first-run-engine-home");

    expect(within(slot).getByRole("button", { name: "Choose another engine home" })).toBeTruthy();
  });

  it("draws no engine-home slot when the host supplies none", () => {
    render(surface(mainActions()));

    // Desktop keeps its guide exactly as it was: no slot, no empty box where the
    // controls would be.
    expect(screen.getByTestId("settings-first-run")).toBeTruthy();
    expect(screen.queryByTestId("settings-first-run-engine-home")).toBeNull();
  });
});
