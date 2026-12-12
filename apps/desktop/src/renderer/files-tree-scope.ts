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

import type { LayoutNode } from "@haruyuki/protocol";
import { createFilesTreeStore, type FilesTreeSources, type FilesTreeStore } from "@haruyuki/ui";

import {
  createMemoryFilesTreeSource,
  createWorkspaceFilesTreeSource,
  type FilesDirectoryProbe,
  type FilesMemoryList,
  type FilesWorkspaceRead,
} from "./files-tree-source.js";
import {
  layoutView,
  runtimeConversationIdentity,
  subscribeLayout,
  subscribeRuntimeConversation,
} from "./stores.js";
import { readWorkspaceSelection } from "./workspace-selection.js";

/** The rail card's stable id, and the page it promotes to. */
export const FILES_RAIL_CARD_ID = "files";

/**
 * The middle-area page's id.
 *
 * The frozen page catalogue already names this surface `tree`: it was the static
 * sample's id before the sample was removed, and the real project tree now takes
 * that place. Reusing it is what lets a layout a reader saved with the old sample
 * open the real page instead of the unknown-page placeholder.
 */
export const FILES_PAGE_ID = "tree";

/** One project source: the absolute root the engine resolves, and the read port. */
export interface FilesProjectPort {
  /** Absolute folder the project tree is rooted at, as the engine spelled it. */
  readonly root: string;
  readonly read: FilesWorkspaceRead;
  /**
   * The folder's child count, asked before an answer with no rows is called empty.
   *
   * Absent when this build has no listing route: the tree then states the folder
   * is unconfirmed rather than claiming it holds nothing.
   */
  readonly probe?: FilesDirectoryProbe;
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

/**
 * The project read a host installed, or `null` when this build has no route.
 *
 * Separate from {@link installFilesTreePorts} because the root is a fact about a
 * scope rather than about the window: two engine homes in one layout are two
 * project trees, and a single absolute root installed once would show one home's
 * files under the other's heading. The read is installed once, the root comes
 * from the scope the store is being built for.
 */
let projectRead: FilesWorkspaceRead | null = null;

/**
 * The listing probe a host installed, or `null` when this build has no listing
 * route.
 *
 * The probe is window-wide rather than per scope, like the read: it is one
 * channel, and the directory it is asked about travels with each call. It is
 * installed beside the read so a scope's project port states both halves of the
 * evidence the tree draws.
 */
let projectProbe: FilesDirectoryProbe | null = null;

/**
 * The memory listing factory a host installed, or `null` when this build has none.
 *
 * A factory rather than a value for the same reason the project read carries no
 * root: the memory repository is addressed per agent, and the claim it needs is
 * issued for one agent and one conversation. The factory is asked for the scope a
 * store is being built for, and answers a listing bound to that scope.
 */
let memoryListOf: ((scope: FilesTreeScope) => FilesMemoryList | null) | null = null;

/** The stores already built, by scope key. */
const stores = new Map<string, FilesTreeStore>();

let memoryRetrySubscribed = false;

function hasVisibleConversationTab(node: LayoutNode): boolean {
  if (node.type === "panel") {
    return node.tabs.some(
      (tab) =>
        tab.pageId === "conversation" &&
        tab.hidden !== true &&
        typeof tab.props?.["conversationId"] === "string" &&
        tab.props["conversationId"] !== "",
    );
  }

  return node.children.some(hasVisibleConversationTab);
}

function hasAnyConversationAvailable(): boolean {
  if (readWorkspaceSelection().conversationId !== null) return true;
  if (runtimeConversationIdentity != null) return true;

  return hasVisibleConversationTab(layoutView.doc.root);
}

function ensureMemoryRetrySubscription(): void {
  if (memoryRetrySubscribed) return;
  memoryRetrySubscribed = true;

  const retryMemoryStores = (): void => {
    if (stores.size === 0 || !hasAnyConversationAvailable()) return;

    for (const store of stores.values()) {
      const snapshot = store.getSnapshot();
      if (snapshot.source !== "memory") continue;

      const root = snapshot.nodes[""];
      if (root !== undefined && (root.kind === "unavailable" || root.kind === "failed")) {
        void store.retry("");
      }
    }
  };

  subscribeLayout(retryMemoryStores);
  subscribeRuntimeConversation(retryMemoryStores);
}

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
 * Install the project read every scope's store should use.
 *
 * The root is not installed with it: a store is created for one home and one
 * agent, so the tree is rooted at that scope's own home, which is the directory
 * the engine resolved for it. A host with no route installs `null`, and the tree
 * then draws its "not connected" source rather than a click that fails.
 *
 * @param read the channel-backed read, or `null` when this build has none
 * @returns a disposer that restores the previous read
 */
export function installFilesProjectRead(read: FilesWorkspaceRead | null): () => void {
  const previous = projectRead;
  projectRead = read;

  return () => {
    projectRead = previous;
  };
}

/**
 * Install the listing probe every scope's project source should ask.
 *
 * Installed separately from the read because the two answers are different
 * questions about the same directory; a host with a tree route and no listing
 * route installs the read alone, and the tree then states that a folder it could
 * not list is unconfirmed rather than claiming it is empty.
 *
 * @param probe the channel-backed probe, or `null` when this build has none
 * @returns a disposer that restores the previous probe
 */
export function installFilesProjectProbe(probe: FilesDirectoryProbe | null): () => void {
  const previous = projectProbe;
  projectProbe = probe;

  return () => {
    projectProbe = previous;
  };
}

/**
 * The ports one scope's store should read through.
 *
 * An explicitly installed project port wins: a test or an embedder that stated a
 * root and a read is the authority on that tree. Otherwise the installed read is
 * paired with the scope's home, which is the one root this shell can justify
 * without inventing a path.
 *
 * @param scope the home and agent the tree describes
 * @returns the ports for a store created for that scope
 */
export function filesTreePortsForScope(scope: FilesTreeScope): FilesTreePorts {
  const explicitProject = installed.project;
  const explicitMemory = installed.memory;

  const project =
    explicitProject ??
    (projectRead !== null && scope.home !== null
      ? {
          root: scope.home,
          read: projectRead,
          ...(projectProbe === null ? {} : { probe: projectProbe }),
        }
      : undefined);

  const memory = explicitMemory ?? memoryListOf?.(scope) ?? undefined;

  if (project === explicitProject && memory === explicitMemory) return installed;

  return {
    ...installed,
    ...(project === undefined ? {} : { project }),
    ...(memory === undefined ? {} : { memory }),
  };
}

/**
 * Install the memory listing factory every scope's store should use.
 *
 * @param factory the scope-to-listing builder, or `null` when this build has none
 * @returns a disposer that restores the previous factory
 */
export function installFilesMemoryList(
  factory: ((scope: FilesTreeScope) => FilesMemoryList | null) | null,
): () => void {
  const previous = memoryListOf;
  memoryListOf = factory;

  return () => {
    memoryListOf = previous;
  };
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
  ensureMemoryRetrySubscription();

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
