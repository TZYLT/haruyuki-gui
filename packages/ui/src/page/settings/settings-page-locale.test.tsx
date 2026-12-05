// @vitest-environment jsdom
/**
 * The page's wording, as a locale switch and a host pack meet it.
 *
 * What these tests protect: the page never hard-codes a sentence, the catalogue
 * is the only source of the shared packs, a host pack wins over the shared pack
 * instead of merging into it, the locale provider decides which pack is drawn,
 * and the i18n layer's documented English fallback keeps the page drawing when
 * no provider is above it. The last one matters most for an editor webview,
 * which may mount the page before the locale arrives.
 */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { createTranslator, LocaleProvider } from "../../i18n/index.js";
import type {
  AgentRow,
  AllowAllNoticeState,
  ModelEntry,
  ProviderRow,
  SessionReading,
  SessionReadRequest,
  SessionScope,
  SettingsMainActions,
  Settled,
} from "../settings-main/index.js";
import type {
  HiddenListResult,
  HiddenRecordsActions,
  RecallActions,
  RecallCopyKey,
  RecallReadResult,
  RecallStatusView,
} from "../settings-recall/index.js";
import { RECALL_COPY_KEYS } from "../settings-recall/index.js";

import { DEFAULT_SETTINGS_PAGE_COPY, settingsCopyFor } from "./copy.js";
import type { SettingsPageInjection } from "./contract.js";
import { SettingsPageProvider } from "./provider.js";
import { SettingsPage } from "./settings-page.js";

const zh = createTranslator("zh-CN");
const en = createTranslator("en");

const scope: SessionScope = { agentId: "agent-a", conversationId: "conversation-1" };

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
};

const ok = <T,>(value: T): Settled<T> => ({ ok: true, value });

function mainActions(overrides: Partial<SettingsMainActions> = {}): SettingsMainActions {
  return {
    readProviders: vi.fn(async () => ok([provider] as readonly ProviderRow[])),
    connectProvider: vi.fn(async () => ok([provider] as readonly ProviderRow[])),
    disconnectProvider: vi.fn(async () => ok([provider] as readonly ProviderRow[])),
    readModels: vi.fn(async () => ok([model] as readonly ModelEntry[])),
    readAgents: vi.fn(async () => ok([] as readonly AgentRow[])),
    createAgent: vi.fn(async () => ok({ agentId: "agent-created", name: null })),
    readAllowAllNotice: vi.fn(async () => ok<AllowAllNoticeState>("dismissed")),
    dismissAllowAllNotice: vi.fn(async () => ok<AllowAllNoticeState>("dismissed")),
    readSession: vi.fn(async (request: SessionReadRequest) => {
      const reading: SessionReading = {
        scope: request.scope,
        generation: request.generation,
        permissionMode: "standard",
        permissionModeLock: "unlocked",
        rules: { state: "none" },
        cwd: "/work/a",
        cwdRevision: 1,
        toolsets: { state: "absent" },
        toolsetPreference: null,
      };

      return ok(reading);
    }),
    writeCwd: vi.fn(async () => {
      throw new Error("not used by these tests");
    }),
    writeToolset: vi.fn(async () => {
      throw new Error("not used by these tests");
    }),
    writePermissionMode: vi.fn(async () => {
      throw new Error("not used by these tests");
    }),
    openComposer: vi.fn(),
    ...overrides,
  };
}

function status(): RecallStatusView {
  return {
    enabled: true,
    ready: true,
    backend: "builtin",
    model: "mock-embedding-v1",
    egress: false,
    calibration: null,
    device: null,
    space: null,
    build: null,
    failure: null,
  };
}

function recallActions(): RecallActions {
  return {
    read: vi.fn(async (): Promise<RecallReadResult> => ({ ok: true, status: status() })),
    setEnabled: vi.fn(async () => ({ ok: true })),
    build: vi.fn(async () => ({ ok: true })),
    cancel: vi.fn(async () => ({ ok: true })),
  };
}

function hiddenActions(): HiddenRecordsActions {
  return {
    list: vi.fn(async (): Promise<HiddenListResult> => ({ ok: true, conversations: [] })),
    read: vi.fn(async () => {
      throw new Error("not used by these tests");
    }),
  };
}

function injection(overrides: Partial<SettingsPageInjection> = {}): SettingsPageInjection {
  return {
    actions: { main: mainActions(), recall: recallActions(), hidden: hiddenActions() },
    scope,
    generation: 1,
    ...overrides,
  };
}

function tree(value: SettingsPageInjection): ReactNode {
  return (
    <SettingsPageProvider value={value}>
      <SettingsPage />
    </SettingsPageProvider>
  );
}

function draw(locale: string | null, value: SettingsPageInjection): ReturnType<typeof render> {
  return render(
    locale === null ? tree(value) : <LocaleProvider locale={locale}>{tree(value)}</LocaleProvider>,
  );
}

/** Open one route through the layout's navigation. */
async function openRoute(name: string): Promise<void> {
  await userEvent.setup().click(await screen.findByRole("button", { name }));
}

describe("the settings page wording", () => {
  it("draws the Chinese catalogue when the locale is Chinese", async () => {
    const pack = settingsCopyFor(zh);

    draw("zh-CN", injection());

    // The layout's navigation and route title come from the catalogue.
    expect(await screen.findByRole("button", { name: "供应商" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "供应商" })).toBeTruthy();

    await openRoute("记忆索引");
    expect(await screen.findByText(pack.recallCopy["page.recall.title"])).toBeTruthy();

    await openRoute("隐藏记录");
    expect(await screen.findByText(pack.recallCopy["page.hidden.title"])).toBeTruthy();

    await openRoute("会话执行");
    expect(await screen.findByTestId("settings-main-mode-editor")).toBeTruthy();
  });

  it("draws the English catalogue when the locale is English", async () => {
    const pack = settingsCopyFor(en);

    draw("en", injection());

    expect(await screen.findByRole("heading", { name: "Providers" })).toBeTruthy();

    await openRoute("Memory index");
    expect(await screen.findByText(pack.recallCopy["page.recall.title"])).toBeTruthy();

    await openRoute("Hidden records");
    expect(await screen.findByText(pack.recallCopy["page.hidden.title"])).toBeTruthy();
  });

  it("falls back to English when no locale provider is above the page", async () => {
    const pack = settingsCopyFor(en);

    draw(null, injection());

    expect(await screen.findByRole("heading", { name: "Providers" })).toBeTruthy();

    await openRoute("Memory index");
    expect(await screen.findByText(pack.recallCopy["page.recall.title"])).toBeTruthy();
  });

  it("switches packs when the locale changes", async () => {
    const view = draw("zh-CN", injection());

    expect(await screen.findByRole("button", { name: "供应商" })).toBeTruthy();

    view.rerender(<LocaleProvider locale="en">{tree(injection())}</LocaleProvider>);

    expect(await screen.findByRole("button", { name: "Providers" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Providers" })).toBeTruthy();
  });

  it("lets a host's settings pack win over the locale pack, without touching the recall pack", async () => {
    const zhPack = settingsCopyFor(zh);

    draw("zh-CN", injection({ copy: { ...zhPack.copy, sessionTitle: "Host session" } }));

    await openRoute("会话执行");

    expect(await screen.findByRole("heading", { name: "Host session" })).toBeTruthy();
    // The recall route was not overridden, so it still speaks the page's locale.
    await openRoute("记忆索引");
    await waitFor(() => {
      expect(screen.getByText(zhPack.recallCopy["page.recall.title"])).toBeTruthy();
    });
  });

  it("lets a host's recall pack win over the locale pack", async () => {
    draw("zh-CN", injection({ recallCopy: { "page.recall.title": "Host recall" } }));

    await openRoute("记忆索引");

    expect(await screen.findByText("Host recall")).toBeTruthy();
  });

  it("resolves every recall key, so no English sentence survives a locale switch", () => {
    const overrides = settingsCopyFor(zh).recallCopy;

    expect(Object.keys(overrides).sort()).toEqual([...RECALL_COPY_KEYS].sort());
    expect((Object.keys(overrides) as RecallCopyKey[]).every((key) => overrides[key] !== "")).toBe(
      true,
    );
  });

  it("keeps the conservative fallback editor-free and the shared pack complete", () => {
    // A host that takes the default wording gets the read-only row; the shared
    // pack a page draws carries the tier editor, gated by the engine's lock.
    expect(DEFAULT_SETTINGS_PAGE_COPY.permissionModeEditor).toBeUndefined();
    expect(settingsCopyFor(en).copy.permissionModeEditor).toBeDefined();
    expect(settingsCopyFor(zh).copy.permissionModeEditor).toBeDefined();
  });
});
