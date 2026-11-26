/**
 * The runtime's two pushes to the window: a start failure, and a status change.
 *
 * Why this is a module of its own
 *   What both pushes share is not the engine: it is the timing rule the renderer
 *   imposes on them. A window subscribes from an effect, so a push that lands while
 *   the document is still loading finds no listener, and `webContents.send` does
 *   not replay -- waiting for `did-finish-load` is what makes the failure page
 *   appear at all, and a status change has exactly the same listener problem. That
 *   rule is one responsibility, it is the same for both channels, and it is why
 *   they live together rather than beside the lifecycle that calls them.
 *
 * Why the caller never sees a throw
 *   A push is a notice, not the work. A window that is gone, or one whose
 *   `webContents` refuses the send, must not turn a successful bind or a restart
 *   into a failure, and the window's own status poll converges on the same value
 *   anyway. Swallowing here is what lets every caller stay one line.
 */

import type { BrowserWindow } from "electron";

import { RUNTIME_CHANGED_CHANNEL, RUNTIME_FAILED_CHANNEL } from "../../shared/runtime-channels.js";
import type { RuntimeFailure, RuntimeStatus } from "../../shared/runtime.js";

/**
 * Send one value after the page can receive it.
 *
 * @param window the window the push is for
 * @param channel the bridge channel to send on
 * @param payload the value the renderer's own reader narrows
 */
function pushToWindow(window: BrowserWindow, channel: string, payload: unknown): void {
  if (window.isDestroyed()) return;

  const send = (): void => {
    if (!window.isDestroyed()) {
      window.webContents.send(channel, payload);
    }
  };

  if (window.webContents.isLoading()) {
    window.webContents.once("did-finish-load", send);
  } else {
    send();
  }
}

/**
 * Tell the window a start failed.
 *
 * The failure page is the one surface that cannot wait for a poll: the window may
 * still be loading when the engine dies, which is why this push is deferred rather
 * than dropped.
 *
 * @param window the window to push to
 * @param failure the failure the page renders
 */
export function pushFailure(window: BrowserWindow, failure: RuntimeFailure): void {
  try {
    pushToWindow(window, RUNTIME_FAILED_CHANNEL, failure);
  } catch {
    // A window that cannot take the push must not turn the failure handling into a
    // second failure; the next status answer carries the same verdict.
  }
}

/**
 * Tell the window the runtime's status changed.
 *
 * The payload is the status the channel returns, so a pushed answer and an asked
 * one cannot disagree about the pair.
 *
 * @param window the window to push to
 * @param status the status the window would get by asking
 */
export function pushStatus(window: BrowserWindow, status: RuntimeStatus): void {
  try {
    pushToWindow(window, RUNTIME_CHANGED_CHANNEL, status);
  } catch {
    // A window that cannot take the push must not turn a successful bind or a
    // restart into a failure; the window's own poll still converges on the status.
  }
}
