/**
 * The editor double the panel suites share.
 *
 * Two suites drive the same host: one restores a panel the editor handed back,
 * one opens a panel through the ordinary path. Both need the same panel double,
 * the same command recorder and the same editor surface, and two copies would be
 * two answers to "what does an editor do" -- so the double lives here and both
 * suites import it the way production imports a collaborator.
 *
 * The harness that builds the host lives apart, in `./panel-host.js`: this module
 * is imported by the `vi.mock` factory, and a host import here would make the
 * mocked editor reach the host before the double exists.
 *
 * This module is not a test file: it collects no cases. The `editor` and
 * `commands` singletons are what the suites assert on after the fact.
 */

/** As much of a `Uri` as the panel host reads. */
export interface UriLike {
  fsPath: string;
  toString(): string;
}

/** One panel this double built, with the members a case asserts on. */
export interface FakePanel {
  webview: {
    readonly cspSource: string;
    html: string;
    postMessage(message: unknown): void;
    asWebviewUri(uri: UriLike): UriLike;
    onDidReceiveMessage(listener: (raw: unknown) => void): { dispose(): void };
  };
  readonly viewColumn: number;
  readonly active: boolean;
  readonly visible: boolean;
  readonly revealed: number;
  readonly disposeCalls: number;
  readonly posts: readonly Record<string, unknown>[];
  /** How many document-message listeners are attached right now. */
  readonly messageListeners: number;
  /** How many view-state listeners are attached right now. */
  readonly viewStateListeners: number;
  /** Whether the disposal hook has already run. */
  readonly disposed: boolean;
  reveal(): void;
  dispose(): void;
  onDidDispose(listener: () => void): { dispose(): void };
  onDidChangeViewState(listener: () => void): { dispose(): void };
  /** Post a message as the document would, through the installed subscription. */
  fireMessage(raw: unknown): void;
  /** Fire a visibility change, as switching tabs would. */
  fireViewState(): void;
}

/** The editor side the suites install in place of `vscode`. */
export const editor = {
  created: [] as FakePanel[],
  reset(): void {
    editor.created.length = 0;
  },
};

/**
 * Every command the host asked the editor to run, in order.
 *
 * The recovery notice is supposed to reach the shell's own commands, so the
 * recording is what proves it is not a second command surface.
 */
export const commands = {
  calls: [] as { readonly command: string; readonly args: readonly unknown[] }[],
  reset(): void {
    commands.calls.length = 0;
  },
};

/** The extension root a host is created against. */
export const EXTENSION_ROOT = "/extension";

/** A template with the one element the entry mounts into. */
export const TEMPLATE =
  '<html><head></head><body><div id="root"></div>' +
  '<script type="module" src="./assets/index-x.js"></script></body></html>';

/** The directory this process runs in: an absolute home the window may serve. */
export const HOME = process.cwd();

/**
 * @param value a path this double uses as the URI's whole identity
 * @returns a URI with the members the panel host reads
 */
function makeUri(value: string): UriLike {
  return { fsPath: value, toString: () => `file://${value}` };
}

/**
 * Build one panel the editor would hand the host.
 *
 * Built here rather than by the host on purpose: a restore gets a panel it did
 * not create, and the counters below are what proves the document, the listeners
 * and the disposal hook were installed on it.
 *
 * @returns one fresh panel with no listeners and no document
 */
export function makePanel(): FakePanel {
  const disposeListeners = new Set<() => void>();
  const messageListeners = new Set<(raw: unknown) => void>();
  const viewStateListeners = new Set<() => void>();
  const posts: Record<string, unknown>[] = [];

  let html = "";
  let revealed = 0;
  let disposeCalls = 0;
  let disposed = false;

  return {
    webview: {
      cspSource: "https://panel-restored.vscode-cdn.net",
      get html(): string {
        return html;
      },
      set html(next: string) {
        html = next;
      },
      postMessage(message: unknown): void {
        posts.push(message as Record<string, unknown>);
      },
      asWebviewUri(uri: UriLike): UriLike {
        return makeUri(`https://panel-restored.vscode-cdn.net${uri.fsPath}`);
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
    get active(): boolean {
      return true;
    },
    get visible(): boolean {
      return true;
    },
    get revealed(): number {
      return revealed;
    },
    get disposeCalls(): number {
      return disposeCalls;
    },
    get posts(): readonly Record<string, unknown>[] {
      return posts;
    },
    get messageListeners(): number {
      return messageListeners.size;
    },
    get viewStateListeners(): number {
      return viewStateListeners.size;
    },
    get disposed(): boolean {
      return disposed;
    },
    reveal(): void {
      revealed += 1;
    },
    dispose(): void {
      disposeCalls += 1;

      if (disposed) return;

      disposed = true;

      for (const listener of [...disposeListeners]) listener();
    },
    onDidDispose(listener: () => void): { dispose(): void } {
      disposeListeners.add(listener);

      return {
        dispose(): void {
          disposeListeners.delete(listener);
        },
      };
    },
    onDidChangeViewState(listener: () => void): { dispose(): void } {
      viewStateListeners.add(listener);

      return {
        dispose(): void {
          viewStateListeners.delete(listener);
        },
      };
    },
    fireMessage(raw: unknown): void {
      for (const listener of [...messageListeners]) listener(raw);
    },
    fireViewState(): void {
      for (const listener of [...viewStateListeners]) listener();
    },
  };
}

/**
 * Build the module object a suite installs for `vscode`.
 *
 * The factory is a function so `vi.mock` can call it, and the counters it writes
 * belong to the singletons above so a case can read them after the fact.
 *
 * @returns the editor surface the panel host and the serializer use
 */
export function createVscodeDouble() {
  return {
    Uri: {
      joinPath(base: UriLike, ...segments: string[]): UriLike {
        return makeUri(`${base.fsPath}/${segments.join("/")}`);
      },
    },
    ViewColumn: { Active: -1 },
    commands: {
      executeCommand(command: string, ...args: unknown[]): Promise<unknown> {
        commands.calls.push({ command, args });

        return Promise.resolve(undefined);
      },
    },
    window: {
      createWebviewPanel(): FakePanel {
        const panel = makePanel();

        editor.created.push(panel);

        return panel;
      },
    },
  };
}
