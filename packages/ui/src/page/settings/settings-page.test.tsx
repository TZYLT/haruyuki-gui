// @vitest-environment jsdom
/**
 * The assembling page, as a host and a reader meet it.
 *
 * What these tests protect is the part the delivered bodies cannot protect on
 * their own: that one injection binds the three sections to one pair, that a
 * pair change re-reads and drops the answer for the pair the reader left, that a
 * section whose capability is missing is absent rather than disabled, that the
 * recall body never turns an accepted request into a result, and that the
 * hidden-record reader stays read-only inside the composed page. The bodies'
 * internal wording is asserted where it is behavioural; everything else is left
 * to their own tests.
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

import { DEFAULT_SETTINGS_PAGE_COPY } from "./copy.js";
import type { SettingsPageInjection } from "./contract.js";
import { SettingsPageProvider } from "./provider.js";
import { SettingsPage } from "./settings-page.js";

const scopeA: SessionScope = { agentId: "agent-a", conversationId: "conversation-1" };
const scopeB: SessionScope = { agentId: "agent-b", conversationId: "conversation-2" };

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
  return { phase: "completed", processedChunks: 10, totalChunks: 10, failure: null, ...overrides };
}

function status(overrides: Partial<RecallStatusView> = {}): RecallStatusView {
  return {
    enabled: true,
    ready: true,
    backend: "builtin",
    model: "mock-embedding-v1",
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

describe("the assembled settings page", () => {
  it("opens only the selected desktop settings route and searches available providers", async () => {
    const user = userEvent.setup();
    const main = mainActions({
      readProviders: vi.fn(async () =>
        ok([
          provider,
          { ...provider, id: "anthropic", displayName: "Anthropic", configured: false },
          { ...provider, id: "bedrock", displayName: "AWS Bedrock", configured: false },
        ]),
      ),
    });
    renderPage(
      injection({
        presentation: "desktop",
        actions: { main },
        extraSection: <p>Engine directory control</p>,
      }),
    );

    expect(await screen.findByTestId("settings-main-provider-deepseek")).toBeTruthy();
    expect(main.readModels).not.toHaveBeenCalled();
    expect(main.readSession).not.toHaveBeenCalled();
    const add = screen.getByText("Add a provider");
    expect(add.closest("details")?.open).toBe(false);
    await user.click(add);
    await user.type(screen.getByRole("searchbox", { name: "Search providers" }), "anthr");
    expect(screen.getByTestId("settings-main-provider-anthropic")).toBeTruthy();
    expect(screen.queryByTestId("settings-main-provider-bedrock")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Execution" }));
    expect(screen.getByRole("heading", { name: "Execution" })).toBeTruthy();
    expect(screen.getByText("Conversation conversation-1 · agent-a")).toBeTruthy();
    await waitFor(() =>
      expect(main.readSession).toHaveBeenCalledWith({ scope: scopeA, generation: 1 }),
    );
    expect(screen.queryByTestId("settings-main-providers")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Engine home" }));
    expect(screen.getByText("Engine directory control")).toBeTruthy();
    expect(screen.queryByTestId("settings-main-session")).toBeNull();
  });

  it("draws the three delivered bodies from one injection", async () => {
    const recall = recallActions();
    const hidden = hiddenActions();

    renderPage(injection({ actions: { main: mainActions(), recall, hidden } }));

    expect(screen.getByTestId("settings-main")).toBeTruthy();
    expect(await screen.findByTestId("recall-index-panel")).toBeTruthy();
    expect(await screen.findByTestId("hidden-records-panel")).toBeTruthy();

    await waitFor(() => {
      expect(recall.read).toHaveBeenCalledWith(scopeA, 1);
      expect(hidden.list).toHaveBeenCalledWith("agent-a", 1);
    });

    // No composer is drawn here, and nothing in this page can send a turn.
    expect(screen.queryByTestId("composer-input")).toBeNull();
    expect(screen.queryByTestId("composer-send")).toBeNull();
  });

  it("hands the host's generation to the session read unchanged", async () => {
    const main = mainActions();

    renderPage(injection({ actions: { main }, generation: 4 }));

    await waitFor(() => {
      expect(main.readSession).toHaveBeenCalledWith({ scope: scopeA, generation: 4 });
    });
  });

  it("re-reads the mounted sections when the connection generation moves", async () => {
    const recall = recallActions();
    const hidden = hiddenActions();
    const main = mainActions();

    const view = renderPage(injection({ actions: { main, recall, hidden } }));

    await waitFor(() => {
      expect(recall.read).toHaveBeenCalledWith(scopeA, 1);
      expect(hidden.list).toHaveBeenCalledWith("agent-a", 1);
    });

    // Same pair, new connection: the page stays mounted and every section that
    // reads over the connection asks again with the host's new number.
    view.rerender(page(injection({ actions: { main, recall, hidden }, generation: 2 })));

    await waitFor(() => {
      expect(recall.read).toHaveBeenCalledWith(scopeA, 2);
      expect(hidden.list).toHaveBeenCalledWith("agent-a", 2);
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

    await waitFor(() => {
      expect(main.readSession).toHaveBeenCalledWith({ scope: scopeA, generation: 0 });
    });
  });

  it("omits a section whose capability the host does not offer", async () => {
    renderPage(injection({ actions: { main: mainActions() } }));

    expect(screen.getByTestId("settings-main")).toBeTruthy();
    expect(screen.queryByTestId("recall-index-panel")).toBeNull();
    expect(screen.queryByTestId("hidden-records-panel")).toBeNull();
    expect(screen.queryByTestId("settings-page-recall")).toBeNull();
    expect(screen.queryByTestId("settings-page-hidden")).toBeNull();
  });

  it("reads no pair and draws no pair section before a session is bound", async () => {
    const main = mainActions();

    renderPage(injection({ actions: { main }, scope: null }));

    expect(await screen.findByTestId("settings-main-session")).toBeTruthy();
    expect(screen.queryByTestId("recall-index-panel")).toBeNull();
    expect(screen.queryByTestId("hidden-records-panel")).toBeNull();
    expect(main.readSession).not.toHaveBeenCalled();
  });

  it("re-reads when the host moves the pair, and drops the answer for the pair it left", async () => {
    const requests: SessionReadRequest[] = [];
    const first: { resolve: (value: Settled<SessionReading>) => void }[] = [];
    const readSession = vi.fn(
      (request: SessionReadRequest) =>
        new Promise<Settled<SessionReading>>((resolve) => {
          requests.push(request);
          first.push({ resolve });
        }),
    );
    const main = mainActions({ readSession });
    const view = renderPage(injection({ actions: { main }, scope: scopeA, generation: 1 }));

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
    // host's number. The page invalidates the first question locally instead.
    expect(requests[1]).toEqual({ scope: scopeB, generation: 1 });

    first[1]?.resolve(ok(readingFor(requests[1] as SessionReadRequest, "/work/b")));
    expect(await screen.findByText("/work/b")).toBeTruthy();

    // The answer to the question the reader left arrives late. It must not
    // replace what is on screen, and the page must say that it was dropped.
    first[0]?.resolve(ok(readingFor(requests[0] as SessionReadRequest, "/work/a")));

    expect(await screen.findByTestId("settings-main-stale")).toBeTruthy();
    expect(screen.queryByText("/work/a")).toBeNull();
    expect(screen.getByText("/work/b")).toBeTruthy();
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

  it("offers the delivered tier editor from the shared pack when the engine unlocks it", async () => {
    const main = mainActions({
      readSession: vi.fn(async (request: SessionReadRequest) =>
        ok(readingFor(request, "/work/a", "unlocked")),
      ),
    });

    renderPage(injection({ actions: { main } }));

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

  it("draws a host's own section inside the page's one scroll region", async () => {
    renderPage(
      injection({
        extraSection: <section data-testid="host-home">Engine home</section>,
      }),
    );

    const extra = await screen.findByTestId("settings-page-extra");
    const pageRoot = screen.getByTestId("settings-page");

    expect(within(extra).getByTestId("host-home")).toBeTruthy();
    expect(extra.parentElement).toBe(pageRoot);
    // Last, so the delivered sections keep their reading order above it.
    expect(pageRoot.lastElementChild).toBe(extra);
  });

  it("draws no host section when the host supplies none", async () => {
    renderPage(injection());

    expect(await screen.findByTestId("settings-main")).toBeTruthy();
    expect(screen.queryByTestId("settings-page-extra")).toBeNull();
  });

  it("uses the shared default wording when the host supplies none", async () => {
    renderPage(injection());

    expect(
      await screen.findByRole("heading", { name: DEFAULT_SETTINGS_PAGE_COPY.settingsTitle }),
    ).toBeTruthy();
    expect(screen.getByTestId("settings-main-mode-readonly").textContent).toBe(
      DEFAULT_SETTINGS_PAGE_COPY.permissionReadOnly,
    );
  });

  it("fails loudly when no injection is mounted above it", () => {
    expect(() => render(<SettingsPage />)).toThrow(/SettingsPageProvider/);
  });
});
