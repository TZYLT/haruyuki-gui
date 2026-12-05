/**
 * The page command: what it offers, and what it opens.
 *
 * The editor is a double, not a running window. The command's whole input from
 * the editor is a quick pick answer and the argument the palette or a tree row
 * passes it, so recording those two is the whole fixture. The one behaviour these
 * cases exist for is that the id the picker lists and the id the shell opens are
 * the same value: a list of labels with no page behind them would be a menu that
 * opens nothing.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator } from "@haruyuki/ui";

/** One row the picker drew, as the test double hands it back. */
type DrawnRow = { readonly label: string; readonly description?: string; readonly pageId: string };

/**
 * The editor side this file installs in place of `vscode`.
 *
 * Module-scoped and hoisted so the `vi.mock` factory can reach it before the
 * module under test is imported from it.
 */
const editor = vi.hoisted(() => ({
  /** Command id -> handler, as `registerCommand` wired them. */
  handlers: new Map<string, (...args: never[]) => unknown>(),
  /** What the next quick pick answers; `undefined` means the user dismissed it. */
  answer: undefined as unknown,
  /** Every quick pick the command opened, in order. */
  picks: [] as { items: readonly unknown[]; options: unknown }[],

  reset(): void {
    editor.handlers.clear();
    editor.answer = undefined;
    editor.picks.length = 0;
  },
}));

vi.mock("vscode", () => ({
  window: {
    async showQuickPick(items: readonly unknown[], options?: unknown) {
      editor.picks.push({ items, options });

      return editor.answer;
    },
  },
  commands: {
    registerCommand(id: string, handler: (...args: never[]) => unknown) {
      editor.handlers.set(id, handler);

      return { dispose: () => undefined };
    },
  },
}));

import { COMMAND_OPEN_PAGE } from "../../shared/channels.js";
import { PANEL_PAGE_DECLARATIONS } from "../../shared/panel-pages.js";
import type { ShellLog } from "../log.js";
import { createOpenPageCommand } from "../open-page-command.js";

/** A log that records nothing and reports nothing dropped. */
function quietLog(): ShellLog & { readonly events: [string, unknown][] } {
  const events: [string, unknown][] = [];

  return {
    events,
    write: () => undefined,
    event: (code, fields) => {
      events.push([code, fields]);
    },
    failure: () => undefined,
    show: () => undefined,
    droppedLines: 0,
  };
}

/** Invoke the registered command with one optional argument. */
async function invoke(argument?: unknown): Promise<void> {
  const handler = editor.handlers.get(COMMAND_OPEN_PAGE);

  if (handler === undefined) throw new Error("the page command was not registered");

  if (argument === undefined) await handler();
  else await handler(argument as never);
}

describe("the page command", () => {
  beforeEach(() => {
    editor.reset();
  });

  it("offers every declared page and opens the one picked", async () => {
    const open = vi.fn();
    const t = createTranslator("en");

    createOpenPageCommand({ locale: "en", open });

    editor.answer = { label: t("page.context.title"), description: "context", pageId: "context" };

    await invoke();

    const rows = editor.picks[0]?.items as readonly DrawnRow[];
    const options = editor.picks[0]?.options as { title?: string } | undefined;

    expect(rows.map((row) => row.pageId)).toEqual(PANEL_PAGE_DECLARATIONS.map((page) => page.id));
    expect(rows.map((row) => row.label)).toContain(t("page.context.title"));
    // The two declared pages are offered by the default table too: their bodies
    // are mounted with the registry, so a row here opens a page that draws a
    // statement rather than the unknown-page placeholder.
    expect(rows.map((row) => row.label)).toContain(t("page.search.title"));
    expect(rows.map((row) => row.label)).toContain(t("page.schedule.title"));
    // The picker is named in the catalogue's own vocabulary rather than by a
    // literal that would be the one English word in a translated editor.
    expect(options?.title).toBe(t("page.frame.tray.label"));
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith("context", {});
  });

  it("opens the page a sidebar row names without drawing the picker", async () => {
    const open = vi.fn();

    createOpenPageCommand({ locale: "en", open });

    await invoke("context");

    // The row already answered "which page": a picker here would make the one
    // click into two.
    expect(editor.picks).toHaveLength(0);
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith("context", {});
  });

  it("opens nothing when the picker is dismissed", async () => {
    const open = vi.fn();

    createOpenPageCommand({ locale: "en", open });

    editor.answer = undefined;

    await invoke();

    expect(open).not.toHaveBeenCalled();
  });

  it("refuses an id this build does not offer instead of guessing", async () => {
    const open = vi.fn();
    const log = quietLog();

    createOpenPageCommand({ locale: "en", open, log });

    // `terminal` is a catalogue id, but this build registers no body for it, so
    // opening it would draw the unknown-page placeholder under a name the caller
    // asked for.
    await invoke("terminal");

    expect(open).not.toHaveBeenCalled();
    expect(editor.picks).toHaveLength(0);
    expect(log.events.map(([code]) => code)).toContain("OPEN_PAGE_REFUSED");
  });

  it("opens each declared page by id, without drawing the picker", async () => {
    for (const pageId of ["search", "schedule"] as const) {
      editor.reset();

      const open = vi.fn();

      createOpenPageCommand({ locale: "en", open });

      await invoke(pageId);

      expect(editor.picks, pageId).toHaveLength(0);
      expect(open, pageId).toHaveBeenCalledWith(pageId, {});
    }
  });

  it("opens a page a document asked for, at the place its params name", async () => {
    const open = vi.fn();

    createOpenPageCommand({ locale: "en", open });

    // A document cannot create an editor tab, so it posts a request and the
    // extension side answers it here. The params are the half that says where
    // inside the page the reader asked to be.
    await invoke({
      kind: "page.open",
      pageId: "context",
      params: { conversationId: "conv-1", section: "usage" },
    });

    expect(editor.picks).toHaveLength(0);
    expect(open).toHaveBeenCalledWith("context", { conversationId: "conv-1", section: "usage" });
  });

  it("refuses a request naming a page this build does not offer", async () => {
    const open = vi.fn();
    const log = quietLog();

    createOpenPageCommand({ locale: "en", open, log });

    await invoke({ kind: "page.open", pageId: "terminal", params: {} });

    // One refusal for both doors: a request is checked against the same table a
    // palette pick is, so a document cannot open a page the picker would not
    // offer.
    expect(open).not.toHaveBeenCalled();
    expect(log.events.map(([code]) => code)).toContain("OPEN_PAGE_REFUSED");
  });

  it("refuses a request whose params is not a record", async () => {
    const open = vi.fn();
    const log = quietLog();

    createOpenPageCommand({ locale: "en", open, log });

    await invoke({ kind: "page.open", pageId: "context", params: ["section"] });

    // A params list is not a params record: reading it as one would hand the
    // page a shape its contract never promised.
    expect(open).not.toHaveBeenCalled();
    expect(log.events.map(([code]) => code)).toContain("OPEN_PAGE_REFUSED");
  });

  it("refuses params JSON cannot carry, under its own code", async () => {
    const open = vi.fn();
    const log = quietLog();

    createOpenPageCommand({ locale: "en", open, log });

    // The command is reachable from another extension, so its argument is not
    // necessarily JSON. A cycle used to throw while the panel wrote the document,
    // where the failure named neither the page nor the params; here it is a
    // refusal, logged apart from an id this build does not offer.
    const params: Record<string, unknown> = {};
    params["self"] = params;

    await invoke({ kind: "page.open", pageId: "context", params });

    expect(open).not.toHaveBeenCalled();
    expect(log.events.map(([code]) => code)).toEqual(["OPEN_PAGE_PARAMS_UNSERIALIZABLE"]);
  });

  it("registers the command the palette reaches", () => {
    const disposable = createOpenPageCommand({ locale: "en", open: () => undefined });

    // The manifest comparison that this command is a declared, activating one
    // lives in the shared-constants suite, beside every other declared id.
    expect(editor.handlers.has(COMMAND_OPEN_PAGE)).toBe(true);

    disposable.dispose();
  });

  it("refuses an injected entry this build keeps but cannot draw, with its reason", async () => {
    const open = vi.fn();
    const log = quietLog();
    const unavailable = vi.fn();
    const reason = { code: "PAGE_SEARCH_UNAVAILABLE", reasonKey: "page.search.unavailable" };

    createOpenPageCommand({
      locale: "en",
      open,
      log,
      pages: [
        { id: "context", titleKey: "page.context.title", available: true },
        { id: "search", titleKey: "page.search.title", available: false, reason },
      ],
      unavailable,
    });

    await invoke("search");

    // The entry exists so the reader can be told why the feature is missing; it
    // must not open the unknown-page placeholder or a stand-in page instead.
    expect(open).not.toHaveBeenCalled();
    expect(editor.picks).toHaveLength(0);
    expect(unavailable).toHaveBeenCalledWith("search", reason);
    expect(log.events.map(([code]) => code)).toContain("OPEN_PAGE_UNAVAILABLE");
  });
});
