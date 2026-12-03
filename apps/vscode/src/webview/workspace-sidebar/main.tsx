/**
 * The sidebar entry: mount the React view over the document the host serves.
 *
 * Like the panel entry, this module mounts and nothing else. It has no
 * `require`, no Node builtins and no editor import: it runs in a webview, sees
 * only the DOM, the shared UI tokens and the bridge in `./bridge.js`.
 *
 * The theme binding is the panel's own module (`../theme.js`), not a second
 * copy. It installs the shared token sheet once and maps the editor's
 * `--vscode-*` variables onto the `--ui-*` slots, which is how this view follows
 * both the light/dark mode and the high-contrast theme without naming a colour
 * of its own.
 *
 * The first state arrives as a message after the document announces itself. The
 * document therefore renders nothing visible until one lands; the provider
 * answers the announcement immediately with whatever it has, including its
 * loading layout, so the view never sits blank waiting for a fact.
 */

import { StrictMode, useEffect, useRef, useState, type ReactElement } from "react";
import { createRoot } from "react-dom/client";

import { LocaleProvider } from "@haruyuki/ui";

import { applyShellTheme } from "../theme.js";
import { connectWorkspaceSidebar, type WorkspaceSidebarTransport } from "./bridge.js";
import { WorkspaceSidebar } from "./WorkspaceSidebar.js";
import type {
  WorkspaceSidebarCommandMessage,
  WorkspaceSidebarPermissionReceipt,
  WorkspaceSidebarState,
} from "../../shared/workspace-sidebar.js";

import "./sidebar.css";

/** The id the sidebar's HTML template has to provide, and the only one it names. */
export const WORKSPACE_SIDEBAR_ROOT_ID = "root";

/**
 * The mounted application.
 *
 * The transport is held in a ref rather than in state: posting a command must
 * not re-render the tree, and the connection itself is one object for the
 * document's lifetime.
 *
 * @returns the sidebar, once a state has arrived
 */
function SidebarApp(): ReactElement | null {
  const [state, setState] = useState<WorkspaceSidebarState | null>(null);
  const [receipt, setReceipt] = useState<WorkspaceSidebarPermissionReceipt | null>(null);
  const transport = useRef<WorkspaceSidebarTransport | null>(null);

  useEffect(() => {
    const connection = connectWorkspaceSidebar(setState, setReceipt);

    transport.current = connection;

    return () => {
      connection.dispose();
      transport.current = null;
    };
  }, []);

  if (state === null) return null;

  const onCommand = (command: WorkspaceSidebarCommandMessage): void => {
    transport.current?.post(command);
  };

  return (
    <LocaleProvider locale={state.locale}>
      <WorkspaceSidebar state={state} onCommand={onCommand} receipt={receipt} />
    </LocaleProvider>
  );
}

/**
 * Mount the sidebar into one container.
 *
 * Exported so a future test can mount this entry without depending on the
 * document the host wrote. The returned function unmounts the React root.
 *
 * @param container the element to mount into
 * @returns the unmount function
 */
export function mountWorkspaceSidebar(container: HTMLElement): () => void {
  const root = createRoot(container);

  root.render(
    <StrictMode>
      <SidebarApp />
    </StrictMode>,
  );

  return () => {
    root.unmount();
  };
}

/**
 * Mount into the template's root when this module runs in a document.
 *
 * The guard makes importing this module in a test that only wants
 * {@link mountWorkspaceSidebar} harmless, and keeps a document without the root
 * from throwing during load.
 */
function mountFromDocument(): void {
  const container = document.getElementById(WORKSPACE_SIDEBAR_ROOT_ID);

  if (container === null) return;

  applyShellTheme(document);
  mountWorkspaceSidebar(container);
}

if (typeof document !== "undefined") {
  mountFromDocument();
}
