// @vitest-environment jsdom
/**
 * The terminal page inside the page surface.
 *
 * The terminal is the page that most obviously owns its own scrolling: it is a
 * fixed character grid that fits itself and scrolls its own buffer. What this
 * file pins is the seam that migration could break -- the page asks the surface
 * for `scroll="page"` (so the surface does not wrap the grid in a second
 * scroller), and the section around the panel still has a bounded height for the
 * terminal to measure itself against.
 *
 * The panel itself is stubbed. Its own tests already cover mounting xterm and the
 * keyboard path, and a second copy here would both duplicate that suite and need
 * a real xterm stylesheet, which this package cannot read under vitest. What is
 * under test is the page's shell, not the terminal.
 *
 * Each case imports the page module fresh so the module-scope wiring it uses is
 * back to "no shell has wired this yet"; the provider comes from the same fresh
 * import generation so React sees one context object, not two.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PageProps } from "@haruyuki/ui";

import type { TerminalPageWiring } from "../terminal-page.js";

/** What the stubbed panel was rendered with, one entry per render. */
const { panelProps } = vi.hoisted(() => ({ panelProps: [] as Record<string, unknown>[] }));

vi.mock("@haruyuki/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@haruyuki/ui")>();

  return {
    ...actual,
    TerminalPanel: (props: Record<string, unknown>) => {
      panelProps.push(props);

      return <div data-testid="terminal-panel" />;
    },
  };
});

/** The props a page instance receives; the wired case overrides only the id. */
const PAGE_PROPS: PageProps = {
  instanceId: "terminal-1",
  params: {},
  active: true,
  visible: true,
  setTitle: () => undefined,
  setBadge: () => undefined,
  openPage: () => "next",
  close: () => undefined,
};

/**
 * A wired transport whose directory and session the case chooses.
 *
 * @param overrides the fields this case cares about
 * @returns the wiring the page installs
 */
function wiringFor(overrides: Partial<TerminalPageWiring> = {}): TerminalPageWiring {
  return {
    send: async () => ({ ok: true }),
    router: null,
    subscribe: () => () => undefined,
    isReady: () => true,
    subscribeReady: () => () => undefined,
    engineScope: () => "engine-a",
    readWorkspaceDirectory: async () => "C:\\work\\project",
    session: () => null,
    ...overrides,
  };
}

/**
 * The props of the most recent panel render.
 *
 * @returns the record the page handed the panel
 */
function latestPanel(): Record<string, unknown> {
  const props = panelProps[panelProps.length - 1];

  if (props === undefined) throw new Error("the page never rendered a terminal panel");

  return props;
}

/**
 * The page source, as text.
 *
 * Read through `?raw` rather than a Node builtin: the renderer's import rules
 * forbid `node:fs`, and a raw import reads the same file the bundler ships.
 */
const PAGE_SOURCE: string =
  (
    import.meta as ImportMeta & {
      glob: (
        pattern: string[],
        options: { query: string; import: string; eager: true },
      ) => Record<string, string>;
    }
  ).glob(["../terminal-page.tsx"], { query: "?raw", import: "default", eager: true })[
    "../terminal-page.tsx"
  ] ?? "";

/**
 * Import the page and the provider from one fresh module generation.
 *
 * Resetting the registry also clears the page's module-scope wiring, which is
 * how each case starts from the unwired state rather than inheriting the
 * previous case's transport.
 *
 * @returns the UI module and the terminal page module
 */
async function loadFresh(): Promise<{
  ui: typeof import("@haruyuki/ui");
  page: typeof import("../terminal-page.js");
}> {
  vi.resetModules();

  const ui = await import("@haruyuki/ui");
  const page = await import("../terminal-page.js");

  return { ui, page };
}

/**
 * Render the page definition under a locale provider.
 *
 * @param ui the provider module from the same generation as the page
 * @param page the terminal page module
 * @param overrides page props this case changes
 * @returns the render result
 */
function renderTerminal(
  ui: typeof import("@haruyuki/ui"),
  page: typeof import("../terminal-page.js"),
  overrides: Partial<PageProps> = {},
) {
  const Component = page.terminalPage.component;

  return render(
    <ui.LocaleProvider locale="en">
      <Component {...PAGE_PROPS} {...overrides} />
    </ui.LocaleProvider>,
  );
}

/**
 * Read the surface body out of a render result.
 *
 * @param container the render container
 * @returns the body element
 */
function bodyOf(container: HTMLElement): HTMLElement {
  const body = container.querySelector<HTMLElement>(".hz-surface__body");

  if (body === null) throw new Error("the terminal page rendered no surface body");

  return body;
}

describe("terminal page on the surface", () => {
  beforeEach(() => {
    panelProps.length = 0;
  });

  it("asks the surface for the page scroll policy and adds no second scroller", async () => {
    const { ui, page } = await loadFresh();
    const { container } = renderTerminal(ui, page);
    const surface = container.querySelector<HTMLElement>(".hz-surface");
    const body = bodyOf(container);

    expect(surface?.getAttribute("data-scroll")).toBe("page");
    expect(body.classList.contains("hz-surface__body--scroll")).toBe(false);
    expect(body.style.overflowY).toBe("");
    expect(screen.getByRole("heading", { level: 1, name: "Terminal" })).toBeDefined();
  });

  it("explains a missing bridge instead of mounting a terminal", async () => {
    const { ui, page } = await loadFresh();
    const { container } = renderTerminal(ui, page);

    expect(
      screen.getByText("The terminal is unavailable because the shell bridge is not connected."),
    ).toBeDefined();
    expect(container.querySelector(".hz-terminal-page--unwired")).not.toBeNull();
    expect(screen.queryByTestId("terminal-panel")).toBeNull();
  });

  it("gives the wired terminal a bounded box inside the page body", async () => {
    const { ui, page } = await loadFresh();

    page.wireTerminalPage(wiringFor());

    const { container } = renderTerminal(ui, page);
    const wrapper = container.querySelector<HTMLElement>(".hz-terminal-page");

    await waitFor(() => expect(latestPanel().autoStart).toBe(true));

    expect(screen.getByTestId("terminal-panel")).toBeDefined();
    expect(wrapper).not.toBeNull();
    expect(wrapper?.classList.contains("hz-terminal-page--unwired")).toBe(false);
    // The surface body is bounded but is not itself the terminal's box; without
    // this the section shrinks to its content, which a canvas-only terminal is.
    expect(wrapper?.style.height).toBe("100%");
    expect(wrapper?.querySelector("[data-testid='terminal-panel']")).not.toBeNull();
  });

  it("hands the panel the engine scope the shell publishes, so an owed kill is keyed to one engine", async () => {
    // A terminal id repeats across homes and engine restarts; the scope is what
    // keeps one home's close from withdrawing another home's kill.
    const { ui, page } = await loadFresh();

    page.wireTerminalPage(wiringFor({ engineScope: () => "home\\u00007" }));
    renderTerminal(ui, page);

    await waitFor(() => expect(latestPanel().autoStart).toBe(true));

    const scope = latestPanel()["engineScope"];

    expect(typeof scope).toBe("function");
    expect((scope as () => string)()).toBe("home\\u00007");
  });

  it("names no host container and sets no scroll rule of its own", () => {
    // Comments may explain the contract; only statements are scanned, so the
    // note about the same page running in another shell cannot fail the rule.
    const code = PAGE_SOURCE.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

    expect(code).not.toBe("");
    expect(code).not.toMatch(/\bdockview\b/i);
    expect(code).not.toMatch(/\bvscode\b/i);
    expect(code).not.toMatch(/\boverflow(?:-[xy])?\s*:/);
  });
});

describe("terminal page: the directory the shell starts", () => {
  beforeEach(() => {
    panelProps.length = 0;
  });

  it("hands the panel the session's working directory before anything spawns", async () => {
    // This is the whole point of the resolution step: the spawn body's `cwd` is
    // the panel's `cwd` prop at the moment it starts, so the prop has to be there
    // first. A prop that arrives after the auto-start would be too late.
    const { ui, page } = await loadFresh();

    page.wireTerminalPage(wiringFor({ readWorkspaceDirectory: async () => "C:\\work\\project" }));
    renderTerminal(ui, page);

    await waitFor(() => expect(latestPanel().cwd).toBe("C:\\work\\project"));
    expect(latestPanel().autoStart).toBe(true);
  });

  it("mounts the panel first and starts it once the directory is known", async () => {
    const { ui, page } = await loadFresh();
    let answer: (directory: string | null) => void = () => undefined;

    page.wireTerminalPage(
      wiringFor({
        readWorkspaceDirectory: () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      }),
    );
    renderTerminal(ui, page);

    // The emulator is ready before the answer arrives; only the shell waits.
    expect(screen.getByTestId("terminal-panel")).toBeDefined();
    expect(latestPanel().autoStart).toBe(false);
    expect(latestPanel()).not.toHaveProperty("cwd");

    await act(async () => {
      answer("J:\\repo");
    });

    expect(latestPanel().cwd).toBe("J:\\repo");
    expect(latestPanel().autoStart).toBe(true);
  });

  it("starts without a directory when the shell cannot name one", async () => {
    // No bridge, no bound session, or a refused read: the terminal still works and
    // starts where the engine starts. A missing directory is not a dead panel.
    const { ui, page } = await loadFresh();

    page.wireTerminalPage(wiringFor({ readWorkspaceDirectory: async () => null }));
    renderTerminal(ui, page);

    await waitFor(() => expect(latestPanel().autoStart).toBe(true));
    expect(latestPanel()).not.toHaveProperty("cwd");
  });
});

describe("terminal page: the keyboard and the new-terminal action", () => {
  beforeEach(() => {
    panelProps.length = 0;
  });

  it("passes the tab's active flag, so a background terminal takes no keyboard", async () => {
    const { ui, page } = await loadFresh();

    page.wireTerminalPage(wiringFor());
    renderTerminal(ui, page, { active: false });

    await waitFor(() => expect(latestPanel().active).toBe(false));
  });

  it("opens a new terminal for this tab's session from the page's own action", async () => {
    const openPage = vi.fn((_pageId: string, _params?: Record<string, unknown>) => "next");
    const { ui, page } = await loadFresh();

    page.wireTerminalPage(
      wiringFor({
        session: () => ({ agentId: "agent-1", conversationId: "conversation-9" }),
      }),
    );
    renderTerminal(ui, page, { openPage });

    await waitFor(() => expect(latestPanel().autoStart).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Spawn terminal" }));

    expect(openPage).toHaveBeenCalledTimes(1);

    const [pageId, params] = openPage.mock.calls[0] ?? [];

    expect(pageId).toBe("terminal");
    expect(params?.agentId).toBe("agent-1");
    expect(params?.conversationId).toBe("conversation-9");
    expect(typeof params?.terminal).toBe("string");
    expect(params?.terminal).not.toBe("");
  });

  it("keeps the session a restored tab was saved with, and mints a distinct token per new tab", async () => {
    const openPage = vi.fn((_pageId: string, _params?: Record<string, unknown>) => "next");
    const { ui, page } = await loadFresh();

    // The saved session wins over whatever the window shows now: the tab belongs
    // to the conversation it was opened for, and a restore must not silently
    // re-home the terminal.
    page.wireTerminalPage(
      wiringFor({
        session: () => ({ agentId: "other-agent", conversationId: "other-conversation" }),
      }),
    );
    renderTerminal(ui, page, {
      openPage,
      params: { agentId: "agent-1", conversationId: "conversation-9", terminal: "saved-token" },
    });

    const button = screen.getByRole("button", { name: "Spawn terminal" });

    fireEvent.click(button);
    fireEvent.click(button);

    expect(openPage).toHaveBeenCalledTimes(2);

    const first = openPage.mock.calls[0]?.[1];
    const second = openPage.mock.calls[1]?.[1];

    expect(first?.agentId).toBe("agent-1");
    expect(first?.conversationId).toBe("conversation-9");
    expect(second?.terminal).not.toBe(first?.terminal);
    expect(first?.terminal).not.toBe("saved-token");
  });
});

describe("terminal page registration", () => {
  it("allows several terminals and keys each saved one by its session", async () => {
    const { page } = await loadFresh();
    const definition = page.terminalPage;
    const keyOf = definition.instanceKey;

    if (keyOf === undefined) throw new Error("the terminal page declares no instance key");

    expect(definition.allowMultiple).toBe(true);
    expect(keyOf({})).toBeNull();
    expect(keyOf({ terminal: "t-1" })).toBe(keyOf({ terminal: "t-1" }));
    expect(keyOf({ terminal: "t-1" })).not.toBe(keyOf({ terminal: "t-2" }));
    expect(
      keyOf({ agentId: "agent-1", conversationId: "conversation-9", terminal: "t-1" }),
    ).not.toBe(keyOf({ agentId: "agent-1", conversationId: "conversation-8", terminal: "t-1" }));
  });

  it("declares the terminal capability and offers a reachable variant for a host that lacks the table", async () => {
    // The definition states what the page needs; the dock's capability table is
    // what decides whether it is registered. The variant exists because this
    // build's table does not advertise a terminal yet, and the entry point must
    // not disappear from a shell that ships one.
    const { page } = await loadFresh();
    const variant = page.terminalPageWithoutRequirement();

    expect(page.terminalPage.requires).toEqual(["terminal"]);
    expect(variant.requires).toEqual([]);
    expect(variant.id).toBe(page.terminalPage.id);
    expect(variant.component).toBe(page.terminalPage.component);
  });
});
