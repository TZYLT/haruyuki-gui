/**
 * The one file tree the rail card and the middle-area page share, and the ports
 * its two sources read through.
 *
 * Why the store is keyed by the window's pair rather than owned by a card
 *   A card and a page draw the same tree: expanding a folder in one must show it
 *   open in the other, and a selection made in the card is what the promoted page
 *   is showing when it appears. Neither surface can hand the other its instance --
 *   the page is mounted by the frame and the card by the rail -- so the instance
 *   lives here, keyed by the home and agent it describes. Both surfaces ask for
 *   the same key and are handed the same store; the density they draw it at stays
 *   their own business.
 *
 * Why the key is the pair and not the conversation
 *   A tree describes an agent's project and memory, not one conversation: two
 *   conversations of one agent are looking at the same files. A window that
 *   switches agents therefore has to switch trees, which the pair says and the
 *   conversation id would not.
 *
 * Why the ports are injected rather than read here
 *   The project read is the engine's workspace tree, which the renderer may only
 *   reach through a port the host supplies; the memory listing is the memory
 *   route, which needs a pane claim the host owns. This module names neither a
 *   capability nor a bridge, so it can be driven in a test with two literal
 *   sources and cannot become a second place that decides how a read is sent.
 *
 * Why a store is never rebuilt under a key
 *   The first call for a key wins for the window's life. Rebuilding it when a port
 *   arrived later would discard the expansion and selection the reader already
 *   made, and two surfaces racing to create it would each draw the other's reads
 *   as another tree. A host that must change a source switches the store's own
 *   source or asks for a fresh scope; the registry is cleared only by a reset.
 */

import { createFilesTreeStore, type FilesTreeSources, type FilesTreeStore } from "@haruyuki/ui";

import {
  createMemoryFilesTreeSource,
  createWorkspaceFilesTreeSource,
  type FilesMemoryList,
  type FilesWorkspaceRead,
} from "./files-tree-source.js";

/** The rail card's stable id, and the page id it promotes to. */
export const FILES_RAIL_CARD_ID = "files";

/** The middle-area page's id; the card's "open as page" control names it. */
export const FILES_PAGE_ID = "files";

/** One project source: the absolute root the engine resolves, and the read port. */
export interface FilesProjectPort {
  /** Absolute folder the project tree is rooted at, as the engine spelled it. */
  readonly root: string;
  readonly read: FilesWorkspaceRead;
}

/** The two sources, each optional: an absent one is drawn as "not connected". */
export interface FilesTreePorts {
  readonly project?: FilesProjectPort;
  readonly memory?: FilesMemoryList;
}

/** The home and agent a tree describes; either half may be unknown. */
export interface FilesTreeScope {
  readonly home: string | null;
  readonly agentId: string | null;
}

/**
 * The registry key for one scope.
 *
 * JSON rather than a separator-joined string so a home or an agent containing the
 * separator cannot collide with another pair. Either half being `null` is a real
 * value here: a window whose home is not known yet still needs a key.
 *
 * @param scope the home and agent the tree describes
 * @returns a stable string key for that pair
 */
export function filesTreeScopeKeyOf(scope: FilesTreeScope): string {
  return JSON.stringify([scope.home, scope.agentId]);
}

/**
 * Build the store's sources from the injected ports.
 *
 * An absent port is an absent entry in the record rather than a source that
 * fails: the shared store draws a source it has no adapter for as its own
 * "not connected" state, which is a fact about this build rather than a failed
 * read the reader could retry.
 *
 * @param ports the project and memory ports the host supplied
 * @returns the source record the store reads
 */
export function createFilesTreeSources(ports: FilesTreePorts): FilesTreeSources {
  const sources: FilesTreeSources = {};

  if (ports.project !== undefined) {
    sources.project = createWorkspaceFilesTreeSource(ports.project);
  }
  if (ports.memory !== undefined) {
    sources.memory = createMemoryFilesTreeSource(ports.memory);
  }

  return sources;
}

/** The ports currently installed for surfaces that do not bring their own. */
let installed: FilesTreePorts = {};

/** The stores already built, by scope key. */
const stores = new Map<string, FilesTreeStore>();

/**
 * Install the ports new scopes should read through.
 *
 * A host calls this once, before the rails and the page mount. It is a module
 * value rather than a React context because the page is mounted by the frame,
 * outside the rail's tree, and the store has to be reachable from both.
 *
 * @param ports the project and memory ports
 * @returns a disposer that restores the previous ports
 */
export function installFilesTreePorts(ports: FilesTreePorts): () => void {
  const previous = installed;
  installed = ports;

  return () => {
    installed = previous;
  };
}

/** @returns the ports a new scope would read through right now */
export function installedFilesTreePorts(): FilesTreePorts {
  return installed;
}

/**
 * The store for one scope, created on first use.
 *
 * The first caller's ports win, so the surface that mounts first decides what the
 * shared tree reads; a later caller is handed the same instance rather than a
 * second tree. Both surfaces pass the same key for the same window, which is what
 * makes their expansion and selection one value.
 *
 * @param key the scope key from {@link filesTreeScopeKeyOf}
 * @param ports ports for a store this call creates; defaults to the installed ones
 * @returns the store for that key
 */
export function filesTreeStoreFor(key: string, ports?: FilesTreePorts): FilesTreeStore {
  const existing = stores.get(key);
  if (existing !== undefined) return existing;

  const created = createFilesTreeStore({ sources: createFilesTreeSources(ports ?? installed) });
  stores.set(key, created);

  return created;
}

/**
 * Drop every shared store.
 *
 * For tests and for a full window reset: the next request for a key builds a
 * fresh store, which is the only way to clear an expansion the reader made.
 */
export function resetFilesTreeStores(): void {
  stores.clear();
}
