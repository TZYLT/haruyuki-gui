/**
 * The settings page's calls into the autostart route.
 *
 * The page needs exactly the two verbs of `AutostartActions`: read the current
 * home's login-item state, and ask for one state and answer with the state the
 * machine holds afterwards. This module is the one place that turns those into
 * the channel's request payload and turns the reply back into a reading, so a
 * page action cannot re-spell the wire or draw a refusal as a confirmed write.
 *
 * ## Why the bridge is injected
 *
 * The shell builds one transport over the preload surface it already holds; a
 * test builds the same transport over a fake `invoke` and asserts the payload
 * and the classification without a window. Nothing here reads `window`.
 *
 * ## Why the two absence answers become readings again
 *
 * The route classifies "this platform has no login item" and "no engine home is
 * open" as refusals so the wire names them. The settings section draws those
 * answers as a reading -- no switch on an unsupported platform, an explanation
 * for a missing home -- so this module rebuilds the exact reading the host
 * produced: both arms are defined to carry `enabled: false` and an empty home,
 * and the route forwards the host's sentence verbatim. No sentence is invented
 * and no state is flipped to make the answer look successful.
 *
 * ## Why every other failure rejects
 *
 * A refused host call, an exceeded budget, a lost bridge and an unreadable reply
 * are not machine states the switch can draw; the section's own failure arm is
 * what shows them, and it quotes the rejection's message. The error carries the
 * route's code so a test (and a log line) can tell "the machine refused" from
 * "the bridge was not there".
 */

import type { AutostartActions, AutostartReading } from "@haruyuki/ui";

import {
  AUTOSTART_RUN_CHANNEL,
  type AutostartRunFailureCode,
  type AutostartRunReply,
  type AutostartRunRequest,
  decodeAutostartRunReply,
} from "../shared/channels/autostart.js";

/** The one member of the preload surface this module uses. */
export interface AutostartBridgeSurface {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** What the shell supplies when it builds the transport. */
export interface AutostartTransportOptions {
  /** The preload's `invoke`, or a fake with the same shape. */
  readonly invoke: AutostartBridgeSurface["invoke"];
}

/** A failure the settings section shows as a read failure or a failed notice. */
export class AutostartTransportError extends Error {
  /** The route's own code, when the route classified the failure. */
  readonly code: AutostartRunFailureCode;

  /**
   * @param code the route's classification
   * @param detail the sentence the section shows
   */
  constructor(code: AutostartRunFailureCode, detail: string) {
    super(detail);
    this.name = "AutostartTransportError";
    this.code = code;
  }
}

/** Human-readable text for a caught value, without rewriting it. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The reading each of the route's two absence refusals stands for. */
function absenceReading(
  reply: AutostartRunReply & { readonly ok: false },
): AutostartReading | null {
  if (reply.code === "unsupported") {
    return { enabled: false, home: "", supported: false, reason: reply.detail };
  }

  if (reply.code === "no-home") {
    return { enabled: false, home: "", supported: true, reason: reply.detail };
  }

  return null;
}

/**
 * Build the two verbs over one bridge.
 *
 * @param options the preload's `invoke`
 * @returns the `AutostartActions` the settings page injects
 */
export function createAutostartTransport(options: AutostartTransportOptions): AutostartActions {
  /**
   * Ask the main process one question and turn its answer into a reading.
   *
   * @param request the operation to ask for
   * @returns the reading the page draws
   * @throws {AutostartTransportError} when the route refused, timed out or broke
   */
  async function ask(request: AutostartRunRequest): Promise<AutostartReading> {
    let raw: unknown;

    try {
      raw = await options.invoke(AUTOSTART_RUN_CHANNEL, request);
    } catch (error) {
      throw new AutostartTransportError(
        "disconnected",
        `The autostart setting could not be reached: ${messageOf(error)}`,
      );
    }

    const reply = decodeAutostartRunReply(raw);

    if (reply === null) {
      throw new AutostartTransportError(
        "refused",
        "The autostart route answered a payload that is not an autostart reply.",
      );
    }

    if (reply.ok) {
      if (reply.operation !== request.operation) {
        throw new AutostartTransportError(
          "refused",
          `The autostart route answered "${reply.operation}" for a "${request.operation}" request.`,
        );
      }

      return reply.reading;
    }

    const absent = absenceReading(reply);

    if (absent !== null) return absent;

    throw new AutostartTransportError(reply.code, reply.detail);
  }

  return {
    readAutostartState: () => ask({ operation: "read" }),
    setAutostart: (enabled) => ask({ operation: "set", enabled }),
  };
}
