/**
 * The panel's session requests: what the page asks the store for.
 *
 * Why this is a module of its own
 *   The bridge carries messages; this decides which requests exist and what
 *   their bodies are. Keeping the two apart is what lets a page add a
 *   subscription without touching the message vocabulary, and it gives the
 *   request frames one place to be built so they cannot disagree about an
 *   envelope field.
 *
 * Why the request is serialized here
 *   A session request is a control frame: the child's wiring reads it as the same
 *   JSON text everything else crosses the boundary as. Building the envelope
 *   here, where the frame types are, is what keeps a request byte-identical to
 *   what a renderer would have written itself.
 *
 * Why `seq` is zero
 *   A request is not the core's output and takes no number from the sequencer:
 *   the one issuer numbers what it emits, and a renderer inventing a number would
 *   either collide with the core's or leave a gap in the panel's watermark.
 */

import type { FrameChannel } from "@haruyuki/protocol";

import { webviewApi } from "./bridge.js";

/** The selector names a page may ask about, as the protocol spells them. */
export const SESSION_REQUEST_TYPES = [
  "session.subscribe",
  "session.unsubscribe",
  "session.select",
] as const;

/** One selector request. */
export type SessionRequestType = (typeof SESSION_REQUEST_TYPES)[number];

/** What one request asks for. */
export interface SessionRequest {
  /** The page instance the subscription belongs to. */
  readonly instanceId: string;
  /** The selector, e.g. `view.agentBadges`. */
  readonly selector: string;
  /** The selector's parameters, already matching its declared shape. */
  readonly params?: Readonly<Record<string, unknown>>;
  /**
   * For a subscription: whether this instance is the reader's front page.
   *
   * Ignored by the other two types, so a caller that names it for a `select` is
   * not refused -- it simply travels and is not read.
   */
  readonly active?: boolean;
  /** The correlation id an answer is matched on. */
  readonly reqId: string;
}

/** The envelope a control frame shares. */
const CONTROL_CHANNEL: FrameChannel = "control";

/**
 * Build the frame text for one request.
 *
 * Exported so a test can grade the bytes without a page handle.
 *
 * @param type the request type
 * @param request what it asks for
 * @returns the JSON text the child's wiring reads
 */
export function sessionRequestFrame(type: SessionRequestType, request: SessionRequest): string {
  return JSON.stringify({
    v: 1,
    ch: CONTROL_CHANNEL,
    // The renderer takes no number; see this module's header.
    seq: 0,
    t: type,
    body: {
      instanceId: request.instanceId,
      selector: request.selector,
      params: request.params ?? {},
      ...(request.active === undefined ? {} : { active: request.active }),
    },
    reqId: request.reqId,
  });
}

/**
 * Ask the store for one selector, over the panel's message channel.
 *
 * A page with no host records nothing and stays silent: there is no core to
 * answer, and a queued request would be one the page believes is in flight.
 *
 * @param type the request type
 * @param request what it asks for
 * @returns whether the request was posted
 */
export function postSessionRequest(type: SessionRequestType, request: SessionRequest): boolean {
  const api = webviewApi();

  if (api === null) return false;

  try {
    api.postMessage({ kind: "session.request", payload: sessionRequestFrame(type, request) });

    return true;
  } catch {
    // A handle that cannot post is a closed document. The page's next mount
    // re-subscribes, so there is nothing to retry here.
    return false;
  }
}
