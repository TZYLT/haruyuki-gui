/**
 * The window's repaint sink for the agent directory.
 *
 * Why this is a window-level value rather than a page transport
 *   A write answers with the directory it read after the verb settled, and the
 *   pane that asked already repaints from that answer. The surface that does not
 *   see the answer is the window's own agent switcher: a rename changes a row
 *   the rail is drawing, and a rail that only learned about it on the next
 *   navigation would show the old name until something else moved. The window
 *   owns that rail, so the sink is registered at the window and read by the
 *   pane's transport host, which is the layer that has the binding and the claim.
 *
 * Why a window-level store and not a prop
 *   The transport host is rendered by the page boundary, which the window does
 *   not pass props to; a prop would have to be threaded through a layer that has
 *   no business knowing about agent commands. One renderer serves one window, so
 *   the window's sink is a singleton here: the window registers it, the host
 *   reads it, and a window that registers none reads `null` -- which is a real
 *   state, not an error.
 *
 * Why a notice, not state the transport owns
 *   The sink is a notice, not the work. A write succeeds whether or not a rail
 *   is listening, and the host treats a missing sink exactly like a sink that
 *   threw: the reply still carries the reading, and the reader still sees it.
 */

import { useEffect, useSyncExternalStore } from "react";

import type { AgentDirectoryReading } from "./workspace-agent-command-transport.js";

/** One callback the window supplies to repaint its agent directory. */
export type AgentCommandDirectorySink = (reading: AgentDirectoryReading) => void;

/** The registered sink, or `null` when this window has no rail to refresh. */
let registered: AgentCommandDirectorySink | null = null;

/** The components observing the registration; only the transport host does. */
const listeners = new Set<() => void>();

/** @param listener a component's re-render trigger @returns the unsubscribe */
function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

/** @returns the registered sink, or `null` */
function read(): AgentCommandDirectorySink | null {
  return registered;
}

/** Tell every observer that the registration moved. */
function notify(): void {
  for (const listener of listeners) listener();
}

/**
 * Register the window's sink for as long as the calling window is mounted.
 *
 * The sink is replaced when the caller's identity changes (a new navigation
 * object) and cleared on unmount, so a closed window cannot leave a callback
 * that repaints a tree nobody shows.
 *
 * @param sink the window's sink, or `null` when it has none
 */
export function useAgentCommandDirectorySinkOwner(sink: AgentCommandDirectorySink | null): void {
  useEffect(() => {
    registered = sink;
    notify();

    return () => {
      if (registered !== sink) return;

      registered = null;
      notify();
    };
  }, [sink]);
}

/**
 * Read the window's registered sink, re-rendering when it changes.
 *
 * @returns the sink, or `null` when the page is mounted outside a window that
 *   offers one; never throws
 */
export function useAgentCommandDirectorySink(): AgentCommandDirectorySink | null {
  return useSyncExternalStore(subscribe, read, read);
}
