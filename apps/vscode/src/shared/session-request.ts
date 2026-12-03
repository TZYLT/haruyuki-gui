import type { FrameChannel } from "@haruyuki/protocol";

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
