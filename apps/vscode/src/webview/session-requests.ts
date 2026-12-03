import {
  sessionRequestFrame,
  type SessionRequest,
  type SessionRequestType,
} from "../shared/session-request.js";
import { webviewApi } from "./bridge.js";

export { sessionRequestFrame, type SessionRequest, type SessionRequestType };
export { SESSION_REQUEST_TYPES } from "../shared/session-request.js";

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
