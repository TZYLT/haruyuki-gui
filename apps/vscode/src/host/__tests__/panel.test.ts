/**
 * The panel host: one panel per page instance, one document each, one frame path
 * each.
 *
 * The editor is doubled, not launched. Four API members are all this module can
 * observe -- `Uri.joinPath`, `ViewColumn`, `window.createWebviewPanel` and the
 * panel it returns -- so a recording double is the whole fixture, and each case
 * can assert what the editor would have seen.
 *
 * Three claims this file exists for. One panel per page *instance*: opening two
 * different instances of one page (two conversations, two named splits) must
 * create two tabs, while opening one instance twice must reveal the tab that
 * already shows it -- a second document of one instance is two drafts with
 * nothing on screen to say which one the core answers. Pages are otherwise
 * independent: closing one tab must not free another tab's replay point, and that
 * includes two tabs of the same page. And the panel's own state: `active` and
 * `visible` come from the editor's view-state events rather than from a constant,
 * and the retained context has to be `true` at the creation site, because the
 * editor reads it once and cannot be told later.
 */

import { readFileSync } from "node:fs";
import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PageId } from "@haruyuki/ui";

/** One recorded call into the editor's API. */
interface Recorded {
  readonly member: string;
  readonly args: readonly unknown[];
}

/** One created panel, with the counters a case asserts on. */
interface FakePanel {
  readonly options: Record<string, unknown>;
  readonly webview: {
    readonly cspSource: string;
    html: string;
    postMessage(message: unknown): void;
    asWebviewUri(uri: UriLike): UriLike;
    onDidReceiveMessage(listener: (raw: unknown) => void): { dispose(): void };
  };
  readonly revealed: number;
  readonly disposeCalls: number;
  /** How many view-state listeners are attached right now. */
  readonly viewStateListeners: number;
  /** How many document-message listeners are attached right now. */
  readonly messageListeners: number;
  /** Post a message as the document would, through the installed subscription. */
  fireMessage(raw: unknown): void;
  /** Fire a visibility change, as switching tabs would. */
  fireViewState(visible: boolean): void;
  /** Fire an active change that leaves the panel visible, as a split would. */
  fireActive(active: boolean): void;
  /** Fire the disposal listener, as the user closing the tab would. */
  fireDispose(): void;
}

/** As much of a `Uri` as this module and its double read. */
interface UriLike {
  fsPath: string;
  toString(): string;
}

/** The editor side this test installs in place of `vscode`. */
const editor = {
  calls: [] as Recorded[],
  panels: [] as FakePanel[],

  reset(): void {
    editor.calls.length = 0;
    editor.panels.length = 0;
  },
};

/** The extension root a host is created against. */
const EXTENSION_ROOT = "/extension";

vi.mock("vscode", () => {
  /**
   * @param value a posix path this double uses as the URI's whole identity
   * @returns a URI with the two members the host reads
   */
  function makeUri(value: string): UriLike {
    return { fsPath: value, toString: () => `file://${value}` };
  }

  return {
    Uri: {
      joinPath(base: UriLike, ...segments: string[]): UriLike {
        editor.calls.push({ member: "Uri.joinPath", args: [base, ...segments] });

        return makeUri(`${base.fsPath}/${segments.join("/")}`);
      },
    },
    ViewColumn: { Active: -1, One: 1 },
    window: {
      createWebviewPanel(
        viewType: string,
        title: string,
        showOptions: unknown,
        options: Record<string, unknown>,
      ): FakePanel {
        editor.calls.push({
          member: "createWebviewPanel",
          args: [viewType, title, showOptions, options],
        });

        const listeners = new Set<() => void>();
        const viewStateListeners = new Set<
          (event: { webviewPanel: { visible: boolean } }) => void
        >();
        // The document's own messages: `ready`, `command.invoke`, `terminal.ack`
        // and `action`. A panel with no listener here is a panel that opens and
        // then answers nothing, which looks exactly like a blank document.
        const messageListeners = new Set<(raw: unknown) => void>();
        const index = editor.panels.length + 1;

        let html = "";
        let revealed = 0;
        let disposeCalls = 0;
        let visible = true;
        let active = true;

        const panel: FakePanel = {
          options,
          webview: {
            // A per-instance origin, which is the reason this cannot be a
            // constant: another panel's origin would be refused by this policy.
            cspSource: `https://panel${String(index)}.vscode-cdn.net`,
            get html(): string {
              return html;
            },
            set html(next: string) {
              html = next;
            },
            postMessage(message: unknown): void {
              // The payload is recorded, not just the call: several messages
              // share this member and a case has to say which one it means.
              editor.calls.push({ member: "postMessage", args: [index, message] });
            },
            asWebviewUri(uri: UriLike): UriLike {
              editor.calls.push({ member: "asWebviewUri", args: [uri] });

              const origin = `https://panel${String(index)}.vscode-cdn.net`;
              const served = `${origin}${uri.fsPath.replace(EXTENSION_ROOT, "")}`;

              return { fsPath: served, toString: () => served };
            },
            onDidReceiveMessage(listener: (raw: unknown) => void): { dispose(): void } {
              editor.calls.push({ member: "onDidReceiveMessage", args: [index] });
              messageListeners.add(listener);

              return {
                dispose(): void {
                  messageListeners.delete(listener);
                },
              };
            },
          },
          get revealed(): number {
            return revealed;
          },
          get disposeCalls(): number {
            return disposeCalls;
          },
          get viewStateListeners(): number {
            return viewStateListeners.size;
          },
          get messageListeners(): number {
            return messageListeners.size;
          },
          fireMessage(raw: unknown): void {
            for (const listener of [...messageListeners]) listener(raw);
          },
          fireViewState(next: boolean): void {
            visible = next;

            // A panel that becomes visible is the front tab of its column, and a
            // hidden one is not in front of anything. A pane that is on screen
            // without being in front is the split case, produced by `fireActive`.
            active = next;

            for (const listener of [...viewStateListeners]) {
              listener({ webviewPanel: { visible: next } });
            }
          },
          fireActive(next: boolean): void {
            active = next;

            // A panel cannot be in front of a column it is not in.
            if (next) visible = true;

            for (const listener of [...viewStateListeners]) {
              listener({ webviewPanel: { visible } });
            }
          },
          fireDispose(): void {
            for (const listener of [...listeners]) listener();
          },
        };

        // The members the host drives, kept off the assertion surface so a case
        // reads counters rather than the calls it would have to reconstruct.
        const drivable = {
          ...panel,
          reveal(): void {
            editor.calls.push({ member: "reveal", args: [index] });

            revealed += 1;
          },
          dispose(): void {
            editor.calls.push({ member: "dispose", args: [index] });

            disposeCalls += 1;
            panel.fireDispose();
          },
          onDidDispose(listener: () => void): { dispose(): void } {
            listeners.add(listener);

            return {
              dispose(): void {
                listeners.delete(listener);
              },
            };
          },
          onDidChangeViewState(listener: (event: { webviewPanel: { visible: boolean } }) => void): {
            dispose(): void;
          } {
            viewStateListeners.add(listener);

            return {
              dispose(): void {
                viewStateListeners.delete(listener);
              },
            };
          },
          get visible(): boolean {
            return visible;
          },
          get active(): boolean {
            return active;
          },
        };

        editor.panels.push(panel);

        return drivable as unknown as FakePanel;
      },
    },
  };
});

import {
  createPanelHost,
  PANEL_TITLE,
  PANEL_VIEW_TYPE,
  type PanelLink,
  type PanelPageRules,
} from "../panel.js";

/**
 * Build a host with a template that needs no build tree.
 *
 * @param language the editor's language tag
 * @param link the two directions the assembly would hand over, when a case is
 *   about them
 * @param titles the page titles, when a case is about them
 * @param rules extra instance rules a case injects for a page of its own
 * @returns the host and the sink it logs into
 */
function createHost(
  language = "zh-cn",
  link?: (
    panel: { readonly webview: unknown },
    pageId: PageId,
    instanceKey: string | null,
  ) => PanelLink,
  titles?: Record<string, string>,
  rules?: PanelPageRules,
): { readonly host: ReturnType<typeof createPanelHost>; readonly lines: string[] } {
  const lines: string[] = [];

  const host = createPanelHost({
    extensionUri: { fsPath: EXTENSION_ROOT } as never,
    language,
    log: (code) => lines.push(code),
    // The real template is read from the installed extension; a test supplies
    // the shape the bundler writes so it needs no build of its own.
    readTemplate: () =>
      '<html><head></head><body><div id="root"></div>' +
      '<script type="module" src="./assets/index-x.js"></script></body></html>',
    ...(link === undefined ? {} : { createLink: link }),
    ...(titles === undefined ? {} : { titles }),
    ...(rules === undefined ? {} : { pageRules: rules }),
  });

  return { host, lines };
}

/** The view type, the title and the options of each panel the editor created. */
function created(): { readonly viewType: unknown; readonly title: unknown }[] {
  return editor.calls
    .filter((call) => call.member === "createWebviewPanel")
    .map((call) => ({ viewType: call.args[0], title: call.args[1] }));
}

/** The options each `createWebviewPanel` call received. */
function createdOptions(): Record<string, unknown>[] {
  return editor.calls
    .filter((call) => call.member === "createWebviewPanel")
    .map((call) => call.args[3] as Record<string, unknown>);
}

/**
 * Every message posted into a document, in order.
 *
 * @param panelIndex which panel's document, defaults to the first
 * @returns the payloads, as the editor would have delivered them
 */
function posted(panelIndex = 0): Record<string, unknown>[] {
  return editor.calls
    .filter((call) => call.member === "postMessage" && call.args[0] === panelIndex + 1)
    .map((call) => call.args[1] as Record<string, unknown>);
}

/**
 * The `boot` messages posted into one document.
 *
 * The version announcement is its own family, so a count of it is a claim about
 * the replay edge rather than about every message the host sends.
 *
 * @param panelIndex which panel's document, defaults to the first
 * @returns the announcements, in order
 */
function boots(panelIndex = 0): Record<string, unknown>[] {
  return posted(panelIndex).filter((message) => message["kind"] === "boot");
}

/**
 * The visibility snapshots posted into one document.
 *
 * @param panelIndex which panel's document, defaults to the first
 * @returns the snapshots, in order
 */
function visibilityPosts(panelIndex = 0): Record<string, unknown>[] {
  return posted(panelIndex).filter((message) => message["kind"] === "page.visibility");
}

describe("panel host", () => {
  beforeEach(() => {
    editor.reset();
  });

  it("reveals one instance's panel however often that instance is opened", () => {
    const { host } = createHost();

    host.open();
    host.open();
    host.open();

    // One creation and two reveals: the second and third opens name the same
    // instance -- no params means the page's own default -- so they reach the tab
    // that is already showing it rather than building a second document.
    expect(editor.panels).toHaveLength(1);
    expect(editor.panels[0]?.revealed).toBe(2);
  });

  it("opens a second panel for a second instance of one page", () => {
    const { host } = createHost();

    host.open("conversation", { conversationId: "conv-a" });
    host.open("conversation", { conversationId: "conv-b" });

    // Two conversations are two instances, so they are two tabs. This is the
    // rule the page contract states and this host now mirrors: the page id alone
    // is not the identity, its instance key is.
    expect(editor.panels).toHaveLength(2);
    expect(editor.panels.map((panel) => panel.revealed)).toEqual([0, 0]);
  });

  it("reveals the panel holding the instance a further open names", () => {
    const { host } = createHost();

    host.open("conversation", { conversationId: "conv-a" });
    host.open("conversation", { conversationId: "conv-b" });
    host.open("conversation", { conversationId: "conv-a" });

    // The same key finds the tab it already has; a different key must not.
    expect(editor.panels).toHaveLength(2);
    expect(editor.panels[0]?.revealed).toBe(1);
    expect(editor.panels[1]?.revealed).toBe(0);
  });

  it("treats a named split view as an instance of its own", () => {
    const { host } = createHost();

    host.open("conversation", { conversationId: "conv-a" });
    host.open("conversation", { conversationId: "conv-a", split: true, splitOf: "right" });

    // The page's own key for the second view is the conversation plus the split's
    // name, so opening the same conversation beside itself is a second tab.
    expect(editor.panels).toHaveLength(2);
  });

  it("keeps one panel for a page this build opens once", () => {
    const { host } = createHost();

    host.open("patterns", { section: "components" });
    host.open("patterns", { section: "layout" });

    // A page with no instance rule has no way to tell two tabs apart, so params
    // never turn it into a second one; the reveal is the answer, not a copy.
    expect(editor.panels).toHaveLength(1);
    expect(editor.panels[0]?.revealed).toBe(1);
  });

  it("follows the rules a caller injects for a page", () => {
    const { host } = createHost("zh-cn", undefined, undefined, {
      tree: {
        allowMultiple: true,
        instanceKey: (params) => (typeof params["path"] === "string" ? params["path"] : null),
      },
    });

    host.open("tree", { path: "/a" });
    host.open("tree", { path: "/b" });
    host.open("tree", { path: "/a" });
    host.open("tree", { path: "/b" });

    // A rule the caller supplies is the whole identity: two paths are two tabs,
    // and each is revealed by the open that names it again.
    expect(editor.panels).toHaveLength(2);
    expect(editor.panels.map((panel) => panel.revealed)).toEqual([1, 1]);
  });

  it("keeps one panel for params that name no instance", () => {
    const { host } = createHost("zh-cn", undefined, undefined, {
      tree: { allowMultiple: true, instanceKey: () => null },
    });

    host.open("tree", { path: "/a" });
    host.open("tree", { path: "/b" });

    // A null key means "these params name no instance"; treating each set as its
    // own instance would open tabs nothing could tell apart, so the second open
    // reveals the page's one tab.
    expect(editor.panels).toHaveLength(1);
    expect(editor.panels[0]?.revealed).toBe(1);
  });

  it("registers the panel under the id the package declares", () => {
    createHost().host.open();

    const first = created()[0];

    expect(first?.viewType).toBe(PANEL_VIEW_TYPE);
    expect(first?.title).toBe(PANEL_TITLE);
  });

  it("opens the conversation page when the caller names none", () => {
    const { host } = createHost();

    // Every entry point in this shell -- the command, the tree item, the status
    // bar -- calls `open` with no argument and means the page that talks to the
    // engine. Which page that is has to be observable through the public surface,
    // so the proof is a reveal: naming the same page afterwards must find the
    // panel this call created rather than building a second one.
    host.open();
    host.open("conversation");

    expect(editor.panels).toHaveLength(1);
    expect(editor.panels[0]?.revealed).toBe(1);
  });

  it("gives each page its own panel", () => {
    const { host } = createHost();

    host.open("conversation");
    host.open("tree");

    // Two pages are two documents: each shows its own page, so neither can be
    // the other's tab.
    expect(editor.panels).toHaveLength(2);
    expect(editor.panels[0]?.revealed).toBe(0);
    expect(editor.panels[1]?.revealed).toBe(0);
  });

  it("reveals the page's own panel rather than opening a second one", () => {
    const { host } = createHost();

    host.open("conversation");
    host.open("tree");
    host.open("conversation");
    host.open("tree");
    host.open("conversation");

    // The failure this prevents is two tabs of one page, which is two drafts of
    // one reply and no way to tell which one the core is answering.
    expect(editor.panels).toHaveLength(2);
    expect(editor.panels[0]?.revealed).toBe(2);
    expect(editor.panels[1]?.revealed).toBe(1);
  });

  it("takes each page's title from the title map", () => {
    const { host } = createHost("zh-cn", undefined, {
      conversation: "Conversation",
      tree: "Tree",
    });

    host.open("conversation");
    host.open("tree");

    expect(created().map((panel) => panel.title)).toEqual(["Conversation", "Tree"]);
  });

  it("falls back to the product name for a page with no title", () => {
    const { host } = createHost("zh-cn", undefined, { conversation: "Conversation" });

    // A page added ahead of its name still opens: a tab called "Haruyuki" is
    // wrong in a way the user can read and report, a tab that does not open is
    // not.
    host.open("tree");

    expect(created()[0]?.title).toBe(PANEL_TITLE);
  });

  it("retains the webview context at the creation site", () => {
    createHost().host.open();

    // The editor reads this once, when it creates the panel; there is no later
    // call that could turn it on, so the assertion has to be about that object.
    expect(createdOptions()[0]?.["retainContextWhenHidden"]).toBe(true);
    expect(createdOptions()[0]?.["enableScripts"]).toBe(true);
  });

  it("declares the retained context where the panel is created", () => {
    // The same claim read from the source rather than from the call: a reviewer
    // checking the creation site greps for the option, and there must be exactly
    // one place it is written -- the one that creates the panel.
    const source = readFileSync(path.join(import.meta.dirname, "..", "panel.ts"), "utf8");

    expect(source.match(/retainContextWhenHidden:\s*true/g)).toHaveLength(1);

    const created = source.indexOf("createWebviewPanel(");
    const option = source.indexOf("retainContextWhenHidden");

    expect(created).toBeGreaterThan(-1);
    expect(option).toBeGreaterThan(created);
    // Within the options object of that call, not somewhere later in the file.
    expect(source.slice(created, option)).not.toContain("});");
  });

  it("lets the panel read only its own two directories", () => {
    createHost().host.open();

    const roots = createdOptions()[0]?.["localResourceRoots"] as UriLike[];

    expect(roots.map((root) => root.fsPath)).toEqual([
      `${EXTENSION_ROOT}/dist/webview`,
      `${EXTENSION_ROOT}/media`,
    ]);
  });

  it("fills the document through the panel's own origin", () => {
    createHost().host.open();

    const html = editor.panels[0]?.webview.html ?? "";

    expect(html).toContain('id="root"');
    expect(html).toContain("script-src https://panel1.vscode-cdn.net");
    expect(html).toContain('src="https://panel1.vscode-cdn.net/dist/webview/assets/index-x.js"');
    expect(html).not.toContain("file://");
  });

  it("carries the editor's language into the document", () => {
    createHost("ja").host.open();

    expect(editor.panels[0]?.webview.html).toContain('data-locale="ja"');
  });

  it("replaces the panel after it has been closed", () => {
    const { host } = createHost();

    host.open();
    editor.panels[0]?.fireDispose();

    host.open();

    // A disposed panel cannot be revealed; the handle is cleared by the same
    // event the editor fires, so the next open builds a new document.
    expect(editor.panels).toHaveLength(2);
    expect(editor.panels[1]?.revealed).toBe(0);
  });

  it("releases only the closed page's subscriptions", () => {
    const { host } = createHost("zh-cn", () => ({
      receive(): void {},
      dispose(): void {},
    }));

    host.open("conversation");
    host.open("tree");

    editor.panels[0]?.fireDispose();

    // The surviving page keeps its document, its replay point, its visibility
    // subscription and its document subscription, and its entry is still in the
    // map: the one that closed is dropped by key, not by "some panel closed".
    // Clearing the map here is the shape a single handle produces, and it makes
    // the next open of the page the user is still looking at build a second
    // document behind its back.
    expect(editor.panels[0]?.messageListeners).toBe(0);
    expect(editor.panels[0]?.viewStateListeners).toBe(0);
    expect(editor.panels[1]?.messageListeners).toBe(1);
    expect(editor.panels[1]?.viewStateListeners).toBe(2);

    host.open("tree");

    expect(editor.panels).toHaveLength(2);
    expect(editor.panels[1]?.revealed).toBe(1);
  });

  it("releases only the closed instance of one page", () => {
    const { host } = createHost("zh-cn", () => ({
      receive(): void {},
      dispose(): void {},
    }));

    host.open("conversation", { conversationId: "conv-a" });
    host.open("conversation", { conversationId: "conv-b" });

    editor.panels[0]?.fireDispose();

    // The two tabs are two instances of one page: closing one must leave the
    // other's subscriptions and entry exactly where they were, or the survivor
    // goes deaf while still on screen.
    expect(editor.panels[1]?.messageListeners).toBe(1);
    expect(editor.panels[1]?.viewStateListeners).toBe(2);

    host.open("conversation", { conversationId: "conv-b" });

    expect(editor.panels).toHaveLength(2);
    expect(editor.panels[1]?.revealed).toBe(1);

    // The closed instance is built fresh rather than revealed.
    host.open("conversation", { conversationId: "conv-a" });

    expect(editor.panels).toHaveLength(3);
    expect(editor.panels[2]?.revealed).toBe(0);
  });

  it("hands the instance key to the link it builds", () => {
    const built: { readonly pageId: string; readonly instanceKey: string | null }[] = [];

    const { host } = createHost("zh-cn", (_panel, pageId, instanceKey) => {
      built.push({ pageId, instanceKey });

      return { receive(): void {}, dispose(): void {} };
    });

    host.open("conversation", { conversationId: "conv-a" });
    host.open("conversation", { conversationId: "conv-b" });
    host.open("tree");

    // The key is what lets the composition root keep one link per panel: two
    // documents of one page are two links, and a link keyed by page alone would
    // let the second tab's link dispose the first's.
    expect(built).toEqual([
      { pageId: "conversation", instanceKey: "conv-a" },
      { pageId: "conversation", instanceKey: "conv-b" },
      { pageId: "tree", instanceKey: null },
    ]);
  });

  it("closes every page's panel", async () => {
    const { host } = createHost();

    host.open("conversation", { conversationId: "conv-a" });
    host.open("conversation", { conversationId: "conv-b" });
    host.open("tree");

    await host.close();

    // Deactivation has to leave no document behind: a panel whose host is gone
    // keeps the engine's frames arriving to a link nobody will release.
    expect(editor.panels.map((panel) => panel.disposeCalls)).toEqual([1, 1, 1]);
    expect(editor.panels.map((panel) => panel.viewStateListeners)).toEqual([0, 0, 0]);
  });

  it("can be reopened for every page after a close", async () => {
    const { host } = createHost();

    host.open("conversation");
    host.open("tree");

    await host.close();

    editor.calls.length = 0;

    host.open("conversation");
    host.open("tree");

    // The map has to be empty after `close`, not merely holding disposed panels:
    // a stale entry would answer the next open with a reveal into a dead tab.
    expect(created()).toHaveLength(2);
    expect(editor.calls.filter((call) => call.member === "reveal")).toHaveLength(0);
  });

  it("disposes the panel once, however often it is closed", async () => {
    const { host } = createHost();

    host.open();

    const panel = editor.panels[0];

    await host.close();
    await host.close();

    // A second close must not throw on a panel that is already gone: a window
    // that never opened one still reaches this path.
    expect(panel?.disposeCalls).toBe(1);
  });

  it("is a no-op to close before anything was opened", async () => {
    const { host, lines } = createHost();

    await expect(host.close()).resolves.toBeUndefined();

    expect(editor.panels).toHaveLength(0);
    expect(lines).toEqual([]);
  });

  it("says which page a second open revealed", () => {
    const { host, lines } = createHost();

    host.open();
    host.open();
    host.open("tree");

    // The page is in the log because a support request that reads "revealed"
    // without a page cannot tell a lost tab from a lost document.
    expect(lines).toEqual(["PANEL_OPENED", "PANEL_REVEALED", "PANEL_OPENED"]);
  });

  it("announces the protocol versions once, when the panel appears", () => {
    createHost().host.open();

    // One announcement on creation: the document needs the versions to build its
    // receiver, and the visibility edge that replays them is a separate event.
    expect(boots()).toHaveLength(1);
  });

  it("subscribes the panel's visibility and its flags, and drops both on close", async () => {
    const { host } = createHost();

    host.open();

    const panel = editor.panels[0];

    // Two subscriptions and not one: the replay edge is what puts the panel back
    // in sync after a return to the tab, and the flags are what the page reads to
    // know it is on screen and in front. Both must be gone afterwards.
    expect(panel?.viewStateListeners).toBe(2);

    await host.close();

    expect(panel?.viewStateListeners).toBe(0);
  });

  it("replays the announcement once per return to visibility", () => {
    const { host } = createHost();

    host.open();

    const panel = editor.panels[0];

    panel?.fireViewState(false);

    // Going away is not an announcement: nothing is buffered and nothing is sent.
    expect(boots()).toHaveLength(1);

    panel?.fireViewState(true);

    expect(boots()).toHaveLength(2);

    // An active-tab change inside the same group reports the event without
    // crossing the boundary, so it must not produce a third announcement.
    panel?.fireViewState(true);

    expect(boots()).toHaveLength(2);
  });

  it("posts the panel's own visibility when it is created", () => {
    createHost().host.open();

    // The host is the only side that can see these flags, and a panel can be
    // created in a column that is not the front one: the first snapshot says
    // which it is rather than leaving the page to assume.
    expect(visibilityPosts()).toEqual([{ kind: "page.visibility", active: true, visible: true }]);
  });

  it("posts the panel's flags whenever the editor changes them", () => {
    const { host } = createHost();

    host.open();

    const panel = editor.panels[0];

    // Hidden: neither flag is true. Then back in front: both are. Then a split
    // where the tab stays on screen but is no longer the front one -- the case
    // the two flags exist for, and the one a single constant got wrong.
    panel?.fireViewState(false);
    panel?.fireActive(true);
    panel?.fireActive(false);

    expect(visibilityPosts()).toEqual([
      { kind: "page.visibility", active: true, visible: true },
      { kind: "page.visibility", active: false, visible: false },
      { kind: "page.visibility", active: true, visible: true },
      { kind: "page.visibility", active: false, visible: true },
    ]);
  });

  it("posts the flags to the panel they belong to", () => {
    const { host } = createHost();

    host.open("conversation", { conversationId: "conv-a" });
    host.open("conversation", { conversationId: "conv-b" });

    editor.panels[1]?.fireViewState(false);

    // Two documents, one change: the other tab must not hear this one's state.
    expect(visibilityPosts(0)).toHaveLength(1);
    expect(visibilityPosts(1)).toHaveLength(2);
    expect(visibilityPosts(1)[1]).toEqual({
      kind: "page.visibility",
      active: false,
      visible: false,
    });
  });
});

describe("panel host: the document's messages", () => {
  beforeEach(() => {
    editor.reset();
  });

  /**
   * Record what the host handed to the link, so a case can assert the direction
   * really exists rather than that a call was made.
   *
   * @returns the recorder and the factory to hand over
   */
  function recorder(): {
    readonly received: unknown[];
    readonly disposed: number;
    readonly factory: (panel: { readonly webview: unknown }) => PanelLink;
  } {
    const received: unknown[] = [];
    const counter = { disposed: 0 };

    return {
      received,
      get disposed(): number {
        return counter.disposed;
      },
      factory: () => ({
        receive(raw: unknown): void {
          received.push(raw);
        },
        dispose(): void {
          counter.disposed += 1;
        },
      }),
    };
  }

  it("installs the one subscription the document's messages arrive through", () => {
    const sink = recorder();

    createHost("zh-cn", sink.factory).host.open();

    // Without this subscription the editor has nowhere to deliver `ready`,
    // `command.invoke`, `terminal.ack` or `action`, and the panel opens and then
    // answers nothing -- which is exactly a blank document with no error.
    expect(editor.panels[0]?.messageListeners).toBe(1);
    expect(editor.calls.some((call) => call.member === "onDidReceiveMessage")).toBe(true);
  });

  it("hands every document message to the link, unchanged", () => {
    const sink = recorder();

    createHost("zh-cn", sink.factory).host.open();

    const panel = editor.panels[0];
    const message = { kind: "ready", appVersion: "0.1.0", bridgeVersion: "1" };

    panel?.fireMessage(message);

    // Passed through as it arrived: the host is not a parser of this protocol,
    // and a re-encoded message would be a second authority on its shape.
    expect(sink.received).toEqual([message]);
  });

  it("subscribes before the announcement, so an early ready is not lost", () => {
    const sink = recorder();

    createHost("zh-cn", sink.factory).host.open();

    const subscribed = editor.calls.findIndex((call) => call.member === "onDidReceiveMessage");
    const announced = editor.calls.findIndex((call) => call.member === "postMessage");

    // The document posts `ready` the moment it sees `boot`; a subscription
    // installed afterwards would miss it and the panel would never connect.
    expect(subscribed).toBeGreaterThan(-1);
    expect(announced).toBeGreaterThan(-1);
    expect(subscribed).toBeLessThan(announced);
  });

  it("releases the subscription when the document is closed", async () => {
    const sink = recorder();

    const { host } = createHost("zh-cn", sink.factory);

    host.open();

    const panel = editor.panels[0];

    await host.close();

    expect(panel?.messageListeners).toBe(0);
    expect(sink.disposed).toBe(1);
  });

  it("opens the panel even when the two directions cannot be built", () => {
    const { host, lines } = createHost("zh-cn", () => {
      throw new Error("no core to talk to");
    });

    host.open();

    // A build with no core still shows its document and says what is missing;
    // throwing here would leave a created panel with no handle at all.
    expect(editor.panels).toHaveLength(1);
    expect(editor.panels[0]?.webview.html).toContain('id="root"');
    expect(lines).toContain("PANEL_LINK_FAILED");
  });
});
