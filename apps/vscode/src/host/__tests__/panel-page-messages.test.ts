/**
 * The two messages a panel's document and its host exchange about pages.
 *
 * The document is filled once, at creation, and it carries the page id and the
 * params the page is shown with. It can also ask for another page, and only the
 * extension side can answer that: a document draws one page in one editor tab, so
 * a request becomes a tab through the page command the palette and the sidebar
 * row already use.
 *
 * Why these cases live in their own file
 *   `panel.test.ts` owns the panel's lifetime -- one tab per instance, the replay
 *   point, the visibility flags -- and is at the file-size ceiling. These claims
 *   are about the page vocabulary rather than about a panel's lifetime, so they
 *   are the ones that move. The editor double below is the same shape that file
 *   uses, kept to the members these cases actually drive.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import { COMMAND_OPEN_PAGE } from "../../shared/channels.js";
import { PAGE_PARAMS_ATTRIBUTE } from "../../shared/page-messages.js";
import { createPanelHost, type PanelLink } from "../panel.js";

/** One recorded call into the editor's API. */
interface Recorded {
  readonly member: string;
  readonly args: readonly unknown[];
}

/** As much of a `Uri` as the panel host reads. */
interface UriLike {
  fsPath: string;
  toString(): string;
}

/** One created panel, with what a case has to read back from it. */
interface FakePanel {
  readonly webview: { html: string };
  /** How many times the host filled this document; a reveal with new params does. */
  readonly writes: number;
  /** Post a message as the document would, through the installed subscription. */
  fireMessage(raw: unknown): void;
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

/** A template with the one element the entry mounts into. */
const TEMPLATE =
  '<html><head></head><body><div id="root"></div>' +
  '<script type="module" src="./assets/index-x.js"></script></body></html>';

vi.mock("vscode", () => {
  /**
   * @param value a posix path this double uses as the URI's whole identity
   * @returns a URI with the one member the panel host reads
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
    ViewColumn: { Active: -1 },
    commands: {
      // A page request is answered by running the page command, so the command
      // registry is the one editor member this path touches. Recorded rather
      // than executed: the command has its own suite, and what this file pins is
      // that the request reaches it unchanged.
      async executeCommand(id: string, ...args: unknown[]): Promise<unknown> {
        editor.calls.push({ member: "executeCommand", args: [id, ...args] });

        return undefined;
      },
    },
    window: {
      createWebviewPanel(): unknown {
        const listeners = new Set<(raw: unknown) => void>();

        let html = "";
        let writes = 0;

        const panel = {
          webview: {
            cspSource: "https://panel.vscode-cdn.net",
            get html(): string {
              return html;
            },
            set html(next: string) {
              writes += 1;
              html = next;
            },
            postMessage(): void {
              // Recorded by nothing here: these cases are about what the document
              // is filled with and what it sends back, not about the frame path.
            },
            asWebviewUri(uri: UriLike): UriLike {
              return makeUri(
                `https://panel.vscode-cdn.net${uri.fsPath.replace(EXTENSION_ROOT, "")}`,
              );
            },
            onDidReceiveMessage(listener: (raw: unknown) => void): { dispose(): void } {
              listeners.add(listener);

              return {
                dispose(): void {
                  listeners.delete(listener);
                },
              };
            },
          },
          viewColumn: -1,
          visible: true,
          active: true,
          reveal(): void {},
          dispose(): void {},
          onDidDispose(): { dispose(): void } {
            return { dispose: () => undefined };
          },
          onDidChangeViewState(): { dispose(): void } {
            return { dispose: () => undefined };
          },
        };

        editor.panels.push({
          webview: panel.webview,
          get writes(): number {
            return writes;
          },
          fireMessage(raw: unknown): void {
            for (const listener of [...listeners]) listener(raw);
          },
        });

        return panel;
      },
    },
  };
});

/**
 * Build a host with a template that needs no build tree.
 *
 * The link is always built, because the document's messages only arrive through
 * the subscription a link installs: a case about what a document may send needs
 * one, and a build with no link is `panel.test.ts`'s subject rather than this
 * file's.
 *
 * @returns the host, and the messages its link received
 */
function createHost(): {
  readonly host: ReturnType<typeof createPanelHost>;
  readonly received: unknown[];
} {
  const received: unknown[] = [];

  const host = createPanelHost({
    extensionUri: { fsPath: EXTENSION_ROOT } as never,
    language: "en",
    log: () => undefined,
    readTemplate: () => TEMPLATE,
    createLink: (): PanelLink => ({
      receive: (raw: unknown) => received.push(raw),
      dispose: () => undefined,
    }),
  });

  return { host, received };
}

/** The document of one created panel, as the editor would have loaded it. */
function documentOf(panelIndex = 0): string {
  return editor.panels[panelIndex]?.webview.html ?? "";
}

describe("the page vocabulary a panel speaks", () => {
  beforeEach(() => {
    editor.reset();
  });

  it("writes the page's params on the document, before the page can paint", () => {
    const { host } = createHost();

    host.open("context", { conversationId: "conv-1", section: "usage" });

    // The attribute rather than a message: a page opened at a section lands there
    // on its first paint, where a message that arrived afterwards would draw the
    // top of the page and then scroll the reader's screen under them.
    expect(documentOf()).toContain(
      `${PAGE_PARAMS_ATTRIBUTE}="{&quot;conversationId&quot;:&quot;conv-1&quot;,&quot;section&quot;:&quot;usage&quot;}"`,
    );
  });

  it("writes no params attribute for a page that has none", () => {
    const { host } = createHost();

    host.open("patterns");

    // A document for a page with no params stays the one it was; the reader
    // answers an absent attribute with the empty record.
    expect(documentOf()).not.toContain(PAGE_PARAMS_ATTRIBUTE);
  });

  it("fills an open document again when a later open names a new place", () => {
    const { host } = createHost();

    // /context opens the page at its top: no params, nothing to land on.
    host.open("context");
    expect(editor.panels[0]?.writes).toBe(1);

    // /usage names the same page and a section inside it. The tab is already
    // open, so this is a reveal -- and the reader must still land on the section,
    // which the document can only do from params written before it paints.
    host.open("context", { section: "usage" });

    expect(editor.panels).toHaveLength(1);
    expect(editor.panels[0]?.writes).toBe(2);
    expect(documentOf()).toContain(
      `${PAGE_PARAMS_ATTRIBUTE}="{&quot;section&quot;:&quot;usage&quot;}"`,
    );
  });

  it("does not fill the document again when a second open names the same place", () => {
    const { host } = createHost();

    host.open("context", { section: "usage" });
    host.open("context", { section: "usage" });

    // Same instance and the same set of params: a reveal, not a reload nobody
    // asked for.
    expect(editor.panels).toHaveLength(1);
    expect(editor.panels[0]?.writes).toBe(1);
  });

  it("gives each named conversation its own context tab", () => {
    const { host } = createHost();

    host.open("context", { conversationId: "conv-1", section: "usage" });
    host.open("context", { conversationId: "conv-2", section: "usage" });

    // A context tab reports one conversation's figures and its document reads its
    // params once. Revealing the first tab for a request naming another
    // conversation would leave the reader looking at the first conversation's
    // numbers, so the second conversation is a second tab.
    expect(editor.panels).toHaveLength(2);

    host.open("context", { conversationId: "conv-1", section: "usage" });

    // And a second request for a conversation already on screen is still a pure
    // reveal of that conversation's tab.
    expect(editor.panels).toHaveLength(2);
    expect(editor.panels[0]?.writes).toBe(1);
  });

  it("runs the page command for a request a document posted", () => {
    const { host, received } = createHost();

    host.open("conversation");

    const request = {
      kind: "page.open",
      pageId: "context",
      params: { conversationId: "conv-1", section: "usage" },
    };

    editor.panels[0]?.fireMessage(request);

    // A document cannot create a tab, so the host answers with the command the
    // palette and the sidebar row already use -- the same opener, not a second
    // one that would have its own idea of which pages exist. The message goes
    // over as it arrived: the command is the one place that refuses a page this
    // build cannot draw.
    expect(editor.calls.filter((call) => call.member === "executeCommand")).toEqual([
      { member: "executeCommand", args: [COMMAND_OPEN_PAGE, request] },
    ]);
    // Consumed here: the link speaks to the engine, and a page request is not one
    // of its families.
    expect(received).toEqual([]);
  });

  it("leaves the document's other messages to the link", () => {
    const { host, received } = createHost();

    host.open("conversation");

    const message = { kind: "conversation.stop" };

    editor.panels[0]?.fireMessage(message);

    expect(received).toEqual([message]);
    expect(editor.calls.some((call) => call.member === "executeCommand")).toBe(false);
  });
});
