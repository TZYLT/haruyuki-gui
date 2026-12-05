// @vitest-environment jsdom
/**
 * The assembled settings page, as a host and a reader meet it.
 *
 * What these tests protect is the part the delivered bodies cannot protect on
 * their own: that the grouped layout is the page's only arrangement, that one
 * injection binds every route to one pair, that a pair change re-reads and drops
 * the answer for the pair the reader left, that a route whose capability is
 * missing is not offered rather than disabled, that the recall body never turns
 * an accepted request into a result, and that the hidden-record reader stays
 * read-only inside the composed page. The bodies' internal wording is asserted
 * where it is behavioural; everything else is left to their own tests.
 *
 * The page is drawn through `SettingsPageProvider` exactly as a shell mounts it,
 * so a change that only works when the page is rendered directly fails here.
 */

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import type { TextBlock } from "@haruyuki/protocol";

import { LocaleProvider } from "../../i18n/index.js";
import type {
  AgentRow,
  AllowAllNoticeState,
  ModelEntry,
  ProviderRow,
  SessionCwdWriteRequest,
  SessionModeLock,
  SessionModeWriteRequest,
  SessionReading,
  SessionReadRequest,
  SessionScope,
  SessionToolsetWriteRequest,
  SettingsMainActions,
  Settled,
} from "../settings-main/index.js";
import type {
  HiddenConversationRecord,
  HiddenConversationSummary,
  HiddenListResult,
  HiddenReadResult,
  HiddenRecordsActions,
  RecallAck,
  RecallActions,
  RecallBuildView,
  RecallReadResult,
  RecallStatusView,
} from "../settings-recall/index.js";

import type { AutostartActions } from "./autostart-state.js";
import { DEFAULT_SETTINGS_PAGE_COPY } from "./copy.js";
import type { SettingsPageInjection } from "./contract.js";
import { SettingsPageProvider } from "./provider.js";
import { SettingsPage } from "./settings-page.js";
import { SETTINGS_PAGE_CSS } from "./styles.js";

const scopeA: SessionScope = { agentId: "agent-a", conversationId: "conversation-1" };
const scopeB: SessionScope = { agentId: "agent-b", conversationId: "conversation-2" };

const provider: ProviderRow = {
  id: "deepseek",
  displayName: "DeepSeek",
  fields: [{ key: "apiKey", secret: true, required: true }],
  configured: true,
  verification: "unchecked",
};

const connectable: ProviderRow = {
  id: "openai-compatible",
  displayName: "OpenAI compatible",
  fields: [{ key: "baseUrl", secret: false, required: true }],
  configured: false,
  verification: "unchecked",
};

const model: ModelEntry = {
  handle: "openai-compatible/mock-echo-1",
  label: "Mock Echo",
  description: null,
};

const agent: AgentRow = { id: "agent-a", name: "Memo" };

const hiddenSummary: HiddenConversationSummary = {
  id: "conversation-hidden-1",
  agentId: "agent-a",
  title: "A hidden conversation",
  updatedAt: null,
  messageCount: 2,
};

const hiddenText: TextBlock = {
  id: "block-1",
  messageId: "message-1",
  runId: null,
  role: "assistant",
  type: "text",
  text: "A hidden record, read-only.",
  flavor: "markdown",
  status: "complete",
};

const hiddenRecord: HiddenConversationRecord = { ...hiddenSummary, blocks: [hiddenText] };

/** A settled success, spelled once so every stub is the same shape. */
const ok = <T,>(value: T): Settled<T> => ({ ok: true, value });

/**
 * Build a session reading that answers the request that was asked.
 *
 * The delivered session machine compares the reading's own scope and generation
 * with the ones the request was stamped with, so a fixture that did not echo
 * them would be discarded as stale and the test would pass for the wrong reason.
 *
 * @param request the request being answered
 * @param cwd the working directory to report
 * @param lock the engine's lock for this session's tier
 * @returns the reading
 */
function readingFor(
  request: SessionReadRequest,
  cwd: string,
  lock: SessionModeLock = "locked",
): SessionReading {
  return {
    scope: request.scope,
    generation: request.generation,
    permissionMode: "standard",
    permissionModeLock: lock,
    rules: { state: "none" },
    cwd,
    cwdRevision: 1,
    toolsets: { state: "listed", choices: [{ id: "auto", label: "Auto" }] },
    toolsetPreference: "auto",
  };
}

/**
 * The settings verbs, with every read answering a plausible engine.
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
    readAgents: vi.fn(async () => ok([agent] as readonly AgentRow[])),
    createAgent: vi.fn(async () => ok({ agentId: "agent-created", name: "Memo" })),
    readAllowAllNotice: vi.fn(async () => ok<AllowAllNoticeState>("dismissed")),
    dismissAllowAllNotice: vi.fn(async () => ok<AllowAllNoticeState>("dismissed")),
    readSession: vi.fn(async (request: SessionReadRequest) =>
      ok(readingFor(request, request.scope.agentId === "agent-a" ? "/work/a" : "/work/b")),
    ),
    writeCwd: vi.fn(async (request: SessionCwdWriteRequest) =>
      ok(readingFor(request, request.cwd)),
    ),
    writeToolset: vi.fn(async (request: SessionToolsetWriteRequest) =>
      ok(readingFor(request, "/work/a")),
    ),
    writePermissionMode: vi.fn(async (request: SessionModeWriteRequest) =>
      ok({ ...readingFor(request, "/work/a"), permissionMode: request.mode }),
    ),
    openComposer: vi.fn(),
    ...overrides,
  };
}

function buildView(overrides: Partial<RecallBuildView> = {}): RecallBuildView {
  return {
    phase: "completed",
    processedChunks: 10,
    totalChunks: 10,
    progress: 1,
    etaMs: null,
    failure: null,
    ...overrides,
  };
}

function status(overrides: Partial<RecallStatusView> = {}): RecallStatusView {
  return {
    enabled: true,
    ready: true,
    backend: "builtin",
    model: "mock-embedding-v1",
    egress: false,
    calibration: null,
    device: null,
    space: null,
    build: buildView(),
    failure: null,
    ...overrides,
  };
}

function recallActions(overrides: Partial<RecallActions> = {}): RecallActions {
  return {
    read: vi.fn(async (): Promise<RecallReadResult> => ({ ok: true, status: status() })),
    setEnabled: vi.fn(async (): Promise<RecallAck> => ({ ok: true })),
    build: vi.fn(async (): Promise<RecallAck> => ({ ok: true, started: true })),
    cancel: vi.fn(async (): Promise<RecallAck> => ({ ok: true })),
    ...overrides,
  };
}

function hiddenActions(overrides: Partial<HiddenRecordsActions> = {}): HiddenRecordsActions {
  return {
    list: vi.fn(async (): Promise<HiddenListResult> => ({
      ok: true,
      conversations: [hiddenSummary],
    })),
    read: vi.fn(async (): Promise<HiddenReadResult> => ({ ok: true, conversation: hiddenRecord })),
    ...overrides,
  };
}

function autostartActions(overrides: Partial<AutostartActions> = {}): AutostartActions {
  return {
    readAutostartState: vi.fn(async () => ({
      enabled: false,
      home: "C:\\Users\\reader\\Haruyuki",
      supported: true,
    })),
    setAutostart: vi.fn(async (enabled: boolean) => ({
      enabled,
      home: "C:\\Users\\reader\\Haruyuki",
      supported: true,
    })),
    ...overrides,
  };
}

function injection(overrides: Partial<SettingsPageInjection> = {}): SettingsPageInjection {
  return {
    actions: { main: mainActions(), recall: recallActions(), hidden: hiddenActions() },
    scope: scopeA,
    generation: 1,
    ...overrides,
  };
}

function page(value: SettingsPageInjection): ReactElement {
  return (
    <LocaleProvider locale="en">
      <SettingsPageProvider value={value}>
        <SettingsPage />
      </SettingsPageProvider>
    </LocaleProvider>
  );
}

function renderPage(value: SettingsPageInjection): ReturnType<typeof render> {
  return render(page(value));
}

/** Open one route through the layout's navigation. */
async function openRoute(name: string, user = userEvent.setup()): Promise<void> {
  await user.click(await screen.findByRole("button", { name }));
}

describe("the assembled settings page", () => {
  it("draws the grouped layout with only the selected route", async () => {
    const main = mainActions();
    renderPage(
      injection({
        actions: { main, recall: recallActions(), hidden: hiddenActions() },
        engineSection: <section data-testid="host-home">Engine directory control</section>,
      }),
    );

    // The page opens on the provider route: no model or session read happens
    // until a route that draws them is selected.
    expect(await screen.findByTestId("settings-main-providers")).toBeTruthy();
    expect(main.readModels).not.toHaveBeenCalled();
    expect(main.readSession).not.toHaveBeenCalled();

    // The three groups and their routes are the navigation.
    const nav = screen.getByRole("navigation", { name: "Settings" });
    expect(within(nav).getByRole("button", { name: "Providers" })).toBeTruthy();
    expect(within(nav).getByRole("button", { name: "Engine home" })).toBeTruthy();
    expect(within(nav).getByRole("button", { name: "Manage agents" })).toBeTruthy();
    expect(within(nav).getByRole("button", { name: "Memory index" })).toBeTruthy();
    expect(within(nav).getByRole("button", { name: "Hidden records" })).toBeTruthy();
    expect(within(nav).getByRole("button", { name: "Execution" })).toBeTruthy();
  });

  it("writes a provider connection and draws the catalogue the host returns", async () => {
    const user = userEvent.setup();
    const connected: ProviderRow = { ...connectable, configured: true };
    const main = mainActions({
      readProviders: vi.fn(async () => ok([provider, connectable] as readonly ProviderRow[])),
      connectProvider: vi.fn(async () => ok([provider, connected] as readonly ProviderRow[])),
    });
    renderPage(injection({ actions: { main } }));

    const toggle = await screen.findByRole("button", { name: "OpenAI compatible: Connect" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    await user.click(toggle);
    await user.type(screen.getByLabelText("Base URL"), "https://example.invalid");
    await user.click(screen.getByRole("button", { name: "Connect" }));

    await waitFor(() => {
      expect(main.connectProvider).toHaveBeenCalledWith({
        providerId: "openai-compatible",
        fields: { baseUrl: "https://example.invalid" },
      });
    });

    // The write's catalogue is the read-back: the connectable row is gone and the
    // returned stored row is what the page now draws.
    expect(
      await screen.findByTestId("settings-main-provider-openai-compatible-state"),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "OpenAI compatible: Connect" })).toBeNull();
    expect(screen.getByText("DeepSeek")).toBeTruthy();
  });

  it("draws the model and agent route from the same injection", async () => {
    const user = userEvent.setup();
    const main = mainActions({
      readAgents: vi.fn(async () => ok([agent] as readonly AgentRow[])),
    });
    renderPage(injection({ actions: { main } }));

    await openRoute("Manage agents");

    expect(await screen.findByTestId("settings-main-agents")).toBeTruthy();
    await waitFor(() => {
      expect(main.readModels).toHaveBeenCalledTimes(1);
      expect(main.readAgents).toHaveBeenCalledTimes(1);
    });

    await user.click(screen.getByText("Create agent", { selector: "summary" }));
    expect(screen.getByLabelText("Initial model")).toBeTruthy();
    // The existing agent row and the preset both read "Memo" in this fixture.
    expect(screen.getAllByRole("radio", { name: /Memo/ })).toHaveLength(2);
  });

  it("draws the recall route only while a pair is bound and the capability exists", async () => {
    const recall = recallActions();
    renderPage(injection({ actions: { main: mainActions(), recall } }));

    await openRoute("Memory index");

    expect(await screen.findByTestId("recall-index-panel")).toBeTruthy();
    await waitFor(() => {
      expect(recall.read).toHaveBeenCalledWith(scopeA, 1);
    });
  });

  it("does not turn an accepted recall request into a result", async () => {
    const user = userEvent.setup();
    let reads = 0;
    const recall = recallActions({
      read: vi.fn(async () => {
        reads += 1;

        return reads === 1
          ? { ok: true as const, status: status({ build: buildView({ phase: "completed" }) }) }
          : {
              ok: true as const,
              status: status({ build: buildView({ phase: "running", processedChunks: 3 }) }),
            };
      }),
    });

    renderPage(injection({ actions: { main: mainActions(), recall } }));
    await openRoute("Memory index");

    // The completed build is drawn as the engine's report, with its caveat.
    expect((await screen.findByTestId("recall-build-reported")).textContent).toContain(
      "completion is not a claim that every conversation was indexed",
    );

    await user.click(screen.getByTestId("recall-build-button"));

    expect(recall.build).toHaveBeenCalledWith(scopeA, { full: false }, 1);

    // The request was accepted, but the drawn phase is the re-read's: running.
    expect(await screen.findByText("Running")).toBeTruthy();
    expect(screen.queryByText("Completed")).toBeNull();
    expect(screen.getByTestId("recall-notice").textContent).toContain(
      "Progress below comes from the status read",
    );
  });

  it("keeps the hidden-record reader read-only and bound to the injected agent", async () => {
    const user = userEvent.setup();
    const hidden = hiddenActions();

    renderPage(injection({ actions: { main: mainActions(), hidden } }));
    await openRoute("Hidden records");

    const section = await screen.findByTestId("settings-page-hidden");
    await user.click(within(section).getByTestId("hidden-record-item"));

    await waitFor(() => {
      expect(hidden.read).toHaveBeenCalledWith("agent-a", "conversation-hidden-1", 1);
    });

    expect(await screen.findByTestId("hidden-transcript")).toBeTruthy();
    expect(screen.getByText("A hidden record, read-only.")).toBeTruthy();

    // Read-only is structural: there is no input and no verb to send, approve or
    // unhide anything, in the section or in the actions the page is given.
    expect(within(section).queryByRole("textbox")).toBeNull();
    expect(
      within(section).queryByRole("button", { name: /send|approve|deny|allow|hide|unhide/i }),
    ).toBeNull();
    expect(Object.keys(hidden).sort()).toEqual(["list", "read"]);
  });

  it("draws no route for a capability the host does not offer", async () => {
    renderPage(injection({ actions: { main: mainActions() } }));

    expect(await screen.findByTestId("settings-main-providers")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Memory index" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Hidden records" })).toBeNull();
    expect(screen.queryByTestId("recall-index-panel")).toBeNull();
    expect(screen.queryByTestId("hidden-records-panel")).toBeNull();
  });

  it("keeps the pair-dependent routes and says a conversation is needed", async () => {
    const main = mainActions();
    renderPage(
      injection({
        actions: { main, recall: recallActions(), hidden: hiddenActions() },
        scope: null,
      }),
    );

    // The routes exist, because they are what the page will show once a
    // conversation is open, and their content says so.
    await openRoute("Memory index");
    expect(await screen.findByText("Open a conversation to view these settings.")).toBeTruthy();

    await openRoute("Execution");
    expect(screen.getByText("Open a conversation to view these settings.")).toBeTruthy();
    expect(main.readSession).not.toHaveBeenCalled();
    expect(main.readProviders).toHaveBeenCalledTimes(1);
  });

  it("re-reads the mounted route when the connection generation moves", async () => {
    const recall = recallActions();
    const hidden = hiddenActions();
    const main = mainActions();

    const view = renderPage(injection({ actions: { main, recall, hidden } }));
    await openRoute("Memory index");

    await waitFor(() => {
      expect(recall.read).toHaveBeenCalledWith(scopeA, 1);
    });

    // Same pair, new connection: the route stays mounted and asks again with the
    // host's new number.
    view.rerender(page(injection({ actions: { main, recall, hidden }, generation: 2 })));

    await waitFor(() => {
      expect(recall.read).toHaveBeenCalledWith(scopeA, 2);
    });
    // The old number is never reused for a new question.
    expect(recall.read).not.toHaveBeenCalledWith(scopeA, 3);
  });

  it("reads at the host's zero generation instead of waiting for a bump", async () => {
    // The desktop's counter starts at zero and its transport refuses a
    // generation it never issued, so zero is a real generation rather than "no
    // counter". Mapping it away would leave the page reading at a number the
    // host never sent.
    const main = mainActions();

    renderPage(injection({ actions: { main }, generation: 0 }));
    await openRoute("Execution");

    await waitFor(() => {
      expect(main.readSession).toHaveBeenCalledWith({ scope: scopeA, generation: 0 });
    });
  });

  it("re-reads when the host moves the pair, and drops the answer for the pair it left", async () => {
    const user = userEvent.setup();
    const requests: SessionReadRequest[] = [];
    const resolvers: ((value: Settled<SessionReading>) => void)[] = [];
    const readSession = vi.fn(
      (request: SessionReadRequest) =>
        new Promise<Settled<SessionReading>>((resolve) => {
          requests.push(request);
          if (requests.length === 1) resolvers.push(resolve);
          else resolve(ok(readingFor(request, "/work/b")));
        }),
    );
    const main = mainActions({ readSession });
    const view = renderPage(injection({ actions: { main }, scope: scopeA, generation: 1 }));

    await openRoute("Execution", user);

    await waitFor(() => {
      expect(requests).toHaveLength(1);
    });
    expect(requests[0]).toEqual({ scope: scopeA, generation: 1 });

    view.rerender(page(injection({ actions: { main }, scope: scopeB, generation: 1 })));

    await waitFor(() => {
      expect(requests).toHaveLength(2);
    });
    // The pair moved but the host's counter did not, and the host refuses a
    // generation it never issued, so the second question is stamped with the
    // host's number. The route is rebound to the new pair and re-read.
    expect(requests[1]).toEqual({ scope: scopeB, generation: 1 });

    expect(await screen.findByText("/work/b")).toBeTruthy();

    // The answer to the question the reader left arrives after the route was
    // rebound. It belongs to a component that is gone and must not replace what
    // is on screen.
    resolvers[0]?.(ok(readingFor(requests[0] as SessionReadRequest, "/work/a")));

    await waitFor(() => {
      expect(screen.getByText("/work/b")).toBeTruthy();
    });
    expect(screen.queryByText("/work/a")).toBeNull();
  });

  it("offers the delivered tier editor from the shared pack when the engine unlocks it", async () => {
    const main = mainActions({
      readSession: vi.fn(async (request: SessionReadRequest) =>
        ok(readingFor(request, "/work/a", "unlocked")),
      ),
    });

    renderPage(injection({ actions: { main } }));
    await openRoute("Execution");

    // The shared product pack carries the canonical editor sentences, so a shell
    // that supplies nothing still offers the tier — and the safety gate (the
    // engine's lock and the confirmation) stays in the delivered body.
    const editor = await screen.findByTestId("settings-main-mode-editor");
    expect(within(editor).getByRole("radiogroup", { name: "Permission level" })).toBeTruthy();
    expect(screen.queryByTestId("settings-main-mode-readonly")).toBeNull();
  });

  it("keeps the tier read-only when the engine reports a lock", async () => {
    const main = mainActions({
      readSession: vi.fn(async (request: SessionReadRequest) =>
        ok(readingFor(request, "/work/a", "locked")),
      ),
    });

    renderPage(injection({ actions: { main } }));
    await openRoute("Execution");

    // The editor wording is present, and the control is still not drawn: the
    // engine's own lock decides, not the pack.
    expect(await screen.findByTestId("settings-main-permission-mode")).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByTestId("settings-main-mode-readonly")).toBeTruthy();
    });
    expect(screen.queryByTestId("settings-main-mode-editor")).toBeNull();
  });

  it("keeps the tier read-only when the host's pack omits the editor wording", async () => {
    const main = mainActions({
      readSession: vi.fn(async (request: SessionReadRequest) =>
        ok(readingFor(request, "/work/a", "unlocked")),
      ),
    });

    // The conservative pack is what a host gets from
    // `resolveSettingsPageCopy(undefined)`; it is editor-free by construction.
    renderPage(injection({ actions: { main }, copy: DEFAULT_SETTINGS_PAGE_COPY }));
    await openRoute("Execution");

    expect(await screen.findByTestId("settings-main-permission-mode")).toBeTruthy();
    expect(screen.getByTestId("settings-main-mode-readonly").textContent).toBe(
      DEFAULT_SETTINGS_PAGE_COPY.permissionReadOnly,
    );
    expect(screen.queryByTestId("settings-main-mode-editor")).toBeNull();

    // The sentence names what this view does, and does not claim the level is
    // final or that the read-only presentation is the whole permission surface.
    expect(DEFAULT_SETTINGS_PAGE_COPY.permissionReadOnly).toMatch(/this view/i);
    expect(DEFAULT_SETTINGS_PAGE_COPY.permissionReadOnly).not.toMatch(
      /permanent|never|cannot|complete|final|no way/i,
    );
  });

  it("hands a host's tier wording and write verb straight to the delivered body", async () => {
    const user = userEvent.setup();
    const main = mainActions({
      readSession: vi.fn(async (request: SessionReadRequest) =>
        ok(readingFor(request, "/work/a", "unlocked")),
      ),
    });
    const copy = {
      ...DEFAULT_SETTINGS_PAGE_COPY,
      permissionModeEditor: {
        apply: "Apply tier",
        applying: "Applying",
        allowAllWarning: "This answers every tool request without asking.",
        allowAllConfirm: "Allow everything",
        labels: {
          strict: "Strict",
          standard: "Standard",
          acceptEdits: "Accept edits",
          unrestricted: "Allow everything",
        },
      },
    };

    renderPage(injection({ actions: { main }, copy, generation: 3 }));
    await openRoute("Execution");

    const editor = await screen.findByTestId("settings-main-mode-editor");
    // The read-only row is gone because the host offered the wording: the page
    // passed both the copy and the action through without a decision of its own.
    expect(screen.queryByTestId("settings-main-mode-readonly")).toBeNull();

    await user.click(within(editor).getByRole("radio", { name: /Strict/ }));
    await user.click(within(editor).getByRole("button", { name: "Apply tier" }));

    expect(main.writePermissionMode).toHaveBeenCalledWith({
      scope: scopeA,
      generation: 3,
      mode: "strict",
    });
  });

  it("draws the host's engine section as the engine route, and only there", async () => {
    renderPage(
      injection({
        engineSection: <section data-testid="host-home">Engine directory control</section>,
      }),
    );

    expect(await screen.findByTestId("settings-main-providers")).toBeTruthy();
    expect(screen.queryByTestId("host-home")).toBeNull();

    await openRoute("Engine home");

    expect(await screen.findByTestId("host-home")).toBeTruthy();
    expect(screen.queryByTestId("settings-main-providers")).toBeNull();
    expect(screen.queryByTestId("settings-main-session")).toBeNull();
  });

  it("draws the autostart block on the engine route beside the host's section", async () => {
    const autostart = autostartActions();
    renderPage(
      injection({
        actions: {
          main: mainActions(),
          recall: recallActions(),
          hidden: hiddenActions(),
          autostart,
        },
        autostartScope: "home-a:1",
        engineSection: <section data-testid="host-home">Engine directory control</section>,
      }),
    );

    expect(await screen.findByTestId("settings-main-providers")).toBeTruthy();
    expect(screen.queryByTestId("settings-autostart")).toBeNull();

    await openRoute("Engine home");

    expect(await screen.findByTestId("settings-autostart")).toBeTruthy();
    expect(screen.getByTestId("host-home")).toBeTruthy();
    expect(autostart.readAutostartState).toHaveBeenCalledTimes(1);
  });

  it("does not offer the engine route when the host supplies no engine section", async () => {
    renderPage(injection());

    expect(await screen.findByTestId("settings-main-providers")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Engine home" })).toBeNull();
  });

  it("keeps one scroll region and a usable navigation in a narrow panel", async () => {
    renderPage(injection());

    // Exactly one element is the page's scroll region; the body's own scroller
    // is switched off inside the layout by the stylesheet. The navigation
    // sections are named groups, not scrollers.
    const scroll = screen.getByTestId("settings-scroll");
    expect(scroll.getAttribute("role")).toBe("region");
    expect(document.querySelectorAll(".hz-settings-layout__scroll")).toHaveLength(1);
    expect(within(scroll).getByTestId("settings-main-providers")).toBeTruthy();
    // A body scroller inside the layout would be a second scroll region.
    expect(SETTINGS_PAGE_CSS).toMatch(
      /\.hz-settings-layout__content \.hz-settings-main \{[\s\S]*?overflow-y: visible/,
    );

    // The narrow arrangement is a container query on the layout's container: the
    // navigation becomes a wrapping strip with no scroller of its own, and the
    // content keeps the only scroll region.
    const container = screen.getByTestId("settings-page").closest(".hz-settings-layout-container");
    expect(container).not.toBeNull();
    expect(SETTINGS_PAGE_CSS).toContain(".hz-settings-layout-container");
    expect(SETTINGS_PAGE_CSS).toContain("container-type: inline-size");
    expect(SETTINGS_PAGE_CSS).toMatch(/@container \(max-width: 40rem\)/);
    expect(SETTINGS_PAGE_CSS).toMatch(
      /@container \(max-width: 40rem\)[\s\S]*?grid-template-columns: minmax\(0, 1fr\)/,
    );
    expect(SETTINGS_PAGE_CSS).toMatch(
      /@container \(max-width: 40rem\)[\s\S]*?\.hz-settings-layout__nav \{[\s\S]*?overflow: visible/,
    );
  });

  it("uses the shared default wording when the host supplies none", async () => {
    renderPage(injection());

    expect(await screen.findByRole("heading", { name: "Providers" })).toBeTruthy();
    expect((await screen.findByTestId("settings-main-providers")).textContent).toContain(
      "Saved connections",
    );
  });

  it("fails loudly when no injection is mounted above it", () => {
    expect(() => render(<SettingsPage />)).toThrow(/SettingsPageProvider/);
  });
});
