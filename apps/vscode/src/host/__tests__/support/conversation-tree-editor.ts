import { vi } from "vitest";

/**
 * The editor side this file installs in place of `vscode`.
 *
 * Module-scoped and hoisted so the `vi.mock` factory can reach it before the
 * module under test is imported from it.
 */
const editor = vi.hoisted(() => {
  const state = {
    /** Command id -> handler, as `registerCommand` wired them. */
    handlers: new Map<string, (...args: unknown[]) => unknown>(),
    /** Every `executeCommand`, in order: the commands a row or menu entry issued. */
    executions: [] as { id: string; args: readonly unknown[] }[],
    /** What the next input box answers; `undefined` means the reader dismissed it. */
    input: undefined as string | undefined,
    info: [] as string[],
    warnings: [] as string[],
    errors: [] as { message: string; items: readonly string[] }[],
    /** What the next warning answers; `undefined` means dismissed. */
    warningAnswer: undefined as string | undefined,
    /** What the next error message answers. */
    errorAnswer: undefined as string | undefined,
    /** What the next quick pick answers; `undefined` means dismissed. */
    pickAnswer: undefined as unknown,
    picks: [] as { items: readonly unknown[]; options: unknown }[],
    /** The provider the tree view was created with. */
    provider: undefined as unknown,
    visible: true,
    visibilityListeners: new Set<() => void>(),
    groups: [{ viewColumn: 1, activeTab: { label: "First" } }],
    activeColumn: 1,
    reset(): void {
      state.handlers.clear();
      state.executions.length = 0;
      state.input = undefined;
      state.info.length = 0;
      state.warnings.length = 0;
      state.errors.length = 0;
      state.warningAnswer = undefined;
      state.errorAnswer = undefined;
      state.pickAnswer = undefined;
      state.picks.length = 0;
      state.provider = undefined;
      state.visible = true;
      state.visibilityListeners.clear();
      state.groups = [{ viewColumn: 1, activeTab: { label: "First" } }];
      state.activeColumn = 1;
    },
  };

  return state;
});

vi.mock("vscode", () => {
  class TreeItem {
    id?: string;
    label: unknown;
    description?: string;
    tooltip?: unknown;
    contextValue?: string;
    command?: unknown;
    iconPath?: unknown;
    collapsibleState: number;

    constructor(label: unknown, collapsibleState: number) {
      this.label = label;
      this.collapsibleState = collapsibleState;
    }
  }

  class ThemeIcon {
    constructor(readonly id: string) {}
  }

  class EventEmitter<T> {
    private readonly listeners = new Set<(value: T) => void>();

    readonly event = (listener: (value: T) => void): { dispose: () => void } => {
      this.listeners.add(listener);

      return {
        dispose: () => {
          this.listeners.delete(listener);
        },
      };
    };

    fire(value: T): void {
      for (const listener of [...this.listeners]) listener(value);
    }

    dispose(): void {
      this.listeners.clear();
    }
  }

  return {
    TreeItem,
    ThemeIcon,
    EventEmitter,
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    ViewColumn: { Beside: -2 },
    env: { language: "en" },
    commands: {
      registerCommand(id: string, handler: (...args: unknown[]) => unknown) {
        editor.handlers.set(id, handler);

        return {
          dispose: () => {
            if (editor.handlers.get(id) === handler) editor.handlers.delete(id);
          },
        };
      },
      async executeCommand(id: string, ...args: unknown[]) {
        editor.executions.push({ id, args });

        return undefined;
      },
    },
    window: {
      createTreeView(id: string, options: { treeDataProvider: unknown }) {
        editor.provider = options.treeDataProvider;

        return {
          get visible() {
            return editor.visible;
          },
          onDidChangeVisibility(listener: () => void) {
            editor.visibilityListeners.add(listener);

            return {
              dispose: () => {
                editor.visibilityListeners.delete(listener);
              },
            };
          },
          dispose() {
            editor.visibilityListeners.clear();
          },
        };
      },
      async showInputBox() {
        return editor.input;
      },
      async showQuickPick(items: readonly unknown[], options?: unknown) {
        editor.picks.push({ items, options });

        return editor.pickAnswer;
      },
      async showInformationMessage(message: string) {
        editor.info.push(message);

        return undefined;
      },
      async showWarningMessage(message: string, ...rest: unknown[]) {
        void rest;
        editor.warnings.push(message);

        return editor.warningAnswer;
      },
      async showErrorMessage(message: string, ...items: unknown[]) {
        editor.errors.push({
          message,
          items: items.filter((item): item is string => typeof item === "string"),
        });

        return editor.errorAnswer;
      },
      tabGroups: {
        get all() {
          return editor.groups;
        },
        get activeTabGroup() {
          return { viewColumn: editor.activeColumn };
        },
      },
    },
  };
});

export function conversationTreeEditor() {
  return editor;
}
