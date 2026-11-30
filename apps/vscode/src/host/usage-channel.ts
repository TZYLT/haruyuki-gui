/**
 * The extension host's usage request leg: a document's ask, carried to the child.
 *
 * Why the child answers
 *   The usage aggregate is held by the session store in the core child, and that
 *   process is the only one with a command path to the engine. This module
 *   therefore translates the document's narrow message into the child's already
 *   existing action family and hands it over; the answer comes back as a control
 *   frame through the same forwarder every page already receives frames on.
 *
 * Why nothing is held here
 *   There is no pending map and no timeout: the document owns its correlation id
 *   and its own deadline, and an answer that arrives after it gave up is dropped
 *   there. A map here would be a second place a request can be forgotten, with
 *   no reader to report it.
 */

import { readUsagePanelRequest } from "../shared/usage-panel.js";

/** What the leg needs from the assembly. */
export interface UsageChannelOptions {
  /** Carry one action request text to the child. `false` means it did not go. */
  readonly request: (payload: string) => boolean;
  /** Diagnostic sink; codes only. */
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
}

/** The one direction this module answers. */
export interface UsageChannel {
  /**
   * Offer one inbound document message.
   *
   * @param raw the message, unvalidated
   * @returns whether the message belonged to this family
   */
  receive(raw: unknown): boolean;
  /**
   * Send the last request again, to a child that was replaced.
   *
   * A page asks once when it mounts. A new child has an empty store, so without
   * this the page would keep drawing the previous child's reading until
   * something else asked. The document's own deadline has long since passed, so
   * the answer to a replay is simply applied: it carries the same agent the page
   * is watching.
   */
  replay(): void;
}

/**
 * Build the usage leg for one document's link.
 *
 * @param options the child request seam and the log
 * @returns the channel the link hands inbound messages to
 */
export function createUsageChannel(options: UsageChannelOptions): UsageChannel {
  /** The last request this document made, verbatim, for {@link UsageChannel.replay}. */
  let last: string | null = null;

  /** Hand one action request to the child; `false` when it did not go. */
  function send(payload: string): boolean {
    try {
      return options.request(payload);
    } catch {
      // A child handle that throws is the same fact as one that refused: the
      // request did not go, and the page's deadline turns that into its error.
      return false;
    }
  }

  return {
    receive(raw: unknown): boolean {
      const request = readUsagePanelRequest(raw);

      if (request === null) return false;

      const payload = JSON.stringify({
        kind: "settings.action",
        requestId: request.requestId,
        action: "readUsage",
        params: { agentId: request.agentId, refresh: request.refresh },
      });

      last = payload;

      if (!send(payload)) {
        // The child is gone. The document's own deadline turns this into the
        // error arm, so nothing is invented here about a reading nobody holds.
        options.log("USAGE_REQUEST_NOT_SENT", {});
      }

      return true;
    },

    replay(): void {
      if (last !== null) send(last);
    },
  };
}
