/**
 * The panel's session channel: the request family the page sends and the views
 * the core answers with.
 *
 * Why the request is its own message kind
 *   `frame` runs the other way: it is a serialized frame the host carries into a
 *   document, and using it for a page's own request would make the same kind mean
 *   one thing in each direction. This kind is the page's, and it carries the
 *   text the page built because the frame schema is the protocol's, not this
 *   file's.
 *
 * Why the direction is a call and not an event
 *   A request that cannot leave is worth saying: the page is waiting on an answer
 *   that will never come, and a silent drop would leave a subscription that looks
 *   installed and receives nothing. {@link SessionChannel.send} reports whether
 *   the request left, and the panel link logs the refusal it is given.
 *
 * Why there is no answer side here
 *   `session.view` is a control frame, so it reaches the page through the frame
 *   forwarder every other frame takes. A second route for one frame type would be
 *   a second place its envelope is read.
 */

import type { ShellLog } from "./log.js";

/** Webview to host: one session request, as the panel serialized it. */
export interface SessionRequestMessage {
  readonly kind: "session.request";
  /** The page's frame JSON, unparsed. */
  readonly payload: string;
}

/** What one panel document needs of the channel. */
export interface PanelSessionChannel {
  /**
   * Take one message from the panel.
   *
   * @param raw one message, unvalidated
   * @returns whether this family owned the message
   */
  receive(raw: unknown): boolean;
  /** Release only subscriptions opened by this document. */
  dispose(): void;
}

/** What {@link createPanelSessionChannel} is built from. */
export interface PanelSessionChannelOptions {
  /**
   * Carry one request to the core.
   *
   * @returns whether the child was there to receive it
   */
  readonly send: (payload: string) => boolean;
  /** Diagnostic sink: codes and counts only, never a payload. */
  readonly log: ShellLog;
}

/**
 * Read a session request, or `null` when the message is not one.
 *
 * A payload that is not a string is refused rather than coerced: the child's own
 * narrowing refuses it too, and passing a number along would only move the
 * refusal to a process that cannot say which page sent it.
 *
 * @param raw the untrusted message
 * @returns the request, when the message is one
 */
export function readSessionRequest(raw: unknown): SessionRequestMessage | null {
  if (typeof raw !== "object" || raw === null) return null;

  const record = raw as Record<string, unknown>;

  if (record["kind"] !== "session.request") return null;

  const payload = record["payload"];

  if (typeof payload !== "string" || payload.length === 0) return null;

  return { kind: "session.request", payload };
}

/**
 * Build the channel for one panel document.
 *
 * @param options the core seam and the diagnostic sink
 * @returns the channel the document's messages are offered to
 */
export function createPanelSessionChannel(
  options: PanelSessionChannelOptions,
): PanelSessionChannel {
  const subscriptions = new Map<string, { instanceId: string; selector: string }>();

  function observe(payload: string): void {
    try {
      const frame = JSON.parse(payload) as {
        t?: string;
        reqId?: string;
        body?: { instanceId?: string; selector?: string };
      };
      const instanceId = frame.body?.instanceId;
      const selector = frame.body?.selector;

      if (frame.t === "session.select") {
        options.log.event("PANEL_SESSION_SELECT", { reqId: frame.reqId, selector });
      } else if (typeof instanceId === "string" && typeof selector === "string") {
        const key = JSON.stringify([instanceId, selector]);

        if (frame.t === "session.subscribe") subscriptions.set(key, { instanceId, selector });
        if (frame.t === "session.unsubscribe") subscriptions.delete(key);
      }
    } catch {
      // The core still owns request validation.
    }
  }

  return {
    receive(raw: unknown): boolean {
      const request = readSessionRequest(raw);

      // `false` rather than a refusal: this module owns one kind, and a message
      // it does not recognise belongs to whichever reader comes next.
      if (request === null) return false;

      if (!options.send(request.payload)) {
        // The child is gone. The page asked for state and nothing will answer,
        // which is a fact about the session rather than about this message.
        options.log.event("SESSION_REQUEST_NOT_SENT", {});
      } else {
        observe(request.payload);
      }

      return true;
    },

    dispose(): void {
      for (const body of subscriptions.values()) {
        options.send(
          JSON.stringify({
            v: 1,
            ch: "control",
            seq: 0,
            t: "session.unsubscribe",
            body,
          }),
        );
      }

      subscriptions.clear();
    },
  };
}
