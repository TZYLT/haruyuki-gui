// @vitest-environment jsdom
/**
 * Where a settings entry lands.
 *
 * The page is reachable from more than the tab strip: a configuration command or
 * a native entry that already has a settings home opens this page and asks for
 * one of its routes. What these tests protect is the part of that path the page
 * and its layout own -- a checked request, one landing per entry, no landing
 * into a hidden page, no pull-back after the reader navigates on their own, and
 * a persisted params record that names no route here rendering instead of
 * throwing. The command-to-request mapping and the shells' own entry points are
 * host work; the page is drawn through `SettingsPageProvider` exactly as a shell
 * mounts it, so a change that only works when the page is rendered directly
 * fails here.
 */

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import type {
  AgentRow,
  AllowAllNoticeState,
  ModelEntry,
  ProviderRow,
  SessionCwdWriteRequest,
  SessionModeWriteRequest,
  SessionReading,
  SessionReadRequest,
  SessionScope,
  SessionToolsetWriteRequest,
  SettingsMainActions,
  Settled,
} from "../settings-main/index.js";

import type { SettingsPageInjection } from "./contract.js";
import { SettingsPageProvider } from "./provider.js";
import {
  SettingsPage,
  settingsLocationFromParams,
  settingsPage,
  type SettingsPageParams,
} from "./settings-page.js";
import { SettingsLayout } from "./settings-layout.js";

const scope: SessionScope = { agentId: "agent-a", conversationId: "conversation-1" };

const provider: ProviderRow = {
  id: "deepseek",
  displayName: "DeepSeek",
  fields: [{ key: "apiKey", secret: true, required: true }],
  configured: true,
  verification: "unchecked",
};

const model: ModelEntry = {
  handle: "deepseek/mock-echo-1",
  label: "Mock Echo",
  description: null,
};

const agent: AgentRow = { id: "agent-a", name: "Memo" };

/** A settled success, spelled once so every stub is the same shape. */
const ok = <T,>(value: T): Settled<T> => ({ ok: true, value });

/**
 * Build a session reading that answers the request that was asked.
 *
 * The delivered session machine drops a reading whose scope or generation does
 * not echo the request, so a fixture that did not echo them would leave the
 * route in `loading` and the test would pass for the wrong reason.
 *
 * @param request the request being answered
 * @returns the reading
 */
function readingFor(request: SessionReadRequest): SessionReading {
  return {
    scope: request.scope,
    generation: request.generation,
    permissionMode: "standard",
    permissionModeLock: "locked",
    rules: { state: "none" },
    cwd: "/work/a",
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
    readSession: vi.fn(async (request: SessionReadRequest) => ok(readingFor(request))),
    writeCwd: vi.fn(async (request: SessionCwdWriteRequest) => ok(readingFor(request))),
    writeToolset: vi.fn(async (request: SessionToolsetWriteRequest) => ok(readingFor(request))),
    writePermissionMode: vi.fn(async (request: SessionModeWriteRequest) =>
      ok({ ...readingFor(request), permissionMode: request.mode }),
    ),
    openComposer: vi.fn(),
    ...overrides,
  };
}

function injection(overrides: Partial<SettingsPageInjection> = {}): SettingsPageInjection {
  return {
    actions: { main: mainActions() },
    scope,
    generation: 1,
    ...overrides,
  };
}

/**
 * Draw the page as a shell mounts it, optionally handing it frame props.
 *
 * @param value the host injection
 * @param params the persisted params the frame would pass
 * @param visible whether the panes container is on screen
 * @returns the render result
 */
function draw(
  value: SettingsPageInjection,
  params?: Partial<SettingsPageParams>,
  visible = true,
): ReturnType<typeof render> {
  return render(
    <LocaleProvider locale="en">
      <SettingsPageProvider value={value}>
        <SettingsPage {...(params === undefined ? {} : { params })} visible={visible} />
      </SettingsPageProvider>
    </LocaleProvider>,
  );
}

/**
 * Record what the page asked to bring into view.
 *
 * jsdom implements no layout and no `scrollIntoView`, so the landing is asserted
 * against a stand-in: which element was scrolled to is the fact the test needs.
 *
 * @returns the elements the page scrolled to, in call order
 */
function recordScrolls(): Element[] {
  const scrolled: Element[] = [];

  Element.prototype.scrollIntoView = function scrollIntoView(this: Element): void {
    scrolled.push(this);
  };

  return scrolled;
}

/** The route title, the element a landing is expected to focus. */
async function routeHeading(name: string): Promise<HTMLElement> {
  const drawn = await screen.findByRole("heading", { level: 1, name });

  return drawn;
}

beforeEach(() => {
  Element.prototype.scrollIntoView = function scrollIntoView(): void {};
});

describe("a settings entry landing on a route", () => {
  it("draws the requested route and puts its title in front of the reader", async () => {
    const scrolled = recordScrolls();
    const main = mainActions();

    draw(injection({ actions: { main } }), { section: "agents", request: "entry-1" });

    // The result is visible DOM: exactly the requested route is drawn, its
    // navigation item says it is the current page, and the route's own reads ran.
    expect(await screen.findByTestId("settings-route-agents")).toBeTruthy();
    expect(screen.queryByTestId("settings-route-providers")).toBeNull();
    const nav = screen.getByRole("navigation", { name: "Settings" });
    expect(
      within(nav).getByRole("button", { name: "Manage agents" }).getAttribute("aria-current"),
    ).toBe("page");
    expect(await screen.findByTestId("settings-main-agents")).toBeTruthy();

    // The reader's keyboard starts at the route title, and the page scrolled to
    // it, rather than at the page's first control.
    const heading = await routeHeading("Manage agents");
    expect(document.activeElement).toBe(heading);
    expect(scrolled).toEqual([heading]);
    // A script target, not a tab stop.
    expect(heading.getAttribute("tabindex")).toBe("-1");
  });

  it("lands on the execution route and draws the session it was asked for", async () => {
    const main = mainActions();

    draw(injection({ actions: { main } }), { section: "execution", request: "entry-2" });

    expect(await screen.findByTestId("settings-route-execution")).toBeTruthy();
    expect(await screen.findByTestId("settings-main-session")).toBeTruthy();
    expect(main.readSession).toHaveBeenCalledWith({ scope, generation: 1 });
    expect(document.activeElement).toBe(await routeHeading("Execution"));
  });

  it("focuses the working-directory control once the session reading populates it", async () => {
    const scrolled = recordScrolls();

    draw(injection(), { section: "execution", field: "cwd", request: "entry-cwd" });

    const field = await screen.findByTestId("settings-field-cwd");
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(scrolled.at(-1)).toBe(field);
  });

  it("draws a pair-dependent route without a pair and says what is missing", async () => {
    draw(injection({ scope: null }), { section: "execution", request: "entry-3" });

    expect(await screen.findByTestId("settings-route-execution")).toBeTruthy();
    expect(await screen.findByText("Open a conversation to view these settings.")).toBeTruthy();
  });

  it("lands on the engine route the host injected", async () => {
    draw(
      injection({
        engineSection: <section data-testid="host-home">Engine directory control</section>,
      }),
      { section: "engine", request: "entry-4" },
    );

    expect(await screen.findByTestId("settings-route-engine")).toBeTruthy();
    expect(await screen.findByTestId("host-home")).toBeTruthy();
    expect(screen.queryByTestId("settings-main-providers")).toBeNull();
  });
});

describe("a landing is one event, not a mode", () => {
  it("does not pull the reader back for the same request drawn again", async () => {
    const scrolled = recordScrolls();
    const user = userEvent.setup();
    const params: Partial<SettingsPageParams> = { section: "providers", request: "entry-1" };
    const view = draw(injection(), params);

    expect(await screen.findByTestId("settings-route-providers")).toBeTruthy();
    expect(scrolled).toHaveLength(1);

    // The reader navigates on their own; the request does not own them.
    const nav = screen.getByRole("navigation", { name: "Settings" });
    const agents = within(nav).getByRole("button", { name: "Manage agents" });
    await user.click(agents);
    expect(await screen.findByTestId("settings-route-agents")).toBeTruthy();

    // A re-render of the same request is the same event: it must not move them.
    view.rerender(
      <LocaleProvider locale="en">
        <SettingsPageProvider value={injection()}>
          <SettingsPage params={params} visible />
        </SettingsPageProvider>
      </LocaleProvider>,
    );
    expect(await screen.findByTestId("settings-route-agents")).toBeTruthy();
    expect(document.activeElement).toBe(agents);
    expect(scrolled).toHaveLength(1);
  });

  it("moves again when a second entry asks for the same route", async () => {
    const user = userEvent.setup();
    const value = injection();
    const view = draw(value, { section: "execution", request: "entry-1" });

    expect(await screen.findByTestId("settings-route-execution")).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "Settings" });
    await user.click(within(nav).getByRole("button", { name: "Providers" }));
    expect(await screen.findByTestId("settings-route-providers")).toBeTruthy();

    view.rerender(
      <LocaleProvider locale="en">
        <SettingsPageProvider value={value}>
          <SettingsPage params={{ section: "execution", request: "entry-2" }} visible />
        </SettingsPageProvider>
      </LocaleProvider>,
    );

    expect(await screen.findByTestId("settings-route-execution")).toBeTruthy();
    expect(document.activeElement).toBe(await routeHeading("Execution"));
  });

  it("lands on a different route when a new entry names it", async () => {
    const value = injection();
    const view = draw(value, { section: "agents", request: "entry-1" });

    expect(await screen.findByTestId("settings-route-agents")).toBeTruthy();

    view.rerender(
      <LocaleProvider locale="en">
        <SettingsPageProvider value={value}>
          <SettingsPage params={{ section: "execution", request: "entry-2" }} visible />
        </SettingsPageProvider>
      </LocaleProvider>,
    );

    expect(await screen.findByTestId("settings-route-execution")).toBeTruthy();
    expect(screen.queryByTestId("settings-route-agents")).toBeNull();
  });

  it("treats a plain open between two identical requests as a new entry", () => {
    const scrolled = recordScrolls();
    const value = injection();
    const params: Partial<SettingsPageParams> = { section: "execution", request: "entry-1" };
    const view = draw(value, params);

    expect(scrolled).toHaveLength(1);

    // The composer's bare `/settings` opens the page and names no route. It is
    // still a request, so the same entry afterwards is a new event even when the
    // shell reuses its token -- the reader asked twice.
    view.rerender(
      <LocaleProvider locale="en">
        <SettingsPageProvider value={value}>
          <SettingsPage params={{}} visible />
        </SettingsPageProvider>
      </LocaleProvider>,
    );
    expect(scrolled).toHaveLength(1);

    view.rerender(
      <LocaleProvider locale="en">
        <SettingsPageProvider value={value}>
          <SettingsPage params={params} visible />
        </SettingsPageProvider>
      </LocaleProvider>,
    );
    expect(scrolled).toHaveLength(2);
    expect(document.activeElement).toBe(document.querySelector(".hz-settings-layout__content h1"));
  });

  it("holds a request that arrives off screen until the page is shown", async () => {
    const scrolled = recordScrolls();
    const value = injection();
    const params: Partial<SettingsPageParams> = { section: "execution", request: "entry-1" };
    const view = draw(value, params, false);

    // Nothing moved while the reader could not see the page; the focus stayed
    // where the entry left it, and the drawn route is still the default.
    expect(await screen.findByTestId("settings-route-providers")).toBeTruthy();
    expect(scrolled).toEqual([]);
    expect(document.activeElement).toBe(document.body);

    view.rerender(
      <LocaleProvider locale="en">
        <SettingsPageProvider value={value}>
          <SettingsPage params={params} visible />
        </SettingsPageProvider>
      </LocaleProvider>,
    );

    expect(await screen.findByTestId("settings-route-execution")).toBeTruthy();
    expect(document.activeElement).toBe(await routeHeading("Execution"));
    expect(scrolled).toEqual([await routeHeading("Execution")]);
  });
});

describe("a request this build cannot serve", () => {
  it("leaves the page where it is for a route the host does not offer", async () => {
    // Recall is withheld by this host, so there is no route to land on. The
    // page still renders, stays on the route it draws and does not throw.
    draw(injection(), { section: "recall", request: "entry-1" });

    expect(await screen.findByTestId("settings-route-providers")).toBeTruthy();
    expect(screen.queryByTestId("settings-route-recall")).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  it("renders a persisted section name this build does not know", async () => {
    const read = settingsLocationFromParams({ section: "no-such-route" as never });
    expect(read).toEqual({ kind: "unknown", requested: "no-such-route" });

    draw(injection(), { section: "no-such-route" as never, request: "entry-1" });

    expect(await screen.findByTestId("settings-route-providers")).toBeTruthy();
    expect(document.activeElement).toBe(document.body);
  });
});

describe("reading a request out of persisted params", () => {
  it("names no instance, so a second entry focuses the page already open", () => {
    // The params describe a route, not a page instance: a location request must
    // never open a second settings tab, and the frame's rule for a null key is
    // to focus the instance that is already there.
    expect(settingsPage.allowMultiple).toBe(false);
    expect(settingsPage.instanceKey?.({ section: "agents", request: "entry-1" })).toBeNull();
  });

  it("reports no request when no route is named", () => {
    expect(settingsLocationFromParams(undefined)).toEqual({ kind: "none" });
    expect(settingsLocationFromParams({})).toEqual({ kind: "none" });
    expect(settingsLocationFromParams({ request: "entry-1" })).toEqual({ kind: "none" });
  });

  it("names the route and keeps the shell's token", () => {
    expect(settingsLocationFromParams({ section: "agents", request: "entry-7" })).toEqual({
      kind: "located",
      location: { section: "agents", request: "entry-7" },
    });
  });

  it("uses the route id as the request identity when the shell supplies no token", () => {
    // A shell that can only hand one request per params set still gets one
    // landing; a shell that can send the same route twice supplies a token.
    expect(settingsLocationFromParams({ section: "providers" })).toEqual({
      kind: "located",
      location: { section: "providers", request: "providers" },
    });
    expect(settingsLocationFromParams({ section: "providers", request: "  " })).toEqual({
      kind: "located",
      location: { section: "providers", request: "providers" },
    });
  });
});

describe("the layout's own reading of a location", () => {
  it("draws the first offered route until a location names another one", async () => {
    render(
      <LocaleProvider locale="en">
        <SettingsLayout
          pages={{ providers: <p data-testid="providers-body">A</p> }}
          agent={null}
          conversation={null}
        />
      </LocaleProvider>,
    );

    expect(await screen.findByTestId("settings-route-providers")).toBeTruthy();
    expect(document.activeElement).toBe(document.body);
  });

  it("selects the named route and lands on its title", async () => {
    render(
      <LocaleProvider locale="en">
        <SettingsLayout
          pages={{
            providers: <p data-testid="providers-body">A</p>,
            execution: <p data-testid="execution-body">B</p>,
          }}
          agent={null}
          conversation={null}
          landing={{
            request: "entry-1",
            location: { section: "execution", request: "entry-1" },
          }}
        />
      </LocaleProvider>,
    );

    expect(await screen.findByTestId("settings-route-execution")).toBeTruthy();
    expect(screen.queryByTestId("settings-route-providers")).toBeNull();
    expect(document.activeElement).toBe(await routeHeading("Execution"));
  });

  it("does not retry a route the host does not offer", async () => {
    render(
      <LocaleProvider locale="en">
        <SettingsLayout
          pages={{ providers: <p data-testid="providers-body">A</p> }}
          agent={null}
          conversation={null}
          landing={{
            request: "entry-1",
            location: { section: "agents", request: "entry-1" },
          }}
        />
      </LocaleProvider>,
    );

    expect(await screen.findByTestId("settings-route-providers")).toBeTruthy();
    expect(document.activeElement).toBe(document.body);
  });
});

describe("settings routes with optional engine actions", () => {
  it("reads key names for the provider scope after landing on Agent secrets", async () => {
    const readSecrets = vi.fn(async () => ok([{ key: "TOOL_KEY" }]));
    const applySecrets = vi.fn(async () => ok(["TOOL_KEY"]));
    draw(injection({ actions: { main: mainActions(), secrets: { readSecrets, applySecrets } } }), {
      section: "secrets",
      request: "from-composer",
    });

    expect(await screen.findByText("TOOL_KEY")).toBeTruthy();
    expect(document.activeElement).toBe(await routeHeading("Agent secrets"));
    expect(readSecrets).toHaveBeenCalledExactlyOnceWith(scope.agentId);
    expect(applySecrets).not.toHaveBeenCalled();
  });

  it("draws engine experiments only with its read and write actions", async () => {
    const readExperiments = vi.fn(async () => ok([]));
    const setExperiment = vi.fn(async () => ok([]));
    draw(
      injection({
        actions: { main: mainActions(), experiments: { readExperiments, setExperiment } },
      }),
      { section: "experiments", request: "from-composer" },
    );

    expect(await screen.findByText("This engine reports no experiments.")).toBeTruthy();
    expect(document.activeElement).toBe(await routeHeading("Experiments"));
    expect(readExperiments).toHaveBeenCalledExactlyOnceWith();
    expect(setExperiment).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Agent secrets" })).toBeNull();
  });
});
