/**
 * The page command: what it offers, and what it opens.
 *
 * The editor is a double, not a running window. The command's whole input from
 * the editor is a quick pick answer and the argument the palette or a tree row
 * passes it, so recording those two is the whole fixture. The one behaviour these
 * cases exist for is that the id the picker lists and the id the shell opens are
 * the same value: a list of labels with no page behind them would be a menu that
 * opens nothing.
 *
 * The last case reads the manifest from disk. Nothing but that comparison checks
 * that the command the code registers is a command the palette can reach, and a
 * palette entry with no activation event only works once something else has
 * started the shell.
 */

import { readFileSync } from "node:fs";
import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator } from "@haruyuki/ui";

/** `apps/vscode/src/host/__tests__` -> `apps/vscode`. */
const PACKAGE_DIR = path.resolve(import.meta.dirname, "..", "..", "..");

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

import { COMMAND_OPEN_PAGE, PANEL_PAGE_DECLARATIONS } from "../../shared/panel-pages.js";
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
    // The picker is named in the catalogue's own vocabulary rather than by a
    // literal that would be the one English word in a translated editor.
    expect(options?.title).toBe(t("page.frame.tray.label"));
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith("context");
  });

  it("opens the page a sidebar row names without drawing the picker", async () => {
    const open = vi.fn();

    createOpenPageCommand({ locale: "en", open });

    await invoke("context");

    // The row already answered "which page": a picker here would make the one
    // click into two.
    expect(editor.picks).toHaveLength(0);
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith("context");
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

  it("registers the command the manifest declares and activates it", () => {
    const manifest = JSON.parse(readFileSync(path.join(PACKAGE_DIR, "package.json"), "utf8")) as {
      activationEvents: string[];
      contributes: { commands: { command: string }[] };
    };

    const disposable = createOpenPageCommand({ locale: "en", open: () => undefined });

    expect(editor.handlers.has(COMMAND_OPEN_PAGE)).toBe(true);
    expect(manifest.contributes.commands.map((entry) => entry.command)).toContain(
      COMMAND_OPEN_PAGE,
    );
    expect(manifest.activationEvents).toContain(`onCommand:${COMMAND_OPEN_PAGE}`);

    disposable.dispose();
  });
});
