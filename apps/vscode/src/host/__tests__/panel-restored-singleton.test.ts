/**
 * A page this shell shows once, adopted from the editor and then opened again.
 *
 * The editor restores a tab by handing back the panel and its saved identity;
 * the host adopts it under a key of its own, because two restored views of one
 * scope are two documents and must not replace each other. A page that may exist
 * only once has no such second view: an open of it names no instance key, so it
 * looked in the page's single slot and missed the restored tab that was filed
 * under the restore's own key. Opening the page then built a second document of
 * a page that has no second instance, which the reader sees as the same tab
 * twice -- in the real window, a second editor of the same name beside the
 * restored one.
 *
 * The editor is doubled rather than launched, exactly as in `panel.test.ts`:
 * this module can only observe `Uri.joinPath`, `ViewColumn`,
 * `window.createWebviewPanel` and the panel the editor hands back, so one
 * recording double is the whole fixture. The restored panel is made by the same
 * double and handed to the real host, so the cases run the real adoption and the
 * real open rather than a stand-in for either.
 *
 * Four claims. A restored singleton tab is revealed, not duplicated, and a plain
 * open does not reload its document. An open that names a section inside the page
 * does deliver that section to the restored document, because the document reads
 * its params once. The reveal reuses the panel's link, so a settings scope
 * captured for the originating pane is pushed to the document the reader already
 * has instead of a link nobody rebuilt. And the pages that may exist more than
 * once -- the conversation and the context page -- keep their own instances: the
 * pair an open names still finds its restored view, and a second pair is still
 * a second tab.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PageId } from "@haruyuki/ui";

import { PANEL_RESTORE_VERSION, type PanelRestoreState } from "../../shared/panel-restore-state.js";
import { createPanelHost, type PanelLink, type PanelPageRules } from "../panel.js";

/** A URI as this module and its double read it. */
interface UriLike {
  fsPath: string;
  toString(): string;
}

/** One panel the editor hands out, with the counters a case asserts on. */
interface FakePanel {
  readonly webview: {
    readonly cspSource: string;
    html: string;
    postMessage(message: unknown): void;
    asWebviewUri(uri: UriLike): UriLike;
    onDidReceiveMessage(listener: (raw: unknown) => void): { dispose(): void };
  };
  readonly viewColumn: number;
  readonly active: boolean;
  readonly visible: boolean;
  /** How many times the host revealed this tab. */
  readonly revealed: number;
  /** How many times the host filled this document. */
  readonly htmlSets: number;
  /** How many times the host disposed this panel. */
  readonly disposeCalls: number;
  /** How many document-message listeners are attached right now. */
  readonly messageListeners: number;
  /** Post a message as the document would, through the installed subscription. */
  fireMessage(raw: unknown): void;
  /** Fire the disposal listener, as the user closing the tab would. */
  fireDispose(): void;
  reveal(): void;
  dispose(): void;
  onDidDispose(listener: () => void): { dispose(): void };
  onDidChangeViewState(listener: (event: { webviewPanel: { visible: boolean } }) => void): {
    dispose(): void;
  };
}

/**
 * The editor side this file installs in place of `vscode`.
 *
 * Hoisted so the module factory below can reach it: the factory runs while this
 * file's own imports are still being evaluated.
 */
const editor = vi.hoisted(() => {
  /** The host's own create calls, in order. */
  const created: FakePanel[] = [];
  /** Every panel the double handed out, created or restored. */
  const panels: FakePanel[] = [];

  /**
   * Build one panel the editor could have created or restored.
   *
   * @returns the drivable panel, recorded in the shared list
   */
  function makePanel(): FakePanel {
    const messageListeners = new Set<(raw: unknown) => void>();
    const disposalListeners = new Set<() => void>();
    const viewStateListeners = new Set<(event: { webviewPanel: { visible: boolean } }) => void>();

    let html = "";
    let htmlSets = 0;
    let revealed = 0;
    let disposeCalls = 0;

    const panel: FakePanel = {
      webview: {
        cspSource: "https://panel.vscode-cdn.net",
        get html(): string {
          return html;
        },
        set html(next: string) {
          html = next;
          htmlSets += 1;
        },
        postMessage(): void {
          // Every message this host posts is a state push or an identity; the
          // cases assert on the document and the link instead of the payloads.
        },
        asWebviewUri(uri: UriLike): UriLike {
          const served = `https://panel${uri.fsPath}`;

          return { fsPath: served, toString: () => served };
        },
        onDidReceiveMessage(listener: (raw: unknown) => void): { dispose(): void } {
          messageListeners.add(listener);

          return {
            dispose(): void {
              messageListeners.delete(listener);
            },
          };
        },
      },
      viewColumn: 1,
      active: true,
      visible: true,
      get revealed(): number {
        return revealed;
      },
      get htmlSets(): number {
        return htmlSets;
      },
      get disposeCalls(): number {
        return disposeCalls;
      },
      get messageListeners(): number {
        return messageListeners.size;
      },
      fireMessage(raw: unknown): void {
        for (const listener of [...messageListeners]) listener(raw);
      },
      fireDispose(): void {
        for (const listener of [...disposalListeners]) listener();
      },
      reveal(): void {
        revealed += 1;
      },
      dispose(): void {
        disposeCalls += 1;
        panel.fireDispose();
      },
      onDidDispose(listener: () => void): { dispose(): void } {
        disposalListeners.add(listener);

        return {
          dispose(): void {
            disposalListeners.delete(listener);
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
    };

    panels.push(panel);

    return panel;
  }

  return {
    created,
    panels,
    makePanel,

    reset(): void {
      created.length = 0;
      panels.length = 0;
    },
  };
});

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
        return makeUri(`${base.fsPath}/${segments.join("/")}`);
      },
    },
    ViewColumn: { Active: -1, One: 1 },
    window: {
      createWebviewPanel(): FakePanel {
        const panel = editor.makePanel();
        editor.created.push(panel);

        return panel;
      },
    },
  };
});

/** The extension root a host is created against. */
const EXTENSION_ROOT = "/extension";

/** A home the conversation cases were opened in. */
const HOME = "/homes/a";

/**
 * One restored panel, made by the editor double rather than by the host.
 *
 * @returns a panel that exists exactly as a restore hands it back
 */
function restoredPanel(): FakePanel {
  return editor.makePanel();
}

/**
 * Build a host with a template that needs no build tree.
 *
 * @param link the link factory a case asserts on, when it cares
 * @param rules extra page rules, when a case is about a page of its own
 * @returns the host, its log codes and the link factory
 */
function createHost(
  link?: (
    panel: { readonly webview: unknown },
    pageId: PageId,
    instanceKey: string | null,
  ) => PanelLink,
  rules?: PanelPageRules,
): {
  readonly host: ReturnType<typeof createPanelHost>;
  readonly lines: string[];
  readonly buildLink: ReturnType<typeof vi.fn>;
} {
  const lines: string[] = [];
  const buildLink = vi.fn(link ?? ((): PanelLink => ({ receive(): void {}, dispose(): void {} })));

  const host = createPanelHost({
    extensionUri: { fsPath: EXTENSION_ROOT } as never,
    language: "en",
    log: (code: string) => lines.push(code),
    readTemplate: () =>
      '<html><head></head><body><div id="root"></div>' +
      '<script type="module" src="./assets/index-x.js"></script></body></html>',
    createLink: buildLink as never,
    ...(rules === undefined ? {} : { pageRules: rules }),
  });

  return { host, lines, buildLink };
}

/** The identity a settings document carries, as the serializer decoded it. */
function settingsState(instanceId: string): PanelRestoreState {
  return {
    version: PANEL_RESTORE_VERSION,
    pageId: "settings",
    home: null,
    target: null,
    instanceId,
  };
}

/** The identity a conversation document carries, as the serializer decoded it. */
function conversationState(instanceId: string): PanelRestoreState {
  return {
    version: PANEL_RESTORE_VERSION,
    pageId: "conversation",
    home: HOME,
    target: { agentId: "agent-a", conversationId: "conv-a" },
    instanceId,
  };
}

/**
 * Adopt one restored settings panel and confirm it, as the serializer would.
 *
 * @param host the host the editor hands the panel to
 * @param panel the panel the editor restored
 * @param instanceId the saved view id
 */
function adoptSettings(
  host: ReturnType<typeof createPanelHost>,
  panel: FakePanel,
  instanceId = "restore-1",
): void {
  const adoption = host.adopt?.(panel as never, {
    pageId: "settings",
    params: {},
    home: null,
    instanceId,
  });

  expect(adoption).not.toBeNull();
  adoption?.bind(settingsState(instanceId));
}

describe("opening a restored singleton page", () => {
  beforeEach(() => {
    editor.reset();
  });

  it("reveals the restored settings tab instead of creating a second one", () => {
    const { host, lines } = createHost();
    const restored = restoredPanel();

    adoptSettings(host, restored);

    expect(restored.htmlSets).toBe(1);

    host.open("settings");

    expect(editor.created).toHaveLength(0);
    expect(restored.revealed).toBe(1);
    // Same params are a pure reveal: the document the reader already has is not
    // rebuilt, and no second editor of the page appears in the strip.
    expect(restored.htmlSets).toBe(1);
    expect(lines).toContain("PANEL_RESTORED_REUSED");
    expect(lines).toContain("PANEL_REVEALED");
    expect(lines).not.toContain("PANEL_OPENED");
    expect(lines).not.toContain("PANEL_PARAMS_REWRITTEN");
  });

  it("delivers a section an open names to the restored document", () => {
    const { host, lines } = createHost();
    const restored = restoredPanel();

    adoptSettings(host, restored);

    host.open("settings", { section: "compaction", request: '["doc-1",1]' });

    expect(editor.created).toHaveLength(0);
    expect(restored.revealed).toBe(1);
    // The document reads its params once, so landing the reader at the route
    // means filling the document again rather than only raising the tab.
    expect(restored.htmlSets).toBe(2);
    expect(restored.webview.html).toContain("compaction");
    expect(lines).toContain("PANEL_PARAMS_REWRITTEN");
  });

  it("keeps the restored panel's link, so its scope is not rebuilt", () => {
    const { host, buildLink } = createHost();
    const restored = restoredPanel();

    adoptSettings(host, restored);

    expect(buildLink).toHaveBeenCalledTimes(1);
    expect(buildLink).toHaveBeenLastCalledWith(
      expect.anything(),
      "settings",
      expect.stringContaining("restored:restore-1"),
      expect.anything(),
    );

    host.open("settings");

    // Reuse is not a second adoption: the directions the restored tab built are
    // the ones a settings context push reaches.
    expect(buildLink).toHaveBeenCalledTimes(1);
  });

  it("builds a fresh document once the restored tab is gone", () => {
    const { host, lines } = createHost();
    const restored = restoredPanel();

    adoptSettings(host, restored);
    restored.fireDispose();

    host.open("settings");

    // A disposed tab is not revealed: the handle was removed by the same event
    // the editor fires, so the next open has to build a document.
    expect(editor.created).toHaveLength(1);
    expect(editor.created[0]?.revealed).toBe(0);
    expect(editor.created[0]?.webview.html).toContain('data-page-id="settings"');
    expect(lines).toContain("PANEL_OPENED");
  });

  it("still reveals a restored conversation by the pair an open names", () => {
    const { host } = createHost();
    const restored = restoredPanel();

    const adoption = host.adopt?.(restored as never, {
      pageId: "conversation",
      params: { agentId: "agent-a", conversationId: "conv-a" },
      home: HOME,
      instanceId: "view-1",
    });

    expect(adoption).not.toBeNull();
    adoption?.bind(conversationState("view-1"));

    host.open("conversation", { agentId: "agent-a", conversationId: "conv-a" }, undefined, HOME);

    expect(editor.created).toHaveLength(0);
    expect(restored.revealed).toBe(1);
  });

  it("still opens a second tab for a second conversation", () => {
    const { host } = createHost();

    host.open("conversation", { agentId: "agent-a", conversationId: "conv-a" }, undefined, HOME);
    host.open("conversation", { agentId: "agent-b", conversationId: "conv-b" }, undefined, HOME);

    // One page instance is one tab: two pairs are two tabs, and neither open
    // finds the other's instance.
    expect(editor.created).toHaveLength(2);
    expect(editor.created.map((panel) => panel.revealed)).toEqual([0, 0]);
  });

  it("does not reuse a restored view of a page that may exist more than once", () => {
    const rules: PanelPageRules = {
      patterns: { allowMultiple: true, instanceKey: () => null },
    };
    const { host } = createHost(undefined, rules);
    const restored = restoredPanel();

    const adoption = host.adopt?.(restored as never, {
      pageId: "patterns",
      params: {},
      home: null,
      instanceId: "view-1",
    });

    expect(adoption).not.toBeNull();

    host.open("patterns");

    // A page whose rule allows more than one instance keeps the view its
    // restore filed: the request named no instance, so picking one would be a
    // guess, and this shell has no reason to hide the tab that is already there.
    expect(editor.created).toHaveLength(1);
    expect(restored.revealed).toBe(0);
  });
});
