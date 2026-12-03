/**
 * The sidebar document's half of the bridge to the extension host.
 *
 * A sidebar view is a browser context like a panel, and it has the same one
 * channel: `acquireVsCodeApi()` to post, a `window` `message` event to hear the
 * host. This module owns that channel for this document and nothing else. It
 * deliberately does not import the panel's bridge, whose vocabulary is the
 * page/frame family and whose handshake starts a frame path this view does not
 * use.
 *
 * The handle is cached because the host allows one `acquireVsCodeApi()` per
 * document session; a second call throws, and a view that threw while mounting
 * would be a blank sidebar. A document with no host handle (a plain browser, a
 * test) keeps `null` and every send becomes a no-op, which is what lets the same
 * module load outside the editor.
 *
 * Incoming states are read through the protocol's strict reader. A message the
 * reader refuses is dropped: the document has nothing honest to draw from a
 * shape it cannot vouch for, and keeping the previous state is safer than
 * painting `undefined`.
 */

import {
  WORKSPACE_SIDEBAR_READY,
  readWorkspaceSidebarReceipt,
  readWorkspaceSidebarState,
  type WorkspaceSidebarCommandMessage,
  type WorkspaceSidebarPermissionReceipt,
  type WorkspaceSidebarState,
} from "../../shared/workspace-sidebar.js";

/** The one ability this module needs from the host page. */
interface VsCodeApi {
  postMessage(message: unknown): void;
}

/** The cached handle; `undefined` means "not resolved yet". */
let acquired: VsCodeApi | null | undefined;

/**
 * The document's host handle, or `null` when this document is not a webview.
 *
 * @returns the handle for this session
 */
function hostApi(): VsCodeApi | null {
  if (acquired !== undefined) return acquired;

  const acquire: unknown = Reflect.get(globalThis, "acquireVsCodeApi");

  if (typeof acquire !== "function") {
    acquired = null;

    return acquired;
  }

  try {
    acquired = (acquire as () => VsCodeApi)();
  } catch {
    // The host refused (a second acquire in the same document). Caching the
    // failure keeps this from retrying a call the page forbids.
    acquired = null;
  }

  return acquired;
}

/** Forget the resolved handle; a test hook, not part of the runtime path. */
export function resetWorkspaceSidebarApi(): void {
  acquired = undefined;
}

/** The live connection to the document's host. */
export interface WorkspaceSidebarTransport {
  /** Post one command. A document with no host handle sends nothing. */
  post(command: WorkspaceSidebarCommandMessage): void;
  /** Stop listening for state. Safe to repeat. */
  dispose(): void;
}

/**
 * Connect this document to its host.
 *
 * Announces the document as mounted, then hands every validated state to the
 * caller. The announcement is what lets the host answer with the state it has
 * already read, instead of waiting for the next fact to move.
 *
 * @param onState receives each state the host posts
 * @param onReceipt receives each permission receipt
 * @param doc the document to listen on, defaults to the ambient one
 * @returns the transport, so the caller can post and release it
 */
export function connectWorkspaceSidebar(
  onState: (state: WorkspaceSidebarState) => void,
  onReceipt?: (receipt: WorkspaceSidebarPermissionReceipt) => void,
  doc?: Document,
): WorkspaceSidebarTransport {
  const target = doc ?? globalThis.document;
  const api = hostApi();

  const listener = (event: MessageEvent): void => {
    const state = readWorkspaceSidebarState(event.data);

    if (state !== null) {
      onState(state);

      return;
    }

    const receipt = readWorkspaceSidebarReceipt(event.data);

    if (receipt !== null) onReceipt?.(receipt);
  };

  target.defaultView?.addEventListener("message", listener);

  api?.postMessage({ kind: WORKSPACE_SIDEBAR_READY });

  let disposed = false;

  return {
    post(command: WorkspaceSidebarCommandMessage): void {
      if (disposed) return;

      api?.postMessage(command);
    },
    dispose(): void {
      if (disposed) return;

      disposed = true;
      target.defaultView?.removeEventListener("message", listener);
    },
  };
}
