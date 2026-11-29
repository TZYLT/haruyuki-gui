import type { ReloadCommandState } from "@haruyuki/ui";

/**
 * The host's reload receipt for one conversation binding.
 *
 * Why the page cannot derive this
 *   Each webview document holds its own copy of the page state, so a reload that
 *   started in one document is invisible to a second one showing the same
 *   conversation -- and pressing there would start a second command. The host keeps
 *   the one state and pushes it here; this module is the receiving half.
 *
 * Why the ids travel with the state
 *   A message is only meaningful for the binding it names. The two ids are read
 *   from the message rather than inferred from what this document is showing when
 *   it arrives, because a document that rebound while the message was in flight
 *   would otherwise apply one binding's state to another.
 */

/** One `reload.state` message, as the host posts it. */
export interface HostReloadStateMessage {
  readonly kind: "reload.state";
  /** The binding this state belongs to, named by the host. */
  readonly agentId: string;
  /** The conversation this state belongs to, named by the host. */
  readonly conversationId: string;
  /** Strictly increasing per host lifetime; a lower number is an older moment. */
  readonly seq: number;
  /** The state, or `null` for "this binding has no receipt". */
  readonly state: ReloadCommandState | null;
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns whether it is one of the four arms, or `null` */
function isCommandState(value: unknown): value is ReloadCommandState | null {
  if (value === null) return true;
  if (!isRecord(value)) return false;

  switch (value["kind"]) {
    case "pending":
      return true;
    case "completed":
      return typeof value["output"] === "string" || value["output"] === null;
    case "refused":
      return typeof value["reason"] === "string" || value["reason"] === null;
    case "unknown":
      return true;
    default:
      return false;
  }
}

/**
 * Read one inbound message as a reload receipt.
 *
 * A message that does not carry a binding, a number and a readable state is not
 * this family's, so it is refused rather than applied with a default: a receipt
 * drawn from a half-read message would show a state nobody sent.
 *
 * @param raw the untrusted message
 * @returns the message, when every field it needs is the right kind
 */
export function narrowReloadStateMessage(raw: unknown): HostReloadStateMessage | null {
  if (!isRecord(raw)) return null;
  if (raw["kind"] !== "reload.state") return null;

  const agentId = raw["agentId"];
  const conversationId = raw["conversationId"];
  const seq = raw["seq"];

  if (typeof agentId !== "string" || agentId.length === 0) return null;
  if (typeof conversationId !== "string" || conversationId.length === 0) return null;
  if (typeof seq !== "number" || !Number.isFinite(seq)) return null;
  if (!isCommandState(raw["state"])) return null;

  return { kind: "reload.state", agentId, conversationId, seq, state: raw["state"] };
}

/** The last accepted receipt, and the newest number seen per binding. */
export interface ReloadReceipt {
  /**
   * Apply one message.
   *
   * A message older than the newest one already seen for the same binding is
   * dropped: a document can rebind while a message is in flight, and an older
   * moment must not be drawn as the current one.
   *
   * @param raw the untrusted message
   * @returns whether it changed the current receipt
   */
  receive(raw: unknown): boolean;
  /**
   * The current receipt.
   *
   * The same object until a newer message arrives, because a consumer reads it
   * through a subscription and a fresh object per read would re-render forever.
   *
   * @returns the newest accepted message, or `null` before the first
   */
  latest(): HostReloadStateMessage | null;
}

/**
 * Build the receipt holder.
 *
 * @returns the holder the bridge writes into and a consumer reads
 */
export function createReloadReceipt(): ReloadReceipt {
  const newest = new Map<string, number>();
  let held: HostReloadStateMessage | null = null;

  /** @param message one message @returns the key the sequence is tracked under */
  function keyOfReceipt(message: HostReloadStateMessage): string {
    return JSON.stringify([message.agentId, message.conversationId]);
  }

  return {
    receive(raw) {
      const message = narrowReloadStateMessage(raw);

      if (message === null) return false;

      const key = keyOfReceipt(message);
      const seen = newest.get(key);

      if (seen !== undefined && message.seq < seen) return false;

      newest.set(key, message.seq);
      held = message;

      return true;
    },
    latest() {
      return held;
    },
  };
}
