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
  /**
   * Declare this document's interest in the runtime it is showing.
   *
   * The host does this from its own binding as soon as a document announces
   * itself, which is before the page sends any subscription of its own: the
   * first advertisement then exists by the time the page asks for it, and it is
   * already there when a second document opens the same conversation. Nothing
   * is sent when there is no confirmed binding, because there is nothing the host
   * could vouch for.
   *
   * @returns whether a declaration left this process
   */
  declareReloadInterest(): boolean;
  /**
   * Send every subscription this document still holds, again.
   *
   * The child keeps subscriptions in its own store, so a child that was replaced
   * knows nothing about the previous one's. Sending the tracked set again is what
   * makes a reopened or restarted core republish the state a page is showing --
   * including the reload advertisement, which a page cannot ask for from the host
   * because the host only repeats what the page already asked.
   */
  replay(): void;
  /** Release only subscriptions opened by this document. */
  dispose(): void;
}

/** The selector whose subscription is also a statement about a runtime. */
const RELOAD_SELECTOR = "view.reloadAvailability";

/**
 * The next number a host-declared interest is named with.
 *
 * Module-wide rather than per channel: instance ids are the child's subscription
 * keys, so two links must never pick the same one -- the second declaration would
 * replace the first, and closing one panel would release the other's interest.
 */
let hostInterestSeq = 0;

/** One document's subscription, as this channel remembers it for its teardown. */
interface TrackedSubscription {
  readonly instanceId: string;
  readonly selector: string;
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
  /**
   * The binding this panel is showing, as the host confirmed it.
   *
   * A page can name any agent in a subscription's parameters, and the core would
   * open that agent's channel and ask for its device status. The reload
   * advertisement is the one subscription whose subject is a runtime rather than
   * a view of the store, so its parameters are the host's to write: this is the
   * binding that is substituted, and a page that names a different agent is
   * refused rather than trusted.
   *
   * @returns the confirmed binding, or `null` while there is none
   */
  readonly identity?: () => { readonly agentId: string; readonly conversationId: string } | null;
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
  const subscriptions = new Map<string, TrackedSubscription>();
  /** The page's own request text, by subscription key, for {@link replay}. */
  const trackedPayloads = new Map<string, string>();
  let declared: TrackedSubscription | null = null;

  /**
   * Rewrite one reload subscription's parameters from the host's binding.
   *
   * A page that names the agent it is showing passes; one that names a different
   * agent is refused and never forwarded, because the core would otherwise open a
   * runtime this document is not showing and ask it to report. A page that names
   * none is given the host's binding too: the subscription is about the panel's
   * runtime, and the panel's runtime is a fact this process holds.
   *
   * @param payload the page's request JSON
   * @returns the payload to send, or `null` when this page may not ask
   */
  function scopeReloadSubscription(payload: string): string | null {
    const identity = options.identity?.() ?? null;

    let frame: {
      t?: unknown;
      body?: { instanceId?: unknown; selector?: unknown; params?: { agentId?: unknown } };
    };

    try {
      frame = JSON.parse(payload) as typeof frame;
    } catch {
      // The core still owns request validation; a payload this side cannot read
      // is forwarded untouched and refused there.
      return payload;
    }

    if (frame.t !== "session.subscribe" || frame.body?.selector !== RELOAD_SELECTOR) return payload;

    if (identity === null) {
      options.log.event("PANEL_RELOAD_INTEREST_UNBOUND", {});

      return null;
    }

    const claimed = frame.body.params?.agentId;

    if (typeof claimed === "string" && claimed !== "" && claimed !== identity.agentId) {
      options.log.event("PANEL_RELOAD_INTEREST_REFUSED", { claimed });

      return null;
    }

    return JSON.stringify({
      ...frame,
      body: {
        ...frame.body,
        params: { agentId: identity.agentId, conversationId: identity.conversationId },
      },
    });
  }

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

        if (frame.t === "session.subscribe") {
          subscriptions.set(key, { instanceId, selector });
          trackedPayloads.set(key, payload);
        }
        if (frame.t === "session.unsubscribe") {
          subscriptions.delete(key);
          trackedPayloads.delete(key);
        }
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

      const scoped = scopeReloadSubscription(request.payload);

      if (scoped === null) return true;

      if (!options.send(scoped)) {
        // The child is gone. The page asked for state and nothing will answer,
        // which is a fact about the session rather than about this message.
        options.log.event("SESSION_REQUEST_NOT_SENT", {});
      } else {
        observe(scoped);
      }

      return true;
    },

    declareReloadInterest(): boolean {
      const identity = options.identity?.() ?? null;

      if (identity === null) return false;
      if (declared !== null) return false;

      hostInterestSeq += 1;
      declared = {
        instanceId: `host-reload-interest-${String(hostInterestSeq)}`,
        selector: RELOAD_SELECTOR,
      };
      // Tracked like a page's own subscription, because a replaced child needs to
      // hear it again exactly as it needs the page's subscriptions.
      subscriptions.set(JSON.stringify([declared.instanceId, declared.selector]), declared);

      return options.send(
        JSON.stringify({
          v: 1,
          ch: "control",
          seq: 0,
          t: "session.subscribe",
          body: {
            ...declared,
            params: { agentId: identity.agentId, conversationId: identity.conversationId },
          },
        }),
      );
    },

    replay(): void {
      for (const [key, body] of subscriptions) {
        const identity = options.identity?.() ?? null;

        if (body.selector === RELOAD_SELECTOR && identity !== null) {
          options.send(
            JSON.stringify({
              v: 1,
              ch: "control",
              seq: 0,
              t: "session.subscribe",
              body: {
                ...body,
                params: { agentId: identity.agentId, conversationId: identity.conversationId },
              },
            }),
          );

          continue;
        }

        if (body.selector === RELOAD_SELECTOR) continue;

        // Everything else is the page's own request: re-sent as the page wrote
        // it, because the child that validates it is the same either way.
        const stored = trackedPayloads.get(key);

        if (stored !== undefined) options.send(stored);
      }
    },

    dispose(): void {
      if (declared !== null) {
        subscriptions.set(JSON.stringify([declared.instanceId, declared.selector]), declared);
        declared = null;
      }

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
      trackedPayloads.clear();
    },
  };
}
